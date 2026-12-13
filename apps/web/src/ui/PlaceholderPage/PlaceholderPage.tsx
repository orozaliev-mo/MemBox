import type { ReactNode } from "react";
import { PageHeading } from "../PageHeading/PageHeading";
import styles from "./PlaceholderPage.module.css";

interface PlaceholderPageProps {
  title: string;
  /** Что появится на месте заглушки и в какой задаче. */
  note: string;
  children?: ReactNode;
}

/** Временная страница каркаса. Задачи MB-203…MB-208 заменяют её своим экраном. */
export function PlaceholderPage({
  title,
  note,
  children,
}: PlaceholderPageProps) {
  return (
    <>
      <PageHeading title={title} />
      <p className={styles.note}>{note}</p>
      {children}
    </>
  );
}
