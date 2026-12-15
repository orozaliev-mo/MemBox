import { randomUUID } from "node:crypto";
import { S3 } from "@aws-sdk/client-s3";
import type { prepareImage } from "./image.ts";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Не задана переменная " + name);
  return value;
}

export function createS3() {
  return new S3({
    endpoint: required("S3_ENDPOINT"),
    region: required("S3_REGION"),
    forcePathStyle: true,
    credentials: {
      accessKeyId: required("S3_ACCESS_KEY"),
      secretAccessKey: required("S3_SECRET_KEY"),
    },
  });
}

export function mediaStorage(
  client = createS3(),
  Bucket = required("S3_BUCKET"),
) {
  return {
    async write(image: Awaited<ReturnType<typeof prepareImage>>) {
      const Key = randomUUID();
      await client.putObject({
        Bucket,
        Key,
        Body: image.data,
        ContentType: image.mime,
      });
      return Key;
    },
    async read(Key: string) {
      const { Body } = await client.getObject({ Bucket, Key });
      if (!Body) throw new Error("S3 не вернул содержимое объекта");
      return Buffer.from(await Body.transformToByteArray());
    },
    async remove(Key: string) {
      await client.deleteObject({ Bucket, Key });
    },
  };
}
