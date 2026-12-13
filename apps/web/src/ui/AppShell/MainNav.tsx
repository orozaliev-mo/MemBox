import { Link, useLocation } from "react-router";
import { Icon } from "../Icon/Icon";
import { isCurrentPath, navItems } from "./navigation";
import styles from "./MainNav.module.css";

/**
 * Пункты основной навигации. Область <nav> задаёт AppShell: в неё входит и логотип.
 * Одна разметка для двух устройств: на компьютере это боковая колонка,
 * на смартфоне CSS закрепляет её снизу.
 * Активный пункт определяется без учёта завершающего слеша (/search/ = /search).
 */
export function MainNav() {
  const { pathname } = useLocation();
  return (
    <div className={styles.nav}>
      {navItems.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          className={styles.link}
          aria-current={isCurrentPath(pathname, item.to) ? "page" : undefined}
        >
          <Icon name={item.icon} />
          <span className={styles.label}>{item.label}</span>
        </Link>
      ))}
    </div>
  );
}
