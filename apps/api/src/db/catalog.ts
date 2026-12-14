// Раннее заполнение справочника категорий (MB-402). Полный набор данных
// появится в MB-405 и переиспользует эту функцию.
import type { PrismaClient } from "./client.ts";

/** Тестовая категория со стабильным ID, согласованная тимлидом. */
export const TEST_CATEGORY = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Работа",
} as const;

/**
 * Добавляет тестовую категорию, если её ещё нет. Поиск идёт по ID, поэтому
 * повтор сохраняет тот же ID и не создаёт дубликатов. Существующие записи,
 * включая другие категории, не изменяются и не удаляются.
 */
export async function seedCatalog(prisma: PrismaClient): Promise<void> {
  await prisma.category.upsert({
    where: { id: TEST_CATEGORY.id },
    create: { ...TEST_CATEGORY },
    update: {},
  });
}
