import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import sharp from "sharp";
import { prepareImage } from "../../src/modules/media/image.ts";
import { createS3, mediaStorage } from "../../src/modules/media/storage.ts";

test("private SeaweedFS round trip and cleanup", async (t) => {
  const endpoint = "http://127.0.0.1:9000";
  if (process.env.S3_ENDPOINT !== endpoint)
    throw new Error("test:s3 требует локальный SeaweedFS на 127.0.0.1:9000");
  const client = createS3();
  const Bucket = "membox-test-" + randomUUID();
  const storage = mediaStorage(client, Bucket);
  const input = await sharp({
    create: { width: 3, height: 2, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();
  const image = await prepareImage(input, "image/png");
  await client.createBucket({ Bucket });
  t.after(async () => {
    try {
      await client.deleteBucket({ Bucket });
    } finally {
      client.destroy();
    }
  });
  const key = await storage.write(image);
  try {
    assert.match(key, /^[0-9a-f-]{36}$/);
    const meta = await client.headObject({ Bucket, Key: key });
    assert.equal(meta.ContentType, image.mime);
    assert.equal(meta.ContentLength, image.byteSize);
    for (const method of ["GET", "PUT", "DELETE"]) {
      const response = await fetch(endpoint + "/" + Bucket + "/" + key, {
        method,
        body: method === "PUT" ? "anonymous" : undefined,
        redirect: "error",
      });
      await response.body?.cancel();
      assert.equal(response.status, 403, method);
    }
    assert.deepEqual(await storage.read(key), image.data);
  } finally {
    await storage.remove(key);
  }
  await assert.rejects(storage.read(key), { name: "NoSuchKey" });
});
