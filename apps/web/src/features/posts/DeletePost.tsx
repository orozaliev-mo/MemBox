import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError, isOutcomeUnknown } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { formError } from "../accounts/formError";
import { PostDialog } from "./PostDialog";
import accounts from "../accounts/accounts.module.css";

/**
 * Удаление с подтверждением. 204 и 404 (уже удалена или скрыта) — переход
 * в /profile с заменой записи (ADR-011) и удаление публикации из кеша.
 */
export function DeletePost({ postId }: { postId: string }) {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const busy = useRef(false);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  function done() {
    setOpen(false);
    void navigate("/profile", { replace: true });
    queryClient.removeQueries({ queryKey: apiKey(apiPath`/posts/${postId}`) });
  }

  async function remove() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setMessage("");
    try {
      await api.delete(apiPath`/posts/${postId}`);
      done();
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return done();
      setMessage(
        isOutcomeUnknown(error)
          ? "Ответ сервера не получен. Публикация могла удалиться — повторите удаление."
          : formError(error, { status: { 403: "Нет прав на это действие." } })
              .message,
      );
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <>
      <Button
        variant="secondary"
        onClick={() => {
          setMessage("");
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
          <p className={accounts.message} role="alert">
            {message}
          </p>
          <div className={accounts.actions}>
            <Button disabled={pending} onClick={() => void remove()}>
              {pending ? "Удаляем…" : "Удалить"}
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
