// Создаёт и проверяет тестовую БД: `npm run db:test:setup`.
import { ensureTestDatabase, loadDatabaseUrls } from "./test-database.ts";

try {
  const urls = loadDatabaseUrls();
  ensureTestDatabase(urls);
  console.log(
    `Тестовая база ${urls.testDatabase} готова и прошла проверку ограждения.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
