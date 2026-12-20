import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import type { PrismaClient } from "../../src/db/client.ts";
import { issueSession } from "../../src/modules/accounts/session.ts";
import { prepareImage } from "../../src/modules/media/image.ts";
import { createS3, mediaStorage } from "../../src/modules/media/storage.ts";
import { createMigratedDatabase } from "../db/migrated-database.ts";

// HTTP, PostgreSQL и временная корзина SeaweedFS. Только локальный S3,
// проверка до создания ресурсов (как в storage.integration.ts).
if (process.env.S3_ENDPOINT !== "http://127.0.0.1:9000")
  throw new Error("review-image требует локальный SeaweedFS на 127.0.0.1:9000");
const s3 = createS3();
const database = createMigratedDatabase("review_image");
const Bucket = "membox-test-" + randomUUID();
const storage = mediaStorage(s3, Bucket);
const servers: Server[] = [];
let db: PrismaClient;
let base: string;
let bytes: Buffer;
let author: string;
let moderator: string;
const cookies: Record<string, Record<string, string>> = {};

async function serve(store: typeof storage) {
  const server = createApp(
    [],
    () => db,
    () => store,
  ).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Нет порта");
  return "http://127.0.0.1:" + address.port + "/api";
}
async function account(nickname: string, role: "member" | "moderator") {
  const { id } = await db.account.create({
    data: {
      email: nickname + "@example.invalid",
      nickname,
      passwordHash: "unused",
      role,
    },
  });
  const { token } = await issueSession(db, id);
  cookies[nickname] = { cookie: "mb_session=" + token };
  return id;
}
/** Публикация с объектом в S3 и жалоба на неё. */
async function report(
  state: "visible" | "hidden" | "deleted" = "visible",
  objectKey?: string,
) {
  const image = await prepareImage(bytes, "image/png");
  const key = objectKey ?? (await storage.write(image));
  const post = await db.post.create({
    data: {
      authorId: author,
      ownWork: true,
      objectKey: key,
      mime: image.mime,
      byteSize: image.byteSize,
      width: image.width,
      height: image.height,
      state,
    },
  });
  const { id } = await db.report.create({
    data: {
      reporterId: author,
      postId: post.id,
      requestKey: randomUUID(),
      reason: "other",
    },
  });
  return { id, url: `/moderation/reports/${id}/image`, key };
}
const get = (path: string, headers: Record<string, string> = {}, url = base) =>
  fetch(url + path, { headers });

beforeAll(async () => {
  await s3.createBucket({ Bucket });
  db = await database.client();
  bytes = await sharp({
    create: { width: 3, height: 2, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  author = await account("author", "member");
  moderator = await account("moderator", "moderator");
  base = await serve(storage);
});
// Сбой S3 при подготовке или очистке не оставляет временную БД.
afterAll(async () => {
  try {
    for (const server of servers)
      await new Promise<void>((resolve) => server.close(() => resolve()));
    const { Contents = [] } = await s3.listObjectsV2({ Bucket });
    for (const { Key } of Contents) await s3.deleteObject({ Bucket, Key });
    await s3.deleteBucket({ Bucket });
  } finally {
    s3.destroy();
    await database.drop();
  }
});

it("serves the private image of an open report only to a moderator", async () => {
  const { url, key } = await report();
  const { token } = await issueSession(db, null);
  expect((await get(url)).status).toBe(401);
  expect((await get(url, { cookie: "mb_session=" + token })).status).toBe(401);
  expect((await get(url, cookies.author)).status).toBe(403);

  const response = await get(url, cookies.moderator);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(
    await storage.read(key),
  );
});

it("shows a hidden post but not a deleted post or a closed report", async () => {
  const hidden = await report("hidden");
  expect((await get(hidden.url, cookies.moderator)).status).toBe(200);

  const deleted = await report("deleted");
  expect((await get(deleted.url, cookies.moderator)).status).toBe(404);

  const closed = await report();
  await db.report.update({
    where: { id: closed.id },
    data: { decision: "keep", decidedAt: new Date(), reviewerId: moderator },
  });
  expect((await get(closed.url, cookies.moderator)).status).toBe(404);

  const unknown = `/moderation/reports/${randomUUID()}/image`;
  expect((await get(unknown, cookies.moderator)).status).toBe(404);
  expect(
    (await get("/moderation/reports/nope/image", cookies.moderator)).status,
  ).toBe(400);
});

it("rechecks access after reading S3 and withholds bytes when the report closes", async () => {
  const { id, url } = await report();
  // Решение принимается, пока файл читается из хранилища.
  const racing = {
    ...storage,
    read: async (key: string) => {
      const data = await storage.read(key);
      await db.report.update({
        where: { id },
        data: {
          decision: "keep",
          decidedAt: new Date(),
          reviewerId: moderator,
        },
      });
      return data;
    },
  };
  const response = await get(url, cookies.moderator, await serve(racing));
  expect(response.status).toBe(404);
  expect(response.headers.get("content-type")).not.toBe("image/png");
});

it("answers 404 when the object is missing from storage", async () => {
  const { url } = await report("visible", "missing-" + randomUUID());
  const response = await get(url, cookies.moderator);
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
});

it("keeps other storage failures as 500, not as a missing file", async () => {
  const { url } = await report();
  const broken = {
    ...storage,
    read: () => Promise.reject(new Error("S3 недоступен")),
  };
  const response = await get(url, cookies.moderator, await serve(broken));
  expect(response.status).toBe(500);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

it("withholds bytes when the post is deleted during the read", async () => {
  const { id, url } = await report();
  const { postId } = await db.report.findUniqueOrThrow({ where: { id } });
  const racing = {
    ...storage,
    read: async (key: string) => {
      const data = await storage.read(key);
      await db.post.update({
        where: { id: postId },
        data: { state: "deleted" },
      });
      return data;
    },
  };
  const response = await get(url, cookies.moderator, await serve(racing));
  expect(response.status).toBe(404);
  expect(response.headers.get("content-type")).not.toBe("image/png");
});
