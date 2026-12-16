// @vitest-environment jsdom
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { ApiProvider } from "../../api/ApiProvider";
import { createLibraryFixtures } from "../../api/fixtures/library";
import {
  json,
  memberSession,
  networkFailure,
  type TransportCall,
} from "../../test/mockTransport";
import { createTestApi } from "../../test/testApi";
import { AccountPanel } from "../accounts/AccountPanel";
import { LoginPage } from "../accounts/LoginPage";
import { SessionLayout } from "../accounts/SessionLayout";
import { type } from "../accounts/renderAccounts";
import { PostPage } from "../posts/PostPage";
import { click, openDialog, settle } from "../posts/renderPosts";
import type { Post } from "../posts/post";
import { CollectionPage } from "./CollectionPage";
import { LibraryPage } from "./LibraryPage";
import {
  A,
  OWN,
  callsOf,
  guest,
  libraryServer,
  meCalls,
} from "./renderLibrary";

afterEach(cleanup);

/** QueryClient каждой эпохи, в которой рендерилась библиотека. */
let clients: QueryClient[] = [];
function Probe() {
  const client = useQueryClient();
  if (!clients.includes(client)) clients.push(client);
  return null;
}
const cached = (client: QueryClient) =>
  JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map((q) => q.state.data),
  );

async function renderLibrary(
  server: ReturnType<typeof libraryServer>,
  initial = "/collections",
) {
  clients = [];
  const router = createMemoryRouter(
    [
      {
        element: <SessionLayout />,
        children: [
          { index: true, element: <h1>Старт</h1> },
          {
            path: "collections",
            element: (
              <>
                <LibraryPage />
                <Probe />
              </>
            ),
          },
          {
            path: "collections/:collectionId",
            element: (
              <>
                <CollectionPage />
                <Probe />
              </>
            ),
          },
          { path: "login", element: <LoginPage /> },
          { path: "profile", element: <AccountPanel /> },
          { path: "posts/:postId", element: <PostPage /> },
        ],
      },
    ],
    { initialEntries: ["/"] },
  );
  const testApi = createTestApi(server.respond);
  render(
    <ApiProvider client={testApi.api}>
      <RouterProvider router={router} />
    </ApiProvider>,
  );
  // Стартовые чтения EpochScope повторяет при подтверждении сессии (И9).
  await screen.findByRole("heading", { name: "Старт" });
  await act(settle);
  await act(() => router.navigate(initial));
  return { router, fixtures: server.fixtures, ...testApi };
}

const third = { ...A, id: "00000000-0000-4000-8000-0000000000a3" };
const posts = [A, OWN, third];

describe("/collections", () => {
  it("гость: приглашение войти с возвратом, без запросов /me", async () => {
    const { calls, router } = await renderLibrary(
      libraryServer({ session: guest }),
    );
    const link = await screen.findByRole("link", { name: "Войти" });
    fireEvent.click(link);
    await screen.findByRole("heading", { name: "Вход" });
    expect(router.state.location.state).toEqual({ from: "/collections" });
    expect(meCalls(calls)).toHaveLength(0);
  });

  it("«Сохранённое» и коллекции с обложками и числом мемов; «Показать ещё» по nextCursor", async () => {
    const { calls } = await renderLibrary(
      libraryServer({
        fixtures: createLibraryFixtures({
          posts,
          saved: [A.id, OWN.id, third.id],
          collections: [{ name: "В чат", posts: [A.id, OWN.id] }],
        }),
      }),
    );
    const saved = await screen.findByRole("region", { name: "Сохранённое" });
    await within(saved).findAllByRole("img");
    expect(within(saved).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(
      within(saved).getByRole("button", { name: "Показать ещё" }),
    );
    await act(settle);
    expect(within(saved).getAllByRole("listitem")).toHaveLength(3);
    const albums = screen.getByRole("region", { name: "Мои коллекции" });
    const tile = within(albums).getByRole("link", { name: /В чат/ });
    expect(tile.getAttribute("href")).toMatch(/^\/collections\//);
    within(tile).getByText("2 мема");
    expect(tile.querySelectorAll("img")).toHaveLength(2);
    expect(callsOf(calls, "GET /api/me/saved?cursor=from-2")).toHaveLength(1);
  });

  it("пусто", async () => {
    await renderLibrary(libraryServer());
    await screen.findByText("Сохранённых мемов пока нет.");
    await screen.findByText("Коллекций пока нет.");
  });

  it("без маршрутов /me (до MB-406–408): ошибка и «Повторить», без подмены данными", async () => {
    let fail = true;
    const server = libraryServer({
      fixtures: createLibraryFixtures({ saved: [A.id] }),
    });
    await renderLibrary({
      ...server,
      respond: (call: TransportCall) =>
        fail && call.url.startsWith("/api/me/")
          ? json(404, { code: "NOT_FOUND", message: "x" })
          : server.respond(call),
    });
    const saved = await screen.findByRole("region", { name: "Сохранённое" });
    await within(saved).findByText("Не удалось загрузить сохранённое.");
    expect(within(saved).queryByRole("img")).toBeNull();
    fail = false;
    fireEvent.click(within(saved).getByRole("button", { name: "Повторить" }));
    await within(saved).findByRole("img");
  });

  it("создание коллекции: пустое название — ошибка у поля, без запроса; 201 — коллекция в списке", async () => {
    const { calls } = await renderLibrary(libraryServer());
    await screen.findByText("Коллекций пока нет.");
    click("Создать коллекцию");
    screen.getByText("Введите название.");
    expect(callsOf(calls, "POST /api/me/collections")).toHaveLength(0);
    type("Название коллекции", " Коты ");
    click("Создать коллекцию");
    await screen.findByRole("link", { name: /Коты/ });
    expect(
      (screen.getByLabelText("Название коллекции") as HTMLInputElement).value,
    ).toBe("");
    expect(
      JSON.parse(callsOf(calls, "POST /api/me/collections")[0]!.body as string),
    ).toEqual({
      name: "Коты",
    });
  });

  it("потеря ответа на создание: название остаётся, проверить библиотеку, повтор только вручную", async () => {
    let attempt = 0;
    const server = libraryServer();
    const { calls } = await renderLibrary(
      libraryServer({
        fixtures: server.fixtures,
        routes: {
          "POST /api/me/collections": (call) =>
            attempt++ === 0 ? networkFailure() : server.respond(call),
        },
      }),
    );
    await screen.findByText("Коллекций пока нет.");
    type("Название коллекции", "Коты");
    click("Создать коллекцию");
    await screen.findByText(
      "Ответ не получен. Проверьте библиотеку перед повторной отправкой.",
    );
    expect(
      (screen.getByLabelText("Название коллекции") as HTMLInputElement).value,
    ).toBe("Коты");
    await act(settle);
    expect(callsOf(calls, "POST /api/me/collections")).toHaveLength(1);
    click("Создать коллекцию");
    await screen.findByRole("link", { name: /Коты/ });
    expect(callsOf(calls, "POST /api/me/collections")).toHaveLength(2);
  });

  it("422 — ошибка у поля названия", async () => {
    await renderLibrary(
      libraryServer({
        routes: {
          "POST /api/me/collections": () =>
            json(422, { code: "INVALID_DATA", message: "x", field: "name" }),
        },
      }),
    );
    await screen.findByText("Коллекций пока нет.");
    type("Название коллекции", "Коты");
    click("Создать коллекцию");
    await screen.findByText("Проверьте название коллекции.");
    expect(
      screen.getByLabelText("Название коллекции").getAttribute("aria-invalid"),
    ).toBe("true");
  });
});

describe("коллекция", () => {
  it("состав коллекции; удаление с подтверждением — мем остаётся в «Сохранённом»", async () => {
    const fixtures = createLibraryFixtures({
      saved: [A.id],
      collections: [
        { name: "Первая", posts: [A.id] },
        { name: "Вторая", posts: [A.id] },
      ],
    });
    const [first, second] = fixtures.collections.map((c) => c.id);
    const { router, calls } = await renderLibrary(
      libraryServer({ fixtures }),
      `/collections/${first}`,
    );
    await screen.findByRole("heading", { name: "Первая" });
    await screen.findByRole("img");
    click("Удалить коллекцию");
    within(openDialog()!).getByText(
      "Мемы из неё останутся в «Сохранённом» и других коллекциях.",
    );
    fireEvent.click(
      within(openDialog()!).getByRole("button", { name: "Удалить" }),
    );
    await screen.findByRole("region", { name: "Сохранённое" });
    expect(router.state.location.pathname).toBe("/collections");
    expect(callsOf(calls, `DELETE /api/me/collections/${first}`)).toHaveLength(
      1,
    );
    expect(screen.queryByRole("link", { name: /Первая/ })).toBeNull();
    await screen.findByRole("link", { name: /Вторая/ });
    const saved = screen.getByRole("region", { name: "Сохранённое" });
    await within(saved).findByRole("img");
    expect(second).toBeDefined();
  });

  it("404 чужой или неизвестной коллекции — «Коллекция недоступна», без названия и состава", async () => {
    const fixtures = createLibraryFixtures({
      saved: [A.id],
      collections: [{ name: "Секрет", posts: [A.id] }],
    });
    await renderLibrary(
      libraryServer({ fixtures }),
      "/collections/00000000-0000-4000-8000-00000000c999",
    );
    await screen.findByRole("heading", { name: "Коллекция недоступна" });
    await act(settle);
    expect(screen.queryByRole("img")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Удалить коллекцию" }),
    ).toBeNull();
  });
});

describe("приватность между аккаунтами", () => {
  const alice = () =>
    memberSession("alice-token", "00000000-0000-4000-8000-0000000000aa");
  const bob = () =>
    memberSession("bob-token", "00000000-0000-4000-8000-0000000000bb");

  it("alice → выход → гость: названий и состава alice нет ни в DOM, ни в кеше", async () => {
    let session: () => object = alice;
    const server = libraryServer({
      session: () => session(),
      fixtures: createLibraryFixtures({
        saved: [A.id],
        collections: [{ name: "Секреты Алисы", posts: [A.id] }],
      }),
    });
    const { api } = await renderLibrary(server);
    await screen.findByRole("link", { name: /Секреты Алисы/ });
    session = guest;
    await act(() => api.refreshSession());
    await screen.findByRole("link", { name: "Войти" });
    expect(document.body.textContent).not.toContain("Секреты Алисы");
    expect(screen.queryByRole("img")).toBeNull();
    for (const client of clients) {
      expect(cached(client)).not.toContain("Секреты Алисы");
      expect(cached(client)).not.toContain(A.id);
    }
  });

  it("alice → bob: у bob только его данные, данных alice нет ни в DOM, ни в кеше", async () => {
    const aliceLibrary = createLibraryFixtures({
      saved: [A.id],
      collections: [{ name: "Секреты Алисы", posts: [A.id] }],
    });
    const bobLibrary = createLibraryFixtures({
      collections: [{ name: "Коллекция Боба", posts: [] }],
    });
    let current: "alice" | "bob" = "alice";
    const servers = {
      alice: libraryServer({ session: alice, fixtures: aliceLibrary }),
      bob: libraryServer({ session: bob, fixtures: bobLibrary }),
    };
    const { api } = await renderLibrary({
      fixtures: aliceLibrary,
      respond: (call: TransportCall) => servers[current].respond(call),
    });
    await screen.findByRole("link", { name: /Секреты Алисы/ });
    current = "bob";
    await act(() => api.refreshSession());
    await screen.findByRole("link", { name: /Коллекция Боба/ });
    await screen.findByText("Сохранённых мемов пока нет.");
    expect(document.body.textContent).not.toContain("Секреты Алисы");
    expect(screen.queryByRole("img")).toBeNull();
    expect(clients.length).toBeGreaterThan(1);
    for (const client of clients) {
      expect(cached(client)).not.toContain("Секреты Алисы");
      expect(cached(client)).not.toContain(A.id);
    }
  });
});

describe("кнопки на карточке (ui/PostCard)", () => {
  const card = async () => {
    const saved = await screen.findByRole("region", { name: "Сохранённое" });
    return (await within(saved).findAllByRole("article"))[0]!;
  };
  const button = (scope: HTMLElement, name: string) =>
    within(scope).getByRole("button", { name });

  it("лайк с карточки — PUT лайка, сохранение не трогается", async () => {
    const { calls } = await renderLibrary(
      libraryServer({ fixtures: createLibraryFixtures({ saved: [A.id] }) }),
    );
    const first = await card();
    expect(button(first, "Нравится").getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(button(first, "Сохранить мем").getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(button(first, "Нравится"));
    await act(settle);
    expect(button(first, "Нравится").getAttribute("aria-pressed")).toBe("true");
    expect(
      meCalls(calls)
        .filter((c) => c.method !== "GET")
        .map((c) => `${c.method} ${c.url}`),
    ).toEqual([`PUT /api/me/like/${A.id}`]);
  });

  it("снятие с карточки с подтверждением — мем уходит из «Сохранённого» и коллекций, лайк остаётся", async () => {
    const { calls, fixtures } = await renderLibrary(
      libraryServer({
        fixtures: createLibraryFixtures({
          saved: [A.id],
          liked: [A.id],
          collections: [{ name: "В чат", posts: [A.id] }],
        }),
      }),
    );
    const first = await card();
    fireEvent.click(button(first, "Сохранить мем"));
    fireEvent.click(
      within(openDialog()!).getByRole("button", { name: "Убрать" }),
    );
    const saved = screen.getByRole("region", { name: "Сохранённое" });
    await within(saved).findByText("Сохранённых мемов пока нет.");
    expect(fixtures.collections[0]!.posts).toEqual([]);
    expect(
      meCalls(calls)
        .filter((c) => c.method !== "GET")
        .map((c) => `${c.method} ${c.url}`),
    ).toEqual([`DELETE /api/me/saved/${A.id}`]);
    expect(
      within(screen.getByRole("region", { name: "Мои коллекции" })).getByText(
        "0 мемов",
      ),
    ).toBeTruthy();
  });

  it("«Пожаловаться» с карточки открывает форму жалобы на этот мем", async () => {
    await renderLibrary(
      libraryServer({ fixtures: createLibraryFixtures({ saved: [A.id] }) }),
    );
    fireEvent.click(button(await card(), "Пожаловаться"));
    within(openDialog()!).getByRole("heading", {
      name: "Пожаловаться на мем",
    });
  });

  it("ссылки карточки: мем и автор", async () => {
    await renderLibrary(
      libraryServer({ fixtures: createLibraryFixtures({ saved: [A.id] }) }),
    );
    const first = await card();
    expect(
      within(first)
        .getByRole("link", { name: A.caption! })
        .getAttribute("href"),
    ).toBe(`/posts/${A.id}`);
    expect(
      within(first)
        .getByRole("link", { name: `@${A.author.nickname}` })
        .getAttribute("href"),
    ).toBe(`/profiles/${A.author.id}`);
  });
});

describe("ревью MB-208", () => {
  it("L4: гость на странице коллекции — приглашение войти с возвратом, без /me и без «Удалить»", async () => {
    const path = "/collections/00000000-0000-4000-8000-00000000c001";
    const { calls, router } = await renderLibrary(
      libraryServer({ session: guest }),
      path,
    );
    const link = await screen.findByRole("link", { name: "Войти" });
    expect(
      screen.queryByRole("button", { name: "Удалить коллекцию" }),
    ).toBeNull();
    fireEvent.click(link);
    await screen.findByRole("heading", { name: "Вход" });
    expect(router.state.location.state).toEqual({ from: path });
    expect(meCalls(calls)).toHaveLength(0);
  });

  it("L1: лайк на странице мема обновляет мем в закешированном «Сохранённом»", async () => {
    const { router } = await renderLibrary(
      libraryServer({ fixtures: createLibraryFixtures({ saved: [A.id] }) }),
    );
    const saved = await screen.findByRole("region", { name: "Сохранённое" });
    await within(saved).findAllByRole("img");
    await act(() => router.navigate(`/posts/${A.id}`));
    await screen.findByRole("button", { name: "Нравится" });
    await act(settle);
    click("Нравится");
    await act(settle);
    const list = clients[0]!.getQueriesData<{ pages: { items: Post[] }[] }>({
      queryKey: ["api", "me", "saved"],
    })[0]?.[1];
    expect(list?.pages[0]!.items[0]!.liked).toBe(true);
  });
});

describe("ссылка «Мои коллекции» на /profile", () => {
  it("модератор видит «Мои коллекции» и «Модерация»", async () => {
    await renderLibrary(
      libraryServer({
        session: () => ({ ...memberSession(), role: "moderator" }),
      }),
      "/profile",
    );
    await screen.findByRole("link", { name: "Мои коллекции" });
    screen.getByRole("link", { name: "Модерация" });
  });

  it("вошедший участник видит ссылку, гость — нет", async () => {
    await renderLibrary(libraryServer(), "/profile");
    const link = await screen.findByRole("link", { name: "Мои коллекции" });
    expect(link.getAttribute("href")).toBe("/collections");
    cleanup();
    await renderLibrary(libraryServer({ session: guest }), "/profile");
    await screen.findByRole("link", { name: "Войти" });
    expect(screen.queryByRole("link", { name: "Мои коллекции" })).toBeNull();
  });
});
