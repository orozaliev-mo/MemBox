// Временная отмеченная тестовая база с применёнными миграциями. Каждая база
// создаётся через ограждение MB-401 и удаляется в конце файла тестов.
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrismaClient } from "../../src/db/client.ts";
import { createCleanup } from "./cleanup.ts";
import { repoRoot, runPrismaSql, type SpawnPrisma } from "./prisma-sql.ts";
import { createTestClient } from "./test-client.ts";
import {
  ensureTestDatabase,
  loadDatabaseUrls,
  migrateTestDatabase,
} from "./test-database.ts";
import type { DatabaseUrls } from "./database-urls.ts";

export interface MigratedDatabase {
  urls: DatabaseUrls;
  /**
   * Создаёт клиент к временной базе с одним соединением, проверенным
   * ограждением; клиент закрывается в drop().
   */
  client(): Promise<PrismaClient>;
  /**
   * Закрывает клиенты и удаляет базу, выполняя все шаги. Любые отказы
   * сообщаются вместе в AggregateError.
   */
  drop(): Promise<void>;
}

export interface MigratedDatabaseOptions {
  /** Имя базы; по умолчанию случайное `mb402_<label>_<hex>_test`. */
  name?: string;
  /** Меняет тестовый адрес, например пароль, для проверки отказов. */
  testUrl?: (url: URL) => void;
  /** Запуск Prisma CLI; подменяется для имитации отказов. */
  spawn?: SpawnPrisma;
  /**
   * Применить только перечисленные миграции, например чтобы проверить
   * накат следующей миграции поверх данных. По умолчанию — все.
   */
  migrations?: readonly string[];
}

const MIGRATIONS_DIR = join(repoRoot, "apps/api/prisma/migrations");

/**
 * Применяет к проверенной тестовой базе только выбранные миграции: копирует
 * их во временный каталог с отдельной конфигурацией Prisma. Файлы
 * копируются побайтно, поэтому контрольные суммы совпадают с полной историей.
 */
function migrateSelected(urls: DatabaseUrls, names: readonly string[]): void {
  const dir = mkdtempSync(join(tmpdir(), "membox-migrations-"));
  try {
    const migrations = join(dir, "migrations");
    cpSync(
      join(MIGRATIONS_DIR, "migration_lock.toml"),
      join(migrations, "migration_lock.toml"),
    );
    for (const name of names) {
      cpSync(join(MIGRATIONS_DIR, name), join(migrations, name), {
        recursive: true,
      });
    }
    const config = join(dir, "prisma.config.mjs");
    // Адрес приходит из DATABASE_URL дочернего процесса, который задаёт
    // migrateTestDatabase после проверки ограждения.
    const schema = JSON.stringify(
      join(repoRoot, "apps/api/prisma/schema.prisma"),
    );
    writeFileSync(
      config,
      `export default {
  schema: ${schema},
  migrations: { path: ${JSON.stringify(migrations)} },
  datasource: { url: process.env.DATABASE_URL },
};
`,
    );
    migrateTestDatabase(urls, config);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function createMigratedDatabase(
  label: string,
  options: MigratedDatabaseOptions = {},
): MigratedDatabase {
  const base = loadDatabaseUrls();
  const name =
    options.name ?? `mb402_${label}_${randomBytes(4).toString("hex")}_test`;
  const testUrl = new URL(base.testUrl);
  testUrl.pathname = `/${name}`;
  options.testUrl?.(testUrl);
  const urls = { ...base, testUrl: testUrl.href, testDatabase: name };

  const cleanup = createCleanup();
  const clients: PrismaClient[] = [];
  try {
    // Удаление регистрируется сразу после подтверждённого CREATE DATABASE:
    // отказ отметки, проверки или миграции не оставит базу на сервере, а
    // базу, созданную не этим вызовом, очистка не тронет.
    const outcome = ensureTestDatabase(urls, {
      spawn: options.spawn,
      onCreated: () =>
        cleanup.add(`база ${name}`, () =>
          runPrismaSql(urls.workingUrl, `DROP DATABASE IF EXISTS "${name}";`),
        ),
    });
    if (outcome !== "created") {
      throw new Error(`База ${name} уже существовала, тест её не трогает`);
    }
    if (options.migrations) migrateSelected(urls, options.migrations);
    else migrateTestDatabase(urls);
  } catch (error) {
    try {
      cleanup.run();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Подготовка и удаление временной базы ${name} не удались`,
        { cause: cleanupError },
      );
    }
    throw error;
  }

  return {
    urls,
    async client() {
      const client = await createTestClient(urls.testUrl, name);
      clients.push(client);
      return client;
    },
    async drop() {
      const errors: unknown[] = [];
      const closed = await Promise.allSettled(
        clients.splice(0).map((client) => client.$disconnect()),
      );
      for (const result of closed) {
        if (result.status === "rejected") errors.push(result.reason);
      }
      try {
        cleanup.run();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length > 0) {
        throw new AggregateError(
          errors,
          `Очистка временной базы ${name} завершилась с ${errors.length} ошибк(ами)`,
          { cause: errors[0] },
        );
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
