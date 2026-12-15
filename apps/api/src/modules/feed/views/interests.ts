import { Router } from "express";
import type { PrismaClient } from "../../../db/client.ts";
import { HttpError } from "../../../http/errors.ts";
import { readJson } from "../../../http/read-json.ts";
import {
  sessionLoader,
  requireAuth,
  requireCsrf,
  withActiveSession,
} from "../../../http/session-middleware.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseInterests(body: unknown): string[] {
  if (
    !body ||
    typeof body !== "object" ||
    !("categoryIds" in body) ||
    Object.keys(body).length !== 1 ||
    !Array.isArray(body.categoryIds)
  )
    throw new HttpError("INVALID_DATA");
  const ids = new Set<string>();
  for (const id of body.categoryIds) {
    if (typeof id !== "string" || !uuid.test(id) || ids.has(id.toLowerCase()))
      throw new HttpError("INVALID_DATA", undefined, "categoryIds");
    ids.add(id.toLowerCase());
  }
  return [...ids];
}

export function interestsRouter(client: () => PrismaClient) {
  const router = Router();
  router.put(
    "/me/interests",
    sessionLoader(client),
    requireAuth,
    requireCsrf,
    readJson,
    async (req, res) => {
      const ids = parseInterests(req.body);
      await client().$transaction(async (tx) => {
        const { session } = await withActiveSession(tx, res);
        if (!session.authenticated) throw new HttpError("AUTH_REQUIRED");
        const { userId } = session;
        if (
          ids.length &&
          (await tx.category.count({ where: { id: { in: ids } } })) !==
            ids.length
        )
          throw new HttpError("INVALID_DATA", undefined, "categoryIds");
        // Обновление блокирует строку аккаунта до конца замены даже для двух разных сессий.
        await tx.account.update({
          where: { id: userId },
          data: { interestsDone: true },
        });
        await tx.interest.deleteMany({ where: { userId } });
        if (ids.length)
          await tx.interest.createMany({
            data: ids.map((categoryId) => ({ userId, categoryId })),
          });
      });
      res.status(204).end();
    },
  );
  return router;
}
