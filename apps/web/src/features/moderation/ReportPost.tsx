import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { useApiClient, useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError, isOutcomeUnknown } from "../../api/errors";
import { Button } from "../../ui/Button/Button";
import { Icon } from "../../ui/Icon/Icon";
import { Field } from "../accounts/Field";
import { formError } from "../accounts/formError";
import {
  accountPaths,
  readAccountState,
  useRequireAccount,
  type AccountState,
} from "../accounts/intent";
import { PostDialog } from "../posts/PostDialog";
import { usePostForm } from "../posts/usePostForm";
import { reasons, type Reason } from "./report";
import accounts from "../accounts/accounts.module.css";
import posts from "../posts/posts.module.css";

interface Sent {
  requestKey: string;
  reason: Reason;
  note?: string;
}

/**
 * «Пожаловаться» и диалог жалобы T-13. Гость уходит на вход с намерением
 * report; после возврата форма открывается для того же мема, если сессия —
 * участника (A7: эпоху не сверяем, после перезагрузки она новая), а запись
 * истории заменяется без намерения. requestKey создаётся один раз при
 * отправке; при неизвестном исходе поля заблокированы и «Повторить»
 * отправляет те же данные с тем же ключом.
 */
export function ReportPost({
  postId,
  compact = false,
}: {
  postId: string;
  /** Кнопка-иконка для карточки (MB-208). */
  compact?: boolean;
}) {
  const api = useApiClient();
  const session = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const requireAccount = useRequireAccount();
  const form = usePostForm();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Reason>();
  const [note, setNote] = useState("");
  const [sent, setSent] = useState<Sent>();
  const [done, setDone] = useState(false);
  const handled = useRef<string | null>(null);
  const buttonId = useId();
  const path = location.pathname + location.search + location.hash;

  useEffect(() => {
    const { resume } = readAccountState(location.state);
    if (resume?.type !== "report" || resume.postId !== postId) return;
    if (session.status !== "ready" || !session.session.authenticated) return;
    if (handled.current === location.key) return;
    handled.current = location.key;
    void navigate(path, { replace: true, state: null });
    setOpen(true);
  }, [location, path, postId, session, navigate]);

  function start() {
    // С карточки гость возвращается на страницу мема: форма открывается там (L7).
    const from = compact ? `/posts/${postId}` : undefined;
    if (requireAccount({ type: "report", postId }, from)) setOpen(true);
  }

  function close() {
    setOpen(false);
    if (done) {
      setReason(undefined);
      setNote("");
      setSent(undefined);
      setDone(false);
    }
    document.getElementById(buttonId)?.focus();
  }

  async function send(data: Sent, retry: boolean) {
    try {
      await api.post(apiPath`/posts/${postId}/reports`, { ...data });
      setDone(true);
      form.show({});
    } catch (error) {
      if (isOutcomeUnknown(error))
        return form.show(
          {},
          "Ответ не получен. Повторите отправку: обращение останется в одном экземпляре.",
        );
      // После неизвестного исхода ключ и данные сохраняются до 201: отказ
      // повтора не говорит о судьбе первой отправки. Исключения — 404
      // (публикация недоступна) и 401/403 (сессия сменилась). Отказ первой
      // отправки — исход известен, следующая отправка с новым ключом.
      const status = error instanceof ApiError ? error.status : 0;
      if (!retry || [401, 403, 404].includes(status)) setSent(undefined);
      const now = api.getSession();
      const member = now.status === "ready" && now.session.authenticated;
      if (error instanceof ApiError && error.status === 401 && !member) {
        const state: AccountState = {
          intent: { type: "report", postId },
          from: path,
        };
        return void navigate(accountPaths.login, { state });
      }
      if (error instanceof ApiError && error.status === 429)
        return form.fail(error);
      form.show(
        {},
        formError(error, {
          status: {
            401: "Сессия устарела. Повторите действие.",
            403: "Нет прав на это действие.",
            404: "Публикация уже недоступна.",
            409: "Жалоба с этим ключом уже принята с другими данными. Отправьте форму ещё раз.",
          },
        }).message,
      );
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason) return form.show({ reason: "Выберите причину жалобы." });
    const text = note.trim();
    const data = sent ?? {
      requestKey: crypto.randomUUID(),
      reason,
      ...(text ? { note: text } : {}),
    };
    setSent(data);
    void form.run(() => send(data, !!sent));
  }

  const locked = !!sent;
  return (
    <>
      {compact ? (
        <Button
          id={buttonId}
          variant="icon"
          aria-label="Пожаловаться"
          onClick={start}
          disabled={session.status !== "ready"}
        >
          <Icon name="flag" />
        </Button>
      ) : (
        <Button
          id={buttonId}
          variant="secondary"
          onClick={start}
          disabled={session.status !== "ready"}
        >
          Пожаловаться
        </Button>
      )}
      <PostDialog
        open={open}
        title={done ? "Жалоба отправлена" : "Пожаловаться на мем"}
        onClose={close}
      >
        {done ? (
          <div className={accounts.form}>
            <p role="status">
              Обращение принято. Видимость мема определяется после рассмотрения.
            </p>
            <div className={accounts.actions}>
              <Button autoFocus onClick={close}>
                Готово
              </Button>
            </div>
          </div>
        ) : (
          <form
            ref={form.formRef}
            className={accounts.form}
            noValidate
            onSubmit={submit}
          >
            <p
              ref={form.messageRef}
              className={accounts.message}
              role="alert"
              tabIndex={-1}
            >
              {form.message}
            </p>
            <fieldset
              className={posts.fieldset}
              aria-describedby={
                form.errors.reason ? `${buttonId}-reason` : undefined
              }
            >
              <legend>Причина жалобы · обязательно</legend>
              {Object.entries(reasons).map(([value, label]) => (
                <label key={value} className={posts.radio}>
                  <input
                    type="radio"
                    name={`${buttonId}-reason`}
                    checked={reason === value}
                    disabled={locked}
                    onChange={() => setReason(value as Reason)}
                    aria-invalid={form.errors.reason ? true : undefined}
                  />
                  {label}
                </label>
              ))}
              {form.errors.reason && (
                <p id={`${buttonId}-reason`} className={accounts.error}>
                  {form.errors.reason}
                </p>
              )}
            </fieldset>
            <Field
              label="Пояснение (необязательно)"
              name="note"
              hint="Что стоит проверить?"
              value={note}
              readOnly={locked}
              onChange={(event) => setNote(event.target.value)}
            />
            <div className={accounts.actions}>
              <Button type="submit" disabled={form.pending || form.locked}>
                {form.pending
                  ? "Отправляем…"
                  : locked
                    ? "Повторить"
                    : "Отправить жалобу"}
              </Button>
              <Button variant="secondary" onClick={close}>
                Отмена
              </Button>
            </div>
          </form>
        )}
      </PostDialog>
    </>
  );
}
