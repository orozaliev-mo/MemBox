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

import { uniqueIds } from "./ids.ts";

function parseInterests(body: unknown): string[] {
  if (
    !body ||
    typeof body !== "object" ||
    !("categoryIds" in body) ||
    Object.keys(body).length !== 1 ||
    !Array.isArray(body.categoryIds)
  )
    throw new HttpError("INVALID_DATA");
  return uniqueIds(body.categoryIds, "categoryIds");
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
