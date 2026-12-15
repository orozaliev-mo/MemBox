import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { expect, it } from "vitest";
import { prepareImage } from "../../src/modules/media/image.ts";

function sample(width = 3, height = 2) {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 120, g: 15, b: 200, alpha: 0.5 },
    },
  });
}

for (const format of ["jpeg", "png", "webp"] as const) {
  const mime = "image/" + format;
  it("orients and strips EXIF from " + format, async () => {
    const input = await sample()
      .withMetadata({ orientation: 6 })
      .toFormat(format)
      .toBuffer();
    expect((await sharp(input).metadata()).orientation).toBe(6);
    const result = await prepareImage(input, mime);
    expect(result).toMatchObject({
      mime,
      width: 2,
      height: 3,
      byteSize: result.data.length,
    });
    const meta = await sharp(result.data).metadata();
    expect(meta).toMatchObject({ format, width: 2, height: 3 });
    expect(meta.exif).toBeUndefined();
    if (format !== "jpeg") {
      const pixels = await sharp(result.data).raw().toBuffer();
      expect(pixels[3]).toBe(128);
    }
  });
  it("rejects truncated " + format, async () => {
    const input = await sample().toFormat(format).toBuffer();
    await expect(
      prepareImage(input.subarray(0, -2), mime),
    ).rejects.toMatchObject({ code: "INVALID_DATA" });
  });
}

it("rejects unsupported content and mismatched MIME", async () => {
  for (const input of [
    await sample().png().toBuffer(),
    await sample().gif().toBuffer(),
    Buffer.from("<svg/>"),
  ]) {
    await expect(prepareImage(input, "image/jpeg")).rejects.toMatchObject({
      code: "UNSUPPORTED_MEDIA",
    });
  }
});

it("rejects an unreadable JPEG despite its signature", async () => {
  const input = await sample(100, 100).jpeg().toBuffer();
  input.fill(0, 100, input.length - 2);
  await expect(prepareImage(input, "image/jpeg")).rejects.toMatchObject({
    code: "INVALID_DATA",
  });
});

it("rejects a short extended WebP header", async () => {
  const input = Buffer.from("RIFF\x08\x00\x00\x00WEBPVP8X", "latin1");
  await expect(prepareImage(input, "image/webp")).rejects.toMatchObject({
    code: "INVALID_DATA",
  });
});

it("rejects animated WebP", async () => {
  const data = Buffer.from([255, 0, 0, 0, 255, 0]);
  const input = await sharp(data, {
    raw: { width: 1, height: 2, pageHeight: 1, channels: 3 },
  })
    .webp({ delay: [100, 100] })
    .toBuffer();
  expect((await sharp(input).metadata()).pages).toBe(2);
  await expect(prepareImage(input, "image/webp")).rejects.toMatchObject({
    code: "INVALID_DATA",
  });
});

// Вставляем дополнительный блок после IHDR с корректной контрольной суммой.
function chunk(png: Buffer, name: string, body: Buffer) {
  const block = Buffer.alloc(body.length + 12);
  block.writeUInt32BE(body.length);
  block.write(name, 4);
  body.copy(block, 8);
  block.writeUInt32BE(crc32(block.subarray(4, -4)), block.length - 4);
  return Buffer.concat([png.subarray(0, 33), block, png.subarray(33)]);
}

it("rejects APNG even if the decoder returns only the default frame", async () => {
  const input = chunk(
    await sample().png().toBuffer(),
    "acTL",
    Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]),
  );
  await expect(prepareImage(input, "image/png")).rejects.toMatchObject({
    code: "INVALID_DATA",
  });
});

it("accepts exactly 8 MiB and rejects one byte more", async () => {
  const png = await sample().png().toBuffer();
  const input = chunk(png, "meMb", Buffer.alloc(8388608 - png.length - 12));
  expect(input.length).toBe(8388608);
  await expect(prepareImage(input, "image/png")).resolves.toMatchObject({
    width: 3,
  });
  await expect(
    prepareImage(Buffer.concat([input, Buffer.alloc(1)]), "image/png"),
  ).rejects.toMatchObject({ code: "TOO_LARGE" });
});

it("rejects a PNG that exceeds 8 MiB only after re-encoding", async () => {
  const width = 2048;
  const height = 1536;
  // Соседние строки отличаются на 1. PNG с фильтром Up сжимает их до малой доли исходного размера.
  const row = createHash("shake256", { outputLength: width * 3 }).digest();
  const pixels = Buffer.alloc(row.length * height, row);
  for (let i = row.length; i < pixels.length; i++)
    pixels[i] = pixels[i - row.length]! + 1;
  const input = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .png({ adaptiveFiltering: true, compressionLevel: 1 })
    .toBuffer();
  expect(input.length).toBeLessThan(8388608);
  await expect(
    prepareImage(input, "image/png").then((image) => image.byteSize),
  ).rejects.toMatchObject({ code: "TOO_LARGE", field: "image" });
}, 15000);

it("accepts 20 million pixels and rejects larger images", async () => {
  const exact = await sample(5000, 4000).png().toBuffer();
  await expect(prepareImage(exact, "image/png")).resolves.toMatchObject({
    width: 5000,
    height: 4000,
  });
  const over = await sample(5001, 4000).png().toBuffer();
  await expect(prepareImage(over, "image/png")).rejects.toMatchObject({
    code: "INVALID_DATA",
  });
}, 15000);
