// Жизненный цикл публикации и публичная выдача (MB-302).
import express, { Router, type Request, type RequestHandler } from "express";
import type { Db, DbTransaction, PrismaClient } from "../../db/client.ts";
import type { Prisma } from "../../db/generated/client.ts";
import { HttpError } from "../../http/errors.ts";
import { readJson } from "../../http/read-json.ts";
import {
  requireAuth,
  requireCsrf,
  sessionLoader,
  withActiveSession,
} from "../../http/session-middleware.ts";
import {
  checkCategories,
  parseCategoryIds,
  parseTags,
  tagKeys,
} from "../catalog/catalog.ts";
import { createLimits } from "../accounts/rate-limit.ts";
import { prepareImage } from "../media/image.ts";
import { mediaStorage } from "../media/storage.ts";

export type Storage = ReturnType<typeof mediaStorage>;
let shared: Storage | undefined;
/** Клиент S3 создаётся при первом обращении: без S3 остальной API работает. */
export const sharedStorage = () => (shared ??= mediaStorage());

/** Общий критерий публичной видимости для чтения, поиска, профилей и файла. */
export const visible = { state: "visible" } as const;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** UUID из пути; неверный формат — 400. */
export function idParam(req: Request, name = "postId") {
  const id = String(req.params[name]);
  if (!uuid.test(id)) throw new HttpError("INVALID_INPUT");
  return id.toLowerCase();
}

type Metadata = ReturnType<typeof parseMetadata>;

const metadataKeys = [
  "caption",
  "categoryIds",
  "tags",
  "ownWork",
  "source",
  "usageBasis",
];

/** Полный набор метаданных: пропущенные caption, source и usageBasis — null. */
export function parseMetadata(value: unknown) {
  const fail = (field: string) =>
    new HttpError("INVALID_DATA", undefined, field);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw fail("metadata");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !metadataKeys.includes(key)))
    throw fail("metadata");
  const text = (key: string) => {
    const item = input[key];
    if (item === undefined || item === null) return null;
    if (typeof item !== "string") throw fail(key);
    return item.trim() || null;
  };
  const caption = text("caption");
  const source = text("source");
  const usageBasis = text("usageBasis");
  if (typeof input.ownWork !== "boolean") throw fail("ownWork");
  if (!input.ownWork && !source) throw fail("source");
  if (!input.ownWork && !usageBasis) throw fail("usageBasis");
  return {
    caption,
    categoryIds: parseCategoryIds(input.categoryIds),
    tags: parseTags(input.tags),
    ownWork: input.ownWork,
    source,
    usageBasis,
  };
}

const rawUpload = express.raw({
  type: "multipart/form-data",
  // Запас на JSON и границы частей; сам файл ограничивает prepareImage.
  limit: 8388608 + 262144,
});

const readUpload: RequestHandler = (req, res, next) => {
  const type = req.is("multipart/form-data");
  if (type !== "multipart/form-data") {
    next(new HttpError(type === null ? "INVALID_INPUT" : "UNSUPPORTED_MEDIA"));
    return;
  }
  rawUpload(req, res, (error?: unknown) => {
    const status =
      error && typeof error === "object" && "status" in error && error.status;
    if (status === 413) next(new HttpError("TOO_LARGE", undefined, "image"));
    else if (status) next(new HttpError("INVALID_INPUT"));
    else next(error);
  });
};

async function parseUpload(req: Request) {
  let form: FormData;
  try {
    form = await new Response(new Uint8Array(req.body as Buffer), {
      headers: { "content-type": String(req.get("content-type")) },
    }).formData();
  } catch {
    throw new HttpError("INVALID_INPUT");
  }
  const [part, ...extraMetadata] = form.getAll("metadata");
  let raw: unknown;
  try {
    if (!part || extraMetadata.length) throw new Error();
    raw = JSON.parse(typeof part === "string" ? part : await part.text());
  } catch {
    throw new HttpError("INVALID_DATA", undefined, "metadata");
  }
  const metadata = parseMetadata(raw);
  const [image, ...extraImages] = form.getAll("image");
  if (!(image instanceof File) || extraImages.length)
    throw new HttpError("INVALID_DATA", undefined, "image");
  return {
    metadata,
    file: Buffer.from(await image.arrayBuffer()),
    mime: image.type,
  };
}

function parseEdit(body: unknown) {
  const input = (body ?? {}) as Record<string, unknown>;
  if (
    typeof body !== "object" ||
    Object.keys(input).some((key) => key !== "revision" && key !== "metadata")
  )
    throw new HttpError("INVALID_DATA");
  const { revision } = input;
  if (!Number.isInteger(revision) || (revision as number) < 1)
    throw new HttpError("INVALID_DATA", undefined, "revision");
  return {
    revision: revision as number,
    metadata: parseMetadata(input.metadata),
  };
}

const fields = (m: Metadata) => ({
  caption: m.caption,
  ownWork: m.ownWork,
  source: m.source,
  usageBasis: m.usageBasis,
});

async function saveRelations(tx: DbTransaction, postId: string, m: Metadata) {
  await tx.postCategory.createMany({
    data: m.categoryIds.map((categoryId) => ({ postId, categoryId })),
  });
  const tags = await tagKeys(tx, m.tags);
  if (tags.length)
    await tx.postTag.createMany({
      data: tags.map((tag) => ({ postId, ...tag })),
    });
  return tags;
}

/** Блокирует строку и проверяет автора. Чужой скрытый и удалённый — 404. */
async function lockOwnPost(tx: DbTransaction, id: string, userId: string) {
  const [post] = await tx.$queryRaw<
    { author: string; state: string; revision: number }[]
  >`SELECT author_id::text AS author, state::text AS state, revision
      FROM post WHERE id = ${id}::uuid FOR UPDATE`;
  if (
    !post ||
    post.state === "deleted" ||
    (post.state === "hidden" && post.author !== userId)
  )
    throw new HttpError("NOT_FOUND");
  if (post.author !== userId) throw new HttpError("FORBIDDEN");
  return post;
}

async function signedIn(tx: DbTransaction, res: express.Response) {
  const { session } = await withActiveSession(tx, res);
  if (!session.authenticated) throw new HttpError("AUTH_REQUIRED");
  return session.userId;
}

/** Карточки по контракту Post в порядке ids; owner — только автору. */
export async function presentPosts(db: Db, ids: string[], viewer?: string) {
  const rows = await db.post.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      authorId: true,
      publishedAt: true,
      caption: true,
      revision: true,
      ownWork: true,
      source: true,
      usageBasis: true,
      width: true,
      height: true,
      author: { select: { id: true, nickname: true } },
      categories: {
        select: { category: { select: { id: true, name: true } } },
        orderBy: { category: { name: "asc" } },
      },
      tags: {
        where: { blocked: false },
        select: { label: true },
        orderBy: { tagKey: "asc" },
      },
    },
  });
  const marks = { userId: viewer ?? "", postId: { in: ids } };
  const [likes, saves] = viewer
    ? await Promise.all([
        db.postLike.findMany({ where: marks, select: { postId: true } }),
        db.savedPost.findMany({ where: marks, select: { postId: true } }),
      ])
    : [[], []];
  const liked = new Set(likes.map((mark) => mark.postId));
  const saved = new Set(saves.map((mark) => mark.postId));
  const own = rows.filter((post) => post.authorId === viewer);
  const counts = new Map<string, number>();
  for (const post of own)
    counts.set(
      post.id,
      await db.postLike.count({ where: { postId: post.id } }),
    );
  const byId = new Map(rows.map((post) => [post.id, post]));
  return ids.flatMap((id) => {
    const post = byId.get(id);
    if (!post) return [];
    const categories = post.categories.map((item) => item.category);
    const tags = post.tags.map((tag) => tag.label);
    return {
      id: post.id,
      author: post.author,
      publishedAt: post.publishedAt,
      caption: post.caption,
      categories,
      tags,
      image: {
        url: `/api/posts/${post.id}/image`,
        width: post.width,
        height: post.height,
      },
      sharePath: "/posts/" + post.id,
      liked: liked.has(post.id),
      saved: saved.has(post.id),
      ...(counts.has(post.id) && {
        owner: {
          revision: post.revision,
          likeCount: counts.get(post.id)!,
          metadata: {
            categoryIds: categories.map((category) => category.id),
            caption: post.caption,
            tags,
            ownWork: post.ownWork,
            source: post.source,
            usageBasis: post.usageBasis,
          },
        },
      }),
    };
  });
}

async function present(db: Db, where: { id: string }, viewer?: string) {
  const post = await db.post.findFirst({ where, select: { id: true } });
  if (!post) throw new HttpError("NOT_FOUND");
  return (await presentPosts(db, [post.id], viewer))[0];
}

/** Строковый параметр запроса; повтор параметра — 400. */
export function queryParam(req: Request, name: string) {
  const value = req.query[name];
  if (value !== undefined && typeof value !== "string")
    throw new HttpError("INVALID_INPUT");
  return value;
}

function readCursor(value: string, scope: string) {
  try {
    const [owner, at, id] = JSON.parse(
      Buffer.from(value, "base64url").toString(),
    ) as unknown[];
    const publishedAt = new Date(at as string);
    if (owner === scope && uuid.test(id as string) && !isNaN(+publishedAt))
      return { publishedAt, id: id as string };
  } catch {
    // ниже общий ответ
  }
  throw new HttpError("INVALID_INPUT");
}

/**
 * Страница видимых карточек от новых к старым, при равном времени — по ID.
 * Курсор хранит последнюю позицию и привязан к запросу через scope.
 */
export async function listPosts(
  db: Db,
  req: Request,
  where: Prisma.PostWhereInput,
  scope: string,
  viewer?: string,
) {
  const rawLimit = queryParam(req, "limit") ?? "20";
  const limit = Number(rawLimit);
  if (!/^\d+$/.test(rawLimit) || limit < 1 || limit > 50)
    throw new HttpError("INVALID_INPUT");
  const cursor = queryParam(req, "cursor");
  const after = cursor && readCursor(cursor, scope);
  const rows = await db.post.findMany({
    where: {
      AND: [
        where,
        visible,
        after
          ? {
              OR: [
                { publishedAt: { lt: after.publishedAt } },
                { publishedAt: after.publishedAt, id: { lt: after.id } },
              ],
            }
          : {},
      ],
    },
    orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: { id: true, publishedAt: true },
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: await presentPosts(
      db,
      page.map((row) => row.id),
      viewer,
    ),
    nextCursor:
      rows.length > limit && last
        ? Buffer.from(
            JSON.stringify([scope, last.publishedAt.toISOString(), last.id]),
          ).toString("base64url")
        : null,
  };
}

/** ID пользователя из сессии или undefined для гостя. */
export function viewerId(res: express.Response) {
  const session = res.locals.session;
  return session?.authenticated ? session.userId : undefined;
}

export function postsRouter(
  client: () => PrismaClient,
  storage: () => Storage = sharedStorage,
) {
  const router = Router();
  const load = sessionLoader(client);
  const guards = [load, requireAuth, requireCsrf];
  const viewer = viewerId;

  const limits = createLimits();
  // До чтения тела и обработки файла; отклонённые попытки тоже учитываются.
  const limitPosts: RequestHandler = (_req, res, next) => {
    const wait = limits.post(viewer(res) ?? "");
    if (wait > 0) {
      res.set("Retry-After", String(wait));
      throw new HttpError("RATE_LIMITED");
    }
    next();
  };

  router.post("/posts", ...guards, limitPosts, readUpload, async (req, res) => {
    const { metadata, file, mime } = await parseUpload(req);
    await checkCategories(client(), metadata.categoryIds);
    const image = await prepareImage(file, mime);
    const key = await storage().write(image);
    let created: { id: string; userId: string };
    try {
      created = await client().$transaction(async (tx) => {
        const userId = await signedIn(tx, res);
        const { id } = await tx.post.create({
          data: {
            ...fields(metadata),
            authorId: userId,
            objectKey: key,
            mime: image.mime,
            byteSize: image.byteSize,
            width: image.width,
            height: image.height,
          },
          select: { id: true },
        });
        await saveRelations(tx, id, metadata);
        return { id, userId };
      });
    } catch (error) {
      // Объект без зафиксированной публикации удаляется; сбой удаления не скрывает исходную ошибку.
      await storage()
        .remove(key)
        .catch((cleanup: unknown) =>
          console.error("Не удалён объект", key, cleanup),
        );
      throw error;
    }
    res
      .status(201)
      .json(await present(client(), { id: created.id }, created.userId));
  });

  router.get("/posts/:postId", load, async (req, res) => {
    const id = idParam(req);
    res.json(await present(client(), { id, ...visible }, viewer(res)));
  });

  router.get("/posts/:postId/image", async (req, res) => {
    const id = idParam(req);
    const post = await client().post.findFirst({
      where: { id, ...visible },
      select: { objectKey: true, mime: true },
    });
    if (!post) throw new HttpError("NOT_FOUND");
    const bytes = await storage().read(post.objectKey);
    res.set("X-Content-Type-Options", "nosniff").type(post.mime).send(bytes);
  });

  router.put(
    "/posts/:postId/metadata",
    ...guards,
    readJson,
    async (req, res) => {
      const id = idParam(req);
      const { revision, metadata } = parseEdit(req.body);
      const userId = await client().$transaction(async (tx) => {
        const userId = await signedIn(tx, res);
        const post = await lockOwnPost(tx, id, userId);
        if (post.revision !== revision) throw new HttpError("CONFLICT");
        await checkCategories(tx, metadata.categoryIds);
        const keys = (await tagKeys(tx, metadata.tags)).map(
          (tag) => tag.tagKey,
        );
        // Снятый модератором тег нельзя вернуть старой формой.
        if (
          await tx.postTag.count({
            where: { postId: id, blocked: true, tagKey: { in: keys } },
          })
        )
          throw new HttpError("CONFLICT");
        await tx.post.update({
          where: { id },
          data: { ...fields(metadata), revision: { increment: 1 } },
        });
        await tx.postCategory.deleteMany({ where: { postId: id } });
        await tx.postTag.deleteMany({ where: { postId: id, blocked: false } });
        await saveRelations(tx, id, metadata);
        return userId;
      });
      res.json(await present(client(), { id }, userId));
    },
  );

  router.delete("/posts/:postId", ...guards, async (req, res) => {
    const id = idParam(req);
    await client().$transaction(async (tx) => {
      await lockOwnPost(tx, id, await signedIn(tx, res));
      // Файл сохраняется до решения о физической очистке (DATABASE.md).
      // Смена состояния атомарно увеличивает revision (DATABASE.md).
      await tx.$executeRaw`UPDATE post SET state = 'deleted',
        revision = revision + 1, state_changed_at = CURRENT_TIMESTAMP
        WHERE id = ${id}::uuid`;
    });
    res.status(204).end();
  });

  return router;
}
