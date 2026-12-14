import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import type { Db } from "../../db/client.ts";
import type { SessionContext } from "../../http/session-context.ts";

export interface SessionRow {
  tokenHash: Uint8Array;
  csrfSecret: Uint8Array;
  expiresAt: Date;
  userId: string | null;
  nickname: string | null;
  role: "member" | "moderator" | null;
  interestsDone: boolean | null;
}

export function cookieHash(req: Request) {
  const cookies = req.headers.cookie
    ?.split(";")
    .map((c) => c.trim())
    .filter((c) => c.startsWith("mb_session="));
  if (cookies?.length !== 1) return;
  const token = cookies[0]!.slice("mb_session=".length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return;
  return digest(token);
}
function digest(token: string) {
  return createHash("sha256").update(token).digest();
}
export function csrfToken(row: SessionRow) {
  return createHmac("sha256", row.csrfSecret)
    .update("membox:csrf")
    .digest("base64url");
}
export function context(row: SessionRow): SessionContext {
  const expiresAt = row.expiresAt;
  if (!row.userId) return { authenticated: false, expiresAt };
  return {
    authenticated: true,
    expiresAt,
    userId: row.userId,
    role: row.role!,
  };
}

export async function findSession(db: Db, tokenHash: Uint8Array) {
  const [row] = await db.$queryRaw<SessionRow[]>`
 SELECT s.token_hash AS "tokenHash", s.csrf_secret AS "csrfSecret", s.expires_at AS "expiresAt",
 s.user_id AS "userId", a.nickname, a.role::text AS role, a.interests_done AS "interestsDone"
 FROM session s LEFT JOIN account a ON a.id=s.user_id
 WHERE s.token_hash=${tokenHash} AND s.expires_at>clock_timestamp()`;
  return row;
}

export async function issueSession(db: Db, userId: string | null) {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = digest(token);
  const secret = randomBytes(32);
  await db.$executeRaw`
 INSERT INTO session (token_hash,user_id,csrf_secret,issued_at,expires_at)
 SELECT ${tokenHash},${userId}::uuid,${secret},issued,issued+interval '168 hours'
 FROM (SELECT clock_timestamp()::timestamptz(3) AS issued) stamp`;
  const row = await findSession(db, tokenHash);
  if (!row) throw new Error("Сессия не создана");
  return { token, row };
}

function cookieOptions(req: Request) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: req.secure || process.env.NODE_ENV === "production",
  };
}

export function clearCookie(res: Response) {
  res.clearCookie("mb_session", cookieOptions(res.req));
}

export function sendSession(res: Response, row: SessionRow, token?: string) {
  if (token)
    res.cookie("mb_session", token, {
      ...cookieOptions(res.req),
      expires: row.expiresAt,
    });
  const common = {
    authenticated: row.userId !== null,
    expiresAt: row.expiresAt,
    csrfToken: csrfToken(row),
  };
  res.json(
    row.userId
      ? {
          ...common,
          user: { id: row.userId, nickname: row.nickname },
          role: row.role,
          interestsDone: row.interestsDone,
        }
      : common,
  );
}
