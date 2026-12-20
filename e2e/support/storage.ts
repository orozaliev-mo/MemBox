import { readFileSync } from "node:fs";
import { createS3 } from "../../apps/api/src/modules/media/storage.ts";
import { seedImages } from "../../apps/api/test/db/seed.ts";

export default async function prepareStorage() {
  if (process.env.S3_ENDPOINT !== "http://127.0.0.1:9000")
    throw Error("Нужен локальный SeaweedFS");
  const Bucket = process.env.S3_BUCKET;
  if (!Bucket || !/^membox-test-[0-9a-f-]{36}$/.test(Bucket))
    throw Error("Нужен временный бакет");
  const s3 = createS3();
  if ((await s3.listBuckets()).Buckets?.some((b) => b.Name === Bucket))
    throw Error("Бакет уже существует");
  await s3.createBucket({ Bucket });
  console.log("Временный бакет Playwright", Bucket);
  const cleanup = async () => {
    try {
      const { Contents = [] } = await s3.listObjectsV2({ Bucket });
      for (const { Key } of Contents) await s3.deleteObject({ Bucket, Key });
      await s3.deleteBucket({ Bucket });
    } finally {
      s3.destroy();
    }
  };
  try {
    for (const { objectKey, file, metadata } of seedImages) {
      await s3.putObject({
        Bucket,
        Key: objectKey,
        ContentType: metadata.mime,
        Body: readFileSync(file),
      });
    }
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
