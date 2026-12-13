import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./styles/tokens.css";
import "./styles/global.css";
import { App } from "./App";
import { ThemeProvider } from "./ui/theme/ThemeProvider";

const root = document.getElementById("root");
if (!root) throw new Error("Не найден корневой элемент");

// Начальную тему до загрузки CSS ставит встроенный скрипт в index.html.
createRoot(root).render(
  <QueryClientProvider client={new QueryClient()}>
    <ThemeProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ThemeProvider>
  </QueryClientProvider>,
);
