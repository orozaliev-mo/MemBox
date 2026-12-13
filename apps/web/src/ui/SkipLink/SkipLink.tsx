import type { MouseEvent } from "react";
import styles from "./SkipLink.module.css";

/** Первая ссылка страницы: переводит фокус клавиатуры сразу к содержимому. */
export function SkipLink({ targetId }: { targetId: string }) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    // Без смены адреса: хэш #main не должен попадать в историю SPA.
    event.preventDefault();
    document.getElementById(targetId)?.focus();
  }

  return (
    <a className={styles.skip} href={`#${targetId}`} onClick={handleClick}>
      К содержимому
    </a>
  );
}
