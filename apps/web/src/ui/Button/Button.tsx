import type { ButtonHTMLAttributes } from "react";
import styles from "./Button.module.css";

type NativeProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className">;

/** У кнопки-иконки нет видимого текста, поэтому подпись обязательна на уровне типов. */
export type ButtonProps = NativeProps &
  (
    | { variant?: "primary" | "secondary" }
    | { variant: "icon"; "aria-label": string }
  );

export function Button({
  variant = "primary",
  type = "button",
  ...props
}: ButtonProps) {
  return <button type={type} className={styles[variant]} {...props} />;
}
