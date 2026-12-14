// Заполняет справочник рабочей локальной БД по DATABASE_URL:
// `npm run db:seed:catalog`. Для тестовой БД есть отдельная команда
// `npm run db:test:seed:catalog` с проверкой ограждения.
import { TEST_CATEGORY, seedCatalog } from "./catalog.ts";
import { disconnectPrisma, getPrisma } from "./client.ts";

try {
  const outcome = await seedCatalog(getPrisma());
  console.log(
    `Справочник: категория «${TEST_CATEGORY.name}» (${TEST_CATEGORY.id}) ${outcome === "created" ? "добавлена" : "уже есть"}.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await disconnectPrisma();
}
