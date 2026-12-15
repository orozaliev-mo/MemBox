import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router";
import { useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError } from "../../api/errors";
import { Button } from "../../ui/Button/Button";
import { PageHeading } from "../../ui/PageHeading/PageHeading";
import { Field } from "./Field";
import { accountPaths } from "./intent";
import { SignedInPanel } from "./SignedInPanel";
import { useAccountForm, type FieldErrors } from "./useAccountForm";
import { emailError, fieldTexts } from "./validation";
import styles from "./accounts.module.css";

const texts = {
  // Сессию перечитывает useAccountForm; если гость — форма остаётся.
  unknown: "Ответ сервера не получен. Проверьте подключение и повторите вход.",
  // Один текст для неизвестной почты и неверного пароля (API.md).
  status: { 401: "Неверная почта или пароль." },
  fields: { email: fieldTexts.email, password: "Проверьте пароль." },
};

export function LoginPage() {
  const location = useLocation();
  const session = useSession();
  const form = useAccountForm(apiPath`/session`, texts);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const errors: FieldErrors = {};
    const emailText = emailError(form.field("email"), email);
    if (emailText) errors.email = emailText;
    if (!password) errors.password = "Введите пароль.";
    // Пароль уходит как введён: без обрезки и нормализации.
    const error = await form.submit({ email, password }, errors);
    // Неверный пароль не оставляем в поле; почта сохраняется.
    if (error instanceof ApiError && error.status === 401) setPassword("");
  }

  return (
    <>
      <PageHeading title="Вход" />
      {session.status === "ready" && session.session.authenticated ? (
        <SignedInPanel session={session.session} />
      ) : (
        <form className={styles.form} noValidate onSubmit={onSubmit}>
          <p
            ref={form.messageRef}
            className={styles.message}
            role="alert"
            tabIndex={-1}
          >
            {form.message}
          </p>
          <Field
            ref={form.fieldRef("email")}
            label="Почта"
            type="email"
            name="email"
            autoComplete="username"
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            error={form.fieldErrors.email}
          />
          <Field
            ref={form.fieldRef("password")}
            label="Пароль"
            type="password"
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            error={form.fieldErrors.password}
          />
          <div className={styles.actions}>
            <Button type="submit" disabled={form.pending || form.locked}>
              {form.pending ? "Входим…" : "Войти"}
            </Button>
            <Link
              className={styles.link}
              to={accountPaths.register}
              state={location.state}
              // Намерение живёт в одной записи истории: иначе «Назад» вернёт его
              // на форму после входа и его выполнит другой пользователь.
              replace
            >
              Зарегистрироваться
            </Link>
          </div>
        </form>
      )}
    </>
  );
}
