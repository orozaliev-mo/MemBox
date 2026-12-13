import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ThemeContext } from "./ThemeContext";
import {
  applyTheme,
  resolveInitialTheme,
  storeTheme,
  type Theme,
} from "./theme";

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(resolveInitialTheme);

  useEffect(() => applyTheme(theme), [theme]);

  // Выбор записывается только по нажатию: без него страница следует системной теме.
  // Запись вынесена из функции обновления состояния, чтобы та оставалась чистой.
  const toggleTheme = useCallback(() => {
    const next = theme === "dark" ? "light" : "dark";
    storeTheme(next);
    setTheme(next);
  }, [theme]);

  const value = useMemo(() => ({ theme, toggleTheme }), [theme, toggleTheme]);
  return <ThemeContext value={value}>{children}</ThemeContext>;
}
