import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError, isOutcomeUnknown } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { PostDialog } from "./PostDialog";
import { usePostForm } from "./usePostForm";
import accounts from "../accounts/accounts.module.css";

/**
 * Удаление с подтверждением. 204 и 404 (уже удалена или скрыта) — переход
 * в /profile с заменой записи (ADR-011) и удаление публикации из кеша.
 */
export function DeletePost({ postId }: { postId: string }) {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const form = usePostForm();
  const [open, setOpen] = useState(false);

  function done() {
    setOpen(false);
    void navigate("/profile", { replace: true });
    queryClient.removeQueries({ queryKey: apiKey(apiPath`/posts/${postId}`) });
  }

  const remove = () =>
    form.run(async () => {
      try {
        await api.delete(apiPath`/posts/${postId}`);
        done();
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return done();
        if (isOutcomeUnknown(error))
          form.show(
            {},
            "Ответ сервера не получен. Публикация могла удалиться — повторите удаление.",
          );
        else form.fail(error);
      }
    });

  return (
    <>
      <Button
        variant="secondary"
        onClick={() => {
          form.show({});
          setOpen(true);
        }}
      >
        Удалить
      </Button>
      <PostDialog
        open={open}
        title="Удаление публикации"
        onClose={() => setOpen(false)}
      >
        <div className={accounts.form}>
          <p>Удалить публикацию? Действие нельзя отменить.</p>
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
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Отмена
            </Button>
          </div>
        </div>
      </PostDialog>
    </>
  );
}
