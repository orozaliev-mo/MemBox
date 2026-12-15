// Подготовка и ограждение тестовой БД. Статическая проверка адресов не
// доказывает, что соединение попадёт в нужную базу, поэтому каждое
// утверждение проверяется запросом к фактическому подключению: имя базы
// через current_database() и отметка базы через COMMENT ON DATABASE.
// Имена сравниваются как text: литерал, приведённый к типу name, молча
// усекается до 63 байт.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadEnvFile } from "node:process";
import {
  DatabaseConfigError,
  parseDatabaseUrls,
  type DatabaseUrls,
} from "./database-urls.ts";
import {
  repoRoot,
  runPrisma,
  runPrismaSql,
  type SpawnPrisma,
} from "./prisma-sql.ts";

/** Отметка, которую получает только база, созданная подготовкой. */
export const TEST_DATABASE_MARK = "membox-test-database";

const currentMark = `shobj_description(
  (SELECT oid FROM pg_database WHERE datname::text = current_database()::text),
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

function execute(
  url: string,
  sql: string,
  failure: string,
  spawn: SpawnPrisma,
): void {
  const result = runPrismaSql(url, sql, spawn);
  if (!result.ok) {
    throw new TestDatabaseGuardError(`${failure}\n${result.output.trim()}`);
  }
}

/** Рабочее подключение не должно вести в тестовую или отмеченную базу. */
function assertWorkingDatabase(urls: DatabaseUrls, spawn: SpawnPrisma): void {
  execute(
    urls.workingUrl,
    `DO $$ BEGIN
       IF current_database()::text = '${urls.testDatabase}'::text THEN
         RAISE EXCEPTION 'MEMBOX_GUARD: DATABASE_URL ведёт в тестовую базу';
       END IF;
       IF ${currentMark} IS NOT DISTINCT FROM '${TEST_DATABASE_MARK}' THEN
         RAISE EXCEPTION 'MEMBOX_GUARD: DATABASE_URL ведёт в отмеченную тестовую базу';
       END IF;
     END $$;`,
    "Рабочее подключение не прошло проверку ограждения",
    spawn,
  );
}

/**
 * Проверяет, что TEST_DATABASE_URL фактически ведёт в подготовленную
 * тестовую базу, а DATABASE_URL — в другую базу.
 */
export function assertTestDatabase(
  urls: DatabaseUrls,
  spawn: SpawnPrisma = spawnSync,
): void {
  assertWorkingDatabase(urls, spawn);
  execute(
    urls.testUrl,
    `DO $$ BEGIN
       IF current_database()::text <> '${urls.testDatabase}'::text THEN
         RAISE EXCEPTION 'MEMBOX_GUARD: подключение ведёт не в базу ${urls.testDatabase}';
       END IF;
       IF ${currentMark} IS DISTINCT FROM '${TEST_DATABASE_MARK}' THEN
         RAISE EXCEPTION 'MEMBOX_GUARD: база не отмечена как тестовая';
       END IF;
     END $$;`,
    "Тестовое подключение не прошло проверку ограждения",
    spawn,
  );
}

type DatabaseState = "missing" | "unmarked" | "marked";

const STATE_MARKERS = {
  missing: "MEMBOX_DB_MISSING",
  unmarked: "MEMBOX_DB_UNMARKED",
} as const;

/**
 * Определяет состояние тестовой базы по pg_database через рабочее
 * подключение, ничего не изменяя. Любой другой исход — безопасный отказ.
 */
function databaseState(urls: DatabaseUrls, spawn: SpawnPrisma): DatabaseState {
  const name = `'${urls.testDatabase}'::text`;
  const result = runPrismaSql(
    urls.workingUrl,
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_database WHERE datname::text = ${name}) THEN
         RAISE EXCEPTION '${STATE_MARKERS.missing}';
       END IF;
       IF (SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname::text = ${name})
          IS DISTINCT FROM '${TEST_DATABASE_MARK}' THEN
         RAISE EXCEPTION '${STATE_MARKERS.unmarked}';
       END IF;
     END $$;`,
    spawn,
  );
  if (result.ok) return "marked";
  if (result.output.includes(STATE_MARKERS.missing)) return "missing";
  if (result.output.includes(STATE_MARKERS.unmarked)) return "unmarked";
  throw new TestDatabaseGuardError(
    `Не удалось определить состояние тестовой базы\n${result.output.trim()}`,
  );
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function rejectUnmarked(urls: DatabaseUrls): never {
  throw new TestDatabaseGuardError(
    `MEMBOX_GUARD: база ${urls.testDatabase} уже существует без отметки тестовой базы. ` +
      "Подготовка не меняет чужие базы: укажите в TEST_DATABASE_URL другое имя.",
  );
}

/** Сколько ждать отметки базы, которую одновременно создаёт другой запуск. */
const CONCURRENT_ATTEMPTS = 20;
const CONCURRENT_DELAY_MS = 250;

export interface EnsureOptions {
  /**
   * Вызывается сразу после подтверждённого CREATE DATABASE, до отметки и
   * проверки. Владелец временной базы регистрирует здесь её удаление:
   * последующий отказ не оставит базу на сервере, а базу, созданную другим
   * процессом, вызов не получит.
   */
  onCreated?: () => void;
  /** Запуск Prisma CLI; в тестах подменяется для имитации отказов. */
  spawn?: SpawnPrisma;
}

/**
 * Создаёт отсутствующую тестовую базу и отмечает её. Существующую отмеченную
 * базу только проверяет, существующую без отметки отклоняет, ничего не
 * изменяя. Отметку получает лишь база, которую создал этот вызов.
 * Возвращает, была ли база создана сейчас.
 */
export function ensureTestDatabase(
  urls: DatabaseUrls,
  { onCreated, spawn = spawnSync }: EnsureOptions = {},
): "created" | "existing" {
  if (!urls.sameServer) {
    throw new DatabaseConfigError(
      "DATABASE_URL и TEST_DATABASE_URL должны указывать на один адрес сервера: тестовая база создаётся и проверяется через рабочее подключение.",
    );
  }
  assertWorkingDatabase(urls, spawn);

  const state = databaseState(urls, spawn);
  if (state === "unmarked") rejectUnmarked(urls);
  if (state === "marked") {
    assertTestDatabase(urls, spawn);
    return "existing";
  }

  // CREATE DATABASE нельзя выполнить в DO или транзакции, поэтому он
  // отправляется отдельным вызовом и единственным оператором.
  const created = runPrismaSql(
    urls.workingUrl,
    `CREATE DATABASE "${urls.testDatabase}";`,
    spawn,
  );
  if (created.ok) {
    onCreated?.();
    execute(
      urls.workingUrl,
      `COMMENT ON DATABASE "${urls.testDatabase}" IS '${TEST_DATABASE_MARK}';`,
      `База ${urls.testDatabase} создана, но не отмечена. Удалите её вручную или повторите подготовку с другим именем.`,
      spawn,
    );
    assertTestDatabase(urls, spawn);
    return "created";
  }

  // Создание не подтверждено. Возможно, базу одновременно создаёт другой
  // запуск: ждём его отметку, но сами базу не отмечаем.
  for (let attempt = 0; attempt < CONCURRENT_ATTEMPTS; attempt += 1) {
    const current = databaseState(urls, spawn);
    if (current === "marked") {
      assertTestDatabase(urls, spawn);
      return "existing";
    }
    if (current === "missing") break;
    sleep(CONCURRENT_DELAY_MS);
  }
  throw new TestDatabaseGuardError(
    `Не удалось подтвердить создание тестовой базы ${urls.testDatabase}; база не изменялась\n${created.output.trim()}`,
  );
}

/**
 * Применяет миграции к тестовой базе командой `prisma migrate deploy`.
 * Сначала заново проверяет ограждение фактического подключения: миграции
 * никогда не применяются к базе, которая не прошла assertTestDatabase.
 * `config` — другая конфигурация Prisma, например с частью истории миграций.
 */
export function migrateTestDatabase(urls: DatabaseUrls, config?: string): void {
  assertTestDatabase(urls);
  const result = runPrisma(
    urls.testUrl,
    ["migrate", "deploy"],
    "",
    spawnSync,
    config,
  );
  if (!result.ok) {
    throw new TestDatabaseGuardError(
      `Не удалось применить миграции к ${urls.testDatabase}\n${result.output.trim()}`,
    );
  }
}
