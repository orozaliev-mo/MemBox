// Создаёт и проверяет тестовую БД: `npm run db:test:setup`.
import { ensureTestDatabase, loadDatabaseUrls } from "./test-database.ts";

try {
  const urls = loadDatabaseUrls();
  const outcome = ensureTestDatabase(urls);
  const action = outcome === "created" ? "создана" : "уже была подготовлена";
  console.log(
    `Тестовая база ${urls.testDatabase} ${action} и прошла проверку ограждения.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
