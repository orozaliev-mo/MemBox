import { createHash } from "node:crypto";
import { once } from "node:events";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Router } from "express";
import { createApp } from "../../src/app.ts";
import {
  sessionLoader,
  requireModerator,
} from "../../src/http/session-middleware.ts";
import { createMigratedDatabase } from "../db/migrated-database.ts";
import { hashPassword } from "../../src/modules/accounts/password.ts";

const database = createMigratedDatabase("accounts");
const servers: import("node:http").Server[] = [];
let db: Awaited<ReturnType<typeof database.client>>;
const credentials = {
  email: "user@example.invalid",
  password: "😀".repeat(15),
};
const registration = { ...credentials, nickname: "Участник" };
const existing = {
  email: "existing@example.invalid",
  password: "я".repeat(128),
};
let base: string, second: string;
async function serve(client: typeof db) {
  const probe = Router();
  probe.get(
    "/test-role",
    sessionLoader(() => client),
    requireModerator,
    (_req, res) => {
      res.sendStatus(204);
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
  const other = await database.client();
  await db.account.create({
    data: {
      email: existing.email,
      nickname: "Existing",
      passwordHash: await hashPassword(existing.password),
    },
  });
  base = await serve(db);
  second = await serve(other);
});
afterAll(async () => {
  for (const server of servers)
    await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.drop();
});

interface Auth {
  cookie: string;
  csrf: string;
}
async function send(
  method: string,
  path: string,
  auth?: Auth,
  body?: unknown,
  url = base,
) {
  const res = await fetch(url + path, {
    method,
    headers: {
      ...(auth?.cookie ? { cookie: auth.cookie } : {}),
      ...(auth?.csrf ? { "X-CSRF-Token": auth.csrf } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: JSON.stringify(body),
  });
  expect(res.headers.get("cache-control")).toBe("no-store");
  const data = res.status === 204 ? null : await res.json();
  const header = res.headers.get("set-cookie") ?? "";
  return {
    status: res.status,
    data,
    header,
    retry: res.headers.get("retry-after"),
    cookie: header.split(";")[0]!,
    csrf: data?.csrfToken ?? "",
  };
}
async function guest() {
  const result = await send("GET", "/session");
  expect(result.status).toBe(200);
  expect(Object.keys(result.data).sort()).toEqual([
    "authenticated",
    "csrfToken",
    "expiresAt",
  ]);
  expect(result.data.authenticated).toBe(false);
  return result;
}
function digest(auth: Auth) {
  return createHash("sha256")
    .update(auth.cookie.slice("mb_session=".length))
    .digest();
}

it("rejects malformed or duplicate cookies and handles invalid request bodies", async () => {
  const auth = await guest();
  for (const cookie of ["mb_session=bad", auth.cookie + "; " + auth.cookie]) {
    expect((await send("DELETE", "/session", { ...auth, cookie })).status).toBe(
      401,
    );
  }
  for (const [type, body, status] of [
    ["application/json", "{", 400],
    ["text/plain", "{}", 415],
  ] as const) {
    const result = await fetch(base + "/accounts", {
      method: "POST",
      headers: {
        cookie: auth.cookie,
        "X-CSRF-Token": auth.csrf,
        "Content-Type": type,
      },
      body,
    });
    expect(result.status).toBe(status);
  }
  expect((await send("DELETE", "/session", auth)).status).toBe(204);
});

it("sets Secure in production and expires a guest after 168 hours", async () => {
  vi.stubEnv("NODE_ENV", "production");
  try {
    const auth = await guest();
    expect(auth.header.includes("Secure")).toBe(true);
    const row = await db.session.findUniqueOrThrow({
      where: { tokenHash: digest(auth) },
    });
    expect(row.expiresAt.getTime() - row.issuedAt.getTime()).toBe(
      168 * 3600000,
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

it("rotates both secrets, stores only a digest and isolates two sessions", async () => {
  const initial = await guest();
  for (const attribute of ["HttpOnly", "SameSite=Lax", "Path=/", "Expires="])
    expect(initial.header.includes(attribute)).toBe(true);
  expect(initial.header.includes("Domain=")).toBe(false);
  const member = await send("POST", "/accounts", initial, registration);
  expect(member.status).toBe(201);
  expect(member.cookie !== initial.cookie && member.csrf !== initial.csrf).toBe(
    true,
  );
  expect(Object.keys(member.data).sort()).toEqual([
    "authenticated",
    "csrfToken",
    "expiresAt",
    "interestsDone",
    "role",
    "user",
  ]);
  expect(member.data.user).toEqual({
    id: expect.any(String),
    nickname: registration.nickname,
  });
  expect(member.data.role).toBe("member");
  expect(member.data.interestsDone).toBe(false);
  expect(
    await db.session.count({ where: { tokenHash: digest(initial) } }),
  ).toBe(0);
  const row = await db.session.findUniqueOrThrow({
    where: { tokenHash: digest(member) },
  });
  expect(row.expiresAt.getTime() - row.issuedAt.getTime()).toBe(168 * 3600000);
  expect(
    Buffer.from(row.csrfSecret).toString("base64url") === member.csrf,
  ).toBe(false);
  const again = await send("GET", "/session", member);
  expect(again.csrf === member.csrf).toBe(true);
  expect(again.data.expiresAt).toBe(row.expiresAt.toISOString());
  expect(again.header).toBe("");
  const another = await guest();
  const login = await send("POST", "/session", another, {
    ...credentials,
    email: credentials.email.toUpperCase(),
  });
  expect(login.status).toBe(200);
  expect(login.data.user).toEqual(member.data.user);
  expect(login.cookie !== another.cookie && login.csrf !== another.csrf).toBe(
    true,
  );
  expect((await send("DELETE", "/session", another)).status).toBe(401);
  const denied = await send("GET", "/test-role", member);
  expect(denied.status).toBe(403);
  for (const csrf of ["", initial.csrf, login.csrf]) {
    const rejected = await send("DELETE", "/session", {
      cookie: member.cookie,
      csrf,
    });
    expect(rejected.status).toBe(403);
    expect(rejected.data).toEqual(denied.data);
    expect(rejected.data.code).toBe("FORBIDDEN");
  }
  const logout = await send("DELETE", "/session", member);
  expect(logout.status).toBe(204);
  expect(logout.header.startsWith("mb_session=;")).toBe(true);
  expect((await send("DELETE", "/session", member)).status).toBe(401);
  expect((await send("GET", "/session", member)).data.authenticated).toBe(
    false,
  );
  expect((await send("GET", "/session", login)).data.authenticated).toBe(true);
  await db.account.update({
    where: { id: login.data.user.id },
    data: { role: "moderator" },
  });
  expect((await send("GET", "/test-role", login)).status).toBe(204);
  await db.$executeRaw`
    UPDATE session SET issued_at=statement_timestamp()-interval '168 hours',
                       expires_at=statement_timestamp()
    WHERE token_hash=${digest(login)}`;
  expect((await send("DELETE", "/session", login)).status).toBe(401);
  expect((await send("GET", "/session", login)).data.authenticated).toBe(false);
});

it("rejects an invisible nickname before registration and preserves a ZWJ emoji", async () => {
  const auth = await guest();
  const count = await db.account.count();
  const form = { ...credentials, email: "unicode@example.invalid" };
  const invalid = await send("POST", "/accounts", auth, {
    ...form,
    nickname: "\u200B",
  });
  expect(invalid.status).toBe(422);
  expect(invalid.data).toMatchObject({
    code: "INVALID_DATA",
    field: "nickname",
  });
  expect(invalid.header).toBe("");
  expect(await db.account.count()).toBe(count);
  const valid = await send("POST", "/accounts", auth, {
    ...form,
    nickname: "👩🏽‍💻",
  });
  expect(valid.status).toBe(201);
  expect(valid.data.user.nickname).toBe("👩🏽‍💻");
});

it("rejects absent sessions, forged roles and bad CSRF before writes", async () => {
  const auth = await guest();
  const count = await db.account.count();
  for (const path of ["/session", "/accounts"]) {
    expect((await send("POST", path, undefined, credentials)).status).toBe(401);
    for (let i = 0; i < 11; i++) {
      const response = await send(
        "POST",
        path,
        { cookie: auth.cookie, csrf: "invalid" },
        path === "/session"
          ? existing
          : {
              ...registration,
              email: "csrf@example.invalid",
              nickname: "csrf",
            },
      );
      expect(response.status).toBe(403);
      expect(response.header).toBe("");
    }
  }
  for (const extra of [
    { role: "moderator" },
    { password: "😀".repeat(14) },
    { password: "a".repeat(129) },
    { nickname: "a".repeat(33) },
  ]) {
    expect(
      (await send("POST", "/accounts", auth, { ...registration, ...extra }))
        .status,
    ).toBe(422);
  }
  expect(await db.account.count()).toBe(count);
  expect((await send("GET", "/session", auth)).csrf === auth.csrf).toBe(true);
});

it.each(["email", "nickname"])(
  "serializes conflicting %s registrations on separate connections",
  async (field) => {
    const one = await guest(),
      two = await guest();
    const first = {
      ...registration,
      email: field + "@example.invalid",
      nickname: "Йога" + field,
    };
    const next = {
      ...first,
      email:
        field === "email" ? first.email.toUpperCase() : "other@example.invalid",
      nickname:
        field === "nickname"
          ? first.nickname.toLowerCase().normalize("NFD")
          : "Другой",
    };
    const count = await db.account.count();
    const results = await Promise.all([
      send("POST", "/accounts", one, first),
      send("POST", "/accounts", two, next, second),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)?.data.code).toBe("CONFLICT");
    expect(await db.account.count()).toBe(count + 1);
    const loser = results[0]!.status === 409 ? one : two;
    expect((await send("GET", "/session", loser)).csrf === loser.csrf).toBe(
      true,
    );
  },
);

it("allows only one rotation per session, including competing registrations", async () => {
  const auth = await guest();
  const count = await db.account.count();
  const results = await Promise.all(
    [base, second].map((url, i) =>
      send(
        "POST",
        "/accounts",
        auth,
        {
          ...registration,
          email: "race" + i + "@example.invalid",
          nickname: "race" + i,
        },
        url,
      ),
    ),
  );
  expect(results.map((r) => r.status).sort()).toEqual([201, 401]);
  expect(await db.account.count()).toBe(count + 1);
  const guest2 = await guest();
  const attempts = await Promise.all(
    [base, second].map((url) =>
      send("POST", "/session", guest2, existing, url),
    ),
  );
  expect(attempts.map((r) => r.status).sort()).toEqual([200, 401]);
});
it("serializes logout and login for the same cookie", async () => {
  const auth = await guest();
  const [logout, login] = await Promise.all([
    send("DELETE", "/session", auth),
    send("POST", "/session", auth, existing, second),
  ]);
  expect([
    [204, 401],
    [401, 200],
  ]).toContainEqual([logout.status, login.status]);
  expect(await db.session.count({ where: { tokenHash: digest(auth) } })).toBe(
    0,
  );
});

it("rolls back registration and revocation when session creation fails", async () => {
  const auth = await guest();
  const count = await db.account.count();
  await db.$executeRaw`ALTER TABLE session ADD CONSTRAINT test_failure CHECK (user_id IS NULL) NOT VALID`;
  try {
    const result = await send("POST", "/accounts", auth, {
      ...registration,
      email: "rollback@example.invalid",
      nickname: "rollback",
    });
    expect(result.status).toBe(500);
    expect(result.data).toEqual({
      code: "INTERNAL_ERROR",
      message: "Внутренняя ошибка.",
    });
    expect(result.header).toBe("");
    expect(await db.account.count()).toBe(count);
    const login = await send("POST", "/session", auth, existing);
    expect(login.status).toBe(500);
    expect(login.header).toBe("");
    expect((await send("GET", "/session", auth)).csrf === auth.csrf).toBe(true);
  } finally {
    await db.$executeRaw`ALTER TABLE session DROP CONSTRAINT test_failure`;
  }
});
it("returns the same 401 for incorrect credentials and 429 across login case variants", async () => {
  const auth = await guest();
  const url = await serve(db);
  const missing = await send(
    "POST",
    "/session",
    auth,
    { ...credentials, email: "missing@example.invalid" },
    url,
  );
  expect(missing.status).toBe(401);
  for (let i = 0; i < 10; i++) {
    const denied = await send(
      "POST",
      "/session",
      auth,
      {
        email: i % 2 ? existing.email : existing.email.toUpperCase(),
        password: "wrong",
      },
      url,
    );
    expect(denied.status).toBe(401);
    expect(denied.data).toEqual(missing.data);
  }
  const limited = await send("POST", "/session", auth, existing, url);
  expect(limited.status).toBe(429);
  expect(limited.data.code).toBe("RATE_LIMITED");
  expect(Number(limited.retry)).toBeGreaterThan(0);
});
it("returns Retry-After for the later login window when both quotas are full", async () => {
  const auth = await guest();
  let time = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => time);
  try {
    const url = await serve(db);
    for (let i = 0; i < 30; i++) {
      if (i === 20) time += 600_000;
      const email =
        i < 20 ? "attempt" + i + "@example.invalid" : existing.email;
      const result = await send(
        "POST",
        "/session",
        auth,
        { email, password: "wrong" },
        url,
      );
      expect(result.status).toBe(401);
    }
    const limited = await send("POST", "/session", auth, existing, url);
    expect(limited.status).toBe(429);
    expect(limited.retry).toBe("900");
  } finally {
    clock.mockRestore();
  }
});

it("limits registration even for a fresh guest on the same address", async () => {
  const url = await serve(db);
  const auth = await guest();
  const duplicate = { ...existing, nickname: "Existing" };
  for (let i = 0; i < 10; i++)
    expect((await send("POST", "/accounts", auth, duplicate, url)).status).toBe(
      409,
    );
  expect(
    (await send("POST", "/accounts", await guest(), duplicate, url)).status,
  ).toBe(429);
});
