// Подготовка и ограждение тестовой БД. Статическая проверка адресов не
// доказывает, что соединение попадёт в нужную базу, поэтому каждое
// утверждение проверяется запросом к фактическому подключению: имя базы
// через current_database() и отметка базы через COMMENT ON DATABASE.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadEnvFile } from "node:process";
import {
  DatabaseConfigError,
  parseDatabaseUrls,
  type DatabaseUrls,
} from "./database-urls.ts";
import { repoRoot, runPrismaSql } from "./prisma-sql.ts";

/** Отметка, которую получает только подготовленная тестовая база. */
export const TEST_DATABASE_MARK = "membox-test-database";

const currentMark = `shobj_description(
  (SELECT oid FROM pg_database WHERE datname = current_database()),
  'pg_database'
)`;

export class TestDatabaseGuardError extends Error {
  override name = "TestDatabaseGuardError";
}

/** Читает корневой .env, если он есть; заданные переменные не перезаписываются. */
export function loadDatabaseUrls(): DatabaseUrls {
  const envFile = join(repoRoot, ".env");
  if (existsSync(envFile)) loadEnvFile(envFile);
  return parseDatabaseUrls(process.env);
}

function execute(url: string, sql: string, failure: string): void {
  const result = runPrismaSql(url, sql);
  if (!result.ok) {
    throw new TestDatabaseGuardError(`${failure}\n${result.output.trim()}`);
  }
}

/** Рабочее подключение не должно вести в тестовую или отмеченную базу. */
function assertWorkingDatabase(urls: DatabaseUrls): void {
  execute(
    urls.workingUrl,
    `DO $$ BEGIN
       IF current_database() = '${urls.testDatabase}' THEN
         RAISE EXCEPTION 'MEMBOX_GUARD: DATABASE_URL ведёт в тестовую базу';
       END IF;
       IF ${currentMark} IS NOT DISTINCT FROM '${TEST_DATABASE_MARK}' THEN
         RAISE EXCEPTION 'MEMBOX_GUARD: DATABASE_URL ведёт в отмеченную тестовую базу';
       END IF;
     END $$;`,
    "Рабочее подключение не прошло проверку ограждения",
  );
}

/**
 * Проверяет, что TEST_DATABASE_URL фактически ведёт в подготовленную
 * тестовую базу, а DATABASE_URL — в другую базу.
 */
export function assertTestDatabase(urls: DatabaseUrls): void {
  assertWorkingDatabase(urls);
  execute(
    urls.testUrl,
    `DO $$ BEGIN
       IF current_database() <> '${urls.testDatabase}' THEN
         RAISE EXCEPTION 'MEMBOX_GUARD: подключение ведёт не в базу ${urls.testDatabase}';
       END IF;
       IF ${currentMark} IS DISTINCT FROM '${TEST_DATABASE_MARK}' THEN
         RAISE EXCEPTION 'MEMBOX_GUARD: база не отмечена как тестовая, выполните db:test:setup';
       END IF;
     END $$;`,
    "Тестовое подключение не прошло проверку ограждения",
  );
}

const MISSING_MARKER = "MEMBOX_DB_MISSING";

/**
 * Проверяет наличие тестовой базы в pg_database через рабочее подключение.
 * Отсутствие распознаётся по собственному маркеру исключения, а не по коду
 * ошибки Prisma.
 */
function testDatabaseExists(urls: DatabaseUrls): boolean {
  const result = runPrismaSql(
    urls.workingUrl,
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${urls.testDatabase}') THEN
         RAISE EXCEPTION '${MISSING_MARKER}';
       END IF;
     END $$;`,
  );
  if (result.ok) return true;
  if (result.output.includes(MISSING_MARKER)) return false;
  throw new TestDatabaseGuardError(
    `Не удалось проверить наличие тестовой базы\n${result.output.trim()}`,
  );
}

/**
 * Идемпотентно создаёт тестовую базу на сервере рабочей БД, отмечает её и
 * проверяет ограждение. Повторный запуск не меняет существующую базу.
 */
export function ensureTestDatabase(urls: DatabaseUrls): void {
  if (!urls.sameServer) {
    throw new DatabaseConfigError(
      "DATABASE_URL и TEST_DATABASE_URL указывают на разные адреса сервера. Создайте тестовую базу вручную или используйте один адрес.",
    );
  }
  assertWorkingDatabase(urls);

  if (!testDatabaseExists(urls)) {
    // CREATE DATABASE нельзя выполнить в DO или транзакции, поэтому он
    // отправляется отдельным вызовом и единственным оператором.
    const created = runPrismaSql(
      urls.workingUrl,
      `CREATE DATABASE "${urls.testDatabase}";`,
    );
    // Код ошибки Prisma не используется: если базу одновременно создал
    // другой запуск, повторная проверка по pg_database это подтвердит.
    if (!created.ok && !testDatabaseExists(urls)) {
      throw new TestDatabaseGuardError(
        `Не удалось создать тестовую базу\n${created.output.trim()}`,
      );
    }
  }

  execute(
    urls.workingUrl,
    `COMMENT ON DATABASE "${urls.testDatabase}" IS '${TEST_DATABASE_MARK}';`,
    "Не удалось отметить тестовую базу",
  );
  assertTestDatabase(urls);
}
