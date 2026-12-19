// Заполняет тестовую БД полным набором MB-405: `npm run db:test:seed`.
import { seedTestData } from "./seed.ts";
import { writeTestDatabase } from "./test-client.ts";
import { loadDatabaseUrls } from "./test-database.ts";

try {
  const urls = loadDatabaseUrls();
  const added = await writeTestDatabase(urls, (tx) =>
    seedTestData(tx, new Date()),
  );
  console.log(`Тестовая база ${urls.testDatabase}: добавлено строк: ${added}.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
