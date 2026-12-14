import { describe, expect, it } from "vitest";
import { runPrismaSql } from "./prisma-sql.ts";
import { passwordForms } from "./redact.ts";
import { loadDatabaseUrls } from "./test-database.ts";

const urls = loadDatabaseUrls();
const passwords = passwordForms(urls.testUrl);

function variant(change: (url: URL) => void): string {
  const url = new URL(urls.testUrl);
  change(url);
  return url.href;
}

describe("неверный URL тестовой БД", () => {
  it("неверный пароль даёт P1000", () => {
    const result = runPrismaSql(
      variant((url) => (url.password = "wrong-password")),
      "SELECT 1;",
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("P1000");
  });

  it("недоступный порт даёт P1001", () => {
    // Порт 1 на loopback не используется PostgreSQL и сразу отклоняет TCP.
    const result = runPrismaSql(
      variant((url) => (url.port = "1")),
      "SELECT 1;",
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("P1001");
  });

  it("несуществующая база даёт P1003", () => {
    const result = runPrismaSql(
      variant((url) => (url.pathname = "/membox_missing_test")),
      "SELECT 1;",
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("P1003");
  });

  it("строка без схемы postgresql даёт P1013", () => {
    const result = runPrismaSql("not-a-database-url", "SELECT 1;");
    expect(result.ok).toBe(false);
    expect(result.code).toBe("P1013");
  });

  it("маскирует пароль, который заведомо попал в вывод Prisma", () => {
    // Prisma 7.10.1 не печатает пароль и URL при P1000–P1013, поэтому
    // пароль выводится намеренно: текст исключения PostgreSQL попадает в
    // вывод CLI до маскировки.
    expect(passwords.length).toBeGreaterThan(0);
    const echoed = passwords.at(-1) ?? "";
    const literal = echoed.replaceAll("'", "''");
    const result = runPrismaSql(
      urls.testUrl,
      `DO $$ BEGIN RAISE EXCEPTION 'MEMBOX_ECHO:%:END', '${literal}'; END $$;`,
    );
    expect(result.ok).toBe(false);
    expect(result.output).toContain("MEMBOX_ECHO:***:END");
    for (const form of passwords) expect(result.output).not.toContain(form);
  });
});
