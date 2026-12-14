import { expect, it } from "vitest";
import {
  hashPassword,
  verifyPassword,
} from "../../src/modules/accounts/password.ts";
import {
  parseLogin,
  parseRegister,
} from "../../src/modules/accounts/validation.ts";
import { createLimits } from "../../src/modules/accounts/rate-limit.ts";
import {
  requireAuth,
  requireModerator,
  requireSession,
  requireCsrf,
} from "../../src/http/session-middleware.ts";
import type { Request, Response } from "express";

const form = {
  email: "user@example.invalid",
  nickname: "Пример",
  password: "пароль".repeat(3),
};
it.each([15, 128])(
  "accepts %i Unicode code points without changing them",
  (n) => {
    const password = " 😀" + "а".repeat(n - 3) + " ";
    expect(parseRegister({ ...form, password }).password).toBe(password);
  },
);
it.each(["😀".repeat(14), "я".repeat(129), "x".repeat(15) + "\ud800"])(
  "rejects invalid registration password %#",
  (password) => {
    expect(() => parseRegister({ ...form, password })).toThrow(
      expect.objectContaining({ code: "INVALID_DATA" }),
    );
  },
);
it("checks lengths after trimming nickname and preserves case", () => {
  const nickname = "😀".repeat(32);
  const email =
    "a".repeat(60) +
    "@" +
    "x".repeat(63) +
    "." +
    "y".repeat(63) +
    "." +
    "z".repeat(63) +
    ".a";
  expect(email.length).toBe(254);
  expect(
    parseRegister({ ...form, nickname: " " + nickname + " ", email }),
  ).toEqual({ ...form, nickname, email });
  expect(() => parseRegister({ ...form, nickname: nickname + "а" })).toThrow();
  expect(() => parseRegister({ ...form, email: email + "b" })).toThrow();
  expect(parseRegister({ ...form, nickname: "Я" }).nickname).toBe("Я");
});
it.each([
  { nickname: " " },
  { nickname: "a\nb" },
  { email: "a@b@c" },
  { email: "a..b@host.com" },
  { email: "x\n@site.org" },
  { nickname: "\0" },
  { role: "moderator" },
  { userId: "1" },
  { password: 3 },
])("rejects invalid fields %#", (extra) => {
  expect(() => parseRegister({ ...form, ...extra })).toThrow();
});
it.each(["\u200B", " \u200D\uFE0F ", "\u0301", "\u3164", "\u2800"])(
  "rejects a nickname without a visible base character %#",
  (nickname) => {
    expect(() => parseRegister({ ...form, nickname })).toThrow(
      expect.objectContaining({ code: "INVALID_DATA", field: "nickname" }),
    );
  },
);
it.each(["👩🏽‍💻", "🏳️‍🌈", "И\u0306", "猫", "أحمد"])(
  "preserves Unicode nickname %s",
  (nickname) => {
    expect(parseRegister({ ...form, nickname }).nickname).toBe(nickname);
  },
);
it("validates the login shape separately", () => {
  expect(() => parseLogin(form)).toThrow();
  expect(parseLogin({ email: form.email, password: "x" }).password).toBe("x");
});
it("salts identical passwords independently and fails closed on malformed hashes", async () => {
  const password = "ю😀 ".repeat(6);
  const hash = await hashPassword(password);
  expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  expect(hash === (await hashPassword(password))).toBe(false);
  expect(await verifyPassword(password, hash)).toBe(true);
  expect(await verifyPassword(password.trim(), hash)).toBe(false);
  expect(await verifyPassword(password, "broken")).toBe(false);
  expect(
    await verifyPassword(password, hash.replace("19456", "999999999")),
  ).toBe(false);
});
it("separates quotas by action and expires the sliding window", () => {
  let now = 0;
  const limits = createLimits(() => now);
  for (let i = 0; i < 10; i++) expect(limits.register("ip")).toBe(0);
  expect(limits.register("ip")).toBe(900);
  expect(limits.register("other")).toBe(0);
  for (let i = 0; i < 30; i++) expect(limits.login("ip", String(i))).toBe(0);
  expect(limits.login("ip", "fresh")).toBe(900);
  now = 899999;
  expect(limits.register("ip")).toBe(1);
  now++;
  expect(limits.register("ip")).toBe(0);
  expect(limits.login("ip", "fresh")).toBe(0);
});
it("waits for the later of two limits without charging blocked IPs to another login", () => {
  let now = 0;
  const limits = createLimits(() => now);
  for (let i = 0; i < 30; i++) limits.login("ip", String(i));
  now = 600_000;
  for (let i = 0; i < 10; i++) limits.login("other", "target");
  expect(limits.login("ip", "target")).toBe(900);
  for (let i = 0; i < 10; i++) expect(limits.login("ip", "fresh")).toBe(300);
  expect(limits.login("other", "fresh")).toBe(0);
  now = 1_499_999;
  expect(limits.login("ip", "target")).toBe(1);
  now++;
  expect(limits.login("ip", "target")).toBe(0);
});
it("waits for the IP when the login will become available first", () => {
  let now = 0;
  const limits = createLimits(() => now);
  for (let i = 0; i < 10; i++) limits.login("other", "target");
  now = 600_000;
  for (let i = 0; i < 30; i++) limits.login("ip", String(i));
  expect(limits.login("ip", "target")).toBe(900);
});
it("includes the 30th IP attempt when the login is already blocked", () => {
  let now = 0;
  const limits = createLimits(() => now);
  for (let i = 0; i < 10; i++) expect(limits.login("other", "target")).toBe(0);
  now = 600_000;
  for (let i = 0; i < 28; i++) expect(limits.login("ip", String(i))).toBe(0);
  expect(limits.login("ip", "target")).toBe(300);
  expect(limits.login("ip", "target")).toBe(900);
  now = 900_000;
  expect(limits.login("ip", "target")).toBe(600);
  now = 1_500_000;
  expect(limits.login("ip", "target")).toBe(0);
});
it("counts the same login across addresses", () => {
  const limits = createLimits();
  for (let i = 0; i < 10; i++) expect(limits.login(String(i), "key")).toBe(0);
  expect(limits.login("other", "key")).toBeGreaterThan(0);
});
it("rejects missing sessions and distinguishes member from moderator", () => {
  const req = {} as Request;
  const res = { locals: {} } as Response;
  const next = () => {};
  for (const guard of [
    requireAuth,
    requireSession,
    requireModerator,
    requireCsrf,
  ]) {
    expect(() => guard(req, res, next)).toThrow(
      expect.objectContaining({ code: "AUTH_REQUIRED" }),
    );
  }
  res.locals.session = { authenticated: false, expiresAt: new Date() };
  expect(() => requireAuth(req, res, next)).toThrow(
    expect.objectContaining({ code: "AUTH_REQUIRED" }),
  );
  res.locals.session = {
    authenticated: true,
    userId: "1",
    role: "member",
    expiresAt: new Date(),
  };
  expect(() => requireModerator(req, res, next)).toThrow(
    expect.objectContaining({ code: "FORBIDDEN" }),
  );
  res.locals.session.role = "moderator";
  let passed = false;
  requireModerator(req, res, () => {
    passed = true;
  });
  expect(passed).toBe(true);
});
