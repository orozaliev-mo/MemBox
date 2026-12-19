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
import { fixtureOwnPost } from "../../api/fixtures/catalog";
import {
  empty,
  guestSession,
  json,
  memberSession,
  type TransportCall,
} from "../../test/mockTransport";
import { createTestApi } from "../../test/testApi";
import { LoginPage } from "../accounts/LoginPage";
import { SessionLayout } from "../accounts/SessionLayout";
import { type } from "../accounts/renderAccounts";
import { click, settle } from "../posts/renderPosts";
import { ProfilePage } from "../profiles/ProfilePage";
import { POSTS, PROFILES, discoveryServer } from "../search/renderDiscovery";
import { SearchPage } from "../search/SearchPage";

afterEach(cleanup);

// MB-208: карточки поиска и профиля (MB-206) — общий ui/PostCard с кнопками
// слота actions, как в ленте и библиотеке.
const FIRST = POSTS[0]!;
const cards = () => [...document.querySelectorAll("article")];
const names = (card: Element) =>
  within(card as HTMLElement)
    .queryAllByRole("button")
    .map((b) => b.getAttribute("aria-label"));

function renderApp(
  initial: string,
  routes: Record<string, (call: TransportCall) => Response> = {},
  member: () => boolean = () => true,
) {
  const base = discoveryServer({
    profilePosts: () =>
      json(200, { items: [fixtureOwnPost], nextCursor: null }),
  });
  const router = createMemoryRouter(
    [
      {
        element: <SessionLayout />,
        children: [
          { index: true, element: null },
          { path: "search", element: <SearchPage /> },
          { path: "profiles/:userId", element: <ProfilePage /> },
          { path: "login", element: <LoginPage /> },
        ],
      },
    ],
    { initialEntries: [initial] },
  );
  const testApi = createTestApi((call, attempt) => {
    const own = routes[`${call.method} ${call.url}`];
    if (own) return own(call);
    if (call.url === "/api/session")
      return json(200, member() ? memberSession() : guestSession());
    return base(call, attempt);
  });
  render(
    <ApiProvider client={testApi.api}>
      <RouterProvider router={router} />
    </ApiProvider>,
  );
  return { router, ...testApi };
}

describe("кнопки карточек поиска и профиля", () => {
  it("поиск: лайк, сохранение и «Пожаловаться» на каждой карточке", async () => {
    renderApp("/search?q=кот");
    await waitFor(() => expect(cards().length).toBeGreaterThan(0));
    for (const card of cards())
      expect(names(card)).toEqual([
        "Нравится",
        "Сохранить мем",
        "Пожаловаться",
      ]);
  });

  it("профиль: свои мемы — лайк и сохранение, без «Пожаловаться» (как на странице мема)", async () => {
    renderApp(`/profiles/${PROFILES[0]!.id}`);
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(names(cards()[0]!)).toEqual(["Нравится", "Сохранить мем"]);
  });

  it("гость → «Сохранить мем» на карточке поиска → вход → ровно один PUT", async () => {
    let member = false;
    const { calls } = renderApp(
      "/search?q=кот",
      {
        "POST /api/session": () => {
          member = true;
          return json(200, memberSession());
        },
        [`GET /api/posts/${FIRST.id}`]: () => json(200, FIRST),
        [`PUT /api/me/saved/${FIRST.id}`]: () => empty(204),
      },
      () => member,
    );
    await waitFor(() => expect(cards().length).toBeGreaterThan(0));
    await act(settle);
    fireEvent.click(
      within(cards()[0]!).getByRole("button", { name: "Сохранить мем" }),
    );
    await screen.findByRole("heading", { name: "Вход" });
    type("Почта", "member@example.com");
    type("Пароль", "пароль");
    click("Войти");
    await screen.findByText("Мем сохранён.");
    await act(settle);
    expect(
      calls.filter((c) => `${c.method} ${c.url}`.startsWith("PUT /api/me/")),
    ).toHaveLength(1);
  });
});
