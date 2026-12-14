import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { ApiProvider } from "./api/ApiProvider";
import { createApiClient } from "./api/client";
import { createQueryClient } from "./api/queryClient";
import { selectTransport } from "./api/selectTransport";
import type { Transport } from "./api/transport";
import { ThemeProvider } from "./ui/theme/ThemeProvider";

const startFailedMessage = "Не удалось запустить MemBox. Обновите страницу.";

/**
 * Запуск приложения. Настоящий /api; фикстуры только при npm run dev:fixtures.
 * Если запуск не удался (например, не загрузился модуль), вместо пустой
 * страницы показывается понятное сообщение, ошибка уходит в консоль.
 */
export async function startApp(
  container: HTMLElement,
  options: { selectTransport?: () => Promise<Transport> } = {},
): Promise<Root | undefined> {
  try {
    const transport = await (options.selectTransport ?? selectTransport)();
    const api = createApiClient({ transport });
    const queryClient = createQueryClient(api);
    const root = createRoot(container);
    // Начальную тему до загрузки CSS ставит встроенный скрипт в index.html.
    root.render(
      <ApiProvider client={api}>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider>
            <BrowserRouter>
              <App />
            </BrowserRouter>
          </ThemeProvider>
        </QueryClientProvider>
      </ApiProvider>,
    );
    return root;
  } catch (error) {
    console.error("Не удалось запустить приложение", error);
    const message = document.createElement("p");
    message.setAttribute("role", "alert");
    message.textContent = startFailedMessage;
    container.replaceChildren(message);
    return undefined;
  }
}
