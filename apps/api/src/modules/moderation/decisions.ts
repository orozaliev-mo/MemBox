import type { RequestHandler } from "express";
import type { PrismaClient } from "../../db/client.ts";
import { HttpError } from "../../http/errors.ts";
import { parseTags, tagKeys } from "../catalog/catalog.ts";
import { parseId } from "../posts/posts.ts";
import { moderatorId } from "./access.ts";

function parseDecision(body: unknown) {
  if (!body || typeof body !== "object" || !("action" in body))
    throw new HttpError("INVALID_DATA");
  const { action } = body;
  const count = Object.keys(body).length;
  if ((action === "keep" || action === "hide") && count === 1)
    return { action } as const;
  if (
    action === "remove_tag" &&
    "tag" in body &&
    count === 2 &&
    typeof body.tag === "string" &&
    !body.tag.includes("\0") &&
    !/\p{Cs}/u.test(body.tag)
  )
    return { action, labels: parseTags([body.tag], "tag") } as const;
  throw new HttpError("INVALID_DATA");
}

export function decide(client: () => PrismaClient): RequestHandler {
  return async (req, res) => {
    const id = parseId(req.params.reportId);
    const decision = parseDecision(req.body);
    await client().$transaction(async (tx) => {
      const reviewerId = await moderatorId(tx, res);
      // Сначала блокируем публикацию, затем обращение. Тот же порядок для разных жалоб на один мем.
      const [post] = await tx.$queryRaw<{ id: string; state: string }[]>`
 SELECT p.id,p.state::text AS state FROM post p JOIN report r ON p.id=r.post_id
 WHERE r.id=${id}::uuid FOR UPDATE OF p`;
      if (!post) throw new HttpError("NOT_FOUND");
      await tx.$queryRaw`SELECT 1 FROM report WHERE id=${id}::uuid FOR UPDATE`;
      const report = await tx.report.findUniqueOrThrow({ where: { id } });
      const removedTagKey =
        decision.action === "remove_tag"
          ? (await tagKeys(tx, decision.labels))[0]!.tagKey
          : null;
      if (report.decision) {
        if (
          report.reviewerId === reviewerId &&
          report.decision === decision.action &&
          report.removedTagKey === removedTagKey
        )
          return;
        throw new HttpError("CONFLICT");
      }
      if (decision.action === "hide") {
        if (post.state !== "visible") throw new HttpError("CONFLICT");
        await tx.$executeRaw`UPDATE post SET state='hidden',state_changed_at=clock_timestamp(),revision=revision+1 WHERE id=${post.id}::uuid`;
      }
      if (removedTagKey !== null) {
        if (post.state === "deleted") throw new HttpError("CONFLICT");
        const changed = await tx.postTag.updateMany({
          where: { postId: post.id, tagKey: removedTagKey, blocked: false },
          data: { blocked: true },
        });
        if (!changed.count) throw new HttpError("CONFLICT");
        await tx.post.update({
          where: { id: post.id },
          data: { revision: { increment: 1 } },
        });
      }
      await tx.$executeRaw`UPDATE report SET decision=${decision.action}::report_decision,reviewer_id=${reviewerId}::uuid,decided_at=clock_timestamp(),removed_tag_key=${removedTagKey} WHERE id=${id}::uuid`;
    });
    res.status(204).end();
  };
}
