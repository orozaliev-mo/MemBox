import { useEffect, useRef } from "react";
import { Outlet, useLocation } from "react-router";
import { SkipLink } from "../SkipLink/SkipLink";
import { ThemeToggle } from "../theme/ThemeToggle";
import { Brand } from "./Brand";
import { MainNav } from "./MainNav";
import styles from "./AppShell.module.css";

export const MAIN_ID = "main";

export function AppShell() {
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const previousPath = useRef(pathname);

  // После перехода внутри SPA фокус и прокрутка начинаются с нового содержимого,
  // как после загрузки обычной страницы. Первая отрисовка фокус не перехватывает.
  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    window.scrollTo(0, 0);
    mainRef.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <>
      <SkipLink targetId={MAIN_ID} />
      <div className={styles.workspace}>
        <header className={styles.top}>
          <Brand className={styles.topBrand} />
          <ThemeToggle />
        </header>
        <main id={MAIN_ID} ref={mainRef} tabIndex={-1} className={styles.main}>
          <Outlet />
        </main>
      </div>
      {/*
        Навигация идёт в разметке после содержимого: на смартфоне она закреплена снизу,
        и порядок Tab совпадает с визуальным (шапка → содержимое → нижняя панель).
        На компьютере колонка закреплена слева через position: fixed, вид не меняется.
      */}
      <div className={styles.rail}>
        <Brand className={styles.railBrand} />
        <MainNav />
      </div>
    </>
  );
}
