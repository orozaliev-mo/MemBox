// Фикстуры категорий и публикации по схемам Categories и Post (docs/openapi.json)
// для интересов и повтора действия после входа (MB-203). Совпадение со
// схемами проверяет fixtureTransport.test.ts.

export const fixtureCategories = {
  items: [
    { id: "00000000-0000-4000-8000-0000000000c1", name: "Работа" },
    { id: "00000000-0000-4000-8000-0000000000c2", name: "Учёба" },
    { id: "00000000-0000-4000-8000-0000000000c3", name: "Животные" },
  ],
};

const postId = "00000000-0000-4000-8000-0000000000a1";

export const fixturePost = {
  id: postId,
  author: { id: "00000000-0000-4000-8000-0000000000b1", nickname: "kotofey" },
  publishedAt: "2026-12-11T12:00:00Z",
  caption: "Кот на созвоне",
  categories: [fixtureCategories.items[0]],
  tags: ["созвон"],
  image: { url: `/api/posts/${postId}/image`, width: 720, height: 960 },
  sharePath: `/posts/${postId}`,
  liked: false,
  saved: false,
};

const ownPostId = "00000000-0000-4000-8000-0000000000a2";

/** Своя публикация участника (memberSession): owner с ревизией и метаданными. */
export const fixtureOwnPost = {
  ...fixturePost,
  id: ownPostId,
  author: { id: "00000000-0000-4000-8000-000000000011", nickname: "tester" },
  image: { url: `/api/posts/${ownPostId}/image`, width: 720, height: 960 },
  sharePath: `/posts/${ownPostId}`,
  owner: {
    revision: 1,
    likeCount: 0,
    metadata: {
      categoryIds: [fixtureCategories.items[0]!.id],
      caption: "Кот на созвоне",
      tags: ["созвон"],
      ownWork: false,
      source: "Архив автора",
      usageBasis: "Разрешение автора",
    },
  },
};

const feedSizes = [
  [720, 960],
  [800, 600],
  [600, 1400],
  [720, 720],
  [640, 900],
  [900, 500],
  [720, 1280],
  [500, 500],
  [700, 1000],
  [1000, 700],
  [600, 800],
  [720, 2000],
] as const;

/**
 * Каталог ленты MB-205: 12 публикаций разной высоты (схема Post). Порции
 * режима разработки: 10 карточек с tail=more, 2 с check_new, затем пусто.
 */
export const fixtureFeedPosts = feedSizes.map(([width, height], index) => {
  const id = `00000000-0000-4000-8000-00000000f${String(index + 1).padStart(3, "0")}`;
  return {
    ...fixturePost,
    id,
    caption: `Мем ${index + 1}`,
    categories: [fixtureCategories.items[index % 3]!],
    image: { url: `/api/posts/${id}/image`, width, height },
    sharePath: `/posts/${id}`,
  };
});

/** Порция pageNo по каталогу из total публикаций (до 10 в порции). */
export function fixtureFeedPage(pageNo: number, total = 12) {
  const items = fixtureFeedPosts
    .slice(0, total)
    .slice(pageNo * 10, pageNo * 10 + 10);
  const more = (pageNo + 1) * 10 < total;
  return {
    pageNo,
    nextPage: pageNo + 1,
    items,
    tail: more
      ? "more"
      : total === 0
        ? "catalog_empty"
        : items.length
          ? "check_new"
          : "all_viewed",
  };
}
