import { Router } from "express";
import { Prisma } from "../../db/generated/client.ts";
import type { DbTransaction, PrismaClient } from "../../db/client.ts";
import { HttpError } from "../../http/errors.ts";
import {
  sessionLoader,
  requireSession,
  requireCsrf,
  withActiveSession,
} from "../../http/session-middleware.ts";
import { activity, lockRun } from "./run.ts";
import { uuid } from "./views/ids.ts";

import { presentPosts, visible } from "../posts/posts.ts";
import { selectPage, tail } from "./selection.ts";

// PostgreSQL прерывает Repeatable Read при изменении строки после снимка.
// На повторе нужны новый снимок и повторная проверка прав и сроков.
async function pageTransaction<T>(
  db: PrismaClient,
  read: (tx: DbTransaction) => Promise<T>,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.$transaction(read, { isolationLevel: "RepeatableRead" });
    } catch (error) {
      if (
        attempt >= 3 ||
        !(error instanceof Prisma.PrismaClientKnownRequestError)
      )
        throw error;
      // Для SELECT ... FOR UPDATE/SHARE адаптер pg передаёт SQLSTATE внутри P2010.
      const adapter = error.meta?.driverAdapterError as
        { cause?: { originalCode?: string } } | undefined;
      if (
        error.code !== "P2034" &&
        !(error.code === "P2010" && adapter?.cause?.originalCode === "40001")
      )
        throw error;
    }
  }
}

export function pagesRouter(client: () => PrismaClient) {
  const router = Router();
  const guards = [sessionLoader(client), requireSession, requireCsrf];
  router.put("/feeds/:runId", ...guards, async (req, res) => {
    const id = String(req.params.runId);
    if (!uuid.test(id)) throw new HttpError("INVALID_INPUT");
    const result = await client().$transaction(async (tx) => {
      const { session, tokenHash } = await withActiveSession(tx, res);
      await tx.feedRun.createMany({
        data: [
          {
            id,
            sessionHash: Uint8Array.from(tokenHash),
            ...(await activity(tx, session.expiresAt)),
            continuation: {
              mode: "general",
              position: 0,
              pending: [],
              assigned: [],
              previous: [],
            },
          },
        ],
        skipDuplicates: true,
      });
      const { nextPage, expiresAt } = await lockRun(
        tx,
        id,
        tokenHash,
        session.expiresAt,
      );
      return { runId: id.toLowerCase(), nextPage, expiresAt };
    });
    res.json(result);
  });

  router.put("/feeds/:runId/pages/:pageNo", ...guards, async (req, res) => {
    const runId = String(req.params.runId),
      raw = String(req.params.pageNo);
    const pageNo = Number(raw);
    if (
      !uuid.test(runId) ||
      !/^\d+$/.test(raw) ||
      !Number.isSafeInteger(pageNo)
    )
      throw new HttpError("INVALID_INPUT");
    const result = await pageTransaction(client(), async (tx) => {
      const { session, tokenHash } = await withActiveSession(tx, res);
      const userId = session.authenticated ? session.userId : undefined;
      const run = await lockRun(tx, runId, tokenHash, session.expiresAt);
      if (pageNo > run.nextPage) throw new HttpError("CONFLICT");
      let ids: string[];
      if (pageNo === run.nextPage) {
        const page = await selectPage(
          tx,
          runId,
          userId,
          run.times.lastActiveAt,
          run.continuation,
        );
        ids = page.ids;
        await tx.feedPage.create({ data: { runId, pageNo } });
        if (ids.length)
          await tx.feedItem.createMany({
            data: ids.map((postId, position) => ({
              runId,
              pageNo,
              postId,
              position,
            })),
          });
        await tx.feedRun.update({
          where: { id: runId },
          data: {
            ...run.times,
            nextPage: pageNo + 1,
            continuation: { ...page.continuation },
          },
        });
      } else {
        const rows = await tx.feedItem.findMany({
          where: { runId, pageNo, post: visible },
          orderBy: { position: "asc" },
          select: { postId: true },
        });
        ids = rows.map((row) => row.postId);
        await tx.feedRun.update({ where: { id: runId }, data: run.times });
      }
      // Изменение видимости после снимка вызовет конфликт сериализации.
      // После блокировки публикации останутся видимыми до фиксации порции.
      if (ids.length)
        await tx.$queryRaw`
 SELECT id FROM post WHERE id=ANY(${ids}::uuid[]) AND state::text=${visible.state}
 ORDER BY id FOR SHARE`;
      const items = ids.length ? await presentPosts(tx, ids, userId) : [];
      return {
        pageNo,
        nextPage: pageNo + 1,
        items,
        tail: await tail(tx, runId, userId),
      };
    });
    res.json(result);
  });
  return router;
}
