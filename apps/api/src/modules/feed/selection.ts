import type { DbTransaction } from "../../db/client.ts";
import { visible } from "../posts/posts.ts";
import { rankPage, type Continuation } from "./ranking/rank.ts";
import { week } from "./ranking/signals.ts";
import { uuid } from "./views/ids.ts";

function categories(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((id) => typeof id === "string" && uuid.test(id))
  );
}

function readContinuation(value: unknown): Continuation {
  if (
    !value ||
    typeof value !== "object" ||
    !(
      "mode" in value &&
      (value.mode === "general" || value.mode === "personal")
    ) ||
    !(
      "position" in value &&
      typeof value.position === "number" &&
      Number.isInteger(value.position) &&
      value.position >= 0 &&
      value.position <= 4
    ) ||
    !("pending" in value && categories(value.pending)) ||
    !(
      "assigned" in value &&
      categories(value.assigned) &&
      value.assigned.length <= value.position
    ) ||
    !("previous" in value && categories(value.previous))
  )
    throw new Error("Некорректное продолжение ленты");
  const { mode, position, pending, assigned, previous } = value;
  return { mode, position, pending, assigned, previous };
}

export async function selectPage(
  tx: DbTransaction,
  runId: string,
  userId: string | undefined,
  now: Date,
  continuation: unknown,
) {
  const interests = userId
    ? await tx.interest.findMany({
        where: { userId },
        select: { categoryId: true },
      })
    : [];
  const viewed = userId
    ? await tx.viewed.findMany({ where: { userId }, select: { postId: true } })
    : await tx.guestViewed.findMany({
        where: { runId },
        select: { postId: true },
      });
  const issued = await tx.feedItem.findMany({
    where: { runId },
    select: { postId: true },
  });
  // Для личных весов нужны и старые реакции на уже просмотренные мемы.
  const signals = {
    where: {
      OR: [
        { createdAt: { gte: new Date(now.getTime() - week) } },
        ...(userId ? [{ userId }] : []),
      ],
    },
    select: { userId: true, createdAt: true },
  };
  const posts = await tx.post.findMany({
    where: visible,
    select: {
      id: true,
      authorId: true,
      publishedAt: true,
      categories: { select: { categoryId: true } },
      ...(userId && { likes: signals, saves: signals }),
    },
  });
  return rankPage({
    now: now.getTime(),
    continuation: readContinuation(continuation),
    viewer: userId
      ? { id: userId, interests: interests.map((c) => c.categoryId) }
      : null,
    issued: issued.map((row) => row.postId),
    viewed: viewed.map((row) => row.postId),
    posts: posts.map((post) => ({
      id: post.id,
      authorId: post.authorId,
      visible: true,
      publishedAt: post.publishedAt.getTime(),
      categories: post.categories.map((c) => c.categoryId),
      actions: [
        ...(post.likes ?? []).map(({ userId, createdAt }) => ({
          userId,
          createdAt: createdAt.getTime(),
          kind: "like" as const,
        })),
        ...(post.saves ?? []).map(({ userId, createdAt }) => ({
          userId,
          createdAt: createdAt.getTime(),
          kind: "save" as const,
        })),
      ],
    })),
  });
}

export async function tail(tx: DbTransaction, runId: string, userId?: string) {
  const select = { id: true };
  const unseen = userId
    ? { views: { none: { userId } } }
    : { guestViews: { none: { runId } } };
  if (
    await tx.post.findFirst({
      select,
      where: { ...visible, ...unseen, feedItems: { none: { runId } } },
    })
  )
    return "more";
  if (await tx.post.findFirst({ select, where: { ...visible, ...unseen } }))
    return "check_new";
  return (await tx.post.findFirst({ select, where: visible }))
    ? "all_viewed"
    : "catalog_empty";
}
