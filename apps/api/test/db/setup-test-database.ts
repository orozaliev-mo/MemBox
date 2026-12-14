// Создаёт, проверяет и мигрирует тестовую БД: `npm run db:test:setup`.
import {
  ensureTestDatabase,
  loadDatabaseUrls,
  migrateTestDatabase,
} from "./test-database.ts";

try {
  const urls = loadDatabaseUrls();
  const outcome = ensureTestDatabase(urls);
  const action = outcome === "created" ? "создана" : "уже была подготовлена";
  migrateTestDatabase(urls);
  console.log(
    `Тестовая база ${urls.testDatabase} ${action}, прошла проверку ограждения, миграции применены.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
