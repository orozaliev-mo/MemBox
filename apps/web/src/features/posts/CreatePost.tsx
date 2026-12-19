import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useApiClient, useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError, isOutcomeUnknown } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { Icon } from "../../ui/Icon/Icon";
import { Field } from "../accounts/Field";
import {
  accountPaths,
  readAccountState,
  useRequireAccount,
  type AccountState,
} from "../accounts/intent";
import { PostDialog } from "./PostDialog";
import { PostFields } from "./PostFields";
import {
  MAX_IMAGE_BYTES,
  draftErrors,
  emptyDraft,
  toMetadata,
  type Post,
} from "./post";
import { usePostForm } from "./usePostForm";
import accounts from "../accounts/accounts.module.css";

/**
 * «Создать» в слоте PageHeading и диалог «Новая публикация» (ADR-011).
 * Гость уходит на вход с намерением create; после возврата страница
 * открывает диалог и заменяет запись истории без намерения (метка resumed
 * для ленты, ADR MB-205), поэтому «Назад»
 * и перезагрузка его не открывают. POST /posts не повторяется сам: при
 * потере ответа форма остаётся, повтор — по выбору пользователя.
 */
export function CreatePost() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const session = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const requireAccount = useRequireAccount();
  const form = usePostForm();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [file, setFile] = useState<File | null>(null);
  const handled = useRef<string | null>(null);
  const buttonId = useId();
  const path = location.pathname + location.search + location.hash;

  useEffect(() => {
    const { resume } = readAccountState(location.state);
    if (resume?.type !== "create" || session.status !== "ready") return;
    if (!session.session.authenticated) return;
    if (handled.current === location.key) return;
    handled.current = location.key;
    void navigate(path, { replace: true, state: { resumed: true } });
    setOpen(true);
  }, [location, path, session, navigate]);

  function start() {
    if (requireAccount({ type: "create" })) setOpen(true);
  }

  async function publish(image: File) {
    const body = new FormData();
    body.append(
      "metadata",
      new Blob([JSON.stringify(toMetadata(draft))], {
        type: "application/json",
      }),
    );
    body.append("image", image);
    try {
      const post = await api.post<Post>(apiPath`/posts`, body);
      queryClient.setQueryData(apiKey(apiPath`/posts/${post.id}`), post);
      setDraft(emptyDraft);
      setFile(null);
      form.show({});
      setOpen(false);
      void navigate(post.sharePath);
    } catch (error) {
      // Клиент перечитал сессию до ответа (MB-202). Участник тот же — форма
      // остаётся; сессия закончилась — вход и возврат к пустой форме
      // (ввод прежней сессии не переносится).
      const now = api.getSession();
      const member = now.status === "ready" && now.session.authenticated;
      if (error instanceof ApiError && error.status === 401 && !member) {
        const state: AccountState = { intent: { type: "create" }, from: path };
        void navigate(accountPaths.login, { state });
      } else if (isOutcomeUnknown(error)) {
        form.show(
          {},
          <>
            Ответ сервера не получен. Публикация могла появиться — проверьте{" "}
            <Link
              className={accounts.link}
              to="/profile"
              target="_blank"
              rel="noopener"
            >
              профиль в новой вкладке
            </Link>
            . Отправить ещё раз можно кнопкой «Опубликовать».
          </>,
        );
      } else form.fail(error);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const errors = draftErrors(draft);
    // Размер — подсказка до отправки; формат, декодирование и пиксели проверяет сервер.
    if (!file) errors.image = "Выберите изображение.";
    else if (file.size > MAX_IMAGE_BYTES) errors.image = "Файл больше 8 МиБ.";
    if (Object.keys(errors).length || !file) return form.show(errors);
    void form.run(() => publish(file));
  }

  return (
    <>
      <Button
        id={buttonId}
        onClick={start}
        disabled={session.status !== "ready"}
      >
        <Icon name="plus" />
        Создать
      </Button>
      <PostDialog
        open={open}
        title="Новая публикация"
        // Фокус на «Создать»: после возврата гостя диалог открыт не с кнопки,
        // и браузер вернул бы фокус в main. onClose срабатывает и по событию
        // close — уже после возврата фокуса браузером.
        onClose={() => {
          setOpen(false);
          document.getElementById(buttonId)?.focus();
        }}
      >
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
          <Field
            label="Изображение"
            type="file"
            name="image"
            accept="image/jpeg,image/png,image/webp"
            hint={
              (file ? `Выбран файл: ${file.name}. ` : "") +
              "JPEG, PNG или WebP до 8 МиБ."
            }
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            error={form.errors.image}
          />
          <PostFields
            draft={draft}
            onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
            errors={form.errors}
          />
          <div className={accounts.actions}>
            <Button type="submit" disabled={form.pending || form.locked}>
              {form.pending ? "Публикуем…" : "Опубликовать"}
            </Button>
          </div>
        </form>
      </PostDialog>
    </>
  );
}
