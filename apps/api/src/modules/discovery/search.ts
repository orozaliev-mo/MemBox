// Поиск видимых публикаций по тексту, точному #тегу или категории (MB-304).
import { Router, type Request, type Response } from "express";
import type { Db, PrismaClient } from "../../db/client.ts";
import type { Prisma } from "../../db/generated/client.ts";
import { HttpError } from "../../http/errors.ts";
import { sessionLoader } from "../../http/session-middleware.ts";
import { tagKeys } from "../catalog/catalog.ts";
import { cut, readPage } from "../pagination.ts";
import { parseId, presentPosts, queryParam, visible } from "../posts/posts.ts";

const empty = { items: [], nextCursor: null };

/** ID пользователя из сессии или undefined для гостя. */
export function viewerId(res: Response) {
  const session = res.locals.session;
  return session?.authenticated ? session.userId : undefined;
}

/**
 * Страница видимых карточек от новых к старым, при равном времени — по ID.
 * Курсор хранит последнюю позицию и привязан к запросу через scope.
 */
export async function listPosts(
  db: Db,
  req: Request,
  where: Prisma.PostWhereInput,
  scope: string,
  viewer?: string,
) {
  const { limit, after } = readPage(req, scope, true);
  const rows = await db.post.findMany({
    where: {
      AND: [
        where,
        visible,
        after
          ? {
              OR: [
                { publishedAt: { lt: after.at } },
                { publishedAt: after.at, id: { lt: after.id } },
              ],
            }
          : {},
      ],
    },
    orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: { id: true, publishedAt: true },
  });
  const { page, nextCursor } = cut(
    rows.map((row) => ({ id: row.id, at: row.publishedAt })),
    limit,
    scope,
  );
  const ids = page.map((row) => row.id);
  return { items: await presentPosts(db, ids, viewer), nextCursor };
}

export function searchRouter(client: () => PrismaClient) {
  const router = Router();
  router.get("/search", sessionLoader(client), async (req, res) => {
    const rawQ = queryParam(req, "q");
    const rawCategory = queryParam(req, "categoryId");
    if (rawQ !== undefined && rawCategory !== undefined)
      throw new HttpError("INVALID_INPUT");
    const q = rawQ?.trim() ?? "";
    const db = client();
    let where: Prisma.PostWhereInput;
    let scope: string;
    if (rawCategory !== undefined) {
      const categoryId = parseId(rawCategory);
      where = { categories: { some: { categoryId } } };
      scope = "category:" + categoryId;
    } else if (q.startsWith("#")) {
      const label = q.slice(1).trim();
      if (!label) return res.json(empty);
      // Ключ тега считает PostgreSQL, как при сохранении (ADR-008).
      const [tag] = await tagKeys(db, [label]);
      if (!tag) return res.json(empty);
      where = { tags: { some: { tagKey: tag.tagKey, blocked: false } } };
      scope = "tag:" + tag.tagKey;
    } else if (q) {
      // Prisma не экранирует подстановочные символы LIKE.
      const text = q.replace(/[\\%_]/g, "\\$&");
      const contains = { contains: text, mode: "insensitive" } as const;
      where = {
        OR: [
          { caption: contains },
          { categories: { some: { category: { name: contains } } } },
          { tags: { some: { label: contains, blocked: false } } },
        ],
      };
      scope = "text:" + q;
    } else return res.json(empty);
    res.json(await listPosts(db, req, where, scope, viewerId(res)));
  });
  return router;
}
