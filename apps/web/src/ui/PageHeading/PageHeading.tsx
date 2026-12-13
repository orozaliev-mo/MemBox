import { useEffect, type ReactNode } from "react";
import styles from "./PageHeading.module.css";

interface PageHeadingProps {
  title: string;
  /** Действия страницы справа от заголовка, например кнопка «Создать». */
  children?: ReactNode;
}

/** Единственный h1 страницы. Заодно задаёт заголовок вкладки браузера. */
export function PageHeading({ title, children }: PageHeadingProps) {
  useEffect(() => {
    document.title = `${title} · MemBox`;
  }, [title]);

  return (
    <div className={styles.heading}>
      <h1 className={styles.title}>{title}</h1>
      {children}
    </div>
  );
}
