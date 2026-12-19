import type { ReactNode } from "react";
import styles from "./Icon.module.css";

/* Контуры иконок перенесены из prototypes/ui/app.js. */
const paths = {
  feed: (
    <>
      <rect x="3" y="3" width="7" height="10" rx="1.5" />
      <rect x="14" y="3" width="7" height="6" rx="1.5" />
      <rect x="3" y="17" width="7" height="4" rx="1" />
      <rect x="14" y="13" width="7" height="8" rx="1" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  saved: <path d="M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4Z" />,
  profile: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </>
  ),
  like: (
    <path d="M20.5 4.8a5.3 5.3 0 0 0-8.5 1.4 5.3 5.3 0 0 0-8.5-1.4C-.1 8.6 3.8 13.8 12 20c8.2-6.2 12.1-11.4 8.5-15.2Z" />
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1" />
    </>
  ),
  moon: <path d="M20.8 13.1A9 9 0 0 1 10.9 3.2a9 9 0 1 0 9.9 9.9Z" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  flag: <path d="M5 21V4m0 0h11l-2 4 2 4H5" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof paths;

/** Декоративная иконка: смысл передаёт подпись или aria-label родителя. */
export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className={styles.icon}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {paths[name]}
    </svg>
  );
}
