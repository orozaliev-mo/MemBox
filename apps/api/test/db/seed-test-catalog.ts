// Заполняет справочник тестовой БД: `npm run db:test:seed:catalog`.
// Перед записью проверяет ограждение фактического подключения (ADR-007).
import { TEST_CATEGORY, seedCatalog } from "../../src/db/catalog.ts";
import { createPrismaClient } from "../../src/db/client.ts";
import { assertTestDatabase, loadDatabaseUrls } from "./test-database.ts";

try {
  const urls = loadDatabaseUrls();
  assertTestDatabase(urls);
  const prisma = createPrismaClient(urls.testUrl);
  try {
    await seedCatalog(prisma);
  } finally {
    await prisma.$disconnect();
  }
  console.log(
    `Справочник ${urls.testDatabase} заполнен: категория «${TEST_CATEGORY.name}» (${TEST_CATEGORY.id}).`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
