import { useInfiniteQuery, type QueryClient } from "@tanstack/react-query";
import { useApiClient } from "../../api/ApiContext";
import { apiPath, type ApiPath } from "../../api/apiPath";
import type { QueryParams } from "../../api/client";
import { apiKey } from "../../api/queryKeys";
import type { Post } from "../posts/post";

/** Collection из docs/openapi.json. containsPost — только при запросе с postId. */
export interface Collection {
  id: string;
  name: string;
  visibleCount: number;
  covers: Post["image"][];
  containsPost?: boolean;
}

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export const COLLECTIONS = apiPath`/me/collections`;
/** Префикс всех ключей коллекций: список, список с postId, состав. */
export const collectionsKey = apiKey(COLLECTIONS);

/** Страницы списка /me по nextCursor (Posts или Collections). */
export function usePages<T>(path: ApiPath, query: QueryParams = {}) {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: apiKey(path, Object.keys(query).length ? query : undefined),
    queryFn: ({ pageParam, signal }) =>
      api.get<Page<T>>(path, {
        signal,
        query: { ...query, cursor: pageParam ?? undefined },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
}

/**
 * Подтверждённые liked/saved мема — во все закешированные ответы: сам мем и
 * списки страниц (лента, поиск, профиль, «Сохранённое», коллекции), чтобы
 * карточки и «Назад» не показывали старое состояние (ревью MB-208, L1).
 */
export function markPost(
  client: QueryClient,
  postId: string,
  patch: Partial<Pick<Post, "liked" | "saved">>,
) {
  const fix = (post: Post) =>
    post.id === postId ? { ...post, ...patch } : post;
  client.setQueriesData<unknown>({ queryKey: ["api"] }, (data: unknown) => {
    if (!data || typeof data !== "object") return data;
    const value = data as { id?: string; pages?: { items?: Post[] }[] };
    if (value.id === postId) return { ...value, ...patch };
    if (!Array.isArray(value.pages)) return data;
    return {
      ...value,
      pages: value.pages.map((page) =>
        Array.isArray(page?.items)
          ? { ...page, items: page.items.map(fix) }
          : page,
      ),
    };
  });
}

export function plural(n: number) {
  const tens = n % 100;
  const ones = n % 10;
  const word =
    tens >= 11 && tens <= 14
      ? "мемов"
      : ones === 1
        ? "мем"
        : ones >= 2 && ones <= 4
          ? "мема"
          : "мемов";
  return `${n} ${word}`;
}
