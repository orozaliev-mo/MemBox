import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./styles/tokens.css";
import "./styles/global.css";
import { App } from "./App";
import { ThemeProvider } from "./ui/theme/ThemeProvider";
import { applyTheme, resolveInitialTheme } from "./ui/theme/theme";

const root = document.getElementById("root");
if (!root) throw new Error("Не найден корневой элемент");

// Тема ставится до первой отрисовки, чтобы страница не мигала светлым фоном.
applyTheme(resolveInitialTheme());

createRoot(root).render(
  <QueryClientProvider client={new QueryClient()}>
    <ThemeProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ThemeProvider>
  </QueryClientProvider>,
);
