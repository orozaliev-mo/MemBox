import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import type { PrismaClient } from "../../src/db/client.ts";
import { csrfToken, issueSession } from "../../src/modules/accounts/session.ts";
import { createMigratedDatabase } from "../db/migrated-database.ts";
import { waitForLockWait } from "../db/race.ts";

// Четыре маршрута MB-406 через HTTP и PostgreSQL. У клиента временной базы
// одно соединение, поэтому для гонок поднят второй сервер со своим клиентом.
const database = createMigratedDatabase("reactions");
const servers: Server[] = [];
let db: PrismaClient;
let holder: PrismaClient;
let base: string;
let base2: string;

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
  holder = await database.client();
  base = await serve(await database.client());
  base2 = await serve(await database.client());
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
type Kind = "like" | "saved";
const kinds: Kind[] = ["like", "saved"];

async function session(userId: string | null): Promise<Headers> {
  const { token, row } = await issueSession(db, userId);
  return { cookie: "mb_session=" + token, "X-CSRF-Token": csrfToken(row) };
}
async function member() {
  const nickname = "u" + randomUUID().slice(0, 12);
  const { id } = await db.account.create({
    data: { email: nickname + "@example.invalid", nickname, passwordHash: "x" },
  });
  return { id, headers: await session(id) };
}
async function scene() {
  const author = await member();
  const { id: postId } = await db.post.create({
    data: {
      authorId: author.id,
      ownWork: true,
      objectKey: randomUUID(),
      mime: "image/png",
      byteSize: 1,
      width: 1,
      height: 1,
    },
  });
  return { author, viewer: await member(), postId };
}
/** Две коллекции владельца с этим мемом; мем уже сохранён. */
async function collect(ownerId: string, postId: string) {
  for (const name of ["Первая", "Вторая"])
    await db.collection.create({
      data: { ownerId, name, items: { create: { postId } } },
    });
}

const send = (
  method: "PUT" | "DELETE",
  kind: Kind,
  postId: string,
  headers: Headers = {},
  url = base,
) => fetch(`${url}/me/${kind}/${postId}`, { method, headers });

async function ok(...args: Parameters<typeof send>) {
  const response = await send(...args);
  expect(response.status).toBe(204);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe("");
}
const card = async (postId: string, headers: Headers = {}) =>
  (await fetch(`${base}/posts/${postId}`, { headers })).json();

const marks = (kind: Kind, postId: string) => {
  const query = {
    where: { postId },
    select: { userId: true, createdAt: true },
  };
  return kind === "like"
    ? db.postLike.findMany(query)
    : db.savedPost.findMany(query);
};
const items = (ownerId: string) =>
  db.collectionItem.count({ where: { ownerId } });

describe.each(kinds)("%s", (kind) => {
  it("повторный PUT сохраняет дату, двойной DELETE отвечает 204, новая отметка получает новую дату", async () => {
    const { viewer, postId } = await scene();
    await ok("PUT", kind, postId, viewer.headers);
    const first = new Date("2026-01-02T03:04:05.678Z");
    const mark = { where: { postId }, data: { createdAt: first } };
    await (kind === "like"
      ? db.postLike.updateMany(mark)
      : db.savedPost.updateMany(mark));

    await ok("PUT", kind, postId.toUpperCase(), viewer.headers);
    expect(await marks(kind, postId)).toEqual([
      { userId: viewer.id, createdAt: first },
    ]);

    await ok("DELETE", kind, postId, viewer.headers);
    await ok("DELETE", kind, postId, viewer.headers);
    expect(await marks(kind, postId)).toEqual([]);

    await ok("PUT", kind, postId, viewer.headers);
    const [again] = await marks(kind, postId);
    expect(again!.createdAt.getTime()).toBeGreaterThan(first.getTime());
  });

  it("одновременные запросы двух сессий участника дают 204 и не больше одной отметки", async () => {
    const { viewer, postId } = await scene();
    const other = await session(viewer.id);
    // Строка мема удерживается, пока оба запроса не дойдут до её блокировки.
    const together = async (a: "PUT" | "DELETE", b: "PUT" | "DELETE") => {
      const pair = await holder.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM post WHERE id = ${postId}::uuid FOR UPDATE`;
          const requests = Promise.all([
            send(a, kind, postId, viewer.headers),
            send(b, kind, postId, other, base2),
          ]);
          await waitForLockWait(db, 2);
          return { requests };
        },
        { timeout: 30_000 },
      );
      expect((await pair.requests).map((r) => r.status)).toEqual([204, 204]);
      return (await marks(kind, postId)).length;
    };
    expect(await together("PUT", "PUT")).toBe(1);
    expect(await together("DELETE", "DELETE")).toBe(0);
    expect(await together("PUT", "DELETE")).toBeLessThanOrEqual(1);
  });

  it("скрытие мема во время PUT даёт 404 без отметки", async () => {
    const { viewer, postId } = await scene();
    const { request } = await holder.$transaction(
      async (tx) => {
        await tx.$executeRaw`UPDATE post SET state = 'hidden' WHERE id = ${postId}::uuid`;
        const request = send("PUT", kind, postId, viewer.headers);
        await waitForLockWait(db);
        return { request };
      },
      { timeout: 30_000 },
    );
    expect((await request).status).toBe(404);
    expect(await marks(kind, postId)).toEqual([]);
  });

  it("скрытый, удалённый и неизвестный мем — одинаковый 404 без изменений, неверный ID — 400", async () => {
    const { author, viewer, postId } = await scene();
    await ok("PUT", kind, postId, viewer.headers);
    const before = await marks(kind, postId);
    const bodies = new Set<string>();
    const expect404 = async (id: string, headers: Headers) => {
      for (const method of ["PUT", "DELETE"] as const) {
        const response = await send(method, kind, id, headers);
        expect(response.status).toBe(404);
        bodies.add(await response.text());
      }
    };
    for (const state of ["hidden", "deleted"] as const) {
      await db.post.update({ where: { id: postId }, data: { state } });
      await expect404(postId, viewer.headers);
      await expect404(postId, author.headers);
    }
    await expect404(randomUUID(), viewer.headers);
    expect(bodies.size).toBe(1);
    expect(await marks(kind, postId)).toEqual(before);
    for (const method of ["PUT", "DELETE"] as const)
      expect(
        (await send(method, kind, "not-a-uuid", viewer.headers)).status,
      ).toBe(400);
  });

  it("без входа — 401, с чужим или пропущенным CSRF — 403, отметки не меняются", async () => {
    const { author, viewer, postId } = await scene();
    await ok("PUT", kind, postId, viewer.headers);
    const before = await marks(kind, postId);
    const guest = await session(null);
    for (const { cookie } of [author.headers, viewer.headers])
      for (const method of ["PUT", "DELETE"] as const) {
        expect((await send(method, kind, postId)).status).toBe(401);
        expect((await send(method, kind, postId, guest)).status).toBe(401);
        const headers = { cookie: cookie! };
        expect((await send(method, kind, postId, headers)).status).toBe(403);
        const foreign = {
          ...headers,
          "X-CSRF-Token": guest["X-CSRF-Token"]!,
        };
        expect((await send(method, kind, postId, foreign)).status).toBe(403);
      }
    expect(await marks(kind, postId)).toEqual(before);
  });

  it("владелец берётся только из сессии", async () => {
    const { author, viewer, postId } = await scene();
    const response = await fetch(
      `${base}/me/${kind}/${postId}?userId=${author.id}`,
      {
        method: "PUT",
        headers: { ...viewer.headers, "content-type": "application/json" },
        body: JSON.stringify({ userId: author.id, ownerId: author.id }),
      },
    );
    expect(response.status).toBe(204);
    expect((await marks(kind, postId)).map((mark) => mark.userId)).toEqual([
      viewer.id,
    ]);
  });
});

it("лайк и сохранение независимы; снятие сохранения очищает только коллекции владельца", async () => {
  const { viewer, postId } = await scene();
  const other = await member();
  for (const { id, headers } of [viewer, other]) {
    await ok("PUT", "like", postId, headers);
    await ok("PUT", "saved", postId, headers);
    await collect(id, postId);
  }

  await ok("DELETE", "like", postId, viewer.headers);
  expect(await card(postId, viewer.headers)).toMatchObject({
    liked: false,
    saved: true,
  });
  expect(await items(viewer.id)).toBe(2);

  await ok("PUT", "like", postId, viewer.headers);
  await ok("DELETE", "saved", postId, viewer.headers);
  expect(await card(postId, viewer.headers)).toMatchObject({
    liked: true,
    saved: false,
  });
  expect(await items(viewer.id)).toBe(0);
  expect(await db.collection.count({ where: { ownerId: viewer.id } })).toBe(2);

  expect(await card(postId, other.headers)).toMatchObject({
    liked: true,
    saved: true,
  });
  expect(await items(other.id)).toBe(2);
});

it("каждый видит только свои отметки, число лайков — только автор", async () => {
  const { author, viewer, postId } = await scene();
  const other = await member();
  const likeCount = async () =>
    (await card(postId, author.headers)).owner.likeCount;

  await ok("PUT", "like", postId, viewer.headers);
  await ok("PUT", "like", postId, viewer.headers);
  await ok("PUT", "saved", postId, viewer.headers);
  expect(await likeCount()).toBe(1);

  const own = await card(postId, viewer.headers);
  expect(own).toMatchObject({ liked: true, saved: true });
  const rest = [
    await card(postId, other.headers),
    await card(postId),
    await card(postId, author.headers),
  ];
  for (const seen of rest)
    expect(seen).toMatchObject({ liked: false, saved: false });
  for (const seen of [own, rest[0], rest[1]]) {
    expect(seen).not.toHaveProperty("owner");
    expect(JSON.stringify(seen)).not.toContain("likeCount");
  }
  // Сохранения не раскрываются и автору: в карточке нет ни числа, ни ID зрителя.
  expect(Object.keys(rest[2].owner).sort()).toEqual([
    "likeCount",
    "metadata",
    "revision",
  ]);
  expect(JSON.stringify(rest)).not.toContain(viewer.id);

  await ok("DELETE", "like", postId, other.headers);
  expect(await likeCount()).toBe(1);
  await ok("DELETE", "like", postId, viewer.headers);
  expect(await likeCount()).toBe(0);
});
