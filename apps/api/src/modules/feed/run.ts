import type { DbTransaction } from "../../db/client.ts";
import { HttpError } from "../../http/errors.ts";

export async function activity(tx: DbTransaction, sessionEnd: Date) {
  const [stamp] = await tx.$queryRaw<
    { now: Date }[]
  >`SELECT clock_timestamp()::timestamptz(3) AS now`;
  const now = stamp!.now;
  if (now >= sessionEnd) throw new HttpError("AUTH_REQUIRED");
  return {
    lastActiveAt: now,
    expiresAt: new Date(
      Math.min(now.getTime() + 86_400_000, sessionEnd.getTime()),
    ),
  };
}

// Порядок блокировок у выдачи и записи просмотров одинаковый: сессия, затем лента.
export async function lockRun(
  tx: DbTransaction,
  id: string,
  tokenHash: Uint8Array,
  sessionEnd: Date,
) {
  const [run] = await tx.$queryRaw<
    { expires_at: Date; next_page: number; continuation: unknown }[]
  >`
 SELECT expires_at,next_page,continuation FROM feed_run
 WHERE id=${id}::uuid AND session_hash=${tokenHash} FOR UPDATE`;
  if (!run) throw new HttpError("NOT_FOUND");
  // Срок проверяем по часам БД после ожидания блокировки.
  const times = await activity(tx, sessionEnd);
  if (times.lastActiveAt >= run.expires_at) throw new HttpError("RUN_EXPIRED");
  return {
    nextPage: run.next_page,
    continuation: run.continuation,
    expiresAt: run.expires_at,
    times,
  };
}
