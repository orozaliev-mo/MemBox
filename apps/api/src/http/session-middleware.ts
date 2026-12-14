import type { RequestHandler, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import {
  getPrisma,
  type DbTransaction,
  type PrismaClient,
} from "../db/client.ts";
import {
  cookieHash,
  context,
  csrfToken,
  findSession,
  type SessionRow,
} from "../modules/accounts/session.ts";
import { HttpError } from "./errors.ts";

const sessions = new WeakMap<Response, SessionRow>();
export function sessionLoader(client: () => PrismaClient): RequestHandler {
  return async (req, res, next) => {
    const hash = cookieHash(req);
    const row = hash && (await findSession(client(), hash));
    if (row) {
      sessions.set(res, row);
      res.locals.session = context(row);
    }
    next();
  };
}
export const loadSession = sessionLoader(getPrisma);

export const requireSession: RequestHandler = (_req, res, next) => {
  if (!res.locals.session) throw new HttpError("AUTH_REQUIRED");
  next();
};
export const requireAuth: RequestHandler = (_req, res, next) => {
  if (!res.locals.session?.authenticated) throw new HttpError("AUTH_REQUIRED");
  next();
};
export const requireModerator: RequestHandler = (_req, res, next) => {
  const session = res.locals.session;
  if (!session?.authenticated) throw new HttpError("AUTH_REQUIRED");
  if (session.role !== "moderator") throw new HttpError("FORBIDDEN");
  next();
};
export const requireCsrf: RequestHandler = (req, res, next) => {
  const row = sessions.get(res);
  if (!row) throw new HttpError("AUTH_REQUIRED");
  const expected = Buffer.from(csrfToken(row));
  const supplied = Buffer.from(req.get("X-CSRF-Token") ?? "");
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(expected, supplied)
  )
    throw new HttpError("FORBIDDEN");
  next();
};

// Блокировка сохраняется до завершения транзакции вызывающего модуля.
// Проверяем срок и роль после ожидания блокировки.
export async function withActiveSession(tx: DbTransaction, res: Response) {
  const row = sessions.get(res);
  if (!row) throw new HttpError("AUTH_REQUIRED");
  await tx.$queryRaw`SELECT 1 FROM session WHERE token_hash=${row.tokenHash} FOR UPDATE`;
  const current = await findSession(tx, row.tokenHash);
  if (!current || current.userId !== row.userId)
    throw new HttpError("AUTH_REQUIRED");
  if (current.role !== row.role) throw new HttpError("FORBIDDEN");
  return { session: context(current), tokenHash: row.tokenHash };
}
