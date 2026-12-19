// Чтение своей библиотеки: сохранённое, коллекции и их состав (MB-407).
import { Router, type Request, type RequestHandler } from "express";
import type { PrismaClient } from "../../../db/client.ts";
import { HttpError } from "../../../http/errors.ts";
import { sessionLoader } from "../../../http/session-middleware.ts";
import {
  parseId,
  presentPosts,
  queryParam,
  visible,
} from "../../posts/posts.ts";
import { readPage, cut, type Position } from "../../pagination.ts";

export function libraryQueriesRouter(client: () => PrismaClient) {
  const router = Router();

  /** Владелец берётся только из сессии. */
  const read =
    (
      list: (req: Request, userId: string) => Promise<unknown>,
    ): RequestHandler =>
    async (req, res) => {
      const session = res.locals.session;
      if (!session?.authenticated) throw new HttpError("AUTH_REQUIRED");
      res.json(await list(req, session.userId));
    };

  const cards = async (
    rows: Position[],
    limit: number,
    scope: string,
    userId: string,
  ) => {
    const { page, nextCursor } = cut(rows, limit, scope);
    const ids = page.map((row) => row.id);
    return { items: await presentPosts(client(), ids, userId), nextCursor };
  };

  router.get(
    "/me/saved",
    sessionLoader(client),
    read(async (req, userId) => {
      const scope = "saved:" + userId;
      const { limit, after } = readPage(req, scope, true);
      const rows = await client().savedPost.findMany({
        where: {
          userId,
          post: visible,
          ...(after && {
            OR: [
              { createdAt: { lt: after.at } },
              { createdAt: after.at, postId: { lt: after.id } },
            ],
          }),
        },
        orderBy: [{ createdAt: "desc" }, { postId: "desc" }],
        take: limit + 1,
        select: { postId: true, createdAt: true },
      });
      return cards(
        rows.map((row) => ({ id: row.postId, at: row.createdAt })),
        limit,
        scope,
        userId,
      );
    }),
  );

  router.get(
    "/me/collections",
    sessionLoader(client),
    read(async (req, userId) => {
      const raw = queryParam(req, "postId");
      const postId = raw === undefined ? null : parseId(raw);
      const scope = `collections:${userId}:${postId}`;
      const { limit, after } = readPage(req, scope, false);
      // Счётчик, обложки и containsPost видят только доступные мемы.
      const rows = await client().$queryRaw<
        {
          id: string;
          name: string;
          visibleCount: number;
          covers: { id: string; width: number; height: number }[] | null;
          containsPost: boolean;
        }[]
      >`
        SELECT c.id::text AS id, c.name,
               count(p.id)::int AS "visibleCount",
               coalesce(bool_or(p.id = ${postId}::uuid), false) AS "containsPost",
               to_json((array_agg(
                 json_build_object('id', p.id, 'width', p.width, 'height', p.height)
                 ORDER BY p.published_at DESC, p.id DESC
               ) FILTER (WHERE p.id IS NOT NULL))[1:3]) AS covers
          FROM collection c
          LEFT JOIN collection_item i
            ON i.owner_id = c.owner_id AND i.collection_id = c.id
          LEFT JOIN post p
            ON p.id = i.post_id AND p.state::text = ${visible.state}
         WHERE c.owner_id = ${userId}::uuid
           AND (${after?.id ?? null}::uuid IS NULL OR c.id > ${after?.id ?? null}::uuid)
         GROUP BY c.owner_id, c.id
         ORDER BY c.id
         LIMIT ${limit + 1}`;
      const { page, nextCursor } = cut(rows, limit, scope);
      return {
        items: page.map(({ covers, containsPost, ...collection }) => ({
          ...collection,
          covers: (covers ?? []).map(({ id, width, height }) => ({
            url: `/api/posts/${id}/image`,
            width,
            height,
          })),
          ...(postId && { containsPost }),
        })),
        nextCursor,
      };
    }),
  );

  router.get(
    "/me/collections/:collectionId/posts",
    sessionLoader(client),
    read(async (req, userId) => {
      const id = parseId(req.params.collectionId);
      const own = { ownerId: userId, id };
      if (!(await client().collection.count({ where: own })))
        throw new HttpError("NOT_FOUND");
      const scope = `collection:${userId}:${id}`;
      const { limit, after } = readPage(req, scope, true);
      const rows = await client().post.findMany({
        where: {
          ...visible,
          saves: { some: { userId, items: { some: { collectionId: id } } } },
          ...(after && {
            OR: [
              { publishedAt: { lt: after.at } },
              { publishedAt: after.at, id: { lt: after.id } },
            ],
          }),
        },
        orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        select: { id: true, publishedAt: true },
      });
      return cards(
        rows.map((row) => ({ id: row.id, at: row.publishedAt })),
        limit,
        scope,
        userId,
      );
    }),
  );
  return router;
}
