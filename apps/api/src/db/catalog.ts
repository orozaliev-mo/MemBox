// Раннее заполнение справочника категорий (MB-402). Полный набор данных
// тестовой БД (MB-405, test/db/seed.ts) переиспользует эту функцию.
import type { Db } from "./client.ts";

/** Тестовая категория со стабильным ID, согласованная тимлидом. */
export const TEST_CATEGORY = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Работа",
} as const;

export type SeedOutcome = "created" | "existing";

/** Согласованный ID или имя уже заняты другой записью; данные не изменены. */
export class CatalogConflictError extends Error {
  override name = "CatalogConflictError";
}

/**
 * Добавляет тестовую категорию с согласованной парой ID и имени.
 *
 * - Категории нет — создаёт её.
 * - Пара уже есть — успешный повтор без изменений.
 * - ID занят другим именем или имя занято другим ID — CatalogConflictError,
 *   существующие записи не меняются, согласованный ID не подменяется.
 *
 * Вставка `ON CONFLICT DO NOTHING` атомарна: одновременные запуски ждут
 * друг друга на уникальных индексах, и ровно один создаёт запись. Результат
 * затем сверяется с фактическими строками, поэтому успех гарантирует, что
 * пара ID и имени существует. Другие категории не изменяются и не удаляются.
 */
export async function seedCatalog(db: Db): Promise<SeedOutcome> {
  const { id, name } = TEST_CATEGORY;
  const inserted = await db.$executeRaw`
    INSERT INTO category (id, name) VALUES (${id}::uuid, ${name})
    ON CONFLICT DO NOTHING`;
  if (inserted === 1) return "created";

  const rows = await db.$queryRaw<{ id: string; name: string }[]>`
    SELECT id::text AS id, name FROM category
     WHERE id = ${id}::uuid OR name = ${name}`;
  if (rows.length === 1 && rows[0]?.id === id && rows[0].name === name) {
    return "existing";
  }
  const found = rows.map((row) => `${row.id} «${row.name}»`).join(", ");
  throw new CatalogConflictError(
    `Категория «${name}» (${id}) не добавлена: ID или имя уже заняты другой записью: ${found || "нет данных"}. Данные не изменены.`,
  );
}
