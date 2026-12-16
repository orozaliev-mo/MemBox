import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError } from "../../api/errors";
import { Button } from "../../ui/Button/Button";
import { PageHeading } from "../../ui/PageHeading/PageHeading";
import { formError } from "../accounts/formError";
import { PostDialog } from "../posts/PostDialog";
import type { Post } from "../posts/post";
import { usePostForm } from "../posts/usePostForm";
import { PostList } from "./LibraryPage";
import {
  COLLECTIONS,
  collectionsKey,
  usePages,
  type Collection,
} from "./library";
import accounts from "../accounts/accounts.module.css";

/**
 * /collections/:collectionId — состав своей коллекции. Чужая или неизвестная
 * коллекция (404) — «Коллекция недоступна» без названия и состава. Название
 * берётся из списка коллекций: отдельного GET коллекции в API нет.
 * Удаление — с подтверждением, мемы остаются в «Сохранённом».
 */
export function CollectionPage() {
  const { collectionId = "" } = useParams();
  const api = useApiClient();
  const client = useQueryClient();
  const navigate = useNavigate();
  const form = usePostForm();
  const [confirm, setConfirm] = useState(false);
  const posts = usePages<Post>(apiPath`/me/collections/${collectionId}/posts`);
  const list = usePages<Collection>(COLLECTIONS);
  const name = list.data?.pages
    .flatMap((page) => page.items)
    .find((c) => c.id === collectionId)?.name;

  const back = (
    <Link className={accounts.link} to="/collections">
      ← Все коллекции
    </Link>
  );
  if (posts.error instanceof ApiError && posts.error.status === 404)
    return (
      <>
        <PageHeading title="Коллекция недоступна" />
        {back}
      </>
    );

  function done() {
    setConfirm(false);
    client.removeQueries({
      queryKey: [...collectionsKey, collectionId],
    });
    void client.invalidateQueries({ queryKey: collectionsKey });
    void navigate("/collections", { replace: true });
  }

  const remove = () =>
    form.run(async () => {
      try {
        await api.delete(apiPath`/me/collections/${collectionId}`);
        done();
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return done();
        form.show({}, formError(error).message);
      }
    });

  return (
    <>
      <PageHeading title={name ?? "Коллекция"} />
      <div className={accounts.actions}>
        {back}
        <Button
          variant="secondary"
          onClick={() => {
            form.show({});
            setConfirm(true);
          }}
        >
          Удалить коллекцию
        </Button>
      </div>
      <PostList
        query={posts}
        empty="В этой коллекции пока нет мемов."
        error="Не удалось загрузить коллекцию."
      />
      <PostDialog
        open={confirm}
        title="Удалить коллекцию?"
        onClose={() => setConfirm(false)}
      >
        <div className={accounts.form}>
          <p>Мемы из неё останутся в «Сохранённом» и других коллекциях.</p>
          <p
            ref={form.messageRef}
            className={accounts.message}
            role="alert"
            tabIndex={-1}
          >
            {form.message}
          </p>
          <div className={accounts.actions}>
            <Button disabled={form.pending} onClick={() => void remove()}>
              {form.pending ? "Удаляем…" : "Удалить"}
            </Button>
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Отмена
            </Button>
          </div>
        </div>
      </PostDialog>
    </>
  );
}
