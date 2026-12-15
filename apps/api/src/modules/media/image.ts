import { crc32 } from "node:zlib";
import sharp from "sharp";
import { HttpError } from "../../http/errors.ts";

function invalid() {
  return new HttpError("INVALID_DATA", undefined, "image");
}

// Декодер PNG может прочитать только первый кадр APNG и пропустить повреждённый конец.
function checkPng(data: Buffer) {
  for (let pos = 8; pos + 12 <= data.length;) {
    const end = pos + 8 + data.readUInt32BE(pos);
    const type = data.toString("latin1", pos + 4, pos + 8);
    if (
      end + 4 > data.length ||
      type === "acTL" ||
      crc32(data.subarray(pos + 4, end)) !== data.readUInt32BE(end)
    )
      throw invalid();
    pos = end + 4;
    if (type === "IEND" && pos === data.length) return;
  }
  throw invalid();
}

export async function prepareImage(input: Buffer, mime: string) {
  if (input.length > 8388608)
    throw new HttpError("TOO_LARGE", undefined, "image");
  const jpeg = input[0] === 255 && input[1] === 216 && input[2] === 255;
  const png = input
    .subarray(0, 8)
    .equals(Buffer.from("89504e470d0a1a0a", "hex"));
  const webp =
    input.toString("latin1", 0, 4) === "RIFF" &&
    input.toString("latin1", 8, 12) === "WEBP";
  if (!(
    (jpeg && mime === "image/jpeg") ||
    (png && mime === "image/png") ||
    (webp && mime === "image/webp")
  ))
    throw new HttpError("UNSUPPORTED_MEDIA", undefined, "image");
  if (png) checkPng(input);
  if (
    webp &&
    (input.length < 21 ||
      input.readUInt32LE(4) + 8 !== input.length ||
      (input.toString("latin1", 12, 16) === "VP8X" && input.readUInt8(20) & 2))
  )
    throw invalid();
  try {
    const image = sharp(input, {
      limitInputPixels: 20_000_000,
      failOn: "warning",
    });
    const { format, pages } = await image.metadata();
    if ("image/" + format !== mime || (pages ?? 1) > 1) throw invalid();
    const { data, info } = await image
      .autoOrient()
      .toBuffer({ resolveWithObject: true });
    if (data.length > 8388608)
      throw new HttpError("TOO_LARGE", undefined, "image");
    return {
      data,
      mime,
      width: info.width,
      height: info.height,
      byteSize: data.length,
    };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw invalid();
  }
}
