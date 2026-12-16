import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useApiClient } from "../../api/ApiContext";
import type { ApiPath } from "../../api/apiPath";
import type { QueryParams } from "../../api/client";
import { ApiError } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { FeedWall } from "../feed/FeedWall";
import type { Post } from "../posts/post";
import styles from "./search.module.css";

/** Ответ списка публикаций (схема Posts): nextCursor=null — конец. */
interface Posts {
  items: Post[];
  nextCursor: string | null;
}

type PostPages = UseInfiniteQueryResult<InfiniteData<Posts>>;

/**
 * Подгрузка по ориентиру и учёт просмотров — только в ленте (MB-205): здесь
 * следующая страница по «Показать ещё», просмотры не записываются.
 */
const none = () => {};

/**
 * Список публикаций по курсору (GET /search, GET /profiles/{id}/posts).
 * Ключ включает критерий: его смена начинает список заново. Следующая
 * страница — только по nextCursor последней; повтор после ошибки запрашивает
 * тот же курсор, загруженные страницы остаются. restart(criterion) — список
 * заново с первой страницы: неверный курсор (400) или явный новый поиск
 * с уже использованным критерием (сброс неактивного ключа — без запроса).
 */
export function usePostPages(
  path: ApiPath,
  query: QueryParams,
  enabled = true,
) {
  const api = useApiClient();
  const client = useQueryClient();
  const queryKey = apiKey(path, query);
  const pages: PostPages = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      api.get<Posts>(path, {
        signal,
        query: { ...query, cursor: pageParam ?? undefined },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
  const restart = (criterion: QueryParams = query) =>
    void client.resetQueries({
      queryKey: apiKey(path, criterion),
      exact: true,
    });
  return { pages, restart };
}

/**
 * Результаты со состояниями: загрузка, пусто, ошибка с «Повторить»,
 * «Показать ещё» до nextCursor=null. 400 повтор не исправит: на первой
 * странице — сообщение без повтора (error), на следующей (неверный курсор) —
 * список заново с первой страницы.
 */
export function PostResults({
  pages,
  restart,
  label,
  empty,
  error,
}: {
  pages: PostPages;
  restart: () => void;
  label: string;
  empty: ReactNode;
  error: ReactNode;
}) {
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  const invalid = pages.error instanceof ApiError && pages.error.status === 400;
  let state;
  if (invalid && items.length)
    state = (
      <div>
        <p>Список изменился. Загрузите его заново.</p>
        <Button variant="secondary" onClick={() => restart()}>
          Загрузить заново
        </Button>
      </div>
    );
  else if (invalid) state = <p>{error}</p>;
  else if (pages.isError)
    state = (
      <div>
        <p>{error}</p>
        <Button
          variant="secondary"
          disabled={pages.isFetching}
          onClick={() =>
            void (pages.isFetchNextPageError
              ? pages.fetchNextPage()
              : pages.refetch())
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
        // Карточки и колонки ленты (MB-205), без дублирования.
        <FeedWall
          items={items}
          landmarkRef={none}
          onView={none}
          onLayout={none}
        />
      )}
      <div className={styles.state} aria-live="polite">
        {state}
      </div>
    </section>
  );
}
