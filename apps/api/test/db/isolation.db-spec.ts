import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createCleanup } from "./cleanup.ts";
import setupTestDatabase from "./global-setup.ts";
import { runPrismaSql } from "./prisma-sql.ts";
import {
  assertTestDatabase,
  ensureTestDatabase,
  loadDatabaseUrls,
  TEST_DATABASE_MARK,
} from "./test-database.ts";

const urls = loadDatabaseUrls();
const suffix = randomBytes(4).toString("hex");
const cleanup = createCleanup();
// Ресурсы регистрируются для удаления только после подтверждённого создания.
afterAll(() => cleanup.run());

function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.href;
}

function urlsFor(name: string) {
  return {
    ...urls,
    testUrl: withDatabase(urls.testUrl, name),
    testDatabase: name,
  };
}

function sql(url: string, statement: string) {
  return runPrismaSql(url, statement);
}

function dropDatabaseLater(name: string): void {
  cleanup.add(`база ${name}`, () =>
    sql(urls.workingUrl, `DROP DATABASE IF EXISTS "${name}";`),
  );
}

function createOwnDatabase(name: string): void {
  expect(sql(urls.workingUrl, `CREATE DATABASE "${name}";`).ok).toBe(true);
  dropDatabaseLater(name);
}

/** Успешен, только если таблица находится в ожидаемом состоянии. */
function checkTable(
  url: string,
  table: string,
  expected: "present" | "absent",
) {
  const condition = expected === "present" ? "IS NULL" : "IS NOT NULL";
  return sql(
    url,
    `DO $$ BEGIN IF to_regclass('public."${table}"') ${condition} THEN RAISE EXCEPTION 'MEMBOX_CHECK: table is not ${expected}'; END IF; END $$;`,
  );
}

/** Успешен, только если комментарий базы равен ожидаемому. */
function checkComment(name: string, comment: string) {
  return sql(
    urls.workingUrl,
    `DO $$ BEGIN
       IF (SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname::text = '${name}'::text)
          IS DISTINCT FROM '${comment}' THEN
         RAISE EXCEPTION 'MEMBOX_CHECK: comment changed';
       END IF;
     END $$;`,
  );
}

function withEnv(name: string, value: string, action: () => void): void {
  const previous = process.env[name];
  process.env[name] = value;
  try {
    action();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

describe("подготовка тестовой БД", () => {
  it("существующую отмеченную базу только проверяет", () => {
    expect(ensureTestDatabase(urls)).toBe("existing");
    expect(checkComment(urls.testDatabase, TEST_DATABASE_MARK).ok).toBe(true);
  });

  it("создаёт отсутствующую базу, отмечает её и не пересоздаёт при повторе", () => {
    const fresh = `mb401_fresh_${suffix}_test`;
    const target = urlsFor(fresh);
    expect(sql(target.testUrl, "SELECT 1;").code).toBe("P1003");

    const outcome = ensureTestDatabase(target);
    if (outcome === "created") dropDatabaseLater(fresh);
    expect(outcome).toBe("created");
    expect(checkComment(fresh, TEST_DATABASE_MARK).ok).toBe(true);

    const probe = `mb401_keep_${suffix}`;
    expect(sql(target.testUrl, `CREATE TABLE "${probe}" (id int);`).ok).toBe(
      true,
    );
    expect(ensureTestDatabase(target)).toBe("existing");
    expect(checkTable(target.testUrl, probe, "present").ok).toBe(true);
  });

  it("отклоняет существующую базу без отметки и не меняет её", () => {
    const orphan = `mb401_orphan_${suffix}_test`;
    const target = urlsFor(orphan);
    createOwnDatabase(orphan);
    expect(
      sql(
        urls.workingUrl,
        `COMMENT ON DATABASE "${orphan}" IS 'foreign comment';`,
      ).ok,
    ).toBe(true);
    expect(
      sql(
        target.testUrl,
        "CREATE TABLE control (v text); INSERT INTO control VALUES ('keep');",
      ).ok,
    ).toBe(true);
    const controlIntact = () =>
      sql(
        target.testUrl,
        "DO $$ BEGIN IF (SELECT count(*) FROM control WHERE v = 'keep') <> 1 THEN RAISE EXCEPTION 'MEMBOX_CHECK: control changed'; END IF; END $$;",
      ).ok;

    expect(() => ensureTestDatabase(target)).toThrow(/без отметки/);

    const wrongPassword = new URL(target.testUrl);
    wrongPassword.password = "wrong-password";
    expect(() =>
      ensureTestDatabase({ ...target, testUrl: wrongPassword.href }),
    ).toThrow(/без отметки/);

    withEnv("TEST_DATABASE_URL", target.testUrl, () => {
      expect(() => setupTestDatabase()).toThrow(/без отметки/);
    });

    expect(checkComment(orphan, "foreign comment").ok).toBe(true);
    expect(controlIntact()).toBe(true);
  });
});

describe("изоляция тестовой БД", () => {
  it("объект тестовой базы не виден в рабочей", () => {
    const probe = `mb401_isolation_probe_${suffix}`;
    expect(sql(urls.testUrl, `CREATE TABLE "${probe}" (id int);`).ok).toBe(
      true,
    );
    cleanup.add(`таблица ${probe}`, () =>
      sql(urls.testUrl, `DROP TABLE IF EXISTS "${probe}";`),
    );
    // Отсутствие подтверждается успешным запросом, а не любой ошибкой.
    expect(checkTable(urls.testUrl, probe, "present").ok).toBe(true);
    expect(checkTable(urls.workingUrl, probe, "absent").ok).toBe(true);
  });

  it("ошибка подключения не считается отсутствием таблицы", () => {
    const unreachable = new URL(urls.workingUrl);
    unreachable.port = "1";
    const result = checkTable(unreachable.href, "any_table", "absent");
    expect(result.ok).toBe(false);
    expect(result.code).toBe("P1001");
  });

  it("сравнивает имя базы как текст без усечения до 63 байт", () => {
    const prefix = `mb401_n63_${suffix}_`;
    const name63 = `${prefix}${"a".repeat(63 - prefix.length - 5)}_test`;
    expect(name63).toHaveLength(63);
    const outcome = ensureTestDatabase(urlsFor(name63));
    if (outcome === "created") dropDatabaseLater(name63);
    expect(outcome).toBe("created");

    // Сервер усечёт длинное имя и подключит к name63; ограждение должно
    // заметить расхождение имён.
    const longer = `${name63}_extra`;
    expect(() => assertTestDatabase(urlsFor(longer))).toThrow(/MEMBOX_GUARD/);
  });

  it("ограждение отклоняет рабочую базу, указанную как тестовая", () => {
    // Обходим статическую проверку имён и передаём имя рабочей базы как
    // тестовое. Отказ даёт проверка имени в assertWorkingDatabase: рабочее
    // подключение возвращает current_database(), равное ожидаемому имени
    // тестовой базы. Проверку отметки покрывает тест базы без отметки ниже.
    expect(() =>
      assertTestDatabase({
        ...urls,
        testUrl: urls.workingUrl,
        testDatabase: urls.workingDatabase,
      }),
    ).toThrow(/MEMBOX_GUARD/);
  });

  it("ограждение отклоняет DATABASE_URL, указывающую на тестовую базу", () => {
    expect(() =>
      assertTestDatabase({ ...urls, workingUrl: urls.testUrl }),
    ).toThrow(/MEMBOX_GUARD/);
  });

  it("ограждение отклоняет базу с суффиксом _test без отметки", () => {
    const unmarked = `mb401_unmarked_${suffix}_test`;
    createOwnDatabase(unmarked);
    expect(() => assertTestDatabase(urlsFor(unmarked))).toThrow(/MEMBOX_GUARD/);
  });
});
