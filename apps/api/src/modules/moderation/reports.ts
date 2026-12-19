import { Router } from "express";
import type { PrismaClient } from "../../db/client.ts";
import { HttpError } from "../../http/errors.ts";
import { readJson } from "../../http/read-json.ts";
import {
  requireAuth,
  requireCsrf,
  requireModerator,
  sessionLoader,
} from "../../http/session-middleware.ts";
import { createLimits } from "../accounts/rate-limit.ts";
import { postId, signedIn, visible, uuid } from "../posts/posts.ts";
import { listReports } from "./queue.ts";
import { decide } from "./decisions.ts";

const reasons = ["harassment", "privacy", "rights", "irrelevant_tag", "other"];

function parseReport(body: unknown) {
  if (
    !body ||
    typeof body !== "object" ||
    !("reason" in body) ||
    !("requestKey" in body) ||
    Object.keys(body).some((k) => !["reason", "requestKey", "note"].includes(k))
  )
    throw new HttpError("INVALID_DATA");
  const { requestKey, reason } = body;
  const note = "note" in body ? body.note : undefined;
  if (
    typeof requestKey !== "string" ||
    !uuid.test(requestKey) ||
    typeof reason !== "string" ||
    !reasons.includes(reason) ||
    (note !== undefined &&
      (typeof note !== "string" || note.includes("\0") || /\p{Cs}/u.test(note)))
  )
    throw new HttpError("INVALID_DATA");
  return { requestKey, reason, note: note ?? null };
}

export function moderationRouter(client: () => PrismaClient) {
  const router = Router();
  const load = sessionLoader(client);
  const limits = createLimits();
  router.post(
    "/posts/:postId/reports",
    load,
    requireAuth,
    requireCsrf,
    readJson,
    async (req, res) => {
      const id = postId(req);
      const { requestKey, reason, note } = parseReport(req.body);
      const receipt = await client().$transaction(async (tx) => {
        const reporterId = await signedIn(tx, res);
        // Сериализуем отправки из разных сессий одного заявителя до проверки ключа и лимита.
        await tx.$queryRaw`SELECT 1 FROM account WHERE id=${reporterId}::uuid FOR NO KEY UPDATE`;
        const previous = await tx.report.findUnique({
          where: { reporterId_requestKey: { reporterId, requestKey } },
        });
        if (previous) {
          if (
            previous.postId !== id ||
            previous.reason !== reason ||
            previous.note !== note
          )
            throw new HttpError("CONFLICT");
          return { id: previous.id };
        }
        const [post] = await tx.$queryRaw<{ author_id: string }[]>`
 SELECT author_id FROM post WHERE id=${id}::uuid AND state::text=${visible.state} FOR SHARE`;
        if (!post) throw new HttpError("NOT_FOUND");
        if (post.author_id === reporterId) throw new HttpError("FORBIDDEN");
        const wait = limits.report(reporterId);
        if (wait) {
          res.set("Retry-After", String(wait));
          throw new HttpError("RATE_LIMITED");
        }
        return tx.report.create({
          data: { reporterId, requestKey, postId: id, reason, note },
          select: { id: true },
        });
      });
      res.status(201).json(receipt);
    },
  );
  router.get(
    "/moderation/reports",
    load,
    requireModerator,
    listReports(client),
  );
  router.put(
    "/moderation/reports/:reportId/decision",
    load,
    requireModerator,
    requireCsrf,
    readJson,
    decide(client),
  );
  return router;
}
