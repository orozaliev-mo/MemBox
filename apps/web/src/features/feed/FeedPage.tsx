import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useNavigationType,
} from "react-router";
import { useApiClient, useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import type { ApiClient } from "../../api/client";
import { ApiError } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { PageHeading } from "../../ui/PageHeading/PageHeading";
import { ServerStatus } from "../../ui/ServerStatus/ServerStatus";
import { accountPaths, readAccountState } from "../accounts/intent";
import { CreatePost } from "../posts/CreatePost";
import {
  chunks,
  guestViews,
  type FeedPage as Page,
  type PageParam,
} from "./feed";
import { FeedWall } from "./FeedWall";
import { useViews } from "./useViews";
import styles from "./feed.module.css";

const feedKey = apiKey(apiPath`/feeds`);

/** Позиция прокрутки ленты по записи истории (location.key), в пределах вкладки. */
const positions = new Map<string, number>();

/** UUID v4; randomUUID есть только в защищённом контексте (HTTPS, localhost). */
const uuid = (): string =>
  crypto.randomUUID?.() ??
  "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
    (
      Number(c) ^
      (crypto.getRandomValues(new Uint8Array(1))[0]! & (15 >> (Number(c) / 4)))
    ).toString(16),
  );

/**
 * Первая порция: открыть контекст, гостю — передать историю браузера
 * пакетами по 100 с runId, затем порция 0 (API.md, «Выдача ленты», п. 1–4).
 * Шаги идемпотентны, поэтому «Повторить» повторяет всю цепочку.
 * Сигнал отмены не передаётся: ушедшая порция могла быть записана, её
 * ответ попадёт в кеш и после ухода со страницы.
 */
async function loadPage(api: ApiClient, { runId, pageNo }: PageParam) {
  if (pageNo === 0) {
    await api.put(apiPath`/feeds/${runId}`);
    const session = api.getSession();
    if (session.status === "ready" && !session.session.authenticated)
      for (const postIds of chunks(guestViews()))
        await api.post(apiPath`/views`, { postIds, runId });
  }
  return api.put<Page>(apiPath`/feeds/${runId}/pages/${pageNo}`);
}

/**
 * Один запрос на пару runId/pageNo: при подтверждении сессии SessionScope
 * отменяет и перезапрашивает запросы (И9), а отмена не останавливает
 * ушедший PUT — повтор присоединяется к нему, а не отправляет второй.
 */
const inflight = new Map<string, Promise<Page>>();
function loadOnce(api: ApiClient, param: PageParam) {
  const key = `${param.runId}:${param.pageNo}`;
  let request = inflight.get(key);
  if (!request) {
    request = loadPage(api, param).finally(() => inflight.delete(key));
    inflight.set(key, request);
  }
  return request;
}

/** Видимость элемента в окне; при смене элемента — заново с false. */
function useVisible(element: HTMLElement | null) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setVisible(false);
    if (!element) return;
    const observer = new IntersectionObserver((entries) =>
      setVisible(entries.at(-1)!.isIntersecting),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return visible;
}

interface Categories {
  items: { id: string; name: string }[];
}

/**
 * Лента (SPEC ленты, API.md, ADR MB-205). Экземпляр ленты — один запрос
 * useInfiniteQuery в QueryClient эпохи: runId хранится в параметре первой
 * порции, поэтому «Назад» возвращает тот же контекст и те же карточки,
 * а смена эпохи (вход, выход) — новый. Следующий номер берётся только из
 * nextPage; ответ добавляется один раз — следующий параметр выводится из
 * последней порции. Автоматической повторной попытки нет.
 */
export function FeedPage() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const session = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();

  // Интересы (ADR MB-205): участнику без выбора — /interests, кроме записи с
  // незавершённым или только что выполненным исходным действием (resume,
  // resumed) и возврата с экрана интересов (interestsAsked) — без петли.
  const state = (location.state ?? {}) as Record<string, unknown>;
  const askInterests =
    session.status === "ready" &&
    session.session.authenticated &&
    session.session.interestsDone === false &&
    !state.resumed &&
    !state.interestsAsked &&
    !readAccountState(location.state).resume;
  useEffect(() => {
    if (askInterests)
      void navigate(accountPaths.interests, {
        replace: true,
        state: { from: "/" },
      });
  }, [askInterests, navigate]);

  const [freshRun, setFreshRun] = useState(uuid);
  const feed = useInfiniteQuery({
    queryKey: feedKey,
    queryFn: ({ pageParam }) => loadOnce(api, pageParam),
    initialPageParam: { runId: freshRun, pageNo: 0 } as PageParam,
    getNextPageParam: (last: Page, _pages, param: PageParam) => ({
      runId: param.runId,
      pageNo: last.nextPage,
    }),
    enabled: session.status === "ready" && !askInterests,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const pages = feed.data?.pages ?? [];
  const runId = (feed.data?.pageParams[0] as PageParam | undefined)?.runId;
  const items = pages.flatMap((page) => page.items);
  const last = pages.at(-1);
  const busy = feed.isFetching;

  // Контекст истёк или номер не совпал (410, 404, 409 на продолжении):
  // новый runId и лента с порции 0. Ошибка открытия — обычная, с повтором.
  const expired =
    pages.length > 0 &&
    feed.error instanceof ApiError &&
    [404, 409, 410].includes(feed.error.status);
  useEffect(() => {
    if (!expired) return;
    setFreshRun(uuid());
    queryClient.removeQueries({ queryKey: feedKey, exact: true });
  }, [expired, queryClient]);

  const [confirmed, setConfirmed] = useState(0);
  const view = useViews(runId, () => setConfirmed((n) => n + 1));

  // Одна подгрузка на состояние ленты: ориентир виден, порция «more» не
  // пустая, запроса нет и не было ошибки. Повторное пересечение и ошибка
  // нового запроса не создают; «Повторить» — тот же номер.
  const [landmark, setLandmark] = useState<HTMLElement | null>(null);
  const landmarkVisible = useVisible(landmark);
  const requested = useRef("");
  const more = last?.tail === "more" && last.items.length > 0;
  const step = `${runId}:${pages.length}`;
  useEffect(() => {
    if (!landmarkVisible || !more || busy || feed.isError) return;
    if (requested.current === step) return;
    requested.current = step;
    void feed.fetchNextPage({ cancelRefetch: false });
  }, [landmarkVisible, more, busy, feed, step]);

  // Конец выдачи с check_new виден и после последней порции подтверждены
  // новые просмотры: статус мог стать all_viewed — один запрос следующего
  // номера. Пустой ответ без новых просмотров запросов не повторяет.
  const [end, setEnd] = useState<HTMLElement | null>(null);
  const endVisible = useVisible(end);
  const confirmedAtPage = useRef({ step: "", confirmed: 0 });
  if (confirmedAtPage.current.step !== step)
    confirmedAtPage.current = { step, confirmed };
  useEffect(() => {
    if (!endVisible || last?.tail !== "check_new" || busy || feed.isError)
      return;
    if (confirmed === confirmedAtPage.current.confirmed) return;
    confirmedAtPage.current.confirmed = confirmed;
    void feed.fetchNextPage({ cancelRefetch: false });
  }, [endVisible, last, busy, feed, confirmed]);

  // Позиция при «Назад» и «Вперёд»: сохраняется по записи истории и
  // восстанавливается после отрисовки порций из кеша; если высоты пока не
  // хватает — после догрузки. Действие пользователя отменяет восстановление.
  // Оболочка при POP прокрутку не трогает (MB-201).
  const target = useRef(
    navigationType === "POP" ? positions.get(location.key) : undefined,
  );
  useEffect(() => {
    const key = location.key;
    const save = () => {
      if (target.current === undefined) positions.set(key, window.scrollY);
    };
    const cancel = () => (target.current = undefined);
    const passive = { passive: true };
    window.addEventListener("scroll", save, passive);
    window.addEventListener("wheel", cancel, passive);
    window.addEventListener("touchstart", cancel, passive);
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("scroll", save);
      window.removeEventListener("wheel", cancel);
      window.removeEventListener("touchstart", cancel);
      window.removeEventListener("keydown", cancel);
    };
  }, [location.key]);
  const waiting = busy || feed.isPending;
  const restore = () => {
    const y = target.current;
    if (y === undefined) return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    if (y > max && waiting) return;
    target.current = undefined;
    window.scrollTo(0, Math.min(y, max));
  };
  const restoreRef = useRef(restore);
  restoreRef.current = restore;
  // Пока колонки не измерены, высота ленты неверна: с карточками позицию
  // восстанавливает onLayout раскладки, здесь — без карточек или по
  // окончании загрузки.
  const laidOut = useRef(false);
  useLayoutEffect(() => {
    if (!items.length || laidOut.current) restoreRef.current();
  }, [waiting, items.length]);

  const categories = useQuery({
    queryKey: apiKey(apiPath`/categories`),
    queryFn: ({ signal }) =>
      api.get<Categories>(apiPath`/categories`, { signal }),
    enabled: !askInterests,
  });

  if (askInterests) return <PageHeading title="Лента" />;

  const ended = last !== undefined && !more;
  return (
    <>
      <PageHeading title="Лента">
        <CreatePost />
      </PageHeading>
      {categories.data && (
        // Фильтра у ленты нет: категория открывает поиск (ADR MB-205).
        <ul className={styles.topics} aria-label="Категории">
          {categories.data.items.map((category) => (
            <li key={category.id}>
              <Link
                className={styles.topic}
                to={`/search?categoryId=${encodeURIComponent(category.id)}`}
              >
                {category.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {items.length > 0 && (
        <div role="feed" aria-busy={busy} aria-label="Мемы">
          <FeedWall
            items={items}
            landmarkRef={setLandmark}
            onView={view}
            onLayout={() => {
              laidOut.current = true;
              restoreRef.current();
            }}
          />
        </div>
      )}
      {/* Без role="status": на странице уже есть ServerStatus. */}
      <div className={styles.state} aria-live="polite">
        {feed.isPending && busy && <p>Загружаем мемы…</p>}
        {feed.isError && !expired ? (
          <>
            <p>Не удалось загрузить мемы</p>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                void (pages.length ? feed.fetchNextPage() : feed.refetch())
              }
            >
              Повторить
            </Button>
          </>
        ) : (
          ended && (
            <div ref={setEnd} data-end className={styles.end}>
              {last.tail === "catalog_empty" && !items.length && (
                <p>Мемов пока нет</p>
              )}
              {last.tail === "all_viewed" && <p>Вы посмотрели все мемы</p>}
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => void feed.fetchNextPage()}
              >
                Проверить новые
              </Button>
            </div>
          )
        )}
      </div>
      <ServerStatus />
    </>
  );
}
