import { Router } from "express";
import { sessionLoader } from "../../src/http/session-middleware.ts";
import { getReviewImageContext } from "../../src/modules/moderation/access.ts";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import type { PrismaClient } from "../../src/db/client.ts";
import { issueSession, csrfToken } from "../../src/modules/accounts/session.ts";
import { createMigratedDatabase } from "../db/migrated-database.ts";
import { waitForLockWait } from "../db/race.ts";
import { ACCOUNT, CATEGORY, POST, seedTestData } from "../db/seed.ts";
import { schemaErrors } from "../../../web/src/test/openapiSchema.ts";

const database = createMigratedDatabase("moderation");
const servers: Server[] = [];
let db: PrismaClient, base: string, second: string;
type Headers = { cookie: string; "X-CSRF-Token": string };
let reader: Headers, moderator: Headers, other: Headers, guest: Headers;
const queue = "/moderation/reports";
const decision = (id: string) => queue + "/" + id + "/decision";
const reports = (id: string) => "/posts/" + id + "/reports";
const input = () => ({ reason: "other", requestKey: randomUUID() });
async function session(userId: string | null) {
  const { token, row } = await issueSession(db, userId);
  return { cookie: "mb_session=" + token, "X-CSRF-Token": csrfToken(row) };
}
async function serve() {
  const client = await database.client();
  const probe = Router();
  probe.get(
    "/check/:id",
    sessionLoader(() => client),
    async (req, res) => {
      const image = await getReviewImageContext(
        client,
        res,
        String(req.params.id),
      );
      expect(Object.keys(image).sort()).toEqual(["mime", "objectKey"]);
      expect(image.mime).toBe("image/png");
      expect(image.objectKey).toBeTruthy();
      res.status(204).end();
    },
  );
  const server = createApp([probe], () => client).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Нет порта");
  return "http://127.0.0.1:" + address.port + "/api";
}
beforeAll(async () => {
  db = await database.client();
  await db.$transaction((tx) => seedTestData(tx, new Date()));
  reader = await session(ACCOUNT.reader);
  moderator = await session(ACCOUNT.moderator);
  other = await session(
    (
      await db.account.create({
        data: {
          email: "second@example.invalid",
          nickname: "second",
          passwordHash: "test",
          role: "moderator",
        },
      })
    ).id,
  );
  guest = await session(null);
  base = await serve();
  second = await serve();
});
afterAll(async () => {
  for (const server of servers)
    await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.drop();
});
async function send(
  headers: Headers,
  path: string,
  body?: unknown,
  url = base,
) {
  const result = await fetch(url + path, {
    headers: { ...headers, "Content-Type": "application/json" },
    method:
      body === undefined ? "GET" : path.endsWith("/decision") ? "PUT" : "POST",
    body: JSON.stringify(body),
  });
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  return result;
}
async function publication() {
  return (
    await db.post.create({
      data: {
        authorId: ACCOUNT.author,
        objectKey: randomUUID(),
        width: 1,
        height: 1,
        byteSize: 1,
        mime: "image/png",
        ownWork: true,
        categories: { create: { categoryId: CATEGORY.work } },
        tags: {
          create: [
            { tagKey: "кот", label: "Кот" },
            { tagKey: "игры", label: "Игры" },
          ],
        },
      },
    })
  ).id;
}
async function complaint(postId: string) {
  return (
    await db.report.create({
      data: { postId, reporterId: ACCOUNT.friend, ...input() },
    })
  ).id;
}
const post = (id: string) => db.post.findUniqueOrThrow({ where: { id } });
const report = (id: string) => db.report.findUniqueOrThrow({ where: { id } });
it("проверяет доступ и CSRF до записи", async () => {
  const count = await db.report.count();
  const id = await complaint(POST.work1);
  for (const [headers, status] of [
    [guest, 401],
    [reader, 403],
  ] as const) {
    expect((await send(headers, queue)).status).toBe(status);
    expect((await send(headers, decision(id), { action: "hide" })).status).toBe(
      status,
    );
  }
  expect((await send(guest, reports(POST.work1), input())).status).toBe(401);
  expect(
    (
      await send(
        { ...reader, "X-CSRF-Token": "" },
        reports(POST.work1),
        input(),
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await send({ ...moderator, "X-CSRF-Token": "bad" }, decision(id), {
        action: "hide",
      })
    ).status,
  ).toBe(403);
  expect(await db.report.count()).toBe(count + 1);
  expect((await report(id)).decision).toBeNull();
  expect((await post(POST.work1)).state).toBe("visible");
});
it("отклоняет ошибочные формы, свои и недоступные публикации", async () => {
  for (const data of [
    { ...input(), reason: "x" },
    { ...input(), reporterId: ACCOUNT.friend },
    { ...input(), note: null },
    { ...input(), requestKey: "?" },
  ]) {
    expect((await send(reader, reports(POST.work1), data)).status).toBe(422);
  }
  expect((await send(reader, reports("x"), input())).status).toBe(400);
  for (const id of [randomUUID(), POST.hidden, POST.deleted])
    expect((await send(reader, reports(id), input())).status).toBe(404);
  expect(
    (await send(await session(ACCOUNT.author), reports(POST.work1), input()))
      .status,
  ).toBe(403);
});
it("два сеанса одного аккаунта получают одну квитанцию даже при повторе после скрытия", async () => {
  const postId = await publication(),
    path = reports(postId);
  const body = { ...input(), note: "текст" };
  const again = await session(ACCOUNT.reader);
  const observer = await database.client();
  let requests!: Promise<[Response, Response]>;
  await db.$transaction(
    async (tx) => {
      // Первый запрос ждёт публикацию, второй — аккаунт до поиска ключа.
      await tx.$queryRaw`SELECT 1 FROM post WHERE id=${postId}::uuid FOR UPDATE`;
      requests = Promise.all([
        send(reader, path, body),
        send(again, path, body, second),
      ]);
      await waitForLockWait(observer, 2);
    },
    { timeout: 15000 },
  );
  const [a, b] = await requests;
  expect([a.status, b.status]).toEqual([201, 201]);
  const receipt = await a.json();
  expect(schemaErrors("Receipt", receipt)).toEqual([]);
  expect(await b.json()).toEqual(receipt);
  expect(await db.report.count({ where: { postId } })).toBe(1);
  const independent = await send(await session(ACCOUNT.friend), path, body);
  expect(independent.status).toBe(201);
  expect(await independent.json()).not.toEqual(receipt);
  expect(
    (await send(moderator, decision(receipt.id), { action: "hide" })).status,
  ).toBe(204);
  expect(await (await send(reader, path, body)).json()).toEqual(receipt);
  expect((await send(reader, path, { ...body, note: "изменено" })).status).toBe(
    409,
  );
  expect((await send(reader, reports(POST.work1), body)).status).toBe(409);
  expect((await send(reader, path, input())).status).toBe(404);
});
it.each(["hidden", "deleted"] as const)(
  "новая жалоба после конкурентного перехода в %s получает 404 без записи",
  async (state) => {
    const id = await publication();
    const observer = await database.client();
    let request!: Promise<Response>;
    await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM post WHERE id=${id}::uuid FOR UPDATE`;
        await tx.post.update({
          where: { id },
          data: { state, revision: { increment: 1 } },
        });
        request = send(reader, reports(id), input(), second);
        await waitForLockWait(observer);
      },
      { timeout: 15000 },
    );
    expect((await request).status).toBe(404);
    expect(await db.report.count({ where: { postId: id } })).toBe(0);
  },
);
it("лимит на аккаунт действует только для новых обращений", async () => {
  const headers = await session(
    (
      await db.account.create({
        data: {
          email: "limit@example.invalid",
          nickname: "limit",
          passwordHash: "test",
        },
      })
    ).id,
  );
  const path = reports(POST.work1),
    body = input();
  const receipt = await (await send(headers, path, body)).json();
  for (let i = 1; i < 10; i++)
    expect((await send(headers, path, input())).status).toBe(201);
  const refused = await send(headers, path, input());
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect(await (await send(headers, path, body)).json()).toEqual(receipt);
});
it("очередь по времени и ID, курсор привязан к модератору", async () => {
  const a = await complaint(POST.work2),
    b = await complaint(POST.work2);
  await db.report.updateMany({
    where: { id: { in: [a, b] } },
    data: { createdAt: new Date("2020-01-01") },
  });
  const first = await (await send(moderator, queue + "?limit=1")).json();
  expect(schemaErrors("Queue", first)).toEqual([]);
  const [one, two] = [a, b].sort();
  expect(first.items[0].id).toBe(one);
  expect(first.items[0].metadata.source).toBeTruthy();
  expect(JSON.stringify(first)).not.toMatch(
    /reporterId|requestKey|objectKey|email|reviewerId/,
  );
  const next = queue + "?cursor=" + first.nextCursor;
  expect((await send(other, next)).status).toBe(400);
  await send(moderator, decision(one!), { action: "keep" });
  expect((await (await send(moderator, next)).json()).items[0].id).toBe(two);
  for (const query of ["limit=51", "limit=0", "cursor=bad", "limit=1&limit=2"])
    expect((await send(moderator, queue + "?" + query)).status).toBe(400);
});
it("проверяет форму решения и существование обращения", async () => {
  const path = decision(randomUUID());
  for (const body of [
    { action: "keep", tag: "кот" },
    { action: "remove_tag" },
    { action: "x" },
    { action: "hide", revision: 1 },
  ])
    expect((await send(moderator, path, body)).status).toBe(422);
  expect((await send(moderator, path, { action: "keep" })).status).toBe(404);
});
it("ошибка remove_tag указывает на поле tag", async () => {
  const result = await send(moderator, decision(randomUUID()), {
    action: "remove_tag",
    tag: "# ",
  });
  expect(result.status).toBe(422);
  expect(await result.json()).toMatchObject({
    code: "INVALID_DATA",
    field: "tag",
  });
});
it("блокирует один тег, сохраняет остальные и повышает ревизию один раз", async () => {
  const id = await publication(),
    first = await complaint(id),
    next = await complaint(id);
  const body = { action: "remove_tag", tag: "Кот" };
  for (let i = 0; i < 2; i++)
    expect((await send(moderator, decision(first), body)).status).toBe(204);
  expect((await send(other, decision(first), body)).status).toBe(409);
  expect((await send(other, decision(next), body)).status).toBe(409);
  expect(await post(id)).toMatchObject({ revision: 2, state: "visible" });
  expect((await report(first)).removedTagKey).toBe("кот");
  expect((await report(next)).decision).toBeNull();
  expect((await (await send(reader, "/posts/" + id)).json()).tags).toEqual([
    "Игры",
  ]);
});
it("два решения одной жалобы сериализуются", async () => {
  const id = await publication(),
    path = decision(await complaint(id));
  const replies = await Promise.all([
    send(moderator, path, { action: "hide" }),
    send(other, path, { action: "keep" }, second),
  ]);
  expect(replies.map((r) => r.status).sort()).toEqual([204, 409]);
  expect((await post(id)).state).toBe(
    replies[0]!.status === 204 ? "hidden" : "visible",
  );
});
it("скрытие по другой жалобе конфликтует, keep сохраняет hidden и deleted", async () => {
  for (const state of ["hidden", "deleted"] as const) {
    const id = await publication(),
      path = decision(await complaint(id));
    await db.post.update({ where: { id }, data: { state } });
    expect((await send(moderator, path, { action: "hide" })).status).toBe(409);
    if (state === "deleted")
      expect(
        (await send(moderator, path, { action: "remove_tag", tag: "Кот" }))
          .status,
      ).toBe(409);
    expect((await send(moderator, path, { action: "keep" })).status).toBe(204);
    expect(await post(id)).toMatchObject({ state, revision: 1 });
  }
});
it("откатывает скрытие при ошибке записи решения", async () => {
  const id = await publication(),
    rid = await complaint(id);
  await db.$executeRaw`ALTER TABLE report ADD CONSTRAINT fail_hide CHECK (decision IS DISTINCT FROM 'hide') NOT VALID`;
  try {
    expect(
      (await send(moderator, decision(rid), { action: "hide" })).status,
    ).toBe(500);
    expect(await post(id)).toMatchObject({ state: "visible", revision: 1 });
    expect((await report(rid)).decision).toBeNull();
  } finally {
    await db.$executeRaw`ALTER TABLE report DROP CONSTRAINT fail_hide`;
  }
});
it("контекст изображения доступен только при действующей роли и открытой жалобе на существующий файл", async () => {
  const id = await publication(),
    rid = await complaint(id),
    path = "/check/" + rid;
  for (const [who, status] of [
    [guest, 401],
    [reader, 403],
    [moderator, 204],
  ] as const)
    expect((await send(who, path)).status).toBe(status);
  expect((await send(moderator, "/check/" + randomUUID())).status).toBe(404);
  expect((await send(moderator, "/check/bad")).status).toBe(400);
  const another = await complaint(id);
  expect(
    (await send(moderator, decision(another), { action: "hide" })).status,
  ).toBe(204);
  expect((await send(moderator, path)).status).toBe(204);
  expect((await send(moderator, "/check/" + another)).status).toBe(404);
  expect((await send(reader, "/posts/" + id)).status).toBe(404);
  expect((await send(reader, "/posts/" + id + "/image")).status).toBe(404);
  const author = await session(ACCOUNT.author);
  expect(
    (await fetch(base + "/posts/" + id, { headers: author, method: "DELETE" }))
      .status,
  ).toBe(204);
  expect((await send(moderator, path)).status).toBe(404);
  const data = await (await send(moderator, queue + "?limit=50")).json();
  expect(data.items).toContainEqual(
    expect.objectContaining({
      id: rid,
      state: "deleted",
      tags: [],
      caption: null,
    }),
  );
});
it("два модератора одновременно снимают один тег по разным жалобам", async () => {
  const id = await publication(),
    a = await complaint(id),
    b = await complaint(id);
  const action = { action: "remove_tag", tag: "кот" };
  const results = await Promise.all([
    send(moderator, decision(a), action),
    send(other, decision(b), action, second),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([204, 409]);
  expect((await post(id)).revision).toBe(2);
  const author = await session(ACCOUNT.author);
  for (const revision of [1, 2]) {
    const response = await fetch(base + "/posts/" + id + "/metadata", {
      method: "PUT",
      headers: { ...author, "Content-Type": "application/json" },
      body: JSON.stringify({
        revision,
        metadata: {
          categoryIds: [CATEGORY.work],
          ownWork: true,
          tags: ["#КОТ"],
        },
      }),
    });
    expect(response.status).toBe(409);
  }
});
it("после ожидания блокировки видит удаление автором и оставляет обращение открытым", async () => {
  const id = await publication(),
    rid = await complaint(id);
  const observer = await database.client();
  let request!: Promise<Response>;
  await db.$transaction(
    async (tx) => {
      await tx.post.update({
        where: { id },
        data: { state: "deleted", revision: { increment: 1 } },
      });
      request = fetch(second + decision(rid), {
        method: "PUT",
        headers: { ...moderator, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "hide" }),
      });
      await waitForLockWait(observer);
    },
    { timeout: 15000 },
  );
  expect((await request).status).toBe(409);
  expect((await report(rid)).decision).toBeNull();
  expect((await post(id)).state).toBe("deleted");
});
it("повтор закрытой жалобы с другим решением конфликтует, повтор прежнего сохраняет дату", async () => {
  const id = await publication(),
    rid = await complaint(id),
    path = decision(rid);
  expect((await send(moderator, path, { action: "hide" })).status).toBe(204);
  const saved = await report(rid);
  expect((await send(moderator, path, { action: "keep" })).status).toBe(409);
  expect((await send(moderator, path, { action: "hide" })).status).toBe(204);
  expect(await report(rid)).toEqual(saved);
  expect(await post(id)).toMatchObject({ state: "hidden", revision: 2 });
});
it("отклоняет повреждённый JSON и неподдерживаемый тип", async () => {
  for (const [type, status] of [
    ["application/json", 400],
    ["text/plain", 415],
  ] as const) {
    const res = await fetch(base + reports(POST.work1), {
      method: "POST",
      headers: { ...reader, "Content-Type": type },
      body: "{",
    });
    expect(res.status).toBe(status);
  }
});

it("принимает все причины, сохраняет пояснение и проверяет изменение причины", async () => {
  const headers = await session(ACCOUNT.friend);
  for (const reason of [
    "harassment",
    "privacy",
    "rights",
    "irrelevant_tag",
    "other",
  ]) {
    const body = { ...input(), reason, note: "Пояснение 🐈" };
    const result = await send(headers, reports(POST.work1), body);
    expect(result.status).toBe(201);
    expect(await report((await result.json()).id)).toMatchObject(body);
    expect(
      (
        await send(headers, reports(POST.work1), {
          ...body,
          reason: reason === "other" ? "rights" : "other",
        })
      ).status,
    ).toBe(409);
  }
});

it("закрытие последней записи после курсора даёт пустую страницу", async () => {
  const list = await (await send(moderator, queue + "?limit=50")).json();
  const count = list.items.length;
  expect(count).toBeGreaterThan(1);
  const first = await (
    await send(moderator, queue + "?limit=" + (count - 1))
  ).json();
  const last = list.items.at(-1);
  expect(
    (await send(moderator, decision(last.id), { action: "keep" })).status,
  ).toBe(204);
  expect(
    await (await send(moderator, queue + "?cursor=" + first.nextCursor)).json(),
  ).toEqual({ items: [], nextCursor: null });
});

it("роль, отозванная во время ожидания, закрывает доступ к контексту", async () => {
  const account = await db.account.create({
    data: {
      email: "role@example.invalid",
      nickname: "role",
      passwordHash: "test",
      role: "moderator",
    },
  });
  const credentials = await session(account.id);
  const id = await complaint(await publication());
  const observer = await database.client();
  let request!: Promise<Response>;
  await db.$transaction(
    async (tx) => {
      await tx.account.update({
        where: { id: account.id },
        data: { role: "member" },
      });
      request = fetch(second + "/check/" + id, { headers: credentials });
      await waitForLockWait(observer);
    },
    { timeout: 15000 },
  );
  expect((await request).status).toBe(403);
  expect((await send(credentials, queue)).status).toBe(403);
});

it("отозванная сессия теряет доступ к очереди и контексту", async () => {
  const credentials = await session(ACCOUNT.moderator);
  const id = await complaint(await publication());
  expect(
    (await fetch(base + "/session", { headers: credentials, method: "DELETE" }))
      .status,
  ).toBe(204);
  expect((await send(credentials, queue)).status).toBe(401);
  expect((await send(credentials, "/check/" + id)).status).toBe(401);
});

it("снятие тега скрытого мема сохраняет состояние и не возвращает файл публике", async () => {
  const id = await publication(),
    hide = await complaint(id),
    tag = await complaint(id);
  expect(
    (await send(moderator, decision(hide), { action: "hide" })).status,
  ).toBe(204);
  expect(
    (
      await send(moderator, decision(tag), {
        action: "remove_tag",
        tag: "Игры",
      })
    ).status,
  ).toBe(204);
  expect(await post(id)).toMatchObject({ state: "hidden", revision: 3 });
  expect((await send(reader, "/posts/" + id + "/image")).status).toBe(404);
});
