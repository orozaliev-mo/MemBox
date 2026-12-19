import { Router } from "express";
import type { PrismaClient } from "../../../db/client.ts";
import { HttpError } from "../../../http/errors.ts";
import { readJson } from "../../../http/read-json.ts";
import {
  sessionLoader,
  requireSession,
  requireCsrf,
  withActiveSession,
} from "../../../http/session-middleware.ts";
import { lockRun } from "../run.ts";
import { uniqueIds, uuid } from "./ids.ts";

function parseViews(body: unknown) {
  if (
    !body ||
    typeof body !== "object" ||
    !("postIds" in body) ||
    Object.keys(body).some((key) => key !== "runId" && key !== "postIds") ||
    !Array.isArray(body.postIds) ||
    body.postIds.length < 1 ||
    body.postIds.length > 100
  )
    throw new HttpError("INVALID_DATA");
  const runId = "runId" in body ? body.runId : undefined;
  if (runId !== undefined && (typeof runId !== "string" || !uuid.test(runId)))
    throw new HttpError("INVALID_DATA", undefined, "runId");
  return { runId, postIds: uniqueIds(body.postIds, "postIds") };
}

export function viewsRouter(client: () => PrismaClient) {
  const router = Router();
  router.post(
    "/views",
    sessionLoader(client),
    requireSession,
    requireCsrf,
    readJson,
    async (req, res) => {
      const { runId, postIds } = parseViews(req.body);
      await client().$transaction(async (tx) => {
        const { session, tokenHash } = await withActiveSession(tx, res);
        if (runId) {
          const { times } = await lockRun(
            tx,
            runId,
            tokenHash,
            session.expiresAt,
          );
          await tx.feedRun.update({ where: { id: runId }, data: times });
        }
        if (!session.authenticated && !runId)
          throw new HttpError("INVALID_DATA", undefined, "runId");
        // Одинаковый порядок вставки для пересекающихся пакетов из разных сессий.
        const posts = await tx.post.findMany({
          where: { id: { in: postIds } },
          select: { id: true },
          orderBy: { id: "asc" },
        });
        if (session.authenticated) {
          await tx.viewed.createMany({
            data: posts.map(({ id }) => ({
              userId: session.userId,
              postId: id,
            })),
            skipDuplicates: true,
          });
        } else if (runId) {
          await tx.guestViewed.createMany({
            data: posts.map(({ id }) => ({ runId, postId: id })),
            skipDuplicates: true,
          });
        }
      });
      res.status(204).end();
    },
  );
  return router;
}
