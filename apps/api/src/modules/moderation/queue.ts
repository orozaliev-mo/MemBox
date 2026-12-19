import type { RequestHandler } from "express";
import type { PrismaClient } from "../../db/client.ts";
import { cut, readPage } from "../pagination.ts";
import { moderatorId } from "./access.ts";

export function listReports(client: () => PrismaClient): RequestHandler {
  return async (req, res) => {
    const result = await client().$transaction(async (tx) => {
      const scope = "reports:" + (await moderatorId(tx, res));
      const { limit, after } = readPage(req, scope, true);
      const rows = await tx.report.findMany({
        where: {
          decision: null,
          ...(after && {
            OR: [
              { createdAt: { gt: after.at } },
              { createdAt: after.at, id: { gt: after.id } },
            ],
          }),
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: limit + 1,
        select: {
          id: true,
          createdAt: true,
          postId: true,
          reason: true,
          note: true,
          post: {
            select: {
              state: true,
              caption: true,
              ownWork: true,
              source: true,
              usageBasis: true,
              categories: {
                select: { categoryId: true },
                orderBy: { categoryId: "asc" },
              },
              tags: {
                where: { blocked: false },
                select: { label: true },
                orderBy: { tagKey: "asc" },
              },
            },
          },
        },
      });
      const { page, nextCursor } = cut(
        rows.map((row) => ({ ...row, at: row.createdAt })),
        limit,
        scope,
      );
      const items = page.map(
        ({ id, postId, createdAt, reason, note, post }) => {
          const { state, ownWork } = post;
          const categoryIds = post.categories.map((c) => c.categoryId);
          const deleted = state === "deleted";
          const caption = deleted ? null : post.caption;
          const tags = deleted ? [] : post.tags.map((t) => t.label);
          const metadata = deleted
            ? { categoryIds, ownWork }
            : {
                categoryIds,
                ownWork,
                caption,
                tags,
                source: post.source,
                usageBasis: post.usageBasis,
              };
          return {
            id,
            postId,
            createdAt,
            reason,
            note,
            state,
            caption,
            tags,
            metadata,
            reviewImageUrl: "/api/moderation/reports/" + id + "/image",
          };
        },
      );
      return { items, nextCursor };
    });
    res.json(result);
  };
}
