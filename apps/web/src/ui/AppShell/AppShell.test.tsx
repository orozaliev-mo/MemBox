// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  renderApp,
  renderAppWithRouter,
  stubSystemTheme,
} from "../testing/renderApp";

beforeEach(() => stubSystemTheme(false));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const nav = () =>
  screen.getByRole("navigation", { name: "Основная навигация" });

describe("основная навигация", () => {
  it("содержит логотип и четыре пункта Grid в утверждённом порядке и адресах", () => {
    renderApp();
    const links = within(nav()).getAllByRole("link");
    expect(
      links.map((link) => [
        link.getAttribute("aria-label") ?? link.textContent,
        link.getAttribute("href"),
      ]),
    ).toEqual([
      ["MemBox — лента", "/"],
      ["Лента", "/"],
      ["Поиск", "/search"],
      ["Коллекции", "/collections"],
      ["Мой профиль", "/profile"],
    ]);
  });

  it("отмечает текущий раздел через aria-current", () => {
    renderApp("/collections");
    expect(
      within(nav())
        .getByRole("link", { name: "Коллекции" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      within(nav())
        .getByRole("link", { name: "Лента" })
        .getAttribute("aria-current"),
    ).toBeNull();
  });

  it("переход открывает раздел, переносит фокус в main и меняет заголовок вкладки", async () => {
    renderApp();
    expect(await screen.findByText("Сервер доступен")).toBeTruthy();
    fireEvent.click(within(nav()).getByRole("link", { name: "Поиск" }));

    expect(
      screen.getByRole("heading", { level: 1, name: "Поиск" }),
    ).toBeTruthy();
    expect(
      within(nav())
        .getByRole("link", { name: "Поиск" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(document.activeElement).toBe(screen.getByRole("main"));
    expect(document.title).toBe("Поиск · MemBox");
  });

  it("при первой загрузке не перехватывает фокус", () => {
    renderApp();
    expect(document.activeElement).toBe(document.body);
  });

  it("логотип ведёт в ленту", () => {
    renderApp("/search");
    fireEvent.click(
      screen.getAllByRole("link", { name: "MemBox — лента" })[0]!,
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Лента" }),
    ).toBeTruthy();
  });
});

describe("утверждённые маршруты", () => {
  it.each([
    ["/", "Лента"],
    ["/search", "Поиск"],
    ["/collections", "Коллекции"],
    ["/profile", "Мой профиль"],
    ["/profiles/u-42", "Профиль автора"],
    ["/moderation", "Модерация"],
    ["/posts/00000000-0000-4000-8000-000000000001", "Просмотр мема"],
    ["/unknown/path", "Страница не найдена"],
  ])("%s открывает страницу «%s» с одним h1", (path, title) => {
    renderApp(path);
    const headings = screen.getAllByRole("heading", { level: 1 });
    expect(headings.map((heading) => heading.textContent)).toEqual([title]);
  });

  it("публичный профиль автора не отмечает «Мой профиль» активным", () => {
    renderApp("/profiles/u-42");
    expect(within(nav()).queryByRole("link", { current: "page" })).toBeNull();
  });
});

describe("клавиатура", () => {
  it("ссылка «К содержимому» идёт первой и переводит фокус в main", () => {
    renderApp();
    const links = screen.getAllByRole("link");
    expect(links[0]!.textContent).toBe("К содержимому");
    fireEvent.click(links[0]!);
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("все элементы управления оболочки — нативные ссылки и кнопки", () => {
    renderApp("/search");
    const banner = screen.getByRole("banner");
    expect(within(banner).getByRole("button").tagName).toBe("BUTTON");
    for (const link of within(nav()).getAllByRole("link"))
      expect(link.tagName).toBe("A");
  });
});

describe("прокрутка и фокус при смене адреса", () => {
  it("обычный переход прокручивает наверх и переносит фокус в main", () => {
    const { scrollTo } = renderAppWithRouter("/");
    fireEvent.click(within(nav()).getByRole("link", { name: "Поиск" }));

    expect(
      screen.getByRole("heading", { level: 1, name: "Поиск" }),
    ).toBeTruthy();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("«Назад» не прокручивает и не переносит фокус: позицию сохраняет браузер", async () => {
    const { router, scrollTo } = renderAppWithRouter("/");
    fireEvent.click(within(nav()).getByRole("link", { name: "Поиск" }));
    const searchLink = within(nav()).getByRole("link", { name: "Поиск" });
    searchLink.focus();
    scrollTo.mockClear();

    await act(() => router.navigate(-1));

    expect(
      screen.getByRole("heading", { level: 1, name: "Лента" }),
    ).toBeTruthy();
    expect(router.state.historyAction).toBe("POP");
    expect(scrollTo).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(searchLink);
  });
});

describe("активный пункт при адресе с завершающим слешем", () => {
  it.each([
    ["/search/", "Поиск"],
    ["/collections/", "Коллекции"],
    ["/profile/", "Мой профиль"],
    ["/search/?q=%23кот&page=2#results", "Поиск"],
    ["/collections?sort=new#top", "Коллекции"],
  ])("%s отмечает «%s»", (path, item) => {
    renderApp(path);
    expect(
      within(nav())
        .getByRole("link", { name: item })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      within(nav()).getAllByRole("link", { current: "page" }),
    ).toHaveLength(1);
  });

  it("«/» отмечает только «Ленту», а не все разделы", () => {
    renderApp("/");
    expect(
      within(nav())
        .getAllByRole("link", { current: "page" })
        .map((link) => link.textContent),
    ).toEqual(["Лента"]);
  });
});
