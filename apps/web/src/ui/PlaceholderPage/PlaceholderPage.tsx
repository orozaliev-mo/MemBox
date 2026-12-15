import type { ReactNode } from "react";
import { PageHeading } from "../PageHeading/PageHeading";
import styles from "./PlaceholderPage.module.css";

interface PlaceholderPageProps {
  title: string;
  /** Что появится на месте заглушки и в какой задаче. */
  note: string;
  /** Действия в заголовке (слот PageHeading), например «Создать». */
  actions?: ReactNode;
  children?: ReactNode;
}

/** Временная страница каркаса. Задачи MB-203…MB-208 заменяют её своим экраном. */
export function PlaceholderPage({
  title,
  note,
  actions,
  children,
}: PlaceholderPageProps) {
  return (
    <>
      <PageHeading title={title}>{actions}</PageHeading>
      <p className={styles.note}>{note}</p>
      {children}
    </>
  );
}
