import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { ApiProvider } from "./api/ApiProvider";
import { createApiClient } from "./api/client";
import { selectTransport } from "./api/selectTransport";
import type { Transport } from "./api/transport";
import { ThemeProvider } from "./ui/theme/ThemeProvider";

const startFailedMessage = "Не удалось запустить MemBox. Обновите страницу.";

function showStartFailure(container: HTMLElement, error: unknown) {
  console.error("Не удалось запустить приложение", error);
  const message = document.createElement("p");
  message.setAttribute("role", "alert");
  message.textContent = startFailedMessage;
  container.replaceChildren(message);
}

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
    // Ошибка при отрисовке после запуска (G3): React размонтирует дерево,
    // вместо пустой страницы показывается то же сообщение.
    const root = createRoot(container, {
      onUncaughtError: (error) => showStartFailure(container, error),
    });
    // Начальную тему до загрузки CSS ставит встроенный скрипт в index.html.
    root.render(
      <ApiProvider client={api}>
        <ThemeProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </ThemeProvider>
      </ApiProvider>,
    );
    return root;
  } catch (error) {
    showStartFailure(container, error);
    return undefined;
  }
}
