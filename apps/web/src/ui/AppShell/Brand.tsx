import { Link } from "react-router";
import { routes } from "./navigation";
import styles from "./Brand.module.css";

export function Brand({ className }: { className?: string }) {
  return (
    <Link
      className={[styles.brand, className].filter(Boolean).join(" ")}
      to={routes.feed}
      aria-label="MemBox — лента"
    >
      <i className={styles.logo} aria-hidden="true" />
      MemBox
    </Link>
  );
}
