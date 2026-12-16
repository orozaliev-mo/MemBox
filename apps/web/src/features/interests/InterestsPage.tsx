import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useApiClient, useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import type { ApiClient } from "../../api/client";
import { isOutcomeUnknown } from "../../api/errors";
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

interface Categories {
  items: Category[];
}

const loadCategories = (api: ApiClient, signal: AbortSignal) =>
  api.get<Categories>(apiPath`/categories`, { signal });

/**
 * Первоначальный выбор интересов или пропуск (PUT /me/interests). После 204
 * GET /session обновляет interestsDone в той же эпохе: личность та же,
 * поэтому дерево не перемонтируется (И1). Затем возврат к from или в ленту,
 * даже если GET /session не удался; повторной отправки с экрана нет.
 * При interestsDone=true выбора нет: сразу переход, сохранённое не сбросить.
 */
export function InterestsPage() {
  const api = useApiClient();
  const session = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const groupId = useId();
  const member = session.status === "ready" && session.session.authenticated;
  const done = member && session.session.interestsDone === true;
  const to = readAccountState(location.state).from ?? "/";
  const categories = useQuery({
    queryKey: apiKey(apiPath`/categories`),
    queryFn: ({ signal }) => loadCategories(api, signal),
    enabled: member && !done,
  });
  const [selected, setSelected] = useState<string[]>([]);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  // Выбор уже сделан (в том числе подтверждён перечитыванием сессии).
  useEffect(() => {
    if (done) void navigate(to, { replace: true });
  }, [done, to, navigate]);

  async function save(categoryIds: string[]) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setMessage("");
    try {
      await api.put(apiPath`/me/interests`, { categoryIds });
    } catch (error) {
      setMessage(formError(error).message);
      // Исход неизвестен: PUT не повторяем, перечитываем сессию. При
      // interestsDone=true эффект выше уводит с экрана, иначе выбор остаётся.
      if (isOutcomeUnknown(error))
        await api.loadSession().catch(() => undefined);
      busy.current = false;
      setPending(false);
      return;
    }
    // Выбор сохранён: busy остаётся true, второй PUT не уйдёт. Если сессия
    // не перечиталась, флаг обновится при следующей загрузке.
    await api.loadSession().catch(() => undefined);
    // Метка для ленты: интересы уже предложены, повторного перехода нет,
    // даже если сессия не перечиталась (ADR MB-205).
    void navigate(to, { replace: true, state: { interestsAsked: true } });
  }

  const toggle = (id: string) =>
    setSelected((ids) =>
      ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id],
    );

  let content;
  if (session.status === "loading") content = <p>Проверяем сессию…</p>;
  else if (done) content = null;
  else if (!member)
    content =
      session.status === "unavailable" ? null : (
        <p>
          <Link
            className={styles.link}
            to={accountPaths.login}
            state={{ from: accountPaths.interests }}
          >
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
            {categories.data.items.map((category) => (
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
