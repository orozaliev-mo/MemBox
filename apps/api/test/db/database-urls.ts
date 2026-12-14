// Статическая проверка адресов рабочей и тестовой БД. Фактическое
// подключение и имя базы дополнительно проверяет test-database.ts.

export class DatabaseConfigError extends Error {
  override name = "DatabaseConfigError";
}

export interface DatabaseUrls {
  workingUrl: string;
  testUrl: string;
  workingDatabase: string;
  testDatabase: string;
  /** Обе базы указывают на один и тот же адрес сервера. */
  sameServer: boolean;
}

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const PROTOCOLS = new Set(["postgresql:", "postgres:"]);
// Имя подставляется в SQL как идентификатор, поэтому допускаем только
// строчные латинские буквы, цифры и подчёркивание.
const TEST_NAME = /^[a-z_][a-z0-9_]*_test$/;
const ANY_NAME = /^[a-z_][a-z0-9_]*$/;
// PostgreSQL по умолчанию (NAMEDATALEN = 64) молча усекает идентификаторы
// до 63 байт, и два разных длинных имени ведут в одну базу.
export const MAX_DATABASE_NAME_BYTES = 63;

function assertNameLength(variable: string, name: string): void {
  if (Buffer.byteLength(name, "utf8") > MAX_DATABASE_NAME_BYTES) {
    throw new DatabaseConfigError(
      `Имя базы в ${variable} длиннее ${MAX_DATABASE_NAME_BYTES} байт: PostgreSQL усечёт его`,
    );
  }
}

function parse(variable: string, value: string | undefined): URL {
  if (!value?.trim()) {
    throw new DatabaseConfigError(`Не задана переменная ${variable}`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new DatabaseConfigError(`${variable} не является корректным URL`);
  }
  if (!PROTOCOLS.has(url.protocol)) {
    throw new DatabaseConfigError(
      `${variable} должна использовать схему postgresql://`,
    );
  }
  // Prisma CLI и драйвер pg разбирают параметры запроса по-разному:
  // например, ?port= и ?host= меняют сервер только для Prisma Client.
  // Поэтому адрес задаётся одними хостом, портом, пользователем и базой.
  if (/[?#]/.test(url.href)) {
    throw new DatabaseConfigError(
      `${variable} не должна содержать параметры запроса или фрагмент: укажите хост, порт и базу в самом адресе`,
    );
  }
  return url;
}

function databaseName(url: URL): string {
  return url.pathname.replace(/^\//, "");
}

export function parseDatabaseUrls(
  env: Record<string, string | undefined>,
): DatabaseUrls {
  const test = parse("TEST_DATABASE_URL", env.TEST_DATABASE_URL);
  const working = parse("DATABASE_URL", env.DATABASE_URL);
  const testDatabase = databaseName(test);
  const workingDatabase = databaseName(working);

  assertNameLength("TEST_DATABASE_URL", testDatabase);
  assertNameLength("DATABASE_URL", workingDatabase);
  if (!TEST_NAME.test(testDatabase)) {
    throw new DatabaseConfigError(
      "Имя тестовой базы в TEST_DATABASE_URL должно состоять из a-z, 0-9, _ и оканчиваться на _test",
    );
  }
  if (!ANY_NAME.test(workingDatabase)) {
    throw new DatabaseConfigError(
      "Имя рабочей базы в DATABASE_URL должно состоять из a-z, 0-9 и _",
    );
  }
  if (testDatabase === workingDatabase) {
    throw new DatabaseConfigError(
      "Имя базы в TEST_DATABASE_URL совпадает с DATABASE_URL",
    );
  }
  if (!LOCAL_HOSTS.has(test.hostname)) {
    throw new DatabaseConfigError(
      "TEST_DATABASE_URL должна указывать на локальный сервер 127.0.0.1, localhost или [::1]",
    );
  }

  return {
    workingUrl: working.href,
    testUrl: test.href,
    workingDatabase,
    testDatabase,
    sameServer: working.host === test.host,
  };
}
