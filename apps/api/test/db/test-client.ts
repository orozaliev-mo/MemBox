// Prisma Client для тестовых баз. Ограждение MB-401 проверяет подключение
// через Prisma CLI, но запись идёт через драйвер pg. Поэтому перед записью
// фактическое подключение самого клиента проверяется ещё раз: имя базы через
// current_database() и отметка базы через COMMENT ON DATABASE (TL-1).
import { seedCatalog, type SeedOutcome } from "../../src/db/catalog.ts";
import {
  createPrismaClient,
  type Db,
  type DbTransaction,
  type PrismaClient,
} from "../../src/db/client.ts";
import type { DatabaseUrls } from "./database-urls.ts";
import {
  TEST_DATABASE_MARK,
  TestDatabaseGuardError,
  assertTestDatabase,
} from "./test-database.ts";

/** Бросает ошибку, если подключение клиента ведёт не в отмеченную базу. */
export async function assertClientTestDatabase(
  db: Db,
  expectedDatabase: string,
): Promise<void> {
  const [row] = await db.$queryRaw<{ name: string; mark: string | null }[]>`
    SELECT current_database()::text AS name,
           shobj_description(
             (SELECT oid FROM pg_database
               WHERE datname::text = current_database()::text),
             'pg_database') AS mark`;
  if (row?.name !== expectedDatabase) {
    throw new TestDatabaseGuardError(
      `MEMBOX_GUARD: Prisma Client подключён не к базе ${expectedDatabase}`,
    );
  }
  if (row.mark !== TEST_DATABASE_MARK) {
    throw new TestDatabaseGuardError(
      `MEMBOX_GUARD: база ${expectedDatabase}, к которой подключён Prisma Client, не отмечена как тестовая`,
    );
  }
}

/**
 * Клиент тестовой базы с одним соединением, проверенным перед возвратом.
 * Пул из одного соединения гарантирует, что последующие запросы идут по
 * тому же проверенному соединению или его повтору с теми же параметрами.
 */
export async function createTestClient(
  url: string,
  expectedDatabase: string,
): Promise<PrismaClient> {
  const client = createPrismaClient(url, { max: 1 });
  try {
    await assertClientTestDatabase(client, expectedDatabase);
  } catch (error) {
    await client.$disconnect();
    throw error;
  }
  return client;
}

/**
 * Выполняет запись в тестовую БД. Ограждение CLI, проверка подключения
 * клиента и запись выполняются в одной транзакции на одном соединении.
 * `client` передают только тесты, чтобы имитировать расхождение адресов;
 * переданный клиент закрывается здесь же.
 */
export async function writeTestDatabase<T>(
  urls: DatabaseUrls,
  write: (tx: DbTransaction) => Promise<T>,
  client: PrismaClient = createPrismaClient(urls.testUrl, { max: 1 }),
): Promise<T> {
  try {
    assertTestDatabase(urls);
    return await client.$transaction(async (tx) => {
      await assertClientTestDatabase(tx, urls.testDatabase);
      return write(tx);
    });
  } finally {
    await client.$disconnect();
  }
}

/** Заполняет справочник тестовой БД. */
export function seedTestCatalog(
  urls: DatabaseUrls,
  client?: PrismaClient,
): Promise<SeedOutcome> {
  return writeTestDatabase(urls, seedCatalog, client);
}
