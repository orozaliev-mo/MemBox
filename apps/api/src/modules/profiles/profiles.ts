// Публичный профиль и видимые публикации автора (MB-304).
import { Router, type Request } from "express";
import type { PrismaClient } from "../../db/client.ts";
import { HttpError } from "../../http/errors.ts";
import { sessionLoader } from "../../http/session-middleware.ts";
import { idParam, listPosts, viewerId } from "../posts/posts.ts";

export function profilesRouter(client: () => PrismaClient) {
  const router = Router();
  // Почта, роль и библиотека в публичный профиль не попадают.
  const profile = async (req: Request) => {
    const account = await client().account.findUnique({
      where: { id: idParam(req, "userId") },
      select: { id: true, nickname: true },
    });
    if (!account) throw new HttpError("NOT_FOUND");
    return account;
  };
  router.get("/profiles/:userId", async (req, res) => {
    res.json(await profile(req));
  });
  router.get(
    "/profiles/:userId/posts",
    sessionLoader(client),
    async (req, res) => {
      const { id } = await profile(req);
      res.json(
        await listPosts(
          client(),
          req,
          { authorId: id },
          "profile:" + id,
          viewerId(res),
        ),
      );
    },
  );
  return router;
}
