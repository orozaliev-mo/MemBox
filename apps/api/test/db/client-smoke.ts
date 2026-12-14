// Запуск общего Prisma Client обычным Node без сборщика и Vite: проверяет
// type stripping сгенерированного кода. Адрес берётся из DATABASE_URL.
import { disconnectPrisma, getPrisma } from "../../src/db/client.ts";

try {
  const prisma = getPrisma();
  const [row] = await prisma.$queryRaw<{ one: number }[]>`SELECT 1 AS one`;
  const categories = await prisma.category.count();
  console.log(JSON.stringify({ one: row?.one, categories }));
} finally {
  await disconnectPrisma();
}
