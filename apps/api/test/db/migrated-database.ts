// Временная отмеченная тестовая база с применёнными миграциями. Каждая база
// создаётся через ограждение MB-401 и удаляется в конце файла тестов.
import { randomBytes } from "node:crypto";
import { createPrismaClient, type PrismaClient } from "../../src/db/client.ts";
import { createCleanup } from "./cleanup.ts";
import { runPrismaSql } from "./prisma-sql.ts";
import {
  ensureTestDatabase,
  loadDatabaseUrls,
  migrateTestDatabase,
} from "./test-database.ts";
import type { DatabaseUrls } from "./database-urls.ts";

export interface MigratedDatabase {
  urls: DatabaseUrls;
  /** Создаёт клиент к временной базе; он закрывается в drop(). */
  client(): PrismaClient;
  /** Закрывает клиенты и удаляет базу; бросает ошибку при неудаче. */
  drop(): Promise<void>;
}

export function createMigratedDatabase(label: string): MigratedDatabase {
  const base = loadDatabaseUrls();
  const name = `mb402_${label}_${randomBytes(4).toString("hex")}_test`;
  const testUrl = new URL(base.testUrl);
  testUrl.pathname = `/${name}`;
  const urls = { ...base, testUrl: testUrl.href, testDatabase: name };

  const cleanup = createCleanup();
  const clients: PrismaClient[] = [];
  const outcome = ensureTestDatabase(urls);
  if (outcome !== "created") {
    throw new Error(`База ${name} уже существовала, тест её не трогает`);
  }
  cleanup.add(`база ${name}`, () =>
    runPrismaSql(urls.workingUrl, `DROP DATABASE IF EXISTS "${name}";`),
  );
  try {
    migrateTestDatabase(urls);
  } catch (error) {
    // Без этого созданная база осталась бы на сервере: drop() ещё недоступен.
    try {
      cleanup.run();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Миграция и удаление временной базы не удались",
        { cause: cleanupError },
      );
    }
    throw error;
  }

  return {
    urls,
    client() {
      const client = createPrismaClient(urls.testUrl);
      clients.push(client);
      return client;
    },
    async drop() {
      const failures: string[] = [];
      for (const client of clients.splice(0)) {
        try {
          await client.$disconnect();
        } catch (error) {
          failures.push(String(error));
        }
      }
      cleanup.run();
      if (failures.length > 0) {
        throw new Error(`Не удалось закрыть клиенты:\n${failures.join("\n")}`);
      }
    },
  };
}

/**
 * Код SQLSTATE PostgreSQL из ошибки Prisma Client. Драйверный адаптер кладёт
 * его в `originalCode`; собственные коды Prisma вида P2010 пропускаются.
 */
export function sqlState(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  const queue: unknown[] = [error];
  while (queue.length > 0) {
    const item = queue.shift();
    if (!item || typeof item !== "object" || seen.has(item)) continue;
    seen.add(item);
    const value = (item as { originalCode?: unknown }).originalCode;
    if (typeof value === "string" && /^[0-9A-Z]{5}$/.test(value)) return value;
    for (const nested of Object.values(item)) {
      if (nested && typeof nested === "object") queue.push(nested);
    }
    if ("cause" in item) queue.push((item as { cause: unknown }).cause);
  }
  return undefined;
}

/** Ожидает отказ PostgreSQL с указанным SQLSTATE. */
export async function expectSqlState(
  action: Promise<unknown>,
  state: string,
): Promise<void> {
  let error: unknown;
  try {
    await action;
  } catch (caught) {
    error = caught;
  }
  if (error === undefined) {
    throw new Error(`Ожидался отказ PostgreSQL ${state}, запрос выполнен`);
  }
  const actual = sqlState(error);
  if (actual !== state) {
    throw new Error(
      `Ожидался SQLSTATE ${state}, получен ${actual ?? "неизвестный"}: ${String(error)}`,
      { cause: error },
    );
  }
}
