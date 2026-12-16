import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { PostDialog } from "../posts/PostDialog";
import { usePostForm } from "../posts/usePostForm";
import { CreateCollection } from "./CreateCollection";
import {
  COLLECTIONS,
  collectionsKey,
  usePages,
  type Collection,
} from "./library";
import accounts from "../accounts/accounts.module.css";
import posts from "../posts/posts.module.css";

interface Props {
  postId: string;
  open: boolean;
  onClose: () => void;
  onDone: (notice: string) => void;
}

/** Диалог «Выбрать коллекции»: открывается только после подтверждённого сохранения. */
export function OrganizeDialog(props: Props) {
  return (
    <PostDialog
      open={props.open}
      title="Выбрать коллекции"
      onClose={props.onClose}
    >
      <Choice {...props} />
    </PostDialog>
  );
}

/**
 * GET /me/collections?postId → containsPost. «Готово» отправляет только
 * изменённые связи членства, сохранение не повторяет (ADR-016). 409 —
 * мем больше не сохранён: перечитать пост и список, без автосохранения.
 * Сбой связи сохранение не отменяет; неудавшиеся связи остаются выбранными.
 */
function Choice({ postId, onDone }: Props) {
  const api = useApiClient();
  const client = useQueryClient();
  const form = usePostForm();
  const list = usePages<Collection>(COLLECTIONS, { postId });
  const [choice, setChoice] = useState<Record<string, boolean>>({});
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const checked = (c: Collection) => choice[c.id] ?? !!c.containsPost;

  const apply = () =>
    form.run(async () => {
      const changes = items.filter((c) => checked(c) !== !!c.containsPost);
      const failed: Collection[] = [];
      for (const c of changes) {
        const path = apiPath`/me/collections/${c.id}/posts/${postId}`;
        try {
          await (checked(c) ? api.put(path) : api.delete(path));
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            setChoice({});
            await Promise.all([
              client.invalidateQueries({
                queryKey: apiKey(apiPath`/posts/${postId}`),
              }),
              client.invalidateQueries({ queryKey: collectionsKey }),
            ]);
            return form.show({}, "Мем больше не сохранён.");
          }
          failed.push(c);
        }
      }
      await client.invalidateQueries({ queryKey: collectionsKey });
      setChoice(Object.fromEntries(failed.map((c) => [c.id, checked(c)])));
      if (!failed.length) return onDone("Коллекции обновлены.");
      form.show(
        {},
        `Не удалось изменить: ${failed.map((c) => `«${c.name}»`).join(", ")}. Остальные изменения сохранены.`,
      );
    });

  return (
    <div className={accounts.form}>
      <p
        ref={form.messageRef}
        className={accounts.message}
        role="alert"
        tabIndex={-1}
      >
        {form.message}
      </p>
      {list.isPending ? (
        <p role="status">Загружаем коллекции…</p>
      ) : list.isError && !items.length ? (
        <div className={accounts.actions}>
          <p role="alert">Не удалось загрузить коллекции.</p>
          <Button variant="secondary" onClick={() => void list.refetch()}>
            Повторить
          </Button>
        </div>
      ) : (
        <fieldset className={posts.fieldset}>
          <legend>
            {items.length
              ? "Коллекции"
              : "Коллекций пока нет. Создайте первую."}
          </legend>
          {items.map((c) => (
            <label key={c.id} className={posts.radio}>
              <input
                type="checkbox"
                checked={checked(c)}
                disabled={form.pending}
                onChange={(event) =>
                  setChoice((prev) => ({
                    ...prev,
                    [c.id]: event.target.checked,
                  }))
                }
              />
              {c.name}
            </label>
          ))}
          {list.hasNextPage && (
            <Button
              variant="secondary"
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Показать ещё
            </Button>
          )}
        </fieldset>
      )}
      <CreateCollection
        onCreated={(c) => setChoice((prev) => ({ ...prev, [c.id]: true }))}
      />
      <div className={accounts.actions}>
        <Button
          disabled={form.pending || list.isPending}
          onClick={() => void apply()}
        >
          {form.pending ? "Сохраняем…" : "Готово"}
        </Button>
      </div>
    </div>
  );
}
