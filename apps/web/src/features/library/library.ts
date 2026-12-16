import { useInfiniteQuery } from "@tanstack/react-query";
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
