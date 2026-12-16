import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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
import { importGuestViews } from "./GuestViewsImport";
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
 * пакетами по 100 с runId, участнику — дождаться импорта гостевого списка
 * этой эпохи (успех или сбой), затем порция 0 (API.md, «Выдача ленты»,
 * п. 1–4).
 * Шаги идемпотентны, поэтому «Повторить» повторяет всю цепочку.
 * Сигнал отмены не передаётся: ушедшая порция могла быть записана, её
 * ответ попадёт в кеш и после ухода со страницы.
 */
/**
 * Контексты, открытие которых подтверждено (PUT /feeds/{runId} → 200):
 * 404 по ним — удалённый контекст, а не отсутствующий API (до MB-105).
 */
const openedRuns = new Set<string>();

async function loadPage(
  api: ApiClient,
  client: QueryClient,
  { runId, pageNo }: PageParam,
) {
  if (pageNo === 0) {
    await api.put(apiPath`/feeds/${runId}`);
    openedRuns.add(runId);
    const session = api.getSession();
    const userId =
      session.status === "ready" && session.session.authenticated
        ? session.session.user?.id
        : undefined;
    if (userId) await importGuestViews(client, api, userId);
    else if (session.status === "ready" && !session.session.authenticated)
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
function loadOnce(api: ApiClient, client: QueryClient, param: PageParam) {
  const key = `${param.runId}:${param.pageNo}`;
  let request = inflight.get(key);
  if (!request) {
    request = loadPage(api, client, param).finally(() => inflight.delete(key));
    inflight.set(key, request);
  }
  return request;
}

/**
 * Видимость элемента в окне. Хранится видимый элемент, а не флаг: после
 * смены элемента прежнее пересечение к новому не относится.
 */
function useVisible(element: HTMLElement | null | undefined) {
  const [visible, setVisible] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!element) return;
    const observer = new IntersectionObserver((entries) =>
      setVisible(entries.at(-1)!.isIntersecting ? element : null),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return !!element && visible === element;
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
    queryFn: ({ pageParam }) => loadOnce(api, queryClient, pageParam),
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

  // Контекст истёк (API.md, «Выдача ленты», п. 1): 410 на любом шаге, 404
  // после подтверждённого открытия, 409 на продолжении, 404/410 на
  // POST /views — новый runId и лента с порции 0. 404 на самом открытии
  // (API нет до MB-105) и сетевой сбой — обычная ошибка с повтором.
  // Без петли: один автоматический перезапуск до успешной порции или
  // «Повторить»; если и новый контекст не открылся — обычная ошибка.
  const [viewsExpired, setViewsExpired] = useState<string>();
  const [renewed, setRenewed] = useState(false);
  const status = feed.error instanceof ApiError ? feed.error.status : 0;
  const expired =
    !renewed &&
    (status === 410 ||
      (status === 404 && openedRuns.has(runId ?? freshRun)) ||
      (status === 409 && pages.length > 0) ||
      (runId !== undefined && viewsExpired === runId));
  useEffect(() => {
    if (!expired) return;
    setRenewed(true);
    setFreshRun(uuid());
    queryClient.removeQueries({ queryKey: feedKey, exact: true });
  }, [expired, queryClient]);
  useEffect(() => {
    if (feed.isSuccess) setRenewed(false);
  }, [feed.isSuccess]);

  const [confirmed, setConfirmed] = useState(0);
  const views = useViews(
    runId,
    () => setConfirmed((n) => n + 1),
    setViewsExpired,
  );

  // Подгрузка: ориентир текущей выдачи виден, порция «more» не пустая,
  // запроса нет и не было ошибки. Один запрос на номер — loadOnce и
  // cancelRefetch: false; ошибка нового запроса не создаёт, «Повторить» —
  // тот же номер. Ориентир помечен числом карточек: прежний, ещё видимый
  // после догрузки, следующую порцию не запрашивает.
  const [landmark, setLandmark] = useState<{
    element: HTMLElement;
    count: number;
  } | null>(null);
  const landmarkRef = useCallback(
    (element: HTMLElement | null) =>
      setLandmark(element && { element, count: items.length }),
    [items.length],
  );
  const landmarkVisible =
    useVisible(landmark?.element) && landmark?.count === items.length;
  const more = last?.tail === "more" && last.items.length > 0;
  useEffect(() => {
    if (!landmarkVisible || !more || busy || feed.isError) return;
    void feed.fetchNextPage({ cancelRefetch: false });
  }, [landmarkVisible, more, busy, feed]);

  // Конец выдачи с check_new виден и после последней порции подтверждены
  // новые просмотры: статус мог стать all_viewed — один запрос следующего
  // номера. Пустой ответ без новых просмотров запросов не повторяет.
  const [end, setEnd] = useState<HTMLElement | null>(null);
  const endVisible = useVisible(end);
  const step = `${runId}:${pages.length}`;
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
            landmarkRef={landmarkRef}
            onView={views.view}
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
              onClick={() => {
                setRenewed(false);
                void (pages.length ? feed.fetchNextPage() : feed.refetch());
              }}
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
                // Сначала один раз — неподтверждённые просмотры или пакет в
                // полёте (сбой не мешает запросу порции, ID остаются в
                // очереди). Двойное нажатие — один PUT порции (loadOnce).
                onClick={() =>
                  void views.flush().then(() => feed.fetchNextPage())
                }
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
