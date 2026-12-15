// Поиск видимых публикаций по тексту, точному #тегу или категории (MB-304).
import { Router } from "express";
import type { PrismaClient } from "../../db/client.ts";
import type { Prisma } from "../../db/generated/client.ts";
import { HttpError } from "../../http/errors.ts";
import { sessionLoader } from "../../http/session-middleware.ts";
import { tagKeys } from "../catalog/catalog.ts";
import { listPosts, queryParam, viewerId } from "../posts/posts.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const empty = { items: [], nextCursor: null };

export function searchRouter(client: () => PrismaClient) {
  const router = Router();
  router.get("/search", sessionLoader(client), async (req, res) => {
    const rawQ = queryParam(req, "q");
    const categoryId = queryParam(req, "categoryId");
    if (rawQ !== undefined && categoryId !== undefined)
      throw new HttpError("INVALID_INPUT");
    const q = rawQ?.trim() ?? "";
    const db = client();
    let where: Prisma.PostWhereInput;
    let scope: string;
    if (categoryId !== undefined) {
      if (!uuid.test(categoryId)) throw new HttpError("INVALID_INPUT");
      where = { categories: { some: { categoryId } } };
      scope = "category:" + categoryId.toLowerCase();
    } else if (q.startsWith("#")) {
      const label = q.slice(1).trim();
      if (!label) return res.json(empty);
      // Ключ тега считает PostgreSQL, как при сохранении (ADR-008).
      const [tag] = await tagKeys(db, [label]);
      if (!tag) return res.json(empty);
      const { tagKey } = tag;
      where = { tags: { some: { tagKey, blocked: false } } };
      scope = "tag:" + tagKey;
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
