import { describe, expect, it } from "vitest";
import { runPrismaSql } from "./prisma-sql.ts";
import { assertTestDatabase, loadDatabaseUrls } from "./test-database.ts";

const urls = loadDatabaseUrls();

describe("подключение Prisma к тестовой БД", () => {
  it("CLI читает prisma.config.ts и выполняет запрос по TCP", () => {
    // inet_server_addr() возвращает NULL для Unix-сокета, поэтому проверка
    // подтверждает именно TCP-соединение с ожидаемой базой.
    const result = runPrismaSql(
      urls.testUrl,
      `DO $$ BEGIN
         IF inet_server_addr() IS NULL THEN RAISE EXCEPTION 'MEMBOX_CHECK: not tcp'; END IF;
         IF current_database()::text <> '${urls.testDatabase}'::text THEN RAISE EXCEPTION 'MEMBOX_CHECK: wrong db'; END IF;
       END $$;`,
    );
    expect(result.output).toContain(
      "Loaded Prisma config from prisma.config.ts",
    );
    expect(result.output).toContain("Script executed successfully");
    expect(result.ok).toBe(true);
  });

  it("проверочный запрос SELECT 1 проходит в тестовой БД", () => {
    expect(runPrismaSql(urls.testUrl, "SELECT 1;").ok).toBe(true);
  });

  it("ограждение подтверждает тестовую БД по фактическому подключению", () => {
    expect(() => assertTestDatabase(urls)).not.toThrow();
  });
});
