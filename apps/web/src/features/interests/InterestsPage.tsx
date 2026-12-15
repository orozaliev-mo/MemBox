import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useApiClient, useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import type { ApiClient } from "../../api/client";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { Chip } from "../../ui/Chip/Chip";
import { PageHeading } from "../../ui/PageHeading/PageHeading";
import { formError } from "../accounts/formError";
import { accountPaths, readAccountState } from "../accounts/intent";
import styles from "../accounts/accounts.module.css";

interface Category {
  id: string;
  name: string;
}

async function loadCategories(api: ApiClient, signal: AbortSignal) {
  const body = await api.get<{ items?: unknown }>(apiPath`/categories`, {
    signal,
  });
  // Ответ сервера: только записи с id и name строками.
  if (!Array.isArray(body?.items)) throw new Error("Неожиданный ответ");
  return body.items.filter(
    (item): item is Category =>
      typeof item?.id === "string" && typeof item?.name === "string",
  );
}

/**
 * Выбор интересов или пропуск (PUT /me/interests). После 204 GET /session
 * обновляет interestsDone в той же эпохе: личность та же, поэтому дерево не
 * перемонтируется (И1). Затем возврат к from или в ленту.
 */
export function InterestsPage() {
  const api = useApiClient();
  const session = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const groupId = useId();
  const member = session.status === "ready" && session.session.authenticated;
  const categories = useQuery({
    queryKey: apiKey(apiPath`/categories`),
    queryFn: ({ signal }) => loadCategories(api, signal),
    enabled: member,
  });
  const [selected, setSelected] = useState<string[]>([]);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  async function save(categoryIds: string[]) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setMessage("");
    try {
      await api.put(apiPath`/me/interests`, { categoryIds });
    } catch (error) {
      setMessage(formError(error).message);
      busy.current = false;
      setPending(false);
      return;
    }
    // Выбор сохранён; если сессия не перечиталась, флаг обновится при следующей загрузке.
    await api.loadSession().catch(() => undefined);
    navigate(readAccountState(location.state).from ?? "/", { replace: true });
  }

  const toggle = (id: string) =>
    setSelected((ids) =>
      ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id],
    );

  let content;
  if (session.status === "loading") content = <p>Проверяем сессию…</p>;
  else if (!member)
    content =
      session.status === "unavailable" ? null : (
        <p>
          <Link className={styles.link} to={accountPaths.login}>
            Войдите
          </Link>
          , чтобы выбрать интересы.
        </p>
      );
  else
    content = (
      <div className={styles.form}>
        <p id={groupId} className={styles.note}>
          Выберите темы для ленты. Шаг можно пропустить.
        </p>
        {categories.isPending ? (
          <p role="status">Загружаем категории…</p>
        ) : categories.isError ? (
          <div className={styles.actions}>
            <p role="alert">Не удалось загрузить категории.</p>
            <Button
              variant="secondary"
              onClick={() => void categories.refetch()}
            >
              Повторить
            </Button>
          </div>
        ) : (
          <div
            role="group"
            aria-labelledby={groupId}
            className={styles.actions}
          >
            {categories.data.map((category) => (
              <Chip
                key={category.id}
                pressed={selected.includes(category.id)}
                onClick={() => toggle(category.id)}
              >
                {category.name}
              </Chip>
            ))}
          </div>
        )}
        <p className={styles.message} role="alert">
          {message}
        </p>
        <div className={styles.actions}>
          <Button
            disabled={pending || !selected.length}
            onClick={() => void save(selected)}
          >
            Сохранить
          </Button>
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => void save([])}
          >
            Пропустить
          </Button>
        </div>
      </div>
    );

  return (
    <>
      <PageHeading title="Интересы" />
      {content}
    </>
  );
}
