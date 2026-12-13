import { useEffect, useRef } from "react";
import { Outlet, useLocation, useNavigationType } from "react-router";
import { SkipLink } from "../SkipLink/SkipLink";
import { ThemeToggle } from "../theme/ThemeToggle";
import { Brand } from "./Brand";
import { MainNav } from "./MainNav";
import styles from "./AppShell.module.css";

export const MAIN_ID = "main";

export function AppShell() {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const mainRef = useRef<HTMLElement>(null);
  const previousPath = useRef(pathname);

  // Переход по ссылке (PUSH или REPLACE) начинается с верха нового содержимого,
  // как загрузка обычной страницы: прокрутка наверх и фокус в <main>.
  // При «Назад» и «Вперёд» (POP) оболочка ничего не делает: позицию возвращает
  // браузер, фокус остаётся на месте. Это работает, только если к моменту
  // возврата страница уже имеет прежнюю высоту. Содержимое, которое догружается
  // асинхронно (лента), должно восстанавливать позицию само — это критерий MB-205.
  // Первая отрисовка фокус не перехватывает.
  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    if (navigationType === "POP") return;
    window.scrollTo(0, 0);
    mainRef.current?.focus({ preventScroll: true });
  }, [pathname, navigationType]);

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
        Колонка целиком — область <nav>, поэтому логотип не остаётся вне landmark.
      */}
      <nav className={styles.rail} aria-label="Основная навигация">
        <Brand className={styles.railBrand} />
        <MainNav />
      </nav>
    </>
  );
}
