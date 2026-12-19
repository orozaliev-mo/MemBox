import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../../../src/app.ts";
import type { PrismaClient } from "../../../src/db/client.ts";
import {
  csrfToken,
  issueSession,
} from "../../../src/modules/accounts/session.ts";
import { createMigratedDatabase } from "../../db/migrated-database.ts";

import { ACCOUNT, CATEGORY, POST, seedTestData } from "../../db/seed.ts";
import { waitForLockWait } from "../../db/race.ts";

const database = createMigratedDatabase("pages");
let db: PrismaClient,
  server: Server,
  secondServer: Server,
  base: string,
  second: string,
  observer: PrismaClient;

beforeAll(async () => {
  db = await database.client();
  await db.$transaction((tx) => seedTestData(tx, new Date()));
  observer = await database.client();
  const other = await database.client();
  server = createApp([], () => db).listen(0, "127.0.0.1");
  base = await addressOf(server);
  secondServer = createApp([], () => other).listen(0, "127.0.0.1");
  second = await addressOf(secondServer);
});
async function addressOf(server: Server) {
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Нет порта");
  return "http://127.0.0.1:" + address.port + "/api";
}
afterAll(async () => {
  if (server)
    await new Promise<void>((resolve) => server.close(() => resolve()));
  if (secondServer)
    await new Promise<void>((resolve) => secondServer.close(() => resolve()));
  await database.drop();
});
async function session(userId: string | null = null) {
  const { token, row } = await issueSession(db, userId);
  return { cookie: "mb_session=" + token, "X-CSRF-Token": csrfToken(row) };
}
async function put(headers: HeadersInit, path: string, status = 200) {
  const response = await fetch(base + "/feeds/" + path, {
    method: "PUT",
    headers,
  });
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.json();
}
const run = (id: string) => db.feedRun.findUniqueOrThrow({ where: { id } });
it("открывает контекст один раз, ограничивает срок сутками и не раскрывает его другой сессии", async () => {
  const headers = await session(ACCOUNT.reader),
    id = randomUUID();
  const first = await put(headers, id);
  const saved = await run(id);
  expect(first).toEqual({
    runId: id,
    nextPage: 0,
    expiresAt: saved.expiresAt.toISOString(),
  });
  expect(+saved.expiresAt - +saved.lastActiveAt).toBe(86400000);
  expect(await put(headers, id)).toEqual(first);
  await put(await session(ACCOUNT.reader), id, 404);
  const lastActiveAt = new Date(Date.now() - 90000000);
  await db.feedRun.update({
    where: { id },
    data: { lastActiveAt, expiresAt: new Date(+lastActiveAt + 86400000) },
  });
  await put(headers, id, 410);
  await put(await session(), id, 404);
});

it("проверяет сессию, CSRF и UUID до записи и ограничивает гостевой контекст сроком сессии", async () => {
  const id = randomUUID();
  const { token, row } = await issueSession(db, null);
  const cookie = "mb_session=" + token;
  await put({}, id, 401);
  await put({ cookie }, id, 403);
  const headers = { cookie, "X-CSRF-Token": csrfToken(row) };
  await put(headers, "bad-id", 400);
  expect(await db.feedRun.count({ where: { id } })).toBe(0);
  const expiresAt = new Date(Date.now() + 3600000);
  await db.session.update({
    where: { tokenHash: Uint8Array.from(row.tokenHash) },
    data: { expiresAt },
  });
  expect(await put(headers, id)).toMatchObject({
    expiresAt: expiresAt.toISOString(),
  });
});
async function open(headers: HeadersInit) {
  const id = randomUUID();
  await put(headers, id);
  return id;
}
const ids = (page: { items: { id: string }[] }) => page.items.map((p) => p.id);

it("отклоняет пропуск, чужую сессию, просрочку и неверный номер без продвижения", async () => {
  const headers = await session(),
    id = await open(headers);
  const before = await run(id);
  await put(headers, id + "/pages/1", 409);
  await put(headers, id + "/pages/-1", 400);
  await put(headers, id + "/pages/0.1", 400);
  await put(headers, "bad/pages/0", 400);
  await put(headers, randomUUID() + "/pages/0", 404);
  await put(await session(), id + "/pages/0", 404);
  await put({}, id + "/pages/0", 401);
  await put({ cookie: headers.cookie }, id + "/pages/0", 403);
  expect(await run(id)).toEqual(before);
  await db.feedRun.update({
    where: { id },
    data: {
      lastActiveAt: new Date(Date.now() - 7200000),
      expiresAt: new Date(Date.now() - 3600000),
    },
  });
  await put(headers, id + "/pages/0", 410);
});

it("загружает сигналы MB-405 в 4+1, исключает историю, скрытые и удалённые, не выдаёт приватные поля", async () => {
  const headers = await session(ACCOUNT.reader),
    id = await open(headers);
  const page = await put(headers, id + "/pages/0");
  expect(ids(page)).toEqual([
    POST.work1,
    POST.study1,
    POST.work2,
    POST.work3,
    POST.popular,
    POST.work4,
    POST.study2,
    POST.game,
    POST.rival,
  ]);
  expect(page.tail).toBe("check_new");
  expect(JSON.stringify(page)).not.toMatch(
    /owner|objectKey|email|sessionHash|continuation/,
  );
  expect((await run(id)).continuation).toMatchObject({
    mode: "personal",
    position: 4,
  });
});

it("после пустой порции продолжает незавершённый блок с пятого места", async () => {
  const headers = await session(ACCOUNT.reader),
    id = await open(headers);
  await put(headers, id + "/pages/0");
  expect(ids(await put(headers, id + "/pages/1"))).toEqual([]);
  const publish = async (categoryId: string) =>
    db.post.create({
      data: {
        authorId: ACCOUNT.author,
        objectKey: randomUUID(),
        ownWork: true,
        width: 1,
        height: 1,
        mime: "image/png",
        byteSize: 1n,
        categories: { create: { categoryId } },
      },
    });
  const outside = await publish(CATEGORY.games),
    personal = await publish(CATEGORY.work);
  try {
    expect(ids(await put(headers, id + "/pages/2"))).toEqual([
      outside.id,
      personal.id,
    ]);
    expect((await run(id)).continuation).toMatchObject({ position: 1 });
  } finally {
    await db.post.updateMany({
      where: { id: { in: [outside.id, personal.id] } },
      data: { state: "deleted" },
    });
  }
});

it("после потери ответа повторяет 10+2 без продвижения и без фиктивных просмотров", async () => {
  const headers = await session(),
    id = await open(headers);
  const first = await put(headers, id + "/pages/0");
  expect(first).toMatchObject({ pageNo: 0, nextPage: 1, tail: "more" });
  expect(ids(first)).toHaveLength(10);
  expect(ids(first).slice(0, 4)).toEqual([
    POST.work1,
    POST.study1,
    POST.game,
    POST.work2,
  ]);
  const second = await put(headers, id + "/pages/1");
  expect(second).toMatchObject({ pageNo: 1, nextPage: 2, tail: "check_new" });
  expect(new Set([...ids(first), ...ids(second)]).size).toBe(12);
  const saved = await run(id);
  expect(await put(headers, id + "/pages/0")).toEqual({
    ...first,
    tail: "check_new",
  });
  expect(await put(headers, id)).toMatchObject({ nextPage: 2 });
  const resumed = await run(id);
  expect(resumed.continuation).toEqual(saved.continuation);
  expect(+resumed.lastActiveAt).toBeGreaterThan(+saved.lastActiveAt);
  expect(+resumed.expiresAt - +resumed.lastActiveAt).toBe(86400000);
  expect(await db.guestViewed.count({ where: { runId: id } })).toBe(0);
  expect(await put(headers, id + "/pages/2")).toEqual({
    items: [],
    pageNo: 2,
    nextPage: 3,
    tail: "check_new",
  });
  expect(await db.feedPage.count({ where: { runId: id } })).toBe(3);
});

it("пересчитывает конец по фактическим просмотрам гостя только в его вкладке", async () => {
  const headers = await session(),
    id = await open(headers),
    other = await open(headers);
  const postIds = (await db.post.findMany({ where: { state: "visible" } })).map(
    (p) => p.id,
  );
  const response = await fetch(base + "/views", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ runId: id, postIds }),
  });
  expect(response.status).toBe(204);
  expect(await put(headers, id + "/pages/0")).toMatchObject({
    tail: "all_viewed",
    items: [],
  });
  expect((await put(headers, other + "/pages/0")).items).toHaveLength(10);
});

it("две транзакции одного номера фиксируют одну страницу и одно продолжение", async () => {
  const headers = await session(ACCOUNT.reader),
    id = await open(headers);
  const path = id + "/pages/0";
  // Оба снимка сделаны до продвижения next_page.
  const gate = await database.client();
  let requests!: Promise<Response[]>;
  await gate.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM session WHERE token_hash=(SELECT session_hash FROM feed_run WHERE id=${id}::uuid) FOR UPDATE`;
      requests = Promise.all(
        [base, second].map((url) =>
          fetch(url + "/feeds/" + path, { method: "PUT", headers }),
        ),
      );
      await waitForLockWait(observer, 2);
    },
    { timeout: 15000 },
  );
  const [a, b] = await requests;
  expect([a!.status, b!.status]).toEqual([200, 200]);
  expect(await a!.json()).toEqual(await b!.json());
  expect(await db.feedPage.count({ where: { runId: id } })).toBe(1);
  expect((await run(id)).nextPage).toBe(1);
});

it("совместим с POST /views и PUT /me/like, повтор обновляет отметку, не меняя места", async () => {
  const headers = await session(ACCOUNT.author),
    id = await open(headers);
  const path = id + "/pages/0";
  const first = await put(headers, path);
  const postId = POST.work1;
  const [page, view, like] = await Promise.all([
    put(headers, path),
    fetch(second + "/views", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ runId: id, postIds: [postId] }),
    }),
    fetch(second + "/me/like/" + postId, { method: "PUT", headers }),
  ]);
  expect([view.status, like.status]).toEqual([204, 204]);
  expect(ids(page)).toEqual(ids(first));
  const replay = await put(headers, path);
  expect(ids(replay)).toEqual(ids(first));
  expect(replay.items[0]).toMatchObject({
    liked: true,
    owner: { likeCount: expect.any(Number) },
  });
  expect(
    ids(await put(headers, (await open(headers)) + "/pages/0")),
  ).not.toContain(postId);
});

it("откатывает страницу, места и продолжение при ошибке обновления ленты", async () => {
  const headers = await session(),
    id = await open(headers);
  const before = await run(id);
  await db.$executeRaw`ALTER TABLE feed_run ADD CONSTRAINT fail_advance CHECK (next_page=0) NOT VALID`;
  try {
    await put(headers, id + "/pages/0", 500);
    expect(await db.feedPage.count({ where: { runId: id } })).toBe(0);
    expect(await run(id)).toEqual(before);
  } finally {
    await db.$executeRaw`ALTER TABLE feed_run DROP CONSTRAINT fail_advance`;
  }
});
it.each(["hidden", "deleted"] as const)(
  "конкурентное изменение %s между выбором ID и карточками не раскрывает публикацию",
  async (state) => {
    const headers = await session(),
      id = await open(headers),
      path = id + "/pages/0";
    const replay = state === "deleted";
    if (replay) await put(headers, path);
    const postId = POST.study1;
    try {
      let request!: Promise<Response>;
      await db.$transaction(
        async (tx) => {
          await tx.post.update({ where: { id: postId }, data: { state } });
          request = fetch(second + "/feeds/" + path, {
            method: "PUT",
            headers,
          });
          await waitForLockWait(observer);
        },
        { timeout: 15000 },
      );
      const response = await request;
      expect(response.status).toBe(200);
      const page = await response.json();
      expect(ids(page)).not.toContain(postId);
      expect(ids(page)).toHaveLength(replay ? 9 : 10);
      expect((await run(id)).nextPage).toBe(1);
    } finally {
      await db.post.update({
        where: { id: postId },
        data: { state: "visible" },
      });
    }
  },
);
it("фиксирует пустую порцию и не заполняет её задним числом", async () => {
  const active = await db.post.findMany({
    where: { state: "visible" },
    select: { id: true },
  });
  try {
    await db.post.updateMany({
      where: { state: "visible" },
      data: { state: "hidden" },
    });
    const headers = await session(),
      id = await open(headers);
    expect(await put(headers, id + "/pages/0")).toMatchObject({
      items: [],
      tail: "catalog_empty",
    });
    await db.post.update({
      where: { id: POST.work2 },
      data: { state: "visible" },
    });
    expect(await put(headers, id + "/pages/0")).toMatchObject({
      items: [],
      tail: "more",
    });
    expect(ids(await put(headers, id + "/pages/1"))).toEqual([POST.work2]);
  } finally {
    await db.post.updateMany({
      where: { id: { in: active.map((p) => p.id) } },
      data: { state: "visible" },
    });
  }
});
