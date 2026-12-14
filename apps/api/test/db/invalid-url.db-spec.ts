import { describe, expect, it } from "vitest";
import { runPrismaSql } from "./prisma-sql.ts";
import { loadDatabaseUrls } from "./test-database.ts";

// Маскировка пароля проверяется модульно на искусственных значениях
// (redact.test.ts, prisma-sql.test.ts): действующий пароль не передаётся в
// SQL, потому что PostgreSQL записал бы его в серверный журнал.
const urls = loadDatabaseUrls();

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
});
