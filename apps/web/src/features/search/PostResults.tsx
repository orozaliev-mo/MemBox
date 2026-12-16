import {
  useInfiniteQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useApiClient } from "../../api/ApiContext";
import type { ApiPath } from "../../api/apiPath";
import type { QueryParams } from "../../api/client";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import type { Post } from "../posts/post";
import styles from "./search.module.css";

/** Ответ списка публикаций (схема Posts): nextCursor=null — конец. */
interface Posts {
  items: Post[];
  nextCursor: string | null;
}

type PostPages = UseInfiniteQueryResult<InfiniteData<Posts>>;

/**
 * Список публикаций по курсору (GET /search, GET /profiles/{id}/posts).
 * Ключ включает критерий: его смена начинает список заново. Следующая
 * страница — только по nextCursor последней; повтор после ошибки запрашивает
 * тот же курсор, загруженные страницы остаются.
 */
export function usePostPages(
  path: ApiPath,
  query: QueryParams,
  enabled = true,
): PostPages {
  const api = useApiClient();
  return useInfiniteQuery({
    queryKey: apiKey(path, query),
    queryFn: ({ pageParam, signal }) =>
      api.get<Posts>(path, {
        signal,
        query: { ...query, cursor: pageParam ?? undefined },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
}

/**
 * Результаты со состояниями: загрузка, пусто, ошибка с «Повторить»,
 * «Показать ещё» до nextCursor=null.
 */
export function PostResults({
  pages,
  label,
  empty,
  error,
}: {
  pages: PostPages;
  label: string;
  empty: ReactNode;
  error: string;
}) {
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  let state;
  if (pages.isError)
    state = (
      <div>
        <p>{error}</p>
        <Button
          variant="secondary"
          disabled={pages.isFetching}
          onClick={() =>
            void (items.length ? pages.fetchNextPage() : pages.refetch())
          }
        >
          Повторить
        </Button>
      </div>
    );
  else if (pages.isPending) state = pages.isFetching && <p>Загружаем…</p>;
  else if (!items.length) state = <p>{empty}</p>;
  else if (pages.hasNextPage)
    state = (
      <Button
        variant="secondary"
        disabled={pages.isFetchingNextPage}
        onClick={() => void pages.fetchNextPage()}
      >
        Показать ещё
      </Button>
    );

  return (
    <section aria-label={label} aria-busy={pages.isFetching}>
      {items.length > 0 && (
        // Временный список до переиспользования карточки MB-205 (шаг карточек).
        <div className={styles.list}>
          {items.map((post) => (
            <article key={post.id}>
              <Link to={`/posts/${post.id}`}>
                {post.caption ?? "Изображение публикации"}
              </Link>{" "}
              <Link to={`/profiles/${post.author.id}`}>
                @{post.author.nickname}
              </Link>
            </article>
          ))}
        </div>
      )}
      <div className={styles.state} aria-live="polite">
        {state}
      </div>
    </section>
  );
}
