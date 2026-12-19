import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import type { PrismaClient } from "../../src/db/client.ts";
import { csrfToken, issueSession } from "../../src/modules/accounts/session.ts";
import { createS3, mediaStorage } from "../../src/modules/media/storage.ts";
import { createMigratedDatabase } from "../db/migrated-database.ts";

// HTTP, PostgreSQL и временная корзина SeaweedFS (локальный Compose или CI).
// Как в storage.integration.ts: только локальный S3, проверка до создания ресурсов.
if (process.env.S3_ENDPOINT !== "http://127.0.0.1:9000")
  throw new Error(
    "posts.db-spec требует локальный SeaweedFS на 127.0.0.1:9000",
  );
const s3 = createS3();
const database = createMigratedDatabase("posts");
const Bucket = "membox-test-" + randomUUID();
const storage = mediaStorage(s3, Bucket);
const servers: Server[] = [];
let db: PrismaClient;
let base: string;
const cat = "aaaaaaaa-0000-4000-8000-000000000001";
const cat2 = "bbbbbbbb-0000-4000-8000-000000000002";

async function serve(client: PrismaClient, store = storage) {
  const server = createApp(
    [],
    () => client,
    () => store,
  ).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Нет порта");
  return "http://127.0.0.1:" + address.port + "/api";
}

async function objects() {
  return (await s3.listObjectsV2({ Bucket })).Contents ?? [];
}

beforeAll(async () => {
  await s3.createBucket({ Bucket });
  db = await database.client();
  await db.category.createMany({
    data: [
      { id: cat, name: "Работа" },
      { id: cat2, name: "Учёба" },
    ],
  });
  base = await serve(db);
});
// Сбой S3 при подготовке или очистке не оставляет временную БД.
afterAll(async () => {
  try {
    for (const server of servers)
      await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const { Key } of await objects())
      await s3.deleteObject({ Bucket, Key });
    await s3.deleteBucket({ Bucket });
  } finally {
    s3.destroy();
    await database.drop();
  }
});
beforeEach(async () => {
  await db.$executeRaw`TRUNCATE post_like, saved_post, post_tag, post_category, post CASCADE`;
  for (const { Key } of await objects()) await s3.deleteObject({ Bucket, Key });
});

let seq = 0;
async function member() {
  const nickname = "user" + ++seq;
  const { id } = await db.account.create({
    data: {
      email: nickname + "@example.invalid",
      nickname,
      passwordHash: "unused",
    },
  });
  const { token, row } = await issueSession(db, id);
  return {
    id,
    nickname,
    headers: { cookie: "mb_session=" + token, "X-CSRF-Token": csrfToken(row) },
  };
}
const png = () =>
  sharp({
    create: { width: 3, height: 2, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();

const meta = {
  categoryIds: [cat],
  caption: "Кот на созвоне",
  tags: ["#Созвон", "созвон", "Кот"],
  ownWork: true,
};
async function upload(
  headers: Record<string, string>,
  metadata: unknown = meta,
  image?: Buffer | null,
  mime = "image/png",
  url = base,
) {
  const form = new FormData();
  form.set(
    "metadata",
    new Blob([JSON.stringify(metadata)], { type: "application/json" }),
  );
  if (image !== null)
    form.set(
      "image",
      new Blob([new Uint8Array(image ?? (await png()))], { type: mime }),
      "meme",
    );
  return fetch(url + "/posts", { method: "POST", headers, body: form });
}
async function created(headers: Record<string, string>) {
  const response = await upload(headers);
  expect(response.status).toBe(201);
  return (await response.json()) as { id: string };
}
const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(base + path, { headers });
const edit = (id: string, headers: Record<string, string>, body: unknown) =>
  fetch(base + "/posts/" + id + "/metadata", {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const remove = (id: string, headers: Record<string, string>) =>
  fetch(base + "/posts/" + id, { method: "DELETE", headers });

it("creates a post, shows it publicly and serves the image without caching", async () => {
  const author = await member();
  const response = await upload(author.headers);
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const post = await response.json();
  expect(post).toEqual({
    id: expect.any(String),
    author: { id: author.id, nickname: author.nickname },
    publishedAt: expect.any(String),
    caption: "Кот на созвоне",
    categories: [{ id: cat, name: "Работа" }],
    tags: ["Кот", "Созвон"],
    image: { url: `/api/posts/${post.id}/image`, width: 3, height: 2 },
    sharePath: "/posts/" + post.id,
    liked: false,
    saved: false,
    owner: {
      revision: 1,
      likeCount: 0,
      metadata: {
        categoryIds: [cat],
        caption: "Кот на созвоне",
        tags: ["Кот", "Созвон"],
        ownWork: true,
        source: null,
        usageBasis: null,
      },
    },
  });

  const guest = await get("/posts/" + post.id);
  expect(guest.status).toBe(200);
  const { owner, ...publicPost } = post;
  expect(owner).toBeDefined();
  expect(await guest.json()).toEqual(publicPost);

  const image = await get(post.image.url.replace("/api", ""));
  expect(image.status).toBe(200);
  expect(image.headers.get("content-type")).toBe("image/png");
  expect(image.headers.get("cache-control")).toBe("no-store");
  const bytes = Buffer.from(await image.arrayBuffer());
  expect(await sharp(bytes).metadata()).toMatchObject({ width: 3, height: 2 });
  expect(await objects()).toHaveLength(1);
});

it("rejects guests, missing CSRF and invalid uploads without leaving data", async () => {
  const author = await member();
  const { token } = await issueSession(db, null);
  const corrupt = (await png()).subarray(0, -4);
  const gif = await sharp({
    create: { width: 1, height: 1, channels: 3, background: "red" },
  })
    .gif()
    .toBuffer();
  const cases: [Promise<Response>, number, string?][] = [
    [upload({ cookie: "mb_session=" + token }), 401],
    [upload({ cookie: author.headers.cookie }), 403],
    [upload(author.headers, meta, gif, "image/gif"), 415],
    [upload(author.headers, meta, await png(), "image/jpeg"), 415],
    [upload(author.headers, meta, corrupt), 422, "image"],
    [upload(author.headers, meta, null), 422, "image"],
    [upload(author.headers, { ...meta, categoryIds: [] }), 422, "categoryIds"],
    [
      upload(author.headers, { ...meta, categoryIds: [randomUUID()] }),
      422,
      "categoryIds",
    ],
    [upload(author.headers, { ...meta, ownWork: false }), 422, "source"],
    [upload(author.headers, { ...meta, extra: 1 }), 422, "metadata"],
    [upload(author.headers, meta, Buffer.alloc(8388609, 1), "image/png"), 413],
    [upload(author.headers, meta, Buffer.alloc(9 * 1024 * 1024, 1)), 413],
  ];
  for (const [request, status, field] of cases) {
    const response = await request;
    expect(response.status).toBe(status);
    if (field) expect((await response.json()).field).toBe(field);
  }
  expect(await db.post.count()).toBe(0);
  expect(await objects()).toHaveLength(0);
});

it("does not publish when storage fails and removes the object when the DB fails", async () => {
  const author = await member();
  const failing = {
    ...storage,
    write: () => Promise.reject(new Error("S3 недоступен")),
  };
  const noStorage = await serve(db, failing);
  const s3Down = await upload(
    author.headers,
    meta,
    undefined,
    undefined,
    noStorage,
  );
  expect(s3Down.status).toBe(500);

  // Транзакция БД падает после записи файла.
  const broken = new Proxy(db, {
    get: (target, key) =>
      key === "$transaction"
        ? () => Promise.reject(new Error("БД недоступна"))
        : Reflect.get(target, key),
  });
  const dbDown = await upload(
    author.headers,
    meta,
    undefined,
    undefined,
    await serve(broken),
  );
  expect(dbDown.status).toBe(500);
  expect(await db.post.count()).toBe(0);
  expect(await objects()).toHaveLength(0);
});

it("edits metadata by revision, only for the author, and keeps blocked tags out", async () => {
  const author = await member();
  const other = await member();
  const { id } = await created(author.headers);
  await db.postTag.update({
    where: { postId_tagKey: { postId: id, tagKey: "кот" } },
    data: { blocked: true },
  });
  const next = {
    categoryIds: [cat2, cat],
    tags: ["Новый"],
    ownWork: false,
    source: "Архив",
    usageBasis: "Разрешение",
  };

  expect(
    (await edit(id, other.headers, { revision: 1, metadata: next })).status,
  ).toBe(403);
  expect((await edit(id, {}, { revision: 1, metadata: next })).status).toBe(
    401,
  );
  expect(
    (
      await edit(id, author.headers, {
        revision: 1,
        metadata: { ...next, tags: ["#кот"] },
      })
    ).status,
  ).toBe(409);

  const response = await edit(id, author.headers, {
    revision: 1,
    metadata: next,
  });
  expect(response.status).toBe(200);
  const post = await response.json();
  expect(post).toMatchObject({
    caption: null,
    categories: [
      { id: cat, name: "Работа" },
      { id: cat2, name: "Учёба" },
    ],
    tags: ["Новый"],
    owner: {
      revision: 2,
      metadata: { ...next, categoryIds: [cat, cat2], caption: null },
    },
  });
  expect(
    await db.postTag.findMany({
      where: { postId: id },
      select: { tagKey: true, blocked: true },
      orderBy: { tagKey: "asc" },
    }),
  ).toEqual([
    { tagKey: "кот", blocked: true },
    { tagKey: "новый", blocked: false },
  ]);

  const fresh = { ...meta, tags: ["Другой"] };
  const stale = await edit(id, author.headers, {
    revision: 1,
    metadata: fresh,
  });
  expect(stale.status).toBe(409);
  expect(
    (await edit(id, author.headers, { revision: 2, metadata: fresh })).status,
  ).toBe(200);
  expect((await edit(id, author.headers, { revision: 2 })).status).toBe(422);
});

it("hides deleted and hidden posts from every public path", async () => {
  const author = await member();
  const other = await member();
  const { id } = await created(author.headers);
  expect((await remove(id, other.headers)).status).toBe(403);
  const before = await db.post.findUniqueOrThrow({ where: { id } });
  expect((await remove(id, author.headers)).status).toBe(204);
  // Смена состояния атомарно увеличивает revision и записывает state_changed_at.
  const after = await db.post.findUniqueOrThrow({ where: { id } });
  expect(after).toMatchObject({ state: "deleted", revision: 2 });
  expect(after.stateChangedAt.getTime()).toBeGreaterThan(
    before.stateChangedAt.getTime(),
  );
  for (const path of ["/posts/" + id, "/posts/" + id + "/image"]) {
    expect((await get(path)).status).toBe(404);
    expect((await get(path, author.headers)).status).toBe(404);
  }
  expect((await remove(id, author.headers)).status).toBe(404);
  expect(
    (await edit(id, author.headers, { revision: 1, metadata: meta })).status,
  ).toBe(404);

  const hidden = (await created(author.headers)).id;
  await db.post.update({ where: { id: hidden }, data: { state: "hidden" } });
  for (const path of ["/posts/" + hidden, "/posts/" + hidden + "/image"])
    expect((await get(path, author.headers)).status).toBe(404);
  expect((await remove(hidden, other.headers)).status).toBe(404);
  expect((await remove(hidden, author.headers)).status).toBe(204);
  expect(
    await db.post.findUnique({
      where: { id: hidden },
      select: { state: true, revision: true },
    }),
  ).toEqual({ state: "deleted", revision: 2 });

  expect((await get("/posts/" + randomUUID())).status).toBe(404);
  expect((await get("/posts/not-a-uuid")).status).toBe(400);
});

it("limits publishing to 10 attempts per account before reading the file", async () => {
  const author = await member();
  const other = await member();
  const url = await serve(db);
  // Отклонённые попытки тоже учитываются.
  for (let i = 0; i < 10; i++)
    expect(
      (await upload(author.headers, { ...meta, ownWork: "?" }, null, "", url))
        .status,
    ).toBe(422);
  const limited = await upload(author.headers, meta, undefined, undefined, url);
  expect(limited.status).toBe(429);
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(890);
  expect((await limited.json()).code).toBe("RATE_LIMITED");
  // Лимит срабатывает до разбора тела: файл больше предела тоже даёт 429.
  const huge = Buffer.alloc(9 * 1024 * 1024, 1);
  expect(
    (await upload(author.headers, meta, huge, undefined, url)).status,
  ).toBe(429);
  expect(
    (await upload(other.headers, meta, undefined, undefined, url)).status,
  ).toBe(201);
  expect(await db.post.count({ where: { authorId: author.id } })).toBe(0);
});

it("shows viewer marks and the like count only to the author", async () => {
  const author = await member();
  const viewer = await member();
  const { id } = await created(author.headers);
  await db.postLike.create({ data: { userId: viewer.id, postId: id } });
  await db.savedPost.create({ data: { userId: viewer.id, postId: id } });

  const seen = await (await get("/posts/" + id, viewer.headers)).json();
  expect(seen).toMatchObject({ liked: true, saved: true });
  expect(seen.owner).toBeUndefined();
  const own = await (await get("/posts/" + id, author.headers)).json();
  expect(own).toMatchObject({
    liked: false,
    saved: false,
    owner: { likeCount: 1 },
  });
  const guest = await (await get("/posts/" + id)).json();
  expect(guest).toMatchObject({ liked: false, saved: false });
});
