import { useRef, useState } from "react";
import { Link } from "react-router";
import { useApiClient, useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError } from "../../api/errors";
import { Button } from "../../ui/Button/Button";
import { formError } from "./formError";
import { accountPaths } from "./intent";
import styles from "./accounts.module.css";

/**
 * Вход и регистрация для гостя; «Мои коллекции» и «Выйти» для участника
 * (страница /profile, ADR-017), для модератора — ссылка «Модерация» (ADR-015).
 */
export function AccountPanel() {
  const api = useApiClient();
  const session = useSession();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  // Пока сессия не подтверждена, ничего о пользователе не показываем.
  if (session.status !== "ready") return null;
  if (!session.session.authenticated)
    return (
      <p>
        <Link className={styles.link} to={accountPaths.login}>
          Войти
        </Link>{" "}
        или{" "}
        <Link className={styles.link} to={accountPaths.register}>
          зарегистрироваться
        </Link>
      </p>
    );

  async function logout() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setMessage("");
    try {
      await api.delete(apiPath`/session`);
    } catch (error) {
      // 401 — сессии на сервере уже нет: выход состоялся.
      if (!(error instanceof ApiError && error.status === 401)) {
        setMessage(formError(error).message);
        busy.current = false;
        setPending(false);
        return;
      }
    }
    // Новая эпоха: приватный кеш очищен, дерево перемонтировано гостем.
    // Сбой GET /session — unavailable и баннер.
    await api.refreshSession().catch(() => undefined);
  }

  return (
    <div className={styles.actions}>
      <Link className={styles.link} to="/collections">
        Мои коллекции
      </Link>
      {/* Удобство, не защита: доступ к очереди проверяет сервер (403). */}
      {session.session.role === "moderator" && (
        <Link className={styles.link} to="/moderation">
          Модерация
        </Link>
      )}
      <Button
        variant="secondary"
        disabled={pending}
        onClick={() => void logout()}
      >
        {pending ? "Выходим…" : "Выйти"}
      </Button>
      <p className={styles.message} role="alert">
        {message}
      </p>
    </div>
  );
}
