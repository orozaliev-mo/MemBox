import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import type { PrismaClient } from "../../src/db/client.ts";
import { csrfToken, issueSession } from "../../src/modules/accounts/session.ts";
import { createMigratedDatabase } from "../db/migrated-database.ts";

const database = createMigratedDatabase("profiles");
let db: PrismaClient;
let server: Server;
let base: string;
const cat = "aaaaaaaa-0000-4000-8000-000000000001";
let author: { id: string; headers: Record<string, string> };
let empty: string;
const posts: string[] = [];

async function account(nickname: string) {
  const { id } = await db.account.create({
    data: {
      email: nickname + "@example.invalid",
      nickname,
      passwordHash: "unused",
      role: "moderator",
    },
  });
  const { token, row } = await issueSession(db, id);
  return {
    id,
    headers: { cookie: "mb_session=" + token, "X-CSRF-Token": csrfToken(row) },
  };
}

beforeAll(async () => {
  db = await database.client();
  await db.category.create({ data: { id: cat, name: "Работа" } });
  author = await account("Автор");
  empty = (await account("Пустой")).id;
  for (const [i, state] of (
    ["visible", "hidden", "visible", "deleted"] as const
  ).entries()) {
    const time = new Date(Date.UTC(2026, 11, 10 + i));
    const { id } = await db.post.create({
      data: {
        authorId: author.id,
        publishedAt: time,
        stateChangedAt: time,
        state,
        ownWork: true,
        objectKey: randomUUID(),
        mime: "image/png",
        byteSize: 1,
        width: 1,
        height: 1,
        categories: { create: { categoryId: cat } },
      },
    });
    posts.push(id);
  }
  server = createApp([], () => db).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Нет порта");
  base = "http://127.0.0.1:" + address.port + "/api";
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.drop();
});

const get = async (path: string, headers = {}) => {
  const response = await fetch(base + path, { headers });
  return { status: response.status, body: await response.json() };
};

it("shows only the public nickname of a profile", async () => {
  expect(await get("/profiles/" + author.id)).toEqual({
    status: 200,
    body: { id: author.id, nickname: "Автор" },
  });
  expect((await get("/profiles/" + randomUUID())).status).toBe(404);
  expect((await get("/profiles/nope")).status).toBe(400);
});

it("lists only visible posts of the author, newest first, with cursor paging", async () => {
  const first = await get(`/profiles/${author.id}/posts?limit=1`);
  expect(first.status).toBe(200);
  expect(first.body.items.map((p: { id: string }) => p.id)).toEqual([posts[2]]);
  expect(first.body.items[0].owner).toBeUndefined();
  const next = await get(
    `/profiles/${author.id}/posts?limit=1&cursor=${first.body.nextCursor}`,
  );
  expect(next.body.items.map((p: { id: string }) => p.id)).toEqual([posts[0]]);
  const own = await get(`/profiles/${author.id}/posts`, author.headers);
  expect(own.body.items.map((p: { id: string }) => p.id)).toEqual([
    posts[2],
    posts[0],
  ]);
  expect(own.body.items[0].owner).toMatchObject({ revision: 1, likeCount: 0 });
  expect(own.body.nextCursor).toBeNull();
});

it("returns an empty list for a profile without posts and 404 for an unknown one", async () => {
  expect(await get(`/profiles/${empty}/posts`)).toEqual({
    status: 200,
    body: { items: [], nextCursor: null },
  });
  expect((await get(`/profiles/${randomUUID()}/posts`)).status).toBe(404);
  const first = await get(`/profiles/${author.id}/posts?limit=1`);
  expect(
    (await get(`/profiles/${empty}/posts?cursor=${first.body.nextCursor}`))
      .status,
  ).toBe(400);
});
