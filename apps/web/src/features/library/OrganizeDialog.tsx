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
 * GET /me/collections?postId → containsPost. Изменения — отметки выбора
 * (id → отмечено) относительно исходного containsPost, а не загруженные
 * страницы: созданная здесь коллекция видна в списке и получает PUT (L2).
 * «Готово» отправляет только изменённые связи, сохранение не повторяет
 * (ADR-016); без изменений просто закрывает. 409 — мем больше не сохранён:
 * перечитать пост и список, флажки и «Готово» заблокированы (L10). Сбой
 * связи сохранение не отменяет; неудавшиеся связи остаются выбранными.
 * Пока список перечитывается, «Готово» недоступна (L5).
 */
function Choice({ postId, onClose, onDone }: Props) {
  const api = useApiClient();
  const client = useQueryClient();
  const form = usePostForm();
  const list = usePages<Collection>(COLLECTIONS, { postId });
  const [choice, setChoice] = useState<Record<string, boolean>>({});
  const [created, setCreated] = useState<Collection[]>([]);
  const [gone, setGone] = useState(false);
  const loaded = list.data?.pages.flatMap((page) => page.items) ?? [];
  const items = [
    ...loaded,
    ...created.filter((c) => !loaded.some((l) => l.id === c.id)),
  ];
  const before = (id: string) => !!items.find((c) => c.id === id)?.containsPost;
  const checked = (c: Collection) => choice[c.id] ?? !!c.containsPost;
  const locked = form.pending || gone;

  const apply = () =>
    form.run(async () => {
      const changes = Object.entries(choice).filter(
        ([id, on]) => on !== before(id),
      );
      if (!changes.length) return onClose();
      const failed: string[] = [];
      for (const [id, on] of changes) {
        const path = apiPath`/me/collections/${id}/posts/${postId}`;
        try {
          await (on ? api.put(path) : api.delete(path));
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            setGone(true);
            setChoice({});
            await Promise.all([
              client.invalidateQueries({
                queryKey: apiKey(apiPath`/posts/${postId}`),
              }),
              client.invalidateQueries({ queryKey: collectionsKey }),
            ]);
            return form.show({}, "Мем больше не сохранён.");
          }
          failed.push(id);
        }
      }
      const names = failed.map(
        (id) => `«${items.find((c) => c.id === id)?.name ?? ""}»`,
      );
      await client.invalidateQueries({ queryKey: collectionsKey });
      setChoice(Object.fromEntries(failed.map((id) => [id, choice[id]!])));
      if (!failed.length) return onDone("Коллекции обновлены.");
      form.show(
        {},
        `Не удалось изменить: ${names.join(", ")}. Остальные изменения сохранены.`,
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
                disabled={locked}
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
      {!gone && (
        <CreateCollection
          onCreated={(c) => {
            setCreated((prev) => [...prev, { ...c, containsPost: false }]);
            setChoice((prev) => ({ ...prev, [c.id]: true }));
          }}
        />
      )}
      <div className={accounts.actions}>
        <Button
          disabled={locked || list.isFetching}
          onClick={() => void apply()}
        >
          {form.pending ? "Сохраняем…" : "Готово"}
        </Button>
      </div>
    </div>
  );
}
