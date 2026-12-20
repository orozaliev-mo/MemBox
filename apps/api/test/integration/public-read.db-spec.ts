import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import type { PrismaClient } from "../../src/db/client.ts";
import { csrfToken, issueSession } from "../../src/modules/accounts/session.ts";
import { createS3, mediaStorage } from "../../src/modules/media/storage.ts";
import { createMigratedDatabase } from "../db/migrated-database.ts";

// MB-306: как снятие тега, скрытие и удаление отражаются на всех публичных
// путях и файле. Только настоящие маршруты, PostgreSQL и временная корзина
// SeaweedFS. Шаги выполняются по порядку и делят состояние.
if (process.env.S3_ENDPOINT !== "http://127.0.0.1:9000")
  throw new Error("public-read требует локальный SeaweedFS на 127.0.0.1:9000");
const s3 = createS3();
const database = createMigratedDatabase("public_read");
const Bucket = "membox-test-" + randomUUID();
let db: PrismaClient;
let server: Server;
let base: string;
const category = "aaaaaaaa-0000-4000-8000-000000000306";
type Actor = { id: string; headers: Record<string, string> };
let author: Actor, reader: Actor, moderator: Actor;
/** Мемы сценария: tagged — снятие тега, hidden — скрытие, deleted — удаление. */
const posts: Record<"tagged" | "hidden" | "deleted", string> = {
  tagged: "",
  hidden: "",
  deleted: "",
};

async function actor(nickname: string, role: "member" | "moderator") {
  const { id } = await db.account.create({
    data: {
      email: nickname + "@example.invalid",
      nickname,
      passwordHash: "unused",
      role,
    },
  });
  const { token, row } = await issueSession(db, id);
  return {
    id,
    headers: { cookie: "mb_session=" + token, "X-CSRF-Token": csrfToken(row) },
  };
}
const request = (path: string, init: RequestInit = {}) =>
  fetch(base + path, init);
const json = (method: string, who: Actor, body: unknown): RequestInit => ({
  method,
  headers: { ...who.headers, "content-type": "application/json" },
  body: JSON.stringify(body),
});
async function publish(caption: string, tags: string[]) {
  const image = await sharp({
    create: { width: 4, height: 3, channels: 3, background: "green" },
  })
    .png()
    .toBuffer();
  const form = new FormData();
  const metadata = { categoryIds: [category], caption, tags, ownWork: true };
  form.set(
    "metadata",
    new Blob([JSON.stringify(metadata)], { type: "application/json" }),
  );
  form.set("image", new Blob([new Uint8Array(image)], { type: "image/png" }));
  const response = await request("/posts", {
    method: "POST",
    headers: author.headers,
    body: form,
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}
async function report(postId: string) {
  const response = await request(
    `/posts/${postId}/reports`,
    json("POST", reader, { requestKey: randomUUID(), reason: "other" }),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}
async function decide(reportId: string, decision: unknown) {
  const response = await request(
    `/moderation/reports/${reportId}/decision`,
    json("PUT", moderator, decision),
  );
  expect(response.status).toBe(204);
}
async function ids(path: string, who?: Actor) {
  const response = await request(path, { headers: who?.headers ?? {} });
  expect(response.status).toBe(200);
  const { items } = (await response.json()) as { items: { id: string }[] };
  return items.map((item) => item.id);
}
/** Что видят гость и участник на каждом публичном пути. */
async function publicView(id: string) {
  const view = async (who?: Actor) => ({
    card: (await request(`/posts/${id}`, { headers: who?.headers ?? {} }))
      .status,
    image: (
      await request(`/posts/${id}/image`, { headers: who?.headers ?? {} })
    ).status,
    text: (
      await ids("/search?q=" + encodeURIComponent("созвон"), who)
    ).includes(id),
    tag: (
      await ids("/search?q=" + encodeURIComponent("#Котики"), who)
    ).includes(id),
    // Текстовый поиск без # тоже просматривает действующие теги.
    tagWord: (
      await ids("/search?q=" + encodeURIComponent("котики"), who)
    ).includes(id),
    category: (await ids("/search?categoryId=" + category, who)).includes(id),
    profile: (await ids(`/profiles/${author.id}/posts`, who)).includes(id),
  });
  const guest = await view();
  expect(await view(reader)).toEqual(guest);
  return guest;
}
const visible = {
  card: 200,
  image: 200,
  text: true,
  tag: true,
  tagWord: true,
  category: true,
  profile: true,
};
const gone = {
  card: 404,
  image: 404,
  text: false,
  tag: false,
  tagWord: false,
  category: false,
  profile: false,
};

beforeAll(async () => {
  await s3.createBucket({ Bucket });
  db = await database.client();
  await db.category.create({ data: { id: category, name: "Работа" } });
  author = await actor("author", "member");
  reader = await actor("reader", "member");
  moderator = await actor("moderator", "moderator");
  server = createApp(
    [],
    () => db,
    () => mediaStorage(s3, Bucket),
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Нет порта");
  base = "http://127.0.0.1:" + address.port + "/api";
});
// Сбой S3 при подготовке или очистке не оставляет временную БД.
afterAll(async () => {
  try {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const { Contents = [] } = await s3.listObjectsV2({ Bucket });
    for (const { Key } of Contents) await s3.deleteObject({ Bucket, Key });
    await s3.deleteBucket({ Bucket });
  } finally {
    s3.destroy();
    await database.drop();
  }
});

describe("публичное чтение после модерации и удаления", () => {
  it("три новых мема видны на всех публичных путях", async () => {
    posts.tagged = await publish("Кот на созвоне", ["#Котики", "работа"]);
    posts.hidden = await publish("Ещё один созвон", ["Котики"]);
    posts.deleted = await publish("Последний созвон", ["котики"]);
    for (const id of Object.values(posts))
      expect(await publicView(id)).toEqual(visible);
  });

  it("после снятия тега мем доступен по ссылке, но не по этому тегу", async () => {
    await decide(await report(posts.tagged), {
      action: "remove_tag",
      tag: "котики",
    });
    expect(await publicView(posts.tagged)).toEqual({
      ...visible,
      tag: false,
      tagWord: false,
    });
    const card = await (await request(`/posts/${posts.tagged}`)).json();
    expect(card.tags).toEqual(["работа"]);
    // Другие мемы с тем же тегом подборку не теряют.
    expect(await publicView(posts.hidden)).toEqual(visible);
  });

  it("скрытый мем исчезает из поиска и профиля, файл недоступен", async () => {
    const open = await report(posts.hidden);
    await decide(await report(posts.hidden), { action: "hide" });
    expect(await publicView(posts.hidden)).toEqual(gone);
    // Автор видит то же, что и все: скрытие не публичное состояние.
    expect(
      (
        await request(`/posts/${posts.hidden}/image`, {
          headers: author.headers,
        })
      ).status,
    ).toBe(404);
    // Открытая жалоба по-прежнему даёт модератору файл для разбора (MB-305).
    const review = `/moderation/reports/${open}/image`;
    expect((await request(review, { headers: moderator.headers })).status).toBe(
      200,
    );
    expect((await request(review, { headers: reader.headers })).status).toBe(
      403,
    );
  });

  it("удалённый мем исчезает отовсюду, включая файл для разбора", async () => {
    const open = await report(posts.deleted);
    const response = await request(`/posts/${posts.deleted}`, {
      method: "DELETE",
      headers: author.headers,
    });
    expect(response.status).toBe(204);
    expect(await publicView(posts.deleted)).toEqual(gone);
    const review = `/moderation/reports/${open}/image`;
    expect((await request(review, { headers: moderator.headers })).status).toBe(
      404,
    );
    // Мем со снятым тегом при этом остаётся доступен.
    expect(await publicView(posts.tagged)).toEqual({
      ...visible,
      tag: false,
      tagWord: false,
    });
  });
});
