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
