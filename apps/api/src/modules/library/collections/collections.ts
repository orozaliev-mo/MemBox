// Создание и удаление личных коллекций (MB-408).
import { Router } from "express";
import type { PrismaClient } from "../../../db/client.ts";
import { HttpError } from "../../../http/errors.ts";
import { readJson } from "../../../http/read-json.ts";
import {
  requireAuth,
  requireCsrf,
  sessionLoader,
} from "../../../http/session-middleware.ts";
import { parseId, signedIn } from "../../posts/posts.ts";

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
  return router;
}
