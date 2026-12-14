import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { runPrismaSql } from "./prisma-sql.ts";
import {
  assertTestDatabase,
  ensureTestDatabase,
  loadDatabaseUrls,
} from "./test-database.ts";

const urls = loadDatabaseUrls();
const suffix = randomBytes(4).toString("hex");
const unmarked = `mb401_unmarked_${suffix}_test`;
const probe = `mb401_isolation_probe_${suffix}`;
const fresh = `mb401_fresh_${suffix}_test`;

function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.href;
}

afterAll(() => {
  runPrismaSql(urls.workingUrl, `DROP DATABASE IF EXISTS "${unmarked}";`);
  runPrismaSql(urls.workingUrl, `DROP DATABASE IF EXISTS "${fresh}";`);
  runPrismaSql(urls.testUrl, `DROP TABLE IF EXISTS "${probe}";`);
});

describe("изоляция тестовой БД", () => {
  it("создание тестовой базы идемпотентно", () => {
    expect(() => ensureTestDatabase(urls)).not.toThrow();
    expect(() => ensureTestDatabase(urls)).not.toThrow();
    expect(() => assertTestDatabase(urls)).not.toThrow();
  });

  it("создаёт отсутствующую базу и не пересоздаёт её при повторе", () => {
    const freshUrls = {
      ...urls,
      testUrl: withDatabase(urls.testUrl, fresh),
      testDatabase: fresh,
    };
    expect(runPrismaSql(freshUrls.testUrl, "SELECT 1;").code).toBe("P1003");
    expect(() => ensureTestDatabase(freshUrls)).not.toThrow();
    // Объект в новой базе переживает повторный запуск: база не пересоздаётся.
    expect(
      runPrismaSql(freshUrls.testUrl, `CREATE TABLE "${probe}" (id int);`).ok,
    ).toBe(true);
    expect(() => ensureTestDatabase(freshUrls)).not.toThrow();
    expect(
      runPrismaSql(
        freshUrls.testUrl,
        `DO $$ BEGIN IF to_regclass('public."${probe}"') IS NULL THEN RAISE EXCEPTION 'MEMBOX_CHECK: recreated'; END IF; END $$;`,
      ).ok,
    ).toBe(true);
  });

  it("объект тестовой базы не виден в рабочей", () => {
    expect(
      runPrismaSql(urls.testUrl, `CREATE TABLE "${probe}" (id int);`).ok,
    ).toBe(true);
    const visible = (url: string) =>
      runPrismaSql(
        url,
        `DO $$ BEGIN IF to_regclass('public."${probe}"') IS NULL THEN RAISE EXCEPTION 'MEMBOX_CHECK: absent'; END IF; END $$;`,
      ).ok;
    expect(visible(urls.testUrl)).toBe(true);
    expect(visible(urls.workingUrl)).toBe(false);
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
    expect(
      runPrismaSql(urls.workingUrl, `CREATE DATABASE "${unmarked}";`).ok,
    ).toBe(true);
    expect(() =>
      assertTestDatabase({
        ...urls,
        testUrl: withDatabase(urls.testUrl, unmarked),
        testDatabase: unmarked,
      }),
    ).toThrow(/MEMBOX_GUARD/);
  });
});
