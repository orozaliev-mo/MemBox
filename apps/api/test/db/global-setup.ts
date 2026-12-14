import { ensureTestDatabase, loadDatabaseUrls } from "./test-database.ts";

// Выполняется до запуска тестовых файлов: при ошибке ограждения ни один
// тест БД не стартует.
export default function setup(): void {
  ensureTestDatabase(loadDatabaseUrls());
}
