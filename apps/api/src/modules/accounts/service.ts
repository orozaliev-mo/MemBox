import type { Db, DbTransaction } from "../../db/client.ts";
import { HttpError } from "../../http/errors.ts";
import { issueSession } from "./session.ts";

interface LoginRow {
  key: string;
  id: string | null;
  passwordHash: string | null;
}

export async function lookupLogin(db: Db, email: string) {
  const [row] = await db.$queryRaw<LoginRow[]>`
 SELECT input.key, a.id, a.password_hash AS "passwordHash"
 FROM (SELECT canonical_key(${email}) AS key) input
 LEFT JOIN account a ON canonical_key(a.email)=input.key`;
  return row!;
}

export async function createAccount(
  tx: DbTransaction,
  email: string,
  nickname: string,
  hash: string,
) {
  // Уникальные индексы canonical_key разрешают гонку двух регистраций.
  const [account] = await tx.$queryRaw<{ id: string }[]>`
 INSERT INTO account (email,nickname,password_hash)
 VALUES (${email},${nickname},${hash})
 ON CONFLICT DO NOTHING RETURNING id`;
  if (!account) throw new HttpError("CONFLICT");
  return account.id;
}

export async function revoke(tx: DbTransaction, hash: Uint8Array) {
  const count =
    await tx.$executeRaw`DELETE FROM session WHERE token_hash=${hash} AND expires_at>clock_timestamp()`;
  if (count !== 1) throw new HttpError("AUTH_REQUIRED");
}

export async function rotate(
  tx: DbTransaction,
  hash: Uint8Array,
  userId: string,
) {
  await revoke(tx, hash);
  return issueSession(tx, userId);
}
