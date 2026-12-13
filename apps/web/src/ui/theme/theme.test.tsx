// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp, stubSystemTheme } from "../testing/renderApp";
import { THEME_STORAGE_KEY } from "./theme";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

const html = () => document.documentElement;

describe("тема", () => {
  it("без сохранённого выбора следует светлой системной теме", () => {
    stubSystemTheme(false);
    renderApp();
    expect(html().dataset.theme).toBe("light");
    expect(
      screen.getByRole("button", { name: "Включить тёмную тему" }),
    ).toBeTruthy();
  });

  it("без сохранённого выбора следует тёмной системной теме", () => {
    stubSystemTheme(true);
    renderApp();
    expect(html().dataset.theme).toBe("dark");
    expect(
      screen.getByRole("button", { name: "Включить светлую тему" }),
    ).toBeTruthy();
  });

  it("сохранённый выбор важнее системной настройки", () => {
    stubSystemTheme(true);
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    renderApp();
    expect(html().dataset.theme).toBe("light");
  });

  it("игнорирует повреждённое значение в хранилище", () => {
    stubSystemTheme(false);
    localStorage.setItem(THEME_STORAGE_KEY, "purple");
    renderApp();
    expect(html().dataset.theme).toBe("light");
  });

  it("кнопка переключает тему туда и обратно, меняет подпись и запоминает выбор", () => {
    stubSystemTheme(false);
    renderApp();

    fireEvent.click(
      screen.getByRole("button", { name: "Включить тёмную тему" }),
    );
    expect(html().dataset.theme).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");

    fireEvent.click(
      screen.getByRole("button", { name: "Включить светлую тему" }),
    );
    expect(html().dataset.theme).toBe("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("тема сохраняется при переходе между разделами", () => {
    stubSystemTheme(false);
    renderApp();
    fireEvent.click(
      screen.getByRole("button", { name: "Включить тёмную тему" }),
    );
    fireEvent.click(screen.getByRole("link", { name: "Поиск" }));
    expect(html().dataset.theme).toBe("dark");
    expect(
      screen.getByRole("button", { name: "Включить светлую тему" }),
    ).toBeTruthy();
  });

  it("работает, если localStorage недоступен", () => {
    stubSystemTheme(false);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("квота");
    });
    renderApp();
    fireEvent.click(
      screen.getByRole("button", { name: "Включить тёмную тему" }),
    );
    expect(html().dataset.theme).toBe("dark");
    vi.restoreAllMocks();
  });
});
