// @vitest-environment jsdom
import { act, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { startApp } from "./startApp";
import { createMockTransport } from "./test/mockTransport";
import { defaultRespond } from "./test/testApi";
import { stubSystemTheme } from "./ui/testing/renderApp";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("R8: при сбое запуска показывает понятное сообщение и пишет ошибку в консоль", async () => {
  const container = document.createElement("div");
  const failure = new Error("chunk load failed");
  const consoleError = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  await startApp(container, { selectTransport: () => Promise.reject(failure) });
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe(
    "Не удалось запустить MemBox. Обновите страницу.",
  );
  expect(consoleError).toHaveBeenCalledWith(
    "Не удалось запустить приложение",
    failure,
  );
});

it("успешный запуск отрисовывает приложение с выбранным транспортом", async () => {
  stubSystemTheme(false);
  vi.stubGlobal("scrollTo", vi.fn());
  const container = document.createElement("div");
  document.body.append(container);
  const { transport, callsTo } = createMockTransport(defaultRespond);
  let root: Awaited<ReturnType<typeof startApp>>;
  await act(async () => {
    root = await startApp(container, {
      selectTransport: async () => transport,
    });
  });
  expect(await within(container).findByText("Сервер доступен")).toBeTruthy();
  expect(callsTo("GET", "/api/session")).toHaveLength(1);
  act(() => root?.unmount());
  container.remove();
});
