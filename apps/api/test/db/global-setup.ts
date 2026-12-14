import {
  ensureTestDatabase,
  loadDatabaseUrls,
  migrateTestDatabase,
} from "./test-database.ts";

// Выполняется до запуска тестовых файлов: при ошибке ограждения ни один
// тест БД не стартует. Миграции применяются только после проверки
// фактической тестовой базы.
export default function setup(): void {
  const urls = loadDatabaseUrls();
  ensureTestDatabase(urls);
  migrateTestDatabase(urls);
}
