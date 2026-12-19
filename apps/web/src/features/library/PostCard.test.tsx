// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { ApiProvider } from "../../api/ApiProvider";
import { empty, json, memberSession } from "../../test/mockTransport";
import { createTestApi } from "../../test/testApi";
import { LoginPage } from "../accounts/LoginPage";
import { SessionLayout } from "../accounts/SessionLayout";
import { deferred, type } from "../accounts/renderAccounts";
import { FeedPage } from "../feed/FeedPage";
import { GuestViewsImport } from "../feed/GuestViewsImport";
import { fixtureFeedPage } from "../../api/fixtures/catalog";
import { POSTS, cards, feedServer } from "../feed/renderFeed";
import { PostPage } from "../posts/PostPage";
import { click, openDialog, settle } from "../posts/renderPosts";
import cardSource from "../../ui/PostCard/PostCard.tsx?raw";

afterEach(cleanup);

// Ревью MB-208: кнопки карточки (L1, L3, L7, L8, L9, N1–N3) в ленте MB-205.
const FIRST = POSTS[0]!;
const button = (card: Element, name: string) =>
  within(card as HTMLElement).getByRole("button", { name });
const pressed = (card: Element, name: string) =>
  button(card, name).getAttribute("aria-pressed");

function renderApp(respond: Parameters<typeof createTestApi>[0]) {
  const router = createMemoryRouter(
    [
      {
        element: <SessionLayout />,
        children: [
          {
            element: <GuestViewsImport />,
            children: [
              { index: true, element: <FeedPage /> },
              { path: "login", element: <LoginPage /> },
              { path: "posts/:postId", element: <PostPage /> },
            ],
          },
        ],
      },
    ],
    { initialEntries: ["/"] },
  );
  const testApi = createTestApi(respond);
  render(
    <ApiProvider client={testApi.api}>
      <RouterProvider router={router} />
    </ApiProvider>,
  );
  return { router, ...testApi };
}

const feedLoaded = () => waitFor(() => expect(cards().length).toBe(10));

describe("кнопки карточки", () => {
  it("L1: лента → «Нравится» → мем → «Назад» — кнопка на карточке нажата", async () => {
    const { router } = renderApp(
      feedServer({
        member: true,
        routes: {
          [`PUT /api/me/like/${FIRST.id}`]: () => empty(204),
          [`GET /api/posts/${FIRST.id}`]: () => json(200, FIRST),
        },
      }),
    );
    await feedLoaded();
    await act(settle);
    fireEvent.click(button(cards()[0]!, "Нравится"));
    await act(settle);
    expect(pressed(cards()[0]!, "Нравится")).toBe("true");
    await act(() => router.navigate(`/posts/${FIRST.id}`));
    await screen.findByRole("heading", { name: FIRST.caption! });
    await act(() => router.navigate(-1));
    await feedLoaded();
    await act(settle);
    expect(pressed(cards()[0]!, "Нравится")).toBe("true");
  });

  it("L1: гость → «Сохранить мем» → вход → намерение save — карточка в ленте отмечена", async () => {
    let member = false;
    let saved = false;
    const put = deferred<Response>();
    const { calls } = renderApp(
      feedServer({
        member: () => member,
        // Перечитанная после намерения порция (N2) отражает сохранение.
        page: (pageNo) => {
          const reply = fixtureFeedPage(pageNo);
          return json(200, {
            ...reply,
            items: reply.items.map((p) =>
              p.id === FIRST.id ? { ...p, saved } : p,
            ),
          });
        },
        routes: {
          "POST /api/session": () => {
            member = true;
            return json(200, memberSession());
          },
          [`GET /api/posts/${FIRST.id}`]: () => json(200, FIRST),
          [`PUT /api/me/saved/${FIRST.id}`]: () =>
            put.promise.then((reply) => ((saved = true), reply)),
        },
      }),
    );
    await feedLoaded();
    await act(settle);
    fireEvent.click(button(cards()[0]!, "Сохранить мем"));
    await screen.findByRole("heading", { name: "Вход" });
    type("Почта", "member@example.com");
    type("Пароль", "пароль");
    click("Войти");
    await feedLoaded();
    await waitFor(() =>
      expect(
        calls.filter((c) => c.url === `/api/me/saved/${FIRST.id}`),
      ).toHaveLength(1),
    );
    expect(pressed(cards()[0]!, "Сохранить мем")).toBe("false");
    put.resolve(empty(204) as Response);
    await act(settle);
    expect(pressed(cards()[0]!, "Сохранить мем")).toBe("true");
  });

  it("L3, L9: имя «Сохранить мем» постоянно; после диалога без «Выбрать коллекции» фокус на сохранении", async () => {
    renderApp(
      feedServer({
        member: true,
        routes: {
          [`PUT /api/me/saved/${FIRST.id}`]: () => empty(204),
          [`GET /api/posts/${FIRST.id}`]: () => json(200, FIRST),
          [`GET /api/me/collections?postId=${FIRST.id}`]: () =>
            json(200, { items: [], nextCursor: null }),
        },
      }),
    );
    await feedLoaded();
    await act(settle);
    const card = cards()[0]!;
    fireEvent.click(button(card, "Сохранить мем"));
    await within(card).findByText("Мем сохранён.");
    expect(pressed(card, "Сохранить мем")).toBe("true");
    fireEvent.click(button(card, "Выбрать коллекции"));
    await act(settle);
    fireEvent.click(
      within(openDialog()!).getByRole("button", { name: "Закрыть" }),
    );
    await act(settle);
    expect(
      within(card).queryByRole("button", { name: "Выбрать коллекции" }),
    ).toBeNull();
    expect(document.activeElement).toBe(button(card, "Сохранить мем"));
  });

  it("L7: гость → «Пожаловаться» на карточке → вход → страница мема с открытой формой, без отправки", async () => {
    let member = false;
    const { calls, router } = renderApp(
      feedServer({
        member: () => member,
        routes: {
          "POST /api/session": () => {
            member = true;
            return json(200, memberSession());
          },
          [`GET /api/posts/${FIRST.id}`]: () => json(200, FIRST),
        },
      }),
    );
    await feedLoaded();
    await act(settle);
    fireEvent.click(button(cards()[0]!, "Пожаловаться"));
    await screen.findByRole("heading", { name: "Вход" });
    type("Почта", "member@example.com");
    type("Пароль", "пароль");
    click("Войти");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/posts/${FIRST.id}`),
    );
    await waitFor(() =>
      within(openDialog()!).getByRole("heading", {
        name: "Пожаловаться на мем",
      }),
    );
    expect(calls.filter((c) => c.url.endsWith("/reports"))).toHaveLength(0);
  });

  it("N1: «Нравится» на карточке → сразу мем, пока PUT в пути → после 204 отметка на странице и на карточке после «Назад»", async () => {
    const put = deferred<Response>();
    let liked = false;
    const { router } = renderApp(
      feedServer({
        member: true,
        routes: {
          [`PUT /api/me/like/${FIRST.id}`]: () =>
            put.promise.then((reply) => ((liked = true), reply)),
          [`GET /api/posts/${FIRST.id}`]: () => json(200, { ...FIRST, liked }),
        },
      }),
    );
    await feedLoaded();
    await act(settle);
    fireEvent.click(button(cards()[0]!, "Нравится"));
    await act(() => router.navigate(`/posts/${FIRST.id}`));
    await screen.findByRole("heading", { name: FIRST.caption! });
    await act(settle);
    const like = () => screen.getByRole("button", { name: "Нравится" });
    expect(like().getAttribute("aria-pressed")).toBe("false");
    put.resolve(empty(204) as Response);
    await waitFor(() =>
      expect(like().getAttribute("aria-pressed")).toBe("true"),
    );
    await act(() => router.navigate(-1));
    await feedLoaded();
    await act(settle);
    expect(pressed(cards()[0]!, "Нравится")).toBe("true");
  });

  it("N1: «Нравится» → «Нравится» на карточке и уход с ленты — сервер получает последнее желаемое состояние", async () => {
    const put = deferred<Response>();
    const { router, calls } = renderApp(
      feedServer({
        member: true,
        routes: {
          [`PUT /api/me/like/${FIRST.id}`]: () => put.promise,
          [`DELETE /api/me/like/${FIRST.id}`]: () => empty(204),
          [`GET /api/posts/${FIRST.id}`]: () => json(200, FIRST),
        },
      }),
    );
    await feedLoaded();
    await act(settle);
    fireEvent.click(button(cards()[0]!, "Нравится"));
    fireEvent.click(button(cards()[0]!, "Нравится"));
    await act(() => router.navigate(`/posts/${FIRST.id}`));
    put.resolve(empty(204) as Response);
    await act(settle);
    await waitFor(() =>
      expect(
        calls
          .filter((c) => c.url === `/api/me/like/${FIRST.id}`)
          .map((c) => c.method),
      ).toEqual(["PUT", "DELETE"]),
    );
  });

  it("N2: порция 0 запрошена до PUT намерения, ответ пришёл после него — карточка отмечена", async () => {
    let member = false;
    let liked = false;
    let held: Promise<Response> | undefined;
    const later = deferred<void>();
    const page = (pageNo: number) => {
      const reply = fixtureFeedPage(pageNo);
      return json(200, {
        ...reply,
        items: reply.items.map((p) =>
          p.id === FIRST.id ? { ...p, liked } : p,
        ),
      });
    };
    const { calls } = renderApp(
      feedServer({
        member: () => member,
        page: (pageNo) => {
          if (!member || pageNo !== 0 || held) return page(pageNo);
          const snapshot = page(pageNo);
          held = later.promise.then(() => snapshot);
          return held;
        },
        routes: {
          "POST /api/session": () => {
            member = true;
            return json(200, memberSession());
          },
          [`GET /api/posts/${FIRST.id}`]: () => json(200, FIRST),
          [`PUT /api/me/like/${FIRST.id}`]: () => {
            liked = true;
            return empty(204);
          },
        },
      }),
    );
    await feedLoaded();
    await act(settle);
    fireEvent.click(button(cards()[0]!, "Нравится"));
    await screen.findByRole("heading", { name: "Вход" });
    type("Почта", "member@example.com");
    type("Пароль", "пароль");
    click("Войти");
    await screen.findByText("Лайк поставлен.");
    const urls = calls.map((c) => `${c.method} ${c.url}`);
    const pageAt = urls.findLastIndex((u) => /\/pages\/0$/.test(u));
    expect(pageAt).toBeLessThan(urls.indexOf(`PUT /api/me/like/${FIRST.id}`));
    later.resolve();
    await feedLoaded();
    await waitFor(() => expect(pressed(cards()[0]!, "Нравится")).toBe("true"));
  });

  it("N3: на карточке кнопка-иконка с именем «Сохранить мем» и aria-pressed", async () => {
    renderApp(feedServer({ member: true }));
    await feedLoaded();
    const save = button(cards()[0]!, "Сохранить мем");
    expect(save.getAttribute("aria-label")).toBe("Сохранить мем");
    expect(save.textContent?.trim()).toBe("");
    expect(save.getAttribute("aria-pressed")).toBe("false");
  });

  it("L8: ui/PostCard не импортирует features/ — кнопки приходят слотом actions", () => {
    const source = cardSource;
    expect(source).not.toMatch(/from "\.\.\/\.\.\/features\//);
    expect(source).toMatch(/actions/);
  });
});
