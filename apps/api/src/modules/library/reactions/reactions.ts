// Лайки и общие сохранения (MB-406).
import { Router, type RequestHandler } from "express";
import type { DbTransaction, PrismaClient } from "../../../db/client.ts";
import { HttpError } from "../../../http/errors.ts";
import {
  requireAuth,
  requireCsrf,
  sessionLoader,
} from "../../../http/session-middleware.ts";
import { postId, signedIn, visible } from "../../posts/posts.ts";

type Mark = { userId: string; postId: string };

export function reactionsRouter(client: () => PrismaClient) {
  const router = Router();
  const guards = [sessionLoader(client), requireAuth, requireCsrf];

  const change =
    (
      apply: (tx: DbTransaction, mark: Mark) => Promise<unknown>,
    ): RequestHandler =>
    async (req, res) => {
      const id = postId(req);
      await client().$transaction(async (tx) => {
        const userId = await signedIn(tx, res);
        // FOR SHARE: скрытие или удаление мема не проходит между проверкой и записью.
        const posts = await tx.$queryRaw<unknown[]>`
          SELECT 1 FROM post
           WHERE id = ${id}::uuid AND state::text = ${visible.state} FOR SHARE`;
        if (!posts.length) throw new HttpError("NOT_FOUND");
        await apply(tx, { userId, postId: id });
      });
      res.status(204).end();
    };

  // skipDuplicates — ON CONFLICT DO NOTHING: повтор сохраняет первую дату.
  router.put(
    "/me/like/:postId",
    ...guards,
    change((tx, data) =>
      tx.postLike.createMany({ data, skipDuplicates: true }),
    ),
  );
  router.delete(
    "/me/like/:postId",
    ...guards,
    change((tx, where) => tx.postLike.deleteMany({ where })),
  );
  router.put(
    "/me/saved/:postId",
    ...guards,
    change((tx, data) =>
      tx.savedPost.createMany({ data, skipDuplicates: true }),
    ),
  );
  // Членство в коллекциях владельца снимает каскад внешнего ключа.
  router.delete(
    "/me/saved/:postId",
    ...guards,
    change((tx, where) => tx.savedPost.deleteMany({ where })),
  );
  return router;
}
