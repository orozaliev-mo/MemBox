import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, RouterProvider, createMemoryRouter } from "react-router";
import { vi } from "vitest";
import { App } from "../../App";
import { ApiProvider } from "../../api/ApiProvider";
import { createTestApi } from "../../test/testApi";
import { ThemeProvider } from "../theme/ThemeProvider";

interface RenderAppOptions {
  /** Ответы подменённого транспорта; по умолчанию гость и доступный сервер. */
  respond?: Parameters<typeof createTestApi>[0];
}

/** Провайдеры приложения с клиентом API на подменённом транспорте, без сети. */
function withProviders(children: ReactNode, options: RenderAppOptions) {
  const testApi = createTestApi(options.respond);
  const tree = (
    <ApiProvider client={testApi.api}>
      <QueryClientProvider client={testApi.queryClient}>
        <ThemeProvider>{children}</ThemeProvider>
      </QueryClientProvider>
    </ApiProvider>
  );
  return { testApi, tree };
}

/** jsdom не реализует matchMedia: задаём системную тему явно. */
export function stubSystemTheme(dark: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: dark && query === "(prefers-color-scheme: dark)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

/** Приложение целиком, но с адресом в памяти и подменённым транспортом API. */
export function renderApp(path = "/", options: RenderAppOptions = {}) {
  vi.stubGlobal("scrollTo", vi.fn());
  const { testApi, tree } = withProviders(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
    options,
  );
  return { ...render(tree), ...testApi };
}

/**
 * Приложение с роутером, которым тест управляет напрямую:
 * router.navigate(-1) воспроизводит кнопку браузера «Назад» (навигация POP).
 */
export function renderAppWithRouter(path = "/") {
  const scrollTo = vi.fn();
  vi.stubGlobal("scrollTo", scrollTo);
  const router = createMemoryRouter([{ path: "*", element: <App /> }], {
    initialEntries: [path],
  });
  const { testApi, tree } = withProviders(
    <RouterProvider router={router} />,
    {},
  );
  render(tree);
  return { router, scrollTo, ...testApi };
}
