import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import type { PrismaClient } from "../../src/db/client.ts";
import { csrfToken, issueSession } from "../../src/modules/accounts/session.ts";
import { createMigratedDatabase } from "../db/migrated-database.ts";

// Создание, удаление и состав коллекций (MB-408) через HTTP и PostgreSQL.
const database = createMigratedDatabase("collections");
const servers: Server[] = [];
let db: PrismaClient;
let base: string;

async function serve(client: PrismaClient) {
  const server = createApp([], () => client).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Нет порта");
  return "http://127.0.0.1:" + address.port + "/api";
}

beforeAll(async () => {
  db = await database.client();
  base = await serve(await database.client());
});
afterAll(async () => {
  try {
    for (const server of servers)
      await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    await database.drop();
  }
});

type Headers = Record<string, string>;
type Member = { id: string; headers: Headers };

async function session(userId: string | null): Promise<Headers> {
  const { token, row } = await issueSession(db, userId);
  return { cookie: "mb_session=" + token, "X-CSRF-Token": csrfToken(row) };
}
async function member(): Promise<Member> {
  const nickname = "u" + randomUUID().slice(0, 12);
  const { id } = await db.account.create({
    data: { email: nickname + "@example.invalid", nickname, passwordHash: "x" },
  });
  return { id, headers: await session(id) };
}
async function post(authorId: string) {
  const { id } = await db.post.create({
    data: {
      authorId,
      ownWork: true,
      objectKey: randomUUID(),
      mime: "image/png",
      byteSize: 1,
      width: 1,
      height: 1,
    },
  });
  return id;
}
const save = (userId: string, postId: string) =>
  db.savedPost.create({ data: { userId, postId } });
/** Коллекция, созданная напрямую; мемы должны быть уже сохранены. */
async function collection(ownerId: string, posts: string[] = []) {
  const { id } = await db.collection.create({
    data: {
      ownerId,
      name: "Своя",
      items: { create: posts.map((postId) => ({ postId })) },
    },
  });
  return id;
}

async function send(
  method: string,
  path: string,
  headers: Headers = {},
  body?: string,
  url = base,
) {
  const response = await fetch(url + path, { method, headers, body });
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, text: await response.text() };
}
const create = (
  who: Headers,
  body: unknown,
  type = "application/json",
  query = "",
) =>
  send(
    "POST",
    "/me/collections" + query,
    { ...who, "content-type": type },
    typeof body === "string" ? body : JSON.stringify(body),
  );
const none = { status: 204, text: "" };

/** Всё, что относится к библиотеке участника. */
async function library(ownerId: string) {
  const [collections, items, saved] = await Promise.all([
    db.collection.findMany({ where: { ownerId }, orderBy: { id: "asc" } }),
    db.collectionItem.findMany({
      where: { ownerId },
      orderBy: [{ collectionId: "asc" }, { postId: "asc" }],
    }),
    db.savedPost.findMany({
      where: { userId: ownerId },
      orderBy: { postId: "asc" },
    }),
  ]);
  return { collections, items, saved };
}

/** Без входа — 401, с чужим или пропущенным CSRF — 403, данные прежние. */
async function expectGuarded(
  owner: Member,
  call: (headers: Headers) => Promise<{ status: number }>,
) {
  const before = await library(owner.id);
  const guest = await session(null);
  const cookie = owner.headers.cookie!;
  expect((await call({})).status).toBe(401);
  expect((await call(guest)).status).toBe(401);
  expect((await call({ cookie })).status).toBe(403);
  const foreign = { cookie, "X-CSRF-Token": guest["X-CSRF-Token"]! };
  expect((await call(foreign)).status).toBe(403);
  expect(await library(owner.id)).toEqual(before);
}

describe("POST /me/collections", () => {
  it("создаёт пустую коллекцию владельца сессии, повтор имени разрешён", async () => {
    const [owner, other] = [await member(), await member()];
    const { status, text } = await create(
      owner.headers,
      { name: "  В чат \u{1F600} " },
      "application/json; charset=utf-8",
      "?ownerId=" + other.id,
    );
    expect(status).toBe(201);
    const created = JSON.parse(text);
    expect(created).toEqual({
      id: expect.any(String),
      name: "В чат \u{1F600}",
      visibleCount: 0,
      covers: [],
    });
    const list = await send("GET", "/me/collections", owner.headers);
    expect(JSON.parse(list.text)).toEqual({
      items: [created],
      nextCursor: null,
    });
    expect((await create(owner.headers, { name: created.name })).status).toBe(
      201,
    );
    expect((await library(owner.id)).collections).toHaveLength(2);
    expect((await library(other.id)).collections).toEqual([]);
  });

  it("неверное имя или лишнее поле — 422, тело не JSON — 400, другой тип — 415", async () => {
    const owner = await member();
    for (const name of [
      undefined,
      null,
      1,
      ["a"],
      "",
      " \n\u00a0",
      "a\0b",
      "\ud800",
    ]) {
      const { status, text } = await create(owner.headers, { name });
      expect(status, String(name)).toBe(422);
      expect(JSON.parse(text)).toMatchObject({
        code: "INVALID_DATA",
        field: "name",
      });
    }
    for (const body of [[], ["name"], "null", { name: "a", ownerId: owner.id }])
      expect((await create(owner.headers, body)).status).toBe(
        body === "null" ? 400 : 422,
      );
    for (const body of ["", "{"])
      expect((await create(owner.headers, body)).status).toBe(400);
    expect(
      (await create(owner.headers, { name: "a" }, "text/plain")).status,
    ).toBe(415);
    expect((await library(owner.id)).collections).toEqual([]);
  });

  it("требует входа и CSRF", async () => {
    await expectGuarded(await member(), (headers) =>
      create(headers, { name: "Чужая" }),
    );
  });
});

describe("DELETE /me/collections/{collectionId}", () => {
  it("удаляет только группировку; сохранения и другие коллекции остаются", async () => {
    const owner = await member();
    const postId = await post(owner.id);
    await save(owner.id, postId);
    const first = await collection(owner.id, [postId]);
    const second = await collection(owner.id, [postId]);
    const before = await library(owner.id);
    const path = "/me/collections/" + first.toUpperCase();
    expect(await send("DELETE", path, owner.headers)).toEqual(none);
    expect(await library(owner.id)).toEqual({
      collections: before.collections.filter((row) => row.id === second),
      items: before.items.filter((row) => row.collectionId === second),
      saved: before.saved,
    });
    expect((await send("DELETE", path, owner.headers)).status).toBe(404);
  });

  it("чужая и неизвестная — одинаковый 404, неверный ID — 400, нужны вход и CSRF", async () => {
    const [owner, other] = [await member(), await member()];
    const id = await collection(owner.id);
    const before = await library(owner.id);
    const foreign = await send(
      "DELETE",
      "/me/collections/" + id,
      other.headers,
    );
    expect(foreign.status).toBe(404);
    expect(
      await send("DELETE", "/me/collections/" + randomUUID(), other.headers),
    ).toEqual(foreign);
    expect(
      (await send("DELETE", "/me/collections/not-a-uuid", owner.headers))
        .status,
    ).toBe(400);
    expect(await library(owner.id)).toEqual(before);
    await expectGuarded(owner, (headers) =>
      send("DELETE", "/me/collections/" + id, headers),
    );
  });
});
