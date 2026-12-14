import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import "./styles/tokens.css";
import "./styles/global.css";
import { App } from "./App";
import { ApiProvider } from "./api/ApiProvider";
import { createApiClient } from "./api/client";
import { createQueryClient } from "./api/queryClient";
import { selectTransport } from "./api/selectTransport";
import { ThemeProvider } from "./ui/theme/ThemeProvider";

const root = document.getElementById("root");
if (!root) throw new Error("Не найден корневой элемент");

async function start(container: HTMLElement) {
  // Настоящий /api; фикстуры только при npm run dev:fixtures.
  const api = createApiClient({ transport: await selectTransport() });
  const queryClient = createQueryClient(api);

  // Начальную тему до загрузки CSS ставит встроенный скрипт в index.html.
  createRoot(container).render(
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
}

void start(root);
