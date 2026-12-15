import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router";
import { useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { Button } from "../../ui/Button/Button";
import { PageHeading } from "../../ui/PageHeading/PageHeading";
import { Field } from "./Field";
import { accountPaths } from "./intent";
import { SignedInPanel } from "./SignedInPanel";
import {
  emailError,
  fieldTexts,
  nicknameError,
  passwordError,
} from "./validation";
import { useAccountForm, type FieldErrors } from "./useAccountForm";
import styles from "./accounts.module.css";

const texts = {
  // Сессию перечитывает useAccountForm; если гость — форма остаётся.
  unknown:
    "Ответ сервера не получен. Проверьте подключение и повторите регистрацию.",
  // Общий конфликт: не уточняем, что занято (API.md).
  status: {
    401: "Сессия устарела. Повторите действие.",
    409: "Почта или ник уже заняты.",
  },
  fields: fieldTexts,
};

export function RegisterPage() {
  const location = useLocation();
  const session = useSession();
  const form = useAccountForm(apiPath`/accounts`, texts);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [nickname, setNickname] = useState("");

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const errors: FieldErrors = {};
    const checks = {
      email: emailError(form.field("email"), email),
      password: passwordError(password),
      nickname: nicknameError(nickname),
    };
    for (const [name, text] of Object.entries(checks))
      if (text) errors[name] = text;
    // Пароль и ник уходят как введены: ник обрезает сервер.
    await form.submit({ email, password, nickname }, errors);
  }

  return (
    <>
      <PageHeading title="Регистрация" />
      {session.status === "ready" && session.session.authenticated ? (
        <SignedInPanel session={session.session} />
      ) : (
        <form className={styles.form} noValidate onSubmit={onSubmit}>
          <p className={styles.note}>
            Почта нужна только для входа. Подтверждения адреса, писем и
            восстановления пароля нет — запомните пароль.
          </p>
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
            hint="От 15 до 128 символов, любые буквы, цифры и знаки."
            type="password"
            name="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            error={form.fieldErrors.password}
          />
          <Field
            ref={form.fieldRef("nickname")}
            label="Ник"
            hint="Публичное имя, от 1 до 32 символов."
            type="text"
            name="nickname"
            autoComplete="nickname"
            value={nickname}
            onChange={(event) => setNickname(event.target.value)}
            error={form.fieldErrors.nickname}
          />
          <div className={styles.actions}>
            <Button type="submit" disabled={form.pending || form.locked}>
              {form.pending ? "Создаём аккаунт…" : "Зарегистрироваться"}
            </Button>
            <Link
              className={styles.link}
              to={accountPaths.login}
              state={location.state}
              replace
            >
              Уже есть аккаунт? Войти
            </Link>
          </div>
        </form>
      )}
    </>
  );
}
