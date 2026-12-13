import { NavLink } from "react-router";
import { Icon } from "../Icon/Icon";
import { navItems } from "./navigation";
import styles from "./MainNav.module.css";

/**
 * Одна разметка для двух устройств: на компьютере это боковая колонка,
 * на смартфоне CSS закрепляет её снизу. Порядок фокуса не меняется.
 * NavLink сам ставит aria-current="page" активному пункту.
 */
export function MainNav() {
  return (
    <nav className={styles.nav} aria-label="Основная навигация">
      {navItems.map((item) => (
        <NavLink key={item.to} to={item.to} end className={styles.link}>
          <Icon name={item.icon} />
          <span>{item.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
