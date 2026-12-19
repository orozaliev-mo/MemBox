// Создание, удаление и состав личных коллекций (MB-408).
import { Router, type RequestHandler } from "express";
import type { DbTransaction, PrismaClient } from "../../../db/client.ts";
import { Prisma } from "../../../db/generated/client.ts";
import { HttpError } from "../../../http/errors.ts";
import { readJson } from "../../../http/read-json.ts";
import {
  requireAuth,
  requireCsrf,
  sessionLoader,
} from "../../../http/session-middleware.ts";
import { parseId, postId, signedIn, visible } from "../../posts/posts.ts";

type Item = { ownerId: string; collectionId: string; postId: string };

function parseName(body: unknown) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => key !== "name")
  )
    throw new HttpError("INVALID_DATA");
  const { name } = body as { name?: unknown };
  // NUL и непарные суррогаты PostgreSQL не хранит.
  if (typeof name !== "string" || !name.trim() || /[\0\p{Cs}]/u.test(name))
    throw new HttpError("INVALID_DATA", undefined, "name");
  return name.trim();
}

export function collectionsRouter(client: () => PrismaClient) {
  const router = Router();
  const guards = [sessionLoader(client), requireAuth, requireCsrf];

  router.post("/me/collections", ...guards, readJson, async (req, res) => {
    const name = parseName(req.body);
    const created = await client().$transaction(async (tx) =>
      tx.collection.create({
        data: { ownerId: await signedIn(tx, res), name },
        select: { id: true, name: true },
      }),
    );
    res.status(201).json({ ...created, visibleCount: 0, covers: [] });
  });

  // Состав снимает каскад внешнего ключа, сохранения остаются.
  router.delete(
    "/me/collections/:collectionId",
    ...guards,
    async (req, res) => {
      const id = parseId(req.params.collectionId);
      await client().$transaction(async (tx) => {
        const ownerId = await signedIn(tx, res);
        const { count } = await tx.collection.deleteMany({
          where: { ownerId, id },
        });
        if (!count) throw new HttpError("NOT_FOUND");
      });
      res.status(204).end();
    },
  );

  const change =
    (
      apply: (tx: DbTransaction, item: Item) => Promise<unknown>,
    ): RequestHandler =>
    async (req, res) => {
      const collectionId = parseId(req.params.collectionId);
      const id = postId(req);
      await client().$transaction(async (tx) => {
        const ownerId = await signedIn(tx, res);
        // FOR SHARE: коллекцию не удалят, а мем не скроют до конца записи.
        const found = await tx.$queryRaw<unknown[]>`
          SELECT 1 FROM collection c, post p
           WHERE c.owner_id = ${ownerId}::uuid AND c.id = ${collectionId}::uuid
             AND p.id = ${id}::uuid AND p.state::text = ${visible.state}
             FOR SHARE`;
        if (!found.length) throw new HttpError("NOT_FOUND");
        await apply(tx, { ownerId, collectionId, postId: id });
      });
      res.status(204).end();
    };

  router.put(
    "/me/collections/:collectionId/posts/:postId",
    ...guards,
    change(async (tx, data) => {
      try {
        await tx.collectionItem.createMany({ data, skipDuplicates: true });
      } catch (error) {
        // Коллекция заблокирована выше, поэтому внешний ключ (23503) нарушает
        // только отсутствие сохранения, в том числе снятого одновременно (G3).
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2003"
        )
          throw new HttpError("CONFLICT");
        throw error;
      }
    }),
  );
  router.delete(
    "/me/collections/:collectionId/posts/:postId",
    ...guards,
    change((tx, where) => tx.collectionItem.deleteMany({ where })),
  );
  return router;
}
