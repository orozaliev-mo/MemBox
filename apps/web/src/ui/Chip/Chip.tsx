import type { ButtonHTMLAttributes } from "react";
import styles from "./Chip.module.css";

type ChipProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "className" | "aria-pressed" | "type"
> & {
  /** Выбранное состояние передаётся через aria-pressed, а не только цветом. */
  pressed: boolean;
};

export function Chip({ pressed, ...props }: ChipProps) {
  return (
    <button
      type="button"
      className={styles.chip}
      aria-pressed={pressed}
      {...props}
    />
  );
}
