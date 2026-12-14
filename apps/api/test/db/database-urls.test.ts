import { describe, expect, it } from "vitest";
import { DatabaseConfigError, parseDatabaseUrls } from "./database-urls.ts";

const working = "postgresql://membox:s3cret@127.0.0.1:5432/membox";
const test = "postgresql://membox:s3cret@127.0.0.1:5432/membox_test";

function rejection(env: Record<string, string | undefined>): string {
  try {
    parseDatabaseUrls(env);
  } catch (error) {
    expect(error).toBeInstanceOf(DatabaseConfigError);
    return (error as Error).message;
  }
  throw new Error("Конфигурация неожиданно принята");
}

describe("конфигурация тестовой БД", () => {
  it("принимает отдельную локальную базу с суффиксом _test", () => {
    const urls = parseDatabaseUrls({
      DATABASE_URL: working,
      TEST_DATABASE_URL: test,
    });
    expect(urls.workingDatabase).toBe("membox");
    expect(urls.testDatabase).toBe("membox_test");
    expect(urls.testUrl).toBe(test);
    expect(urls.workingUrl).toBe(working);
  });

  it("требует TEST_DATABASE_URL и DATABASE_URL", () => {
    expect(rejection({ DATABASE_URL: working })).toMatch(/TEST_DATABASE_URL/);
    expect(rejection({ TEST_DATABASE_URL: test })).toMatch(/DATABASE_URL/);
    expect(
      rejection({ DATABASE_URL: working, TEST_DATABASE_URL: " " }),
    ).toMatch(/TEST_DATABASE_URL/);
  });

  it("отклоняет тестовый URL, совпадающий с рабочей базой", () => {
    expect(
      rejection({ DATABASE_URL: working, TEST_DATABASE_URL: working }),
    ).toMatch(/_test/);
    const sameName = "postgresql://other:pw@localhost:5432/membox_test";
    expect(
      rejection({ DATABASE_URL: test, TEST_DATABASE_URL: sameName }),
    ).toMatch(/совпадает/);
  });

  it("требует суффикс _test и безопасное имя базы", () => {
    for (const name of [
      "membox",
      "test",
      "membox_test2",
      "Membox_test",
      "a-b_test",
      "x%22_test",
    ]) {
      const url = `postgresql://membox:pw@127.0.0.1:5432/${name}`;
      expect(
        rejection({ DATABASE_URL: working, TEST_DATABASE_URL: url }),
      ).toMatch(/имя тестовой базы/i);
    }
  });

  it("допускает только локальный сервер для тестов", () => {
    const remote = "postgresql://membox:pw@db.example.com:5432/membox_test";
    expect(
      rejection({ DATABASE_URL: working, TEST_DATABASE_URL: remote }),
    ).toMatch(/локальн/);
    for (const host of ["localhost", "[::1]"]) {
      const url = `postgresql://membox:pw@${host}:5432/membox_test`;
      expect(
        parseDatabaseUrls({ DATABASE_URL: working, TEST_DATABASE_URL: url })
          .testDatabase,
      ).toBe("membox_test");
    }
  });

  it("отклоняет неверный URL и чужую схему без вывода пароля", () => {
    const broken = rejection({
      DATABASE_URL: working,
      TEST_DATABASE_URL: "membox_test",
    });
    expect(broken).toMatch(/TEST_DATABASE_URL/);
    const mysql = rejection({
      DATABASE_URL: working,
      TEST_DATABASE_URL: "mysql://membox:s3cret@127.0.0.1:3306/membox_test",
    });
    expect(mysql).toMatch(/postgresql/);
    expect(mysql).not.toContain("s3cret");
  });

  it("сравнивает сервер тестовой и рабочей базы", () => {
    const urls = parseDatabaseUrls({
      DATABASE_URL: working,
      TEST_DATABASE_URL: "postgresql://membox:pw@localhost:5432/membox_test",
    });
    expect(urls.sameServer).toBe(false);
    expect(
      parseDatabaseUrls({ DATABASE_URL: working, TEST_DATABASE_URL: test })
        .sameServer,
    ).toBe(true);
  });
});
