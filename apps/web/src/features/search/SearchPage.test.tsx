// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fixturePostsPage } from "../../api/fixtures/discovery";
import { json, networkFailure } from "../../test/mockTransport";
import {
  CATEGORIES,
  POSTS,
  discoveryServer,
  queries,
  renderDiscovery,
} from "./renderDiscovery";

afterEach(cleanup);

const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
const field = () =>
  screen.getByRole("searchbox", { name: /Поиск/ }) as HTMLInputElement;
function submit(text: string) {
  fireEvent.change(field(), { target: { value: text } });
  fireEvent.submit(field().closest("form")!);
}
const results = () =>
  screen.queryByRole("region", { name: "Результаты" })
    ? within(screen.getByRole("region", { name: "Результаты" })).queryAllByRole(
        "article",
      )
    : [];
const categoryLink = (name: string) =>
  within(screen.getByRole("list", { name: "Категории" })).getByRole("link", {
    name,
  });
const retry = () =>
  fireEvent.click(
    within(
      screen.getByText("Не удалось выполнить поиск").parentElement!,
    ).getByRole("button", { name: "Повторить" }),
  );
const page = (items: typeof POSTS, nextCursor: string | null) =>
  json(200, { items, nextCursor });

describe("критерий поиска", () => {
  it("отправка формы: пробелы по краям обрезаются, критерий в URL, в API — только q", async () => {
    const { calls, router } = await renderDiscovery(discoveryServer());
    await screen.findByRole("list", { name: "Категории" });
    submit("  созвон  ");
    await waitFor(() => expect(results()).toHaveLength(2));
    expect(router.state.location.search).toBe(
      "?q=%D1%81%D0%BE%D0%B7%D0%B2%D0%BE%D0%BD",
    );
    expect(queries(calls, "/search")).toEqual([{ q: "созвон" }]);
    expect(field().value).toBe("созвон");
  });

  it("смена критерия: q ↔ categoryId, в каждом запросе ровно один, список сбрасывается", async () => {
    const { calls, router } = await renderDiscovery(
      discoveryServer(),
      "/search?q=кот",
    );
    await waitFor(() => expect(results()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
    await waitFor(() => expect(results()).toHaveLength(4));
    fireEvent.click(categoryLink(CATEGORIES[1]!.name));
    await waitFor(() =>
      expect(router.state.location.search).toBe(
        `?categoryId=${CATEGORIES[1]!.id}`,
      ),
    );
    await waitFor(() => expect(results()).toHaveLength(2));
    expect(field().value).toBe("");
    submit("дедлайн");
    await waitFor(() =>
      expect(router.state.location.search).toBe(
        "?q=%D0%B4%D0%B5%D0%B4%D0%BB%D0%B0%D0%B9%D0%BD",
      ),
    );
    await settle();
    expect(queries(calls, "/search")).toEqual([
      { q: "кот" },
      { q: "кот", cursor: "from-2" },
      { categoryId: CATEGORIES[1]!.id },
      { q: "дедлайн" },
    ]);
  });

  it("выбор категории очищает введённый, но не отправленный текст", async () => {
    await renderDiscovery(discoveryServer());
    await screen.findByRole("list", { name: "Категории" });
    fireEvent.change(field(), { target: { value: "черновик" } });
    fireEvent.click(categoryLink(CATEGORIES[0]!.name));
    await waitFor(() => expect(results().length).toBeGreaterThan(0));
    expect(field().value).toBe("");
  });

  it("адрес с обоими критериями — в API уходит только q", async () => {
    const { calls } = await renderDiscovery(
      discoveryServer(),
      `/search?q=кот&categoryId=${CATEGORIES[0]!.id}`,
    );
    await waitFor(() => expect(results()).toHaveLength(2));
    expect(queries(calls, "/search")).toEqual([{ q: "кот" }]);
  });

  it("точный тег: # кодируется как %23 в адресе страницы и запросе", async () => {
    const { calls, router } = await renderDiscovery(discoveryServer());
    await screen.findByRole("list", { name: "Категории" });
    submit("#котНаСозвоне");
    await waitFor(() => expect(queries(calls, "/search")).toHaveLength(1));
    expect(router.state.location.search).toMatch(/^\?q=%23/);
    const call = calls.find((c) => c.url.startsWith("/api/search"))!;
    expect(call.url).toMatch(/^\/api\/search\?q=%23/);
    expect(queries(calls, "/search")).toEqual([{ q: "#котНаСозвоне" }]);
  });

  it("пустой запрос — подсказка, к API не обращается", async () => {
    const { calls, router } = await renderDiscovery(
      discoveryServer(),
      "/search?q=кот",
    );
    await waitFor(() => expect(results()).toHaveLength(2));
    submit("   ");
    await screen.findByText("Введите текст или выберите категорию");
    expect(router.state.location.search).toBe("");
    await settle();
    expect(queries(calls, "/search")).toEqual([{ q: "кот" }]);
    expect(results()).toHaveLength(0);
  });

  it("/search?categoryId из ленты: категория отмечена, запрос по ней", async () => {
    const { calls } = await renderDiscovery(
      discoveryServer(),
      `/search?categoryId=${CATEGORIES[2]!.id}`,
    );
    await waitFor(() => expect(results().length).toBeGreaterThan(0));
    expect(categoryLink(CATEGORIES[2]!.name).getAttribute("aria-current")).toBe(
      "true",
    );
    expect(
      categoryLink(CATEGORIES[0]!.name).getAttribute("aria-current"),
    ).toBeNull();
    expect(queries(calls, "/search")).toEqual([
      { categoryId: CATEGORIES[2]!.id },
    ]);
  });
});

describe("состояния выдачи", () => {
  it("пустой ответ: запрос виден, поле для исправления; не ошибка", async () => {
    await renderDiscovery(
      discoveryServer({ search: () => page([], null) }),
      "/search?q=несуществующее",
    );
    await screen.findByText(/Совпадений нет/);
    expect(field().value).toBe("несуществующее");
    expect(screen.queryByText("Не удалось выполнить поиск")).toBeNull();
  });

  it("ошибка: «Не удалось выполнить поиск» и «Повторить»; не пустой результат", async () => {
    const { calls } = await renderDiscovery(
      discoveryServer({
        search: (q, attempt) =>
          attempt === 0 ? networkFailure() : page(POSTS.slice(0, 2), null),
      }),
      "/search?q=кот",
    );
    await screen.findByText("Не удалось выполнить поиск");
    expect(screen.queryByText(/Совпадений нет/)).toBeNull();
    retry();
    await waitFor(() => expect(results()).toHaveLength(2));
    expect(queries(calls, "/search")).toEqual([{ q: "кот" }, { q: "кот" }]);
  });

  it("400 на текстовом запросе — «Измените текст поиска», без повтора", async () => {
    await renderDiscovery(
      discoveryServer({
        search: () =>
          json(400, { code: "INVALID_INPUT", message: "Некорректный запрос." }),
      }),
      "/search?q=кот",
    );
    await screen.findByText(
      "Запрос не удалось разобрать. Измените текст поиска.",
    );
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
  });

  it("400 на категории — «Категория не найдена» и сброс выбора", async () => {
    const { router, calls } = await renderDiscovery(
      discoveryServer({
        search: () =>
          json(400, { code: "INVALID_INPUT", message: "Некорректный запрос." }),
      }),
      `/search?categoryId=${CATEGORIES[0]!.id}`,
    );
    await screen.findByText("Категория не найдена.");
    expect(screen.queryByText(/Измените текст поиска/)).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Сбросить выбор" }));
    await screen.findByText("Введите текст или выберите категорию");
    expect(router.state.location.search).toBe("");
    expect(queries(calls, "/search")).toHaveLength(1);
  });
});

describe("повторный поиск", () => {
  it("повторная отправка того же текста запрашивает первую страницу заново и показывает текущие данные", async () => {
    let current = POSTS.slice(0, 1);
    const { calls } = await renderDiscovery(
      discoveryServer({ search: () => page(current, null) }),
      "/search?q=кот",
    );
    await waitFor(() => expect(results()).toHaveLength(1));
    current = [];
    submit("кот");
    await screen.findByText(/Совпадений нет/);
    expect(results()).toHaveLength(0);
    expect(queries(calls, "/search")).toEqual([{ q: "кот" }, { q: "кот" }]);
  });

  it("новый выбор ранее использованного критерия после подгрузки начинает с первой страницы; «Назад» сохраняет порции", async () => {
    const { calls, router } = await renderDiscovery(
      discoveryServer(),
      "/search?q=кот",
    );
    await waitFor(() => expect(results()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
    await waitFor(() => expect(results()).toHaveLength(4));
    fireEvent.click(categoryLink(CATEGORIES[1]!.name));
    await waitFor(() => expect(results()).toHaveLength(2));
    // «Назад» — та же выдача с подгруженными порциями.
    await act(() => router.navigate(-1));
    await waitFor(() => expect(results()).toHaveLength(4));
    await settle();
    expect(results()).toHaveLength(4);
    // Новый выбор той же категории и новый поиск «кот» — с первой страницы.
    fireEvent.click(categoryLink(CATEGORIES[1]!.name));
    await waitFor(() => expect(field().value).toBe(""));
    await settle();
    const before = queries(calls, "/search").length;
    submit("кот");
    await waitFor(() =>
      expect(queries(calls, "/search").length).toBeGreaterThan(before),
    );
    await settle();
    expect(results()).toHaveLength(2);
    expect(queries(calls, "/search").slice(before)).toEqual([{ q: "кот" }]);
  });

  it("повторный выбор категории после подгрузки — с первой страницы", async () => {
    const id = CATEGORIES[0]!.id;
    const { calls } = await renderDiscovery(
      discoveryServer(),
      `/search?categoryId=${id}`,
    );
    await waitFor(() => expect(results()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
    await waitFor(() => expect(results()).toHaveLength(4));
    submit("кот");
    await waitFor(() => expect(field().value).toBe("кот"));
    await settle();
    const before = queries(calls, "/search").length;
    fireEvent.click(categoryLink(CATEGORIES[0]!.name));
    await waitFor(() =>
      expect(queries(calls, "/search").length).toBeGreaterThan(before),
    );
    await settle();
    expect(results()).toHaveLength(2);
    expect(queries(calls, "/search").slice(before)).toEqual([
      { categoryId: id },
    ]);
  });
});

describe("пагинация", () => {
  it("«Показать ещё» по nextCursor того же критерия, nextCursor=null — конец", async () => {
    const { calls } = await renderDiscovery(discoveryServer(), "/search?q=кот");
    await waitFor(() => expect(results()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
    await waitFor(() => expect(results()).toHaveLength(4));
    fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
    await waitFor(() => expect(results()).toHaveLength(5));
    expect(screen.queryByRole("button", { name: "Показать ещё" })).toBeNull();
    expect(queries(calls, "/search")).toEqual([
      { q: "кот" },
      { q: "кот", cursor: "from-2" },
      { q: "кот", cursor: "from-4" },
    ]);
  });

  it("ошибка второй страницы: первая на месте, «Повторить» — тот же cursor", async () => {
    const { calls } = await renderDiscovery(
      discoveryServer({
        search: (query, attempt) =>
          query.get("cursor") && attempt === 0
            ? networkFailure()
            : json(200, fixturePostsPage(POSTS, query.get("cursor"))),
      }),
      "/search?q=кот",
    );
    await waitFor(() => expect(results()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
    await screen.findByText("Не удалось выполнить поиск");
    expect(results()).toHaveLength(2);
    retry();
    await waitFor(() => expect(results()).toHaveLength(4));
    expect(queries(calls, "/search")).toEqual([
      { q: "кот" },
      { q: "кот", cursor: "from-2" },
      { q: "кот", cursor: "from-2" },
    ]);
  });

  it("ревью N1: сбой обновления после «Назад» — «Повторить» запрашивает первую страницу заново", async () => {
    let n = 0;
    const { calls, router } = await renderDiscovery(
      discoveryServer({
        search: () => {
          n += 1;
          if (n === 2) return networkFailure();
          return page(n === 1 ? POSTS.slice(0, 2) : POSTS.slice(0, 1), null);
        },
      }),
      "/search?q=кот",
    );
    await waitFor(() => expect(results()).toHaveLength(2));
    await act(() => router.navigate("/"));
    await act(() => router.navigate(-1));
    await screen.findByText("Не удалось выполнить поиск");
    expect(results()).toHaveLength(2);
    retry();
    await waitFor(() => expect(results()).toHaveLength(1));
    expect(queries(calls, "/search")).toEqual([
      { q: "кот" },
      { q: "кот" },
      { q: "кот" },
    ]);
  });
});

describe("неверный курсор", () => {
  it("400 на «Показать ещё» — тот же cursor не повторяется, список начинается с первой страницы", async () => {
    const { calls } = await renderDiscovery(
      discoveryServer({
        search: (query, attempt) =>
          query.get("cursor") && attempt === 0
            ? json(400, {
                code: "INVALID_INPUT",
                message: "Некорректный запрос.",
              })
            : json(200, fixturePostsPage(POSTS, query.get("cursor"))),
      }),
      "/search?q=кот",
    );
    await waitFor(() => expect(results()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
    await screen.findByText("Список изменился. Загрузите его заново.");
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Загрузить заново" }));
    await waitFor(() =>
      expect(screen.queryByText(/Список изменился/)).toBeNull(),
    );
    await waitFor(() => expect(results()).toHaveLength(2));
    await settle();
    expect(queries(calls, "/search")).toEqual([
      { q: "кот" },
      { q: "кот", cursor: "from-2" },
      { q: "кот" },
    ]);
  });
});

describe("переходы", () => {
  it("карточка → мем, ник → профиль автора", async () => {
    const { router } = await renderDiscovery(
      discoveryServer(),
      "/search?q=кот",
    );
    await waitFor(() => expect(results()).toHaveLength(2));
    const first = results()[0]!;
    fireEvent.click(
      within(first).getByRole("link", { name: POSTS[0]!.caption! }),
    );
    expect(router.state.location.pathname).toBe(`/posts/${POSTS[0]!.id}`);
    await act(() => router.navigate(-1));
    await waitFor(() => expect(results()).toHaveLength(2));
    fireEvent.click(
      within(results()[0]!).getByRole("link", {
        name: `@${POSTS[0]!.author.nickname}`,
      }),
    );
    expect(router.state.location.pathname).toBe(
      `/profiles/${POSTS[0]!.author.id}`,
    );
  });

  it("страница мема: хэштег → /search?q=%23тег, категория → /search?categoryId", async () => {
    const post = POSTS[0]!;
    const { router, calls } = await renderDiscovery(
      discoveryServer({ post: () => json(200, post) }),
      `/posts/${post.id}`,
    );
    const tags = await screen.findByRole("list", { name: "Хэштеги" });
    fireEvent.click(within(tags).getByRole("link", { name: "#созвон" }));
    expect(router.state.location.pathname).toBe("/search");
    expect(router.state.location.search).toBe(
      "?q=%23%D1%81%D0%BE%D0%B7%D0%B2%D0%BE%D0%BD",
    );
    await waitFor(() =>
      expect(queries(calls, "/search")).toEqual([{ q: "#созвон" }]),
    );
    expect(field().value).toBe("#созвон");
    await act(() => router.navigate(-1));
    const categories = await screen.findByRole("list", { name: "Категории" });
    fireEvent.click(
      within(categories).getByRole("link", { name: post.categories[0]!.name }),
    );
    expect(router.state.location.search).toBe(
      `?categoryId=${post.categories[0]!.id}`,
    );
  });
});
