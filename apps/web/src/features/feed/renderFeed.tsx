// Только для тестов: лента внутри SessionLayout и импорта просмотров, имитация IntersectionObserver и сервер ленты.
import { act, fireEvent, render } from "@testing-library/react";
import { RouterProvider, createMemoryRouter, useParams } from "react-router";
import { ApiProvider } from "../../api/ApiProvider";
import {
  fixtureCategories,
  fixtureFeedPage,
  fixtureFeedPosts,
} from "../../api/fixtures/catalog";
import {
  empty,
  guestSession,
  json,
  memberSession,
  type TransportCall,
} from "../../test/mockTransport";
import { createTestApi } from "../../test/testApi";
import { useRequireAccount } from "../accounts/intent";
import { LoginPage } from "../accounts/LoginPage";
import { SessionLayout } from "../accounts/SessionLayout";
import { InterestsPage } from "../interests/InterestsPage";
import "../posts/renderPosts";
import { FeedPage } from "./FeedPage";
import { GuestViewsImport } from "./GuestViewsImport";

/** IntersectionObserver для jsdom: пересечение задаёт тест через intersect(). */
class MockObserver {
  static all = new Set<MockObserver>();
  readonly elements = new Set<Element>();
  constructor(private readonly callback: IntersectionObserverCallback) {
    MockObserver.all.add(this);
  }
  observe(element: Element) {
    this.elements.add(element);
  }
  unobserve(element: Element) {
    this.elements.delete(element);
  }
  disconnect() {
    this.elements.clear();
    MockObserver.all.delete(this);
  }
  takeRecords() {
    return [];
  }
  fire(element: Element, isIntersecting: boolean) {
    this.callback(
      [{ target: element, isIntersecting } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
}
globalThis.IntersectionObserver =
  MockObserver as unknown as typeof IntersectionObserver;

/** Элемент появился в окне (или ушёл из него) для всех наблюдателей за ним. */
export function intersect(element: Element, isIntersecting = true) {
  act(() => {
    for (const observer of [...MockObserver.all])
      if (observer.elements.has(element))
        observer.fire(element, isIntersecting);
  });
}

export const observed = (element: Element) =>
  [...MockObserver.all].some((observer) => observer.elements.has(element));

export const POSTS = fixtureFeedPosts;
export const cards = () => [...document.querySelectorAll("article")];
export const RUN_PATH = /^\/api\/feeds\/([0-9a-f-]{36})$/;
export const PAGE_PATH = /^\/api\/feeds\/([0-9a-f-]{36})\/pages\/(\d+)$/;

/** Номера запрошенных порций по порядку вызовов. */
export const pageCalls = (calls: TransportCall[]) =>
  calls
    .map((c) => PAGE_PATH.exec(c.url))
    .filter((m) => m !== null)
    .map((m) => Number(m[2]));

export const runIds = (calls: TransportCall[]) => [
  ...new Set(
    calls
      .map((c) => RUN_PATH.exec(c.url) ?? PAGE_PATH.exec(c.url))
      .filter((m) => m !== null)
      .map((m) => m[1]),
  ),
];

export const viewBodies = (calls: TransportCall[]) =>
  calls
    .filter((c) => c.method === "POST" && c.url === "/api/views")
    .map((c) => JSON.parse(c.body as string) as Record<string, unknown>);

/** Изображение карточки загрузилось: после этого середина наблюдается. */
export function loadImage(card: Element) {
  fireEvent.load(card.querySelector("img")!);
}

/** Середина изображения карточки появилась на экране. */
export function seeMiddle(card: Element) {
  const marker = card.querySelector("[data-view]");
  if (!marker) throw new Error("Метка середины не отрисована");
  intersect(marker);
}

type Reply = Response | Error | Promise<Response>;

export interface FeedServer {
  member?: boolean | (() => boolean);
  interestsDone?: () => boolean;
  /** Ответ порции; по умолчанию — каталог из total публикаций. */
  page?: (pageNo: number, attempt: number, runId: string) => Reply;
  total?: number;
  /** Ответ на открытие контекста PUT /feeds/{runId}; по умолчанию — 200. */
  open?: (attempt: number, runId: string) => Reply;
  views?: (call: TransportCall) => Reply;
  routes?: Record<string, (call: TransportCall, attempt: number) => Reply>;
}

export function feedServer(options: FeedServer = {}) {
  const pageAttempts = new Map<string, number>();
  let opens = 0;
  return (call: TransportCall, attempt: number): Reply => {
    const route = `${call.method} ${call.url}`;
    const own = options.routes?.[route];
    if (own) return own(call, attempt);
    if (route === "GET /api/session") {
      const member =
        typeof options.member === "function"
          ? options.member()
          : options.member;
      return json(
        200,
        member
          ? {
              ...memberSession(),
              interestsDone: options.interestsDone?.() ?? true,
            }
          : guestSession(),
      );
    }
    if (route === "GET /api/categories") return json(200, fixtureCategories);
    if (route === "POST /api/views")
      return options.views ? options.views(call) : empty(204);
    if (call.method === "PUT") {
      const run = RUN_PATH.exec(call.url);
      if (run && options.open) return options.open(opens++, run[1]!);
      if (run)
        return json(200, {
          runId: run[1],
          nextPage: 0,
          expiresAt: "2026-12-18T12:00:00Z",
        });
      const page = PAGE_PATH.exec(call.url);
      if (page) {
        const pageNo = Number(page[2]);
        const n = pageAttempts.get(call.url) ?? 0;
        pageAttempts.set(call.url, n + 1);
        return options.page
          ? options.page(pageNo, n, page[1]!)
          : json(200, fixtureFeedPage(pageNo, options.total ?? 12));
      }
    }
    return json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
  };
}

/** Тестовая страница мема: «Сохранить» гостя, как будущая карточка MB-208. */
function TestPost() {
  const { postId = "" } = useParams();
  const requireAccount = useRequireAccount();
  return (
    <>
      <h1>Мем {postId}</h1>
      <button onClick={() => requireAccount({ type: "save", postId })}>
        Сохранить
      </button>
    </>
  );
}

export function renderFeed(
  respond: Parameters<typeof createTestApi>[0],
  initial: string | { pathname: string; state?: unknown } = "/",
) {
  const router = createMemoryRouter(
    [
      {
        element: <SessionLayout />,
        children: [
          {
            element: <GuestViewsImport />,
            children: [
              { index: true, element: <FeedPage /> },
              { path: "interests", element: <InterestsPage /> },
              { path: "login", element: <LoginPage /> },
              { path: "posts/:postId", element: <TestPost /> },
              { path: "search", element: <h1>Поиск</h1> },
              { path: "profiles/:userId", element: <h1>Профиль автора</h1> },
            ],
          },
        ],
      },
    ],
    { initialEntries: [initial] },
  );
  const visits: string[] = [];
  router.subscribe((state) => visits.push(state.location.pathname));
  const testApi = createTestApi(respond);
  render(
    <ApiProvider client={testApi.api}>
      <RouterProvider router={router} />
    </ApiProvider>,
  );
  return { router, visits, ...testApi };
}
