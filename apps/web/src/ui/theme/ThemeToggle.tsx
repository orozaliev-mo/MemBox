import { Button } from "../Button/Button";
import { Icon } from "../Icon/Icon";
import { useTheme } from "./ThemeContext";

export function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  const dark = theme === "dark";
  return (
    <Button
      variant="icon"
      aria-label={dark ? "Включить светлую тему" : "Включить тёмную тему"}
      onClick={toggleTheme}
    >
      <Icon name={dark ? "sun" : "moon"} />
    </Button>
  );
}
