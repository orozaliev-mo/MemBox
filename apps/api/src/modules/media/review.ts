// Изображение для разбора открытой жалобы (MB-305).
import { Router } from "express";
import type { PrismaClient } from "../../db/client.ts";
import { HttpError } from "../../http/errors.ts";
import {
  requireModerator,
  sessionLoader,
} from "../../http/session-middleware.ts";
import { getReviewImageContext } from "../moderation/access.ts";
import type { mediaStorage } from "./storage.ts";

export function reviewImageRouter(
  client: () => PrismaClient,
  storage: () => ReturnType<typeof mediaStorage>,
) {
  const router = Router();
  router.get(
    "/moderation/reports/:reportId/image",
    sessionLoader(client),
    requireModerator,
    async (req, res) => {
      const check = () =>
        getReviewImageContext(client(), res, String(req.params.reportId));
      // Транзакция проверки не держится во время чтения S3 (API.md).
      const before = await check();
      const bytes = await storage()
        .read(before.objectKey)
        .catch((error: unknown) => {
          // Отсутствующий объект — как недоступный файл; остальные сбои S3 — 500.
          if (error instanceof Error && error.name === "NoSuchKey")
            throw new HttpError("NOT_FOUND");
          throw error;
        });
      // Решение или удаление за время чтения закрывает доступ к файлу.
      const after = await check();
      if (after.objectKey !== before.objectKey || after.mime !== before.mime)
        throw new HttpError("NOT_FOUND");
      res.set("X-Content-Type-Options", "nosniff").type(after.mime).send(bytes);
    },
  );
  return router;
}
