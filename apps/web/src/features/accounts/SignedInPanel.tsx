import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { useApiClient } from "../../api/ApiContext";
import type { SessionView } from "../../api/types";
import { Button } from "../../ui/Button/Button";
import { readAccountState, type AccountIntent } from "./intent";
import styles from "./accounts.module.css";

const actions: Record<AccountIntent["type"], string> = {
  like: "Поставить лайк",
  save: "Сохранить мем",
  report: "Пожаловаться на мем",
  create: "Создать публикацию",
};

/**
 * /login и /register, когда сессия уже участника: ответ входа потерян и
 * сессия перечитана, вход в другой вкладке или «Назад» на форму. В Session
 * нет почты, принадлежность аккаунта не проверить — намерение выполняется
 * только после «Продолжить». Панель выводится из location.state и сессии:
 * перечитывание меняет эпоху и перемонтирует страницу.
 */
export function SignedInPanel({ session }: { session: SessionView }) {
  const api = useApiClient();
  const location = useLocation();
  const navigate = useNavigate();
  const { intent, from } = readAccountState(location.state);
  const to = from ?? "/";

  useEffect(() => {
    if (!intent) void navigate(to, { replace: true });
  }, [intent, to, navigate]);

  if (!intent) return null;
  // Тот же переход, что после обычного входа: ResumeIntent выполнит намерение.
  const proceed = () =>
    void navigate(to, {
      replace: true,
      state: { resume: intent, epoch: api.getSession().epoch },
    });
  // Запись заменяется без намерения: «Назад» не вернёт панель.
  const cancel = () => void navigate(to, { replace: true, state: null });

  return (
    <div className={styles.form}>
      <p>
        Вы вошли как @{session.user?.nickname}. {actions[intent.type]} от этого
        аккаунта?
      </p>
      <div className={styles.actions}>
        <Button onClick={proceed}>Продолжить</Button>
        <Button variant="secondary" onClick={cancel}>
          Отмена
        </Button>
      </div>
    </div>
  );
}
