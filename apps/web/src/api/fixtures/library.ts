// Фикстуры личной библиотеки (MB-208) по схемам Post, Posts, Collection,
// Collections и Name (docs/openapi.json) до серверных маршрутов MB-406–408.
// Совпадение со схемами проверяет library.test.ts.
import { fixtureOwnPost, fixturePost } from "./catalog";
import type {
  FixtureHandler,
  FixtureReply,
  FixtureRequest,
} from "./fixtureTransport";

type Post = typeof fixturePost & { owner?: unknown };

interface Stored {
  id: string;
  name: string;
  posts: string[];
}

/** Курсор фикстур — позиция следующего элемента ("from-N"), страница — 2. */
function page<T>(items: T[], cursor: string | null) {
  if (cursor && !/^from-\d+$/.test(cursor)) return null;
  const start = cursor ? Number(cursor.slice("from-".length)) : 0;
  const end = start + 2;
  return {
    items: items.slice(start, end),
    nextCursor: end < items.length ? `from-${end}` : null,
  };
}

const collectionId = (n: number) =>
  `00000000-0000-4000-8000-00000000c${String(n).padStart(3, "0")}`;

/**
 * Маршруты /me библиотеки одного владельца с общим состоянием. Владелец —
 * текущая сессия; чужая или неизвестная коллекция — 404, членство
 * несохранённого мема — 409. Сохранение снимает мем из всех коллекций.
 */
export function createLibraryFixtures(
  options: {
    posts?: Post[];
    saved?: string[];
    liked?: string[];
    collections?: { name: string; posts: string[] }[];
  } = {},
) {
  const posts = options.posts ?? [fixturePost, fixtureOwnPost];
  const saved = [...(options.saved ?? [])];
  const liked = new Set(options.liked ?? []);
  let next = 0;
  const collections: Stored[] = (options.collections ?? []).map((c) => ({
    id: collectionId(++next),
    name: c.name,
    posts: [...c.posts],
  }));
  const known = (id: string) => posts.find((p) => p.id === id);
  const view = (post: Post) => ({
    ...post,
    liked: liked.has(post.id),
    saved: saved.includes(post.id),
  });
  const visible = (ids: string[]) =>
    ids.map(known).filter((p): p is Post => !!p);
  const reply = (body: unknown): FixtureReply =>
    body ? { status: 200, body } : { error: 400 };

  function mark(set: "like" | "saved", on: boolean): FixtureHandler {
    return ({ params }: FixtureRequest) => {
      const id = params.postId!;
      if (!known(id)) return { error: 404 };
      if (set === "like") {
        if (on) liked.add(id);
        else liked.delete(id);
      } else if (on) {
        if (!saved.includes(id)) saved.unshift(id);
      } else {
        saved.splice(0, saved.length, ...saved.filter((x) => x !== id));
        for (const c of collections) c.posts = c.posts.filter((x) => x !== id);
      }
      return { status: 204 };
    };
  }

  function list({ query }: FixtureRequest): FixtureReply {
    const postId = query.get("postId");
    const items = collections.map((c) => {
      const members = visible(c.posts);
      return {
        id: c.id,
        name: c.name,
        visibleCount: members.length,
        covers: members.slice(0, 3).map((p) => p.image),
        ...(postId ? { containsPost: c.posts.includes(postId) } : {}),
      };
    });
    return reply(page(items, query.get("cursor")));
  }

  function create({ body }: FixtureRequest): FixtureReply {
    const name = String(
      (JSON.parse(String(body)) as { name?: unknown }).name ?? "",
    ).trim();
    if (!name) return { error: 422 };
    const stored = { id: collectionId(++next), name, posts: [] };
    collections.push(stored);
    return {
      status: 201,
      body: { id: stored.id, name, visibleCount: 0, covers: [] },
    };
  }

  const find = (id: string) => collections.find((c) => c.id === id);

  function members({ params, query }: FixtureRequest): FixtureReply {
    const found = find(params.collectionId!);
    if (!found) return { error: 404 };
    return reply(page(visible(found.posts).map(view), query.get("cursor")));
  }

  function membership(on: boolean): FixtureHandler {
    return ({ params }: FixtureRequest) => {
      const found = find(params.collectionId!);
      const id = params.postId!;
      if (!found || !known(id)) return { error: 404 };
      if (on && !saved.includes(id)) return { error: 409 };
      found.posts = found.posts.filter((x) => x !== id);
      if (on) found.posts.unshift(id);
      return { status: 204 };
    };
  }

  const handlers: Record<string, FixtureHandler> = {
    "PUT /me/like/:postId": mark("like", true),
    "DELETE /me/like/:postId": mark("like", false),
    "PUT /me/saved/:postId": mark("saved", true),
    "DELETE /me/saved/:postId": mark("saved", false),
    "GET /me/saved": ({ query }) =>
      reply(page(visible(saved).map(view), query.get("cursor"))),
    "GET /me/collections": list,
    "POST /me/collections": create,
    "DELETE /me/collections/:collectionId": ({ params }) => {
      const found = find(params.collectionId!);
      if (!found) return { error: 404 };
      collections.splice(collections.indexOf(found), 1);
      return { status: 204 };
    },
    "GET /me/collections/:collectionId/posts": members,
    "PUT /me/collections/:collectionId/posts/:postId": membership(true),
    "DELETE /me/collections/:collectionId/posts/:postId": membership(false),
  };
  return {
    handlers,
    collections,
    /** Публикация с liked и saved текущего владельца — для GET /posts/{id}. */
    view,
  };
}
