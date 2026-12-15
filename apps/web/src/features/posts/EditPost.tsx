import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { PostDialog } from "./PostDialog";
import { PostFields } from "./PostFields";
import {
  draftErrors,
  emptyDraft,
  fromMetadata,
  mergeDraft,
  toMetadata,
  type Post,
} from "./post";
import { usePostForm } from "./usePostForm";
import accounts from "../accounts/accounts.module.css";

type OwnPost = Post & { owner: NonNullable<Post["owner"]> };

/**
 * Правка метаданных автором: PUT /posts/{id}/metadata с полным набором полей
 * и revision. 409 — актуальная публикация и слияние (mergeDraft, ADR-011),
 * повтор по выбору пользователя. 404 — публикация недоступна.
 */
export function EditPost({
  post,
  onSaved,
}: {
  post: OwnPost;
  onSaved: (text: string) => void;
}) {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const form = usePostForm();
  const [open, setOpen] = useState(false);
  const [base, setBase] = useState(emptyDraft);
  const [draft, setDraft] = useState(emptyDraft);
  const [revision, setRevision] = useState(0);
  const path = apiPath`/posts/${post.id}`;

  function start() {
    const opened = fromMetadata(post.owner.metadata);
    setBase(opened);
    setDraft(opened);
    setRevision(post.owner.revision);
    form.show({});
    setOpen(true);
  }

  function unavailable() {
    setOpen(false);
    void queryClient.invalidateQueries({ queryKey: apiKey(path) });
  }

  /** sent — revision отправленной формы. */
  async function refresh(sent: number) {
    let fresh: Post;
    try {
      fresh = await api.get<Post>(path);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404)
        return unavailable();
      return form.fail(error);
    }
    queryClient.setQueryData(apiKey(path), fresh);
    if (!fresh.owner) return setOpen(false);
    const server = fromMetadata(fresh.owner.metadata);
    // Слияние всегда: тег мог быть снят и без роста revision. current — ввод
    // на момент ответа, включая набранное во время PUT.
    setDraft((current) => mergeDraft(base, current, server));
    setBase(server);
    setRevision(fresh.owner.revision);
    // Та же revision — правок не было, 409 из-за тега, снятого модератором.
    if (fresh.owner.revision === sent)
      form.show({
        tags: "Один из хэштегов снят модератором, уберите добавленные теги.",
      });
    else
      form.show(
        {},
        "Публикация изменилась на сервере. Данные обновлены, ваши правки сохранены — проверьте и сохраните ещё раз.",
      );
  }

  async function save() {
    try {
      const updated = await api.put<Post>(apiPath`/posts/${post.id}/metadata`, {
        revision,
        metadata: toMetadata(draft),
      });
      queryClient.setQueryData(apiKey(path), updated);
      setOpen(false);
      onSaved("Изменения сохранены.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 409)
        return refresh(revision);
      if (error instanceof ApiError && error.status === 404)
        return unavailable();
      form.fail(error);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const errors = draftErrors(draft);
    if (Object.keys(errors).length) return form.show(errors);
    void form.run(save);
  }

  return (
    <>
      <Button variant="secondary" onClick={start}>
        Изменить
      </Button>
      <PostDialog
        open={open}
        title="Изменить публикацию"
        onClose={() => setOpen(false)}
      >
        <form
          ref={form.formRef}
          className={accounts.form}
          noValidate
          onSubmit={submit}
        >
          <p className={accounts.note}>
            Изображение не меняется: новая картинка — отдельная публикация.
          </p>
          <p
            ref={form.messageRef}
            className={accounts.message}
            role="alert"
            tabIndex={-1}
          >
            {form.message}
          </p>
          <PostFields
            draft={draft}
            onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
            errors={form.errors}
          />
          <div className={accounts.actions}>
            <Button type="submit" disabled={form.pending || form.locked}>
              {form.pending ? "Сохраняем…" : "Сохранить"}
            </Button>
          </div>
        </form>
      </PostDialog>
    </>
  );
}
