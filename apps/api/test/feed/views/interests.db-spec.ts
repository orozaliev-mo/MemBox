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

const database = createMigratedDatabase("interests");
const servers: Server[] = [];
let db: PrismaClient;
let base: string, second: string;
const a = "aaaaaaaa-0000-4000-8000-000000000001";
const b = "bbbbbbbb-0000-4000-8000-000000000002";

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
  await db.category.createMany({
    data: [
      { id: a, name: "A" },
      { id: b, name: "B" },
    ],
  });
  base = await serve(db);
  second = await serve(await database.client());
});
afterAll(async () => {
  for (const server of servers)
    await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.drop();
});

async function auth(userId: string | null) {
  const { token, row } = await issueSession(db, userId);
  return { cookie: "mb_session=" + token, "X-CSRF-Token": csrfToken(row) };
}
async function member(nickname: string) {
  const { id } = await db.account.create({
    data: {
      email: nickname + "@example.invalid",
      nickname,
      passwordHash: "unused",
    },
  });
  return { id, headers: await auth(id) };
}
async function state(userId: string) {
  const account = await db.account.findUniqueOrThrow({
    where: { id: userId },
    select: {
      interestsDone: true,
      interests: {
        select: { categoryId: true },
        orderBy: { categoryId: "asc" },
      },
    },
  });
  return {
    done: account.interestsDone,
    ids: account.interests.map((i) => i.categoryId),
  };
}
async function put(
  headers: HeadersInit,
  body: unknown,
  url = base,
  type = "application/json",
) {
  const response = await fetch(url + "/me/interests", {
    method: "PUT",
    headers: { "Content-Type": type, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  expect(response.headers.get("cache-control")).toBe("no-store");
  const text = await response.text();
  if (response.status === 204) expect(text).toBe("");
  else
    expect(JSON.parse(text).code).toBe(
      (
        {
          400: "INVALID_INPUT",
          401: "AUTH_REQUIRED",
          403: "FORBIDDEN",
          415: "UNSUPPORTED_MEDIA",
          422: "INVALID_DATA",
          500: "INTERNAL_ERROR",
        } as Record<number, string>
      )[response.status],
    );
  return response.status;
}

it("replaces only own interests, accepts a repeated PUT and exposes completion in the session", async () => {
  const x = await member("replace"),
    y = await member("other");
  expect(await put(y.headers, { categoryIds: [a] })).toBe(204);
  expect(await put(x.headers, { categoryIds: [a.toUpperCase(), b] })).toBe(204);
  expect(await state(x.id)).toEqual({ done: true, ids: [a, b] });
  for (let i = 0; i < 2; i++)
    expect(await put(x.headers, { categoryIds: [b] })).toBe(204);
  expect(await state(x.id)).toEqual({ done: true, ids: [b] });
  expect(await state(y.id)).toEqual({ done: true, ids: [a] });
  const session = await fetch(base + "/session", { headers: x.headers });
  expect((await session.json()).interestsDone).toBe(true);
  expect(await put(x.headers, { categoryIds: [] })).toBe(204);
  expect(await state(x.id)).toEqual({ done: true, ids: [] });
});

it("distinguishes skipping from the initial state", async () => {
  const x = await member("skip");
  expect(await state(x.id)).toEqual({ done: false, ids: [] });
  expect(await put(x.headers, { categoryIds: [] })).toBe(204);
  expect(await state(x.id)).toEqual({ done: true, ids: [] });
});

it("checks session and CSRF before parsing or writing", async () => {
  const x = await member("guards");
  const body = { categoryIds: [a] };
  expect(await put({}, body)).toBe(401);
  expect(await put(await auth(null), body)).toBe(401);
  expect(await put({ cookie: x.headers.cookie }, body)).toBe(403);
  const wrong = {
    ...x.headers,
    "X-CSRF-Token": (await auth(x.id))["X-CSRF-Token"],
  };
  expect(await put(wrong, body)).toBe(403);
  expect(await put(wrong, "{")).toBe(403);
  expect(
    (await fetch(base + "/session", { method: "DELETE", headers: x.headers }))
      .status,
  ).toBe(204);
  expect(await put(x.headers, body)).toBe(401);
  expect(await state(x.id)).toEqual({ done: false, ids: [] });
});

it("rejects malformed, non-JSON, invalid and unknown input without changing the account", async () => {
  const x = await member("invalid");
  expect(await put(x.headers, "{")).toBe(400);
  expect(await put(x.headers, "")).toBe(400);
  expect(await put(x.headers, "{} ", base, "text/plain")).toBe(415);
  for (const body of [
    {},
    [],
    { categoryIds: null },
    { categoryIds: [1] },
    { categoryIds: [a, a.toUpperCase()] },
    { categoryIds: ["bad"] },
    { categoryIds: [], userId: x.id },
    { categoryIds: [a, "cccccccc-0000-4000-8000-000000000003"] },
  ])
    expect(await put(x.headers, body)).toBe(422);
  expect(await state(x.id)).toEqual({ done: false, ids: [] });
});

it("rolls back the flag and deletion if insertion fails", async () => {
  const x = await member("rollback"),
    y = await member("first");
  expect(await put(x.headers, { categoryIds: [a] })).toBe(204);
  await db.$executeRaw`ALTER TABLE interest ADD CONSTRAINT test_reject_insert CHECK (false) NOT VALID`;
  try {
    for (const user of [x, y])
      expect(await put(user.headers, { categoryIds: [b] })).toBe(500);
    expect(await state(x.id)).toEqual({ done: true, ids: [a] });
    expect(await state(y.id)).toEqual({ done: false, ids: [] });
  } finally {
    await db.$executeRaw`ALTER TABLE interest DROP CONSTRAINT test_reject_insert`;
  }
});

it("serializes complete replacements from independent sessions", async () => {
  const x = await member("race");
  const other = await auth(x.id);
  expect(
    await Promise.all([
      put(x.headers, { categoryIds: [a] }),
      put(other, { categoryIds: [b] }, second),
    ]),
  ).toEqual([204, 204]);
  expect([[a], [b]]).toContainEqual((await state(x.id)).ids);
});
