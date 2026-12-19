// Фикстуры поиска и публичного профиля (MB-206) по схемам Posts и Profile
// (docs/openapi.json) до серверных маршрутов MB-304. Совпадение со схемами
// проверяет discovery.test.ts.
import { fixtureCategories, fixturePost } from "./catalog";
import type { FixtureReply, FixtureRequest } from "./fixtureTransport";

const [work, study, animals] = fixtureCategories.items as [
  (typeof fixtureCategories.items)[number],
  (typeof fixtureCategories.items)[number],
  (typeof fixtureCategories.items)[number],
];

export const fixtureProfiles = [
  { id: "00000000-0000-4000-8000-0000000000b1", nickname: "kotofey" },
  { id: "00000000-0000-4000-8000-0000000000b2", nickname: "mem_lab" },
  /** Автор без публикаций. */
  { id: "00000000-0000-4000-8000-0000000000b3", nickname: "quiet" },
] as const;

function post(
  n: number,
  author: (typeof fixtureProfiles)[number],
  category: typeof work,
  caption: string | null,
  tags: string[],
) {
  const id = `00000000-0000-4000-8000-00000000d00${n}`;
  return {
    ...fixturePost,
    id,
    author: { ...author },
    publishedAt: `2026-12-1${6 - n}T12:00:00Z`,
    caption,
    categories: [category],
    tags,
    image: { url: `/api/posts/${id}/image`, width: 720, height: 600 + n * 60 },
    sharePath: `/posts/${id}`,
  };
}

/** Видимые публикации, от новых к старым. */
export const fixtureDiscoveryPosts = [
  post(1, fixtureProfiles[0], work, "Кот на созвоне", [
    "котНаСозвоне",
    "созвон",
  ]),
  post(2, fixtureProfiles[1], study, "Сессия близко", ["учёба"]),
  post(3, fixtureProfiles[0], animals, null, ["котНаСозвонеВечером"]),
  post(4, fixtureProfiles[1], work, "Дедлайн в пятницу", ["дедлайн"]),
  post(5, fixtureProfiles[0], work, "Утренний созвон", ["созвон"]),
];

/**
 * Страница списка. Курсор фикстур — позиция следующего элемента
 * ("from-N"), для клиента непрозрачен. Размер страницы фикстур — 2, чтобы
 * «Показать ещё» было видно на пяти публикациях (у сервера по умолчанию 20).
 */
export function fixturePostsPage<T>(
  items: readonly T[],
  cursor: string | null = null,
  size = 2,
) {
  const start = cursor ? Number(cursor.slice("from-".length)) : 0;
  const end = start + size;
  return {
    items: items.slice(start, end),
    nextCursor: end < items.length ? `from-${end}` : null,
  };
}

const lower = (text: string) => text.toLocaleLowerCase("ru");

/** GET /search: один критерий; # — точный тег; без критерия — пустая страница. */
export function fixtureSearch({ query }: FixtureRequest): FixtureReply {
  const q = query.get("q")?.trim();
  const categoryId = query.get("categoryId");
  const cursor = query.get("cursor");
  if ((q && categoryId) || (cursor && !/^from-\d+$/.test(cursor)))
    return { error: 400 };
  let items: typeof fixtureDiscoveryPosts = [];
  if (categoryId)
    items = fixtureDiscoveryPosts.filter((p) =>
      p.categories.some((c) => c.id === categoryId),
    );
  else if (q?.startsWith("#"))
    items = fixtureDiscoveryPosts.filter((p) =>
      p.tags.some((tag) => lower(tag) === lower(q.slice(1))),
    );
  else if (q)
    items = fixtureDiscoveryPosts.filter((p) =>
      [p.caption ?? "", ...p.categories.map((c) => c.name), ...p.tags].some(
        (text) => lower(text).includes(lower(q)),
      ),
    );
  return { status: 200, body: fixturePostsPage(items, cursor) };
}

const profile = (userId: string | undefined) =>
  fixtureProfiles.find((p) => p.id === userId);

/** GET /profiles/{userId}: только id и nickname (Profile). */
export function fixtureProfile({ params }: FixtureRequest): FixtureReply {
  const found = profile(params.userId);
  return found ? { status: 200, body: { ...found } } : { error: 404 };
}

/** GET /profiles/{userId}/posts: публикации автора по курсору. */
export function fixtureProfilePosts({
  params,
  query,
}: FixtureRequest): FixtureReply {
  if (!profile(params.userId)) return { error: 404 };
  const items = fixtureDiscoveryPosts.filter(
    (p) => p.author.id === params.userId,
  );
  return {
    status: 200,
    body: fixturePostsPage(items, query.get("cursor")),
  };
}
