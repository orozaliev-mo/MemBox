import {
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useNavigate } from "react-router";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError, isOutcomeUnknown } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { PageHeading } from "../../ui/PageHeading/PageHeading";
import { formError } from "../accounts/formError";
import { accountPaths, type AccountState } from "../accounts/intent";
import { PostDialog } from "../posts/PostDialog";
import { usePostForm } from "../posts/usePostForm";
import { reasons, type Decision, type Queue, type Report } from "./report";
import accounts from "../accounts/accounts.module.css";
import posts from "../posts/posts.module.css";
import styles from "./moderation.module.css";

const QUEUE = apiPath`/moderation/reports`;
const queueKey = apiKey(QUEUE);
const toLogin: AccountState = { from: "/moderation" };
const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
});
const visibility = {
  visible: "Видна пользователям",
  hidden: "Скрыта модератором",
  deleted: "Удалена автором",
};

type Action = Decision["action"];

/**
 * Панель /moderation (T-13). Доступ определяет сервер: данные показываются
 * только из ответа 200, 403 — «Нет доступа», 401 — вход с возвратом. Очередь
 * и разбор рядом на компьютере и друг за другом на смартфоне; выбор
 * обращения переводит фокус к заголовку разбора. Каждое решение — с
 * подтверждением в диалоге; после 204 обращение убирается из очереди, фокус —
 * к следующему, при пустой очереди — к её заголовку.
 */
export function ModerationPage() {
  const api = useApiClient();
  const client = useQueryClient();
  const navigate = useNavigate();
  const form = usePostForm();
  const queue = useInfiniteQuery({
    queryKey: queueKey,
    queryFn: ({ pageParam, signal }) =>
      api.get<Queue>(QUEUE, {
        signal,
        query: pageParam ? { cursor: pageParam } : undefined,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const [selected, setSelected] = useState<string>();
  const [dialog, setDialog] = useState<{ action: Action; report: Report }>();
  const [tag, setTag] = useState("");
  const [sent, setSent] = useState<Decision>();
  const [notice, setNotice] = useState("");
  const [refreshFailed, setRefreshFailed] = useState(false);
  const queueTitle = useRef<HTMLHeadingElement>(null);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const focusAfter = useRef<"review" | "queue" | null>(null);

  const status = queue.error instanceof ApiError ? queue.error.status : 0;
  useEffect(() => {
    if (status === 401)
      void navigate(accountPaths.login, { replace: true, state: toLogin });
  }, [status, navigate]);

  const items = queue.data?.pages.flatMap((page) => page.items) ?? [];
  const active = items.find((r) => r.id === selected) ?? items[0];

  function select(id: string) {
    setSelected(id);
    focusAfter.current = "review";
  }

  // Фокус после выбора обращения и после закрытия диалога решения.
  useEffect(() => {
    if (dialog || !focusAfter.current) return;
    const target = focusAfter.current === "review" ? reviewTitle : queueTitle;
    focusAfter.current = null;
    (target.current ?? queueTitle.current)?.focus();
  });

  function openDecision(action: Action, report: Report, button: HTMLElement) {
    opener.current = button;
    setTag("");
    setSent(undefined);
    form.show({});
    setDialog({ action, report });
  }

  /**
   * «Отмена», «Закрыть», Escape и событие close. Событие приходит отдельной
   * задачей, уже после эффекта фокуса: при закрытии программой (closeBySelf)
   * кнопки решения нет, фокус остаётся там, куда его перевёл эффект.
   */
  function closeDialog() {
    setDialog(undefined);
    setSent(undefined);
    opener.current?.focus();
  }

  function closeBySelf(target: "review" | "queue") {
    opener.current = null;
    focusAfter.current = target;
    setDialog(undefined);
  }

  async function refresh() {
    const result = await queue.refetch();
    setRefreshFailed(result.isError);
    setNotice(
      result.isError
        ? "Обращение уже изменилось или рассмотрено."
        : "Обращение уже изменилось или рассмотрено. Очередь обновлена.",
    );
  }

  function remove(report: Report) {
    const index = items.findIndex((r) => r.id === report.id);
    const next = items[index + 1] ?? items[index - 1];
    client.setQueryData<InfiniteData<Queue>>(
      queueKey,
      (data) =>
        data && {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            items: page.items.filter((r) => r.id !== report.id),
          })),
        },
    );
    setSelected(next?.id);
    closeBySelf(next ? "review" : "queue");
  }

  const decide = (report: Report, decision: Decision) =>
    form.run(async () => {
      setSent(decision);
      try {
        await api.put(apiPath`/moderation/reports/${report.id}/decision`, {
          ...decision,
        });
        remove(report);
        setNotice("Решение принято. Обращение закрыто.");
      } catch (error) {
        if (isOutcomeUnknown(error))
          return form.show(
            {},
            "Ответ не получен. Повторите: то же решение не применится дважды.",
          );
        setSent(undefined);
        const code = error instanceof ApiError ? error.status : 0;
        if (code === 401)
          return void navigate(accountPaths.login, { state: toLogin });
        if (code === 409 || code === 404) {
          closeBySelf("queue");
          return refresh();
        }
        form.show(
          {},
          formError(error, { status: { 403: "Нет доступа к модерации." } })
            .message,
        );
      }
    });

  let content;
  if (status === 401) content = null;
  else if (status === 403)
    content = (
      <section className={styles.state}>
        <h2>Нет доступа</h2>
        <p>Очередь жалоб доступна только модераторам.</p>
      </section>
    );
  else if (queue.isPending) content = <p role="status">Загружаем жалобы…</p>;
  else if (queue.isError && !items.length)
    content = (
      <div className={styles.state}>
        <p role="alert">Не удалось загрузить жалобы</p>
        <Button variant="secondary" onClick={() => void queue.refetch()}>
          Повторить
        </Button>
      </div>
    );
  else if (!items.length && !queue.hasNextPage)
    content = (
      <div className={styles.state} role="status">
        <p>Открытых жалоб нет</p>
        <p className={accounts.note}>Новые обращения появятся здесь.</p>
      </div>
    );
  else
    content = (
      <div className={styles.layout}>
        <section className={styles.list}>
          {!items.length && (
            <p className={styles.empty} role="status">
              Загруженные обращения разобраны
            </p>
          )}
          {items.length > 0 && (
            <ul aria-label="Обращения">
              {items.map((report) => (
                <li key={report.id}>
                  <button
                    type="button"
                    className={styles.item}
                    aria-pressed={report === active}
                    onClick={() => select(report.id)}
                  >
                    <small>
                      {dateFormat.format(new Date(report.createdAt))}
                    </small>
                    <strong>{reasons[report.reason]}</strong>
                    <span>
                      {report.state === "deleted"
                        ? "Публикация удалена"
                        : (report.caption ?? "Без подписи")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {queue.isFetchNextPageError && (
            <p role="alert">Не удалось загрузить жалобы</p>
          )}
          {queue.hasNextPage && (
            <Button
              variant="secondary"
              disabled={queue.isFetchingNextPage}
              onClick={() => void queue.fetchNextPage()}
            >
              {queue.isFetchNextPageError ? "Повторить" : "Показать ещё"}
            </Button>
          )}
        </section>
        {active && (
          <section className={styles.review} aria-label="Разбор жалобы">
            <Review
              report={active}
              titleRef={reviewTitle}
              onDecide={openDecision}
            />
          </section>
        )}
      </div>
    );

  // 401/403 чтения очереди: без обращений и действий, открытый диалог закрывается.
  const report = status === 401 || status === 403 ? undefined : dialog?.report;
  const action = dialog?.action;
  const decision: Decision | undefined =
    sent ??
    (action === "remove_tag"
      ? tag
        ? { action, tag }
        : undefined
      : action && { action });
  const deleted = report?.state === "deleted";

  return (
    <>
      <PageHeading title="Модерация" />
      {status !== 401 && status !== 403 && (
        <h2 ref={queueTitle} className={styles.title} tabIndex={-1}>
          Очередь жалоб
        </h2>
      )}
      <p className={posts.notice} aria-live="polite">
        {notice}
      </p>
      {refreshFailed && (
        <div className={accounts.actions}>
          <p role="alert">Не удалось обновить очередь</p>
          <Button variant="secondary" onClick={() => void refresh()}>
            Повторить
          </Button>
        </div>
      )}
      {content}
      <PostDialog
        open={!!report}
        title={
          action === "keep"
            ? deleted
              ? "Закрыть обращение?"
              : "Оставить публикацию?"
            : action === "hide"
              ? "Скрыть публикацию?"
              : "Снять тег"
        }
        onClose={closeDialog}
        // Пока решение отправляется, диалог закрывает только программа (R2, ответ) — ревью N2.
        locked={form.pending}
      >
        {report && (
          <div className={accounts.form}>
            <p>{effects(action!, deleted)}</p>
            {action === "remove_tag" && (
              <fieldset className={posts.fieldset}>
                <legend>Какой тег снять</legend>
                {report.tags.map((value) => (
                  <label key={value} className={posts.radio}>
                    <input
                      type="radio"
                      name="tag"
                      checked={
                        (sent?.action === "remove_tag" ? sent.tag : tag) ===
                        value
                      }
                      disabled={!!sent}
                      onChange={() => setTag(value)}
                    />
                    #{value}
                  </label>
                ))}
              </fieldset>
            )}
            <p
              ref={form.messageRef}
              className={accounts.message}
              role="alert"
              tabIndex={-1}
            >
              {form.message}
            </p>
            <div className={accounts.actions}>
              <Button
                disabled={!decision || form.pending}
                onClick={() => decision && void decide(report, decision)}
              >
                {form.pending
                  ? "Применяем…"
                  : sent
                    ? "Повторить"
                    : "Подтвердить"}
              </Button>
              <Button
                variant="secondary"
                disabled={form.pending}
                onClick={closeDialog}
              >
                Отмена
              </Button>
            </div>
          </div>
        )}
      </PostDialog>
    </>
  );
}

function effects(action: Action, deleted: boolean) {
  if (action === "hide")
    return "Мем исчезнет из ленты, поиска, профиля и коллекций. Прямая ссылка покажет, что публикация недоступна.";
  if (action === "remove_tag")
    return "Выбранный тег исчезнет из карточки и подборки этого тега. Остальные теги, категории и текущая видимость сохранятся.";
  return deleted
    ? "Обращение закроется без изменения видимости: публикация удалена автором."
    : "Обращение закроется. Текущая видимость и теги сохранятся.";
}

function Review({
  report,
  titleRef,
  onDecide,
}: {
  report: Report;
  titleRef: RefObject<HTMLHeadingElement | null>;
  onDecide: (action: Action, report: Report, button: HTMLElement) => void;
}) {
  const { metadata, state } = report;
  const deleted = state === "deleted";
  const decide = (action: Action, label: string, variant?: "secondary") => (
    <Button
      variant={variant}
      onClick={(event) => onDecide(action, report, event.currentTarget)}
    >
      {label}
    </Button>
  );
  return (
    <>
      <header className={styles.head}>
        <small>{dateFormat.format(new Date(report.createdAt))}</small>
        <h2 ref={titleRef} tabIndex={-1}>
          {reasons[report.reason]}
        </h2>
        <p>{report.note ?? "Пояснение отсутствует."}</p>
      </header>
      <div className={styles.post}>
        {deleted ? (
          <p className={posts.unavailable}>
            Публикация удалена автором и недоступна.
          </p>
        ) : (
          <img
            className={styles.image}
            src={report.reviewImageUrl}
            alt={report.caption ?? "Изображение публикации"}
          />
        )}
        <dl className={posts.owner}>
          <dt>Видимость</dt>
          <dd>{visibility[state]}</dd>
          {!deleted && (
            <>
              <dt>Подпись</dt>
              <dd>{report.caption ?? "Без подписи"}</dd>
              <dt>Работа</dt>
              <dd>{metadata.ownWork ? "Своя работа" : "Чужая работа"}</dd>
              {!metadata.ownWork && (
                <>
                  <dt>Источник</dt>
                  <dd>{metadata.source}</dd>
                  <dt>Основание</dt>
                  <dd>{metadata.usageBasis}</dd>
                </>
              )}
              <dt>Активные хэштеги</dt>
              <dd className={styles.tags}>
                {report.tags.length
                  ? report.tags.map((t) => <span key={t}>#{t}</span>)
                  : "Нет"}
              </dd>
            </>
          )}
        </dl>
      </div>
      <div className={accounts.actions}>
        {deleted ? (
          decide("keep", "Закрыть обращение")
        ) : (
          <>
            {decide("keep", "Оставить")}
            {report.tags.length > 0 &&
              decide("remove_tag", "Снять тег", "secondary")}
            {state === "visible" && decide("hide", "Скрыть", "secondary")}
          </>
        )}
      </div>
    </>
  );
}
