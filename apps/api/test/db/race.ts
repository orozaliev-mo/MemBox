// Гонка двух вставок через независимые подключения временной базы.
import type { PrismaClient } from "../../src/db/client.ts";
import { sqlState, type MigratedDatabase } from "./migrated-database.ts";

/** Ждёт, пока блокировку ожидают не меньше `expected` запросов базы. */
export async function waitForLockWait(
  observer: PrismaClient,
  expected = 1,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [row] = await observer.$queryRawUnsafe<{ waiting: number }[]>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if ((row?.waiting ?? 0) >= expected) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Вторая вставка не ждала блокировку первичного ключа");
}

/**
 * Первая транзакция вставляет строку и держит её незафиксированной;
 * вторая на отдельном подключении ждёт блокировку ключа. Возвращает
 * SQLSTATE второй вставки и число затронутых ею строк.
 */
export async function race(
  database: MigratedDatabase,
  sql: string,
  secondSql = sql,
): Promise<{ state: string | undefined; affected: number | undefined }> {
  const one = await database.client();
  const two = await database.client();
  const observer = await database.client();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let inserted!: () => void;
  const insertedFirst = new Promise<void>((resolve) => (inserted = resolve));

  const first = one.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(sql);
      inserted();
      await gate;
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
  // Ошибка первой вставки сразу завершает тест, а не ждёт тайм-аута.
  await Promise.race([insertedFirst, first]);
  const second = two.$executeRawUnsafe(secondSql).then(
    (affected) => ({ state: undefined, affected }),
    (error: unknown) => ({ state: sqlState(error), affected: undefined }),
  );
  try {
    await waitForLockWait(observer);
  } finally {
    release();
    await first;
    await second;
  }
  return second;
}
