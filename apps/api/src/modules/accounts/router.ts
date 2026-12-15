import { Router, type Response } from "express";
import type { PrismaClient } from "../../db/client.ts";
import { HttpError } from "../../http/errors.ts";
import { readJson } from "../../http/read-json.ts";
import {
  sessionLoader,
  requireSession,
  requireCsrf,
  withActiveSession,
} from "../../http/session-middleware.ts";
import { createLimits } from "./rate-limit.ts";
import { hashPassword, verifyPassword } from "./password.ts";
import { parseLogin, parseRegister } from "./validation.ts";
import {
  clearCookie,
  cookieHash,
  findSession,
  issueSession,
  sendSession,
} from "./session.ts";
import { createAccount, lookupLogin, revoke, rotate } from "./service.ts";

function checkLimit(res: Response, seconds: number) {
  if (seconds > 0) {
    res.set("Retry-After", String(seconds));
    throw new HttpError("RATE_LIMITED");
  }
}

export function accountsRouter(client: () => PrismaClient) {
  const router = Router();
  const limits = createLimits();
  const guards = [sessionLoader(client), requireSession, requireCsrf];

  router.get("/session", async (req, res) => {
    const db = client();
    const hash = cookieHash(req);
    const current = hash && (await findSession(db, hash));
    if (current) return sendSession(res, current);
    const guest = await issueSession(db, null);
    sendSession(res, guest.row, guest.token);
  });

  router.post("/accounts", ...guards, readJson, async (req, res) => {
    const { email, nickname, password } = parseRegister(req.body);
    checkLimit(res, limits.register(req.ip ?? "unknown"));
    const passwordHash = await hashPassword(password);
    const next = await client().$transaction(async (tx) => {
      const { tokenHash } = await withActiveSession(tx, res);
      const id = await createAccount(tx, email, nickname, passwordHash);
      return rotate(tx, tokenHash, id);
    });
    sendSession(res.status(201), next.row, next.token);
  });

  router.post("/session", ...guards, readJson, async (req, res) => {
    const { email, password } = parseLogin(req.body);
    const db = client();
    const account = await lookupLogin(db, email);
    checkLimit(res, limits.login(req.ip ?? "unknown", account.key));
    const verified = await verifyPassword(
      password,
      account.passwordHash ?? undefined,
    );
    const id = account.id;
    if (!verified || !id) throw new HttpError("AUTH_REQUIRED");
    const next = await db.$transaction(async (tx) => {
      const { tokenHash } = await withActiveSession(tx, res);
      return rotate(tx, tokenHash, id);
    });
    sendSession(res, next.row, next.token);
  });

  router.delete("/session", ...guards, async (_req, res) => {
    await client().$transaction(async (tx) => {
      const { tokenHash } = await withActiveSession(tx, res);
      await revoke(tx, tokenHash);
    });
    clearCookie(res);
    res.status(204).end();
  });
  return router;
}
