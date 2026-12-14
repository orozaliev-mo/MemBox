// Заполняет справочник тестовой БД: `npm run db:test:seed:catalog`.
// Ограждение CLI, проверка фактического подключения Prisma Client и запись
// выполняются в одной транзакции на одном соединении (ADR-007, TL-1).
import { TEST_CATEGORY } from "../../src/db/catalog.ts";
import { seedTestCatalog } from "./test-client.ts";
import { loadDatabaseUrls } from "./test-database.ts";

try {
  const urls = loadDatabaseUrls();
  const outcome = await seedTestCatalog(urls);
  console.log(
    `Справочник ${urls.testDatabase}: категория «${TEST_CATEGORY.name}» (${TEST_CATEGORY.id}) ${outcome === "created" ? "добавлена" : "уже есть"}.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
