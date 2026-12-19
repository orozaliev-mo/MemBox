// Состав и содержимое таблиц для сравнения «до» и «после».
import type { PrismaClient } from "../../src/db/client.ts";

/** Таблицы схемы public без служебной таблицы Prisma. */
export async function tables(prisma: PrismaClient): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ name: string }[]>`
    SELECT tablename::text AS name FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  return rows.map((row) => row.name).sort();
}

/** Отпечаток данных таблиц: число строк и хеш содержимого. */
export async function fingerprint(
  prisma: PrismaClient,
  names: readonly string[],
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const table of names) {
    const [row] = await prisma.$queryRawUnsafe<{ value: string }[]>(
      `SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text COLLATE "C")), '-')
              AS value FROM ${table} t`,
    );
    result[table] = row?.value ?? "";
  }
  return result;
}
