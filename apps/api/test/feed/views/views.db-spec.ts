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
import { hashPassword } from "../../../src/modules/accounts/password.ts";
import { createMigratedDatabase } from "../../db/migrated-database.ts";

const database = createMigratedDatabase("views");
const servers: Server[] = [];
let db: PrismaClient, base: string, second: string;
const ids = Array.from({ length: 100 }, () => randomUUID());
const postIds = ids.slice(0, 2);
const login = { email: "views@example.invalid", password: "😀".repeat(15) };
let owner: string;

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
  owner = (
    await db.account.create({
      data: {
        email: login.email,
        nickname: "Views",
        passwordHash: await hashPassword(login.password),
      },
    })
  ).id;
  await db.post.createMany({
    data: ids.map((id) => ({
      id,
      authorId: owner,
      ownWork: true,
      objectKey: id,
      mime: "image/png",
      byteSize: 1n,
      width: 1,
      height: 1,
    })),
  });
  base = await serve(db);
  second = await serve(await database.client());
});
afterAll(async () => {
  for (const server of servers)
    await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.drop();
});

async function session(userId: string | null = null) {
  const { token, row } = await issueSession(db, userId);
  return {
    headers: { cookie: "mb_session=" + token, "X-CSRF-Token": csrfToken(row) },
    hash: Uint8Array.from(row.tokenHash),
  };
}

async function run(sessionHash: Uint8Array<ArrayBuffer>, age = 3_600_000) {
  const lastActiveAt = new Date(Date.now() - age);
  return db.feedRun.create({
    data: {
      id: randomUUID(),
      sessionHash,
      lastActiveAt,
      expiresAt: new Date(lastActiveAt.getTime() + 86400_000),
      continuation: {},
    },
  });
}
function getRun(id: string) {
  return db.feedRun.findUniqueOrThrow({ where: { id } });
}
async function send(
  headers: HeadersInit,
  body: unknown,
  status = 204,
  url = base,
  type = "application/json",
) {
  const response = await fetch(url + "/views", {
    method: "POST",
    headers: { "Content-Type": type, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  if (status === 204) expect(await response.text()).toBe("");
  else
    expect((await response.json()).code).toBe(
      (
        {
          400: "INVALID_INPUT",
          401: "AUTH_REQUIRED",
          403: "FORBIDDEN",
          404: "NOT_FOUND",
          410: "RUN_EXPIRED",
          415: "UNSUPPORTED_MEDIA",
          422: "INVALID_DATA",
          500: "INTERNAL_ERROR",
        } as Record<number, string>
      )[status],
    );
}

it("checks session and CSRF before parsing or touching a guest run", async () => {
  const guest = await session(),
    context = await run(guest.hash);
  const body = { runId: context.id, postIds };
  await send({}, body, 401);
  await send({ cookie: guest.headers.cookie }, body, 403);
  await send({ ...guest.headers, "X-CSRF-Token": "wrong" }, "{", 403);
  expect(await getRun(context.id)).toEqual(context);
  expect(await db.guestViewed.count({ where: { runId: context.id } })).toBe(0);
  await db.session.delete({ where: { tokenHash: guest.hash } });
  await send(guest.headers, body, 401);
});

it("validates JSON, UUIDs, uniqueness and the batch limit before writing", async () => {
  const guest = await session(),
    context = await run(guest.hash);
  const runId = context.id;
  await send(guest.headers, "", 400);
  await send(guest.headers, "{", 400);
  await send(guest.headers, { postIds, runId }, 415, base, "text/plain");
  for (const body of [
    { postIds },
    { runId },
    { postIds, runId: null },
    { postIds, runId: "x" },
    { postIds, runId, extra: true },
    ...[
      [],
      null,
      "x",
      [...ids, randomUUID()],
      [...postIds, "x"],
      [...postIds, 1],
      [...postIds, postIds[0]!.toUpperCase()],
    ].map((postIds) => ({ runId, postIds })),
  ]) {
    await send(guest.headers, body, 422);
  }
  expect(await getRun(runId)).toEqual(context);
  expect(await db.guestViewed.count({ where: { runId } })).toBe(0);
});

it("merges 100 guest views only into the selected run and keeps the cursor", async () => {
  const guest = await session(),
    context = await run(guest.hash),
    other = await run(guest.hash);
  const runId = context.id;
  for (let i = 0; i < 2; i++)
    await send(guest.headers, { postIds: ids, runId });
  expect(await db.guestViewed.count({ where: { runId } })).toBe(100);
  expect(await db.guestViewed.count({ where: { runId: other.id } })).toBe(0);
  const updated = await getRun(runId);
  expect(updated.lastActiveAt > context.lastActiveAt).toBe(true);
  expect(updated.expiresAt.getTime() - updated.lastActiveAt.getTime()).toBe(
    86400_000,
  );
  expect(updated.nextPage).toBe(context.nextPage);
  expect(updated.continuation).toEqual(context.continuation);
  expect(await getRun(other.id)).toEqual(other);
});

it("rejects foreign runs even across sessions of one account and hides their expiry", async () => {
  const first = await session(owner),
    other = await session(owner),
    guest = await session();
  const active = await run(first.hash),
    expired = await run(first.hash, 25 * 3_600_000);
  for (const runId of [active.id, expired.id, randomUUID()]) {
    await send(other.headers, { postIds, runId }, 404);
    await send(guest.headers, { postIds, runId }, 404);
  }
  await send(first.headers, { postIds, runId: expired.id }, 410);
  expect(await getRun(expired.id)).toEqual(expired);
  expect(await getRun(active.id)).toEqual(active);
  await db.feedRun.delete({ where: { id: expired.id } });
  await send(first.headers, { postIds, runId: expired.id }, 404);
});

it("caps the run lifetime at session expiry and never revives an expired session", async () => {
  const guest = await session(),
    context = await run(guest.hash, 23.5 * 3_600_000);
  const expiresAt = new Date(Date.now() + 3600_000);
  await db.session.update({
    where: { tokenHash: guest.hash },
    data: { expiresAt },
  });
  await send(guest.headers, { runId: context.id, postIds: ids.slice(0, 1) });
  expect((await getRun(context.id)).expiresAt).toEqual(expiresAt);
  await db.session.update({
    where: { tokenHash: guest.hash },
    data: {
      issuedAt: new Date(Date.now() - 60000),
      expiresAt: new Date(Date.now() - 1000),
    },
  });
  await send(guest.headers, { runId: context.id, postIds }, 401);
  expect(await db.guestViewed.count({ where: { runId: context.id } })).toBe(1);
});

it("imports a browser batch after actual login and merges concurrent views across sessions", async () => {
  const guest = await session(),
    old = await run(guest.hash);
  await send(guest.headers, { runId: old.id, postIds });
  const response = await fetch(base + "/session", {
    method: "POST",
    headers: { ...guest.headers, "Content-Type": "application/json" },
    body: JSON.stringify(login),
  });
  expect(response.status).toBe(200);
  const headers = {
    cookie: response.headers.get("set-cookie")!.split(";")[0]!,
    "X-CSRF-Token": (await response.json()).csrfToken,
  };
  await send(headers, { postIds, runId: old.id }, 404);
  await send(guest.headers, { postIds, runId: old.id }, 401);
  expect(await db.guestViewed.count({ where: { runId: old.id } })).toBe(0);
  const where = { userId: owner };
  expect(await db.viewed.count({ where })).toBe(0);
  const batch = { postIds: [...postIds, randomUUID()] };
  await send(headers, batch);
  await send(headers, batch);
  expect(await db.viewed.count({ where })).toBe(2);
  const other = await session(owner),
    context = await run(other.hash);
  await Promise.all([
    send(headers, { postIds: ids.slice(0, 75) }),
    send(
      other.headers,
      { postIds: ids.slice(25).reverse(), runId: context.id },
      204,
      second,
    ),
  ]);
  expect(await db.viewed.count({ where })).toBe(100);
  expect((await getRun(context.id)).lastActiveAt > context.lastActiveAt).toBe(
    true,
  );
  expect(await db.guestViewed.count({ where: { runId: context.id } })).toBe(0);
  const account = await db.account.create({
    data: {
      email: "other@example.invalid",
      nickname: "Other",
      passwordHash: "unused",
    },
  });
  const isolated = await session(account.id);
  await send(isolated.headers, { postIds: [randomUUID()] });
  expect(await db.viewed.count({ where: { userId: account.id } })).toBe(0);
  await send(isolated.headers, { postIds });
  expect(await db.viewed.count({ where: { userId: account.id } })).toBe(2);
  expect(await db.viewed.count({ where })).toBe(100);
});

it("rolls back activity and the batch on storage failure, then accepts a retry", async () => {
  const guest = await session(),
    context = await run(guest.hash);
  const body = { runId: context.id, postIds };
  await db.$executeRaw`ALTER TABLE guest_viewed ADD CONSTRAINT test_reject_view CHECK (false) NOT VALID`;
  try {
    await send(guest.headers, body, 500);
    expect(await getRun(context.id)).toEqual(context);
    expect(await db.guestViewed.count({ where: { runId: context.id } })).toBe(
      0,
    );
  } finally {
    await db.$executeRaw`ALTER TABLE guest_viewed DROP CONSTRAINT test_reject_view`;
  }
  await send(guest.headers, body);
  expect(await db.guestViewed.count({ where: { runId: context.id } })).toBe(2);
});
