// Каталог категорий и правила хэштегов для интересов, публикаций и поиска (MB-303).
import { Router } from "express";
import type { Db, PrismaClient } from "../../db/client.ts";
import { HttpError } from "../../http/errors.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Непустой список уникальных UUID категорий публикации, иначе 422. */
export function parseCategoryIds(value: unknown): string[] {
  const fail = () => new HttpError("INVALID_DATA", undefined, "categoryIds");
  if (!Array.isArray(value) || value.length === 0) throw fail();
  const ids = new Set<string>();
  for (const id of value) {
    if (typeof id !== "string" || !uuid.test(id)) throw fail();
    ids.add(id.toLowerCase());
  }
  if (ids.size !== value.length) throw fail();
  return [...ids];
}

/** Все категории существуют в справочнике, иначе 422. */
export async function checkCategories(db: Db, ids: string[]) {
  if ((await db.category.count({ where: { id: { in: ids } } })) !== ids.length)
    throw new HttpError("INVALID_DATA", undefined, "categoryIds");
}

/**
 * Отображаемые названия тегов: без пробелов по краям и одной ведущей «#»,
 * регистр сохраняется (ADR-008). Пропущенный список означает [].
 */
export function parseTags(
  value: unknown,
  field: "tags" | "tag" = "tags",
): string[] {
  const fail = () => new HttpError("INVALID_DATA", undefined, field);
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw fail();
  return value.map((tag) => {
    if (typeof tag !== "string") throw fail();
    const label = tag.trim().replace(/^#/, "").trim();
    if (!label || label.startsWith("#")) throw fail();
    return label;
  });
}

/**
 * Ключи тегов считает только PostgreSQL через canonical_key (ADR-008).
 * Повторы по ключу отбрасываются, остаётся первое написание.
 */
export async function tagKeys(db: Db, labels: string[]) {
  if (labels.length === 0) return [];
  const rows = await db.$queryRaw<{ label: string; tagKey: string }[]>`
    SELECT label, canonical_key(label) AS "tagKey"
      FROM unnest(${labels}::text[]) WITH ORDINALITY AS t(label, n)
     ORDER BY n`;
  const seen = new Set<string>();
  return rows.filter(({ tagKey }) => !seen.has(tagKey) && seen.add(tagKey));
}

export function catalogRouter(client: () => PrismaClient) {
  const router = Router();
  router.get("/categories", async (_req, res) => {
    const items = await client().category.findMany({
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    res.json({ items });
  });
  return router;
}
