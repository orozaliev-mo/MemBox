export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "membox-theme";

function isTheme(value: unknown): value is Theme {
  return value === "light" || value === "dark";
}

/** Выбор пользователя из localStorage. Недоступное хранилище не ломает интерфейс. */
export function readStoredTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(value) ? value : null;
  } catch {
    return null;
  }
}

export function storeTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Тема продолжит работать до перезагрузки страницы.
  }
}

/** Сохранённый выбор, иначе системная настройка, как в прототипе Grid. */
export function resolveInitialTheme(): Theme {
  const stored = readStoredTheme();
  if (stored) return stored;
  const prefersDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  return prefersDark ? "dark" : "light";
}

/** Токены переключаются атрибутом data-theme на <html> (styles/tokens.css). */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}
