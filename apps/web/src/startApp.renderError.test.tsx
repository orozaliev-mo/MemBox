// @vitest-environment jsdom
import { waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { startApp } from "./startApp";
import { createMockTransport } from "./test/mockTransport";
import { defaultRespond } from "./test/testApi";
import { stubSystemTheme } from "./ui/testing/renderApp";

// G3: ошибка при отрисовке после успешного запуска.
const failure = new Error("render failed");
vi.mock("./App", () => ({
  App: () => {
    throw failure;
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("G3: сбой при отрисовке показывает сообщение о запуске вместо пустой страницы", async () => {
  stubSystemTheme(false);
  const consoleError = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const { transport } = createMockTransport(defaultRespond);
  // Без act(): внутри act React передаёт ошибку тесту, а не onUncaughtError,
  // в браузере act нет. Флаг восстанавливается в finally (C12).
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  let alert: Element | null;
  try {
    env.IS_REACT_ACT_ENVIRONMENT = false;
    await startApp(container, { selectTransport: async () => transport });
    alert = await waitFor(() => {
      const found = container.querySelector('[role="alert"]');
      expect(found).not.toBeNull();
      return found;
    });
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
    container.remove();
  }
  expect(alert?.textContent).toBe(
    "Не удалось запустить MemBox. Обновите страницу.",
  );
  expect(consoleError).toHaveBeenCalledWith(
    "Не удалось запустить приложение",
    failure,
  );
  expect(env.IS_REACT_ACT_ENVIRONMENT).toBe(previous);
});
