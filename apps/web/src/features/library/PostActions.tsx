import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { Button } from "../../ui/Button/Button";
import { Icon } from "../../ui/Icon/Icon";
import { useRequireAccount } from "../accounts/intent";
import { PostDialog } from "../posts/PostDialog";
import type { Post } from "../posts/post";
import { OrganizeDialog } from "./OrganizeDialog";
import { collectionsKey, markPost } from "./library";
import accounts from "../accounts/accounts.module.css";
import styles from "./library.module.css";

type Kind = "like" | "saved";

const failure = {
  like: ["Не удалось снять лайк.", "Не удалось поставить лайк."],
  saved: ["Не удалось убрать из сохранённого.", "Не удалось сохранить мем."],
};

/**
 * Отметка лайка или сохранения (PUT/DELETE — конечное состояние). Кнопка
 * меняется сразу; в полёте не больше одного запроса, после ответа
 * отправляется последнее желаемое состояние. При ошибке — состояние с
 * сервера (GET /posts/{id}) и сообщение, без автоповтора. Подтверждённое
 * состояние попадает во все закешированные списки (markPost). Цикл живёт в
 * эпохе сессии, в которой начат: после смены сессии запросов нет, отложенное
 * состояние отбрасывается (L6). Уход с экрана цикл не прерывает (N1).
 * Гость уходит на вход; повтор после входа выполняет ResumeIntent (MB-203).
 */
function useMark(post: Post, kind: Kind, say: (text: string) => void) {
  const api = useApiClient();
  const client = useQueryClient();
  const requireAccount = useRequireAccount();
  const server = kind === "like" ? post.liked : post.saved;
  const [on, setOn] = useState(server);
  const [busy, setBusy] = useState(false);
  const desired = useRef(server);
  const confirmed = useRef(server);
  const flying = useRef(false);
  const mounted = useRef(true);
  const postKey = apiKey(apiPath`/posts/${post.id}`);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Новое состояние с сервера (ResumeIntent, перечитывание) вне запросов.
  useEffect(() => {
    if (flying.current) return;
    desired.current = confirmed.current = server;
    setOn(server);
  }, [server]);

  /** Подтверждённое состояние — во все кеши; сохранение меняет коллекции (L5). */
  function publish(value: boolean) {
    markPost(
      client,
      post.id,
      kind === "like" ? { liked: value } : { saved: value },
    );
    if (kind !== "saved") return;
    void client.invalidateQueries({ queryKey: collectionsKey });
    void client.invalidateQueries({ queryKey: apiKey(apiPath`/me/saved`) });
  }

  async function flush() {
    if (flying.current) return;
    flying.current = true;
    setBusy(true);
    const epoch = api.getSession().epoch;
    // Только смена сессии останавливает цикл (L6): отложенное состояние
    // отбрасывается. После ухода с экрана цикл доводит последнее желаемое
    // состояние до сервера и публикует его в кеш (N1).
    const stale = () => {
      if (api.getSession().epoch === epoch) return false;
      desired.current = confirmed.current;
      return true;
    };
    try {
      while (desired.current !== confirmed.current) {
        if (stale()) return;
        const target = desired.current;
        const path =
          kind === "like"
            ? apiPath`/me/like/${post.id}`
            : apiPath`/me/saved/${post.id}`;
        try {
          await (target ? api.put(path) : api.delete(path));
        } catch (error) {
          if (stale()) return;
          const fresh = await client
            .fetchQuery({
              queryKey: postKey,
              queryFn: ({ signal }) =>
                api.get<Post>(apiPath`/posts/${post.id}`, { signal }),
              staleTime: 0,
            })
            .catch(() => undefined);
          const value = fresh
            ? kind === "like"
              ? fresh.liked
              : fresh.saved
            : confirmed.current;
          desired.current = confirmed.current = value;
          publish(value);
          if (!mounted.current) return;
          setOn(value);
          say(
            error instanceof ApiError && error.status === 404
              ? "Мем недоступен."
              : `${failure[kind][Number(target)]} Повторите позже.`,
          );
          return;
        }
        confirmed.current = target;
        if (stale()) return;
        publish(target);
        if (kind === "saved" && mounted.current)
          say(target ? "Мем сохранён." : "Убрано из сохранённого.");
      }
      void client.invalidateQueries({ queryKey: postKey });
    } finally {
      flying.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function set(next: boolean) {
    if (
      !requireAccount({
        type: kind === "like" ? "like" : "save",
        postId: post.id,
      })
    )
      return;
    desired.current = next;
    setOn(next);
    void flush();
  }

  return { on, settled: !busy, set };
}

/**
 * Лайк, сохранение, «Убрать из сохранённого» и выбор коллекций. compact —
 * кнопки-иконки карточки (ui/PostCard): сообщение поверх карточки, а
 * «Выбрать коллекции» — в нём, после подтверждённого сохранения.
 */
export function PostActions({
  post,
  compact = false,
}: {
  post: Post;
  compact?: boolean;
}) {
  const [notice, setNotice] = useState("");
  const like = useMark(post, "like", setNotice);
  const save = useMark(post, "saved", setNotice);
  const [dialog, setDialog] = useState<"remove" | "organize">();
  const saveId = useId();
  const organizeId = useId();

  function close() {
    const back = dialog === "remove" ? saveId : organizeId;
    setDialog(undefined);
    // «Выбрать коллекции» могло исчезнуть (409, снятие) — фокус на сохранение (L3).
    (document.getElementById(back) ?? document.getElementById(saveId))?.focus();
  }

  const organize = save.on && save.settled && (
    <Button
      id={organizeId}
      variant="secondary"
      onClick={() => {
        setNotice("");
        setDialog("organize");
      }}
    >
      Выбрать коллекции
    </Button>
  );

  return (
    <>
      <div className={compact ? styles.cardMarks : styles.marks}>
        {compact ? (
          <>
            <Button
              variant="icon"
              aria-label="Нравится"
              aria-pressed={like.on}
              onClick={() => like.set(!like.on)}
            >
              <Icon name="like" />
            </Button>
            <Button
              id={saveId}
              variant="icon"
              aria-label="Сохранить мем"
              aria-pressed={save.on}
              onClick={() => (save.on ? setDialog("remove") : save.set(true))}
            >
              <Icon name="saved" />
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="secondary"
              aria-pressed={like.on}
              onClick={() => like.set(!like.on)}
            >
              <Icon name="like" />
              Нравится
            </Button>
            {post.owner && <span>Лайков: {post.owner.likeCount}</span>}
            <Button
              id={saveId}
              variant="secondary"
              aria-pressed={save.on}
              onClick={() => (save.on ? setDialog("remove") : save.set(true))}
            >
              <Icon name="saved" />
              Сохранить мем
            </Button>
            {organize}
          </>
        )}
      </div>
      {compact ? (
        <div
          className={notice ? styles.cardNotice : undefined}
          aria-live="polite"
        >
          {notice && (
            <>
              <p>{notice}</p>
              {organize}
              <Button
                variant="icon"
                aria-label="Закрыть сообщение"
                onClick={() => {
                  setNotice("");
                  document.getElementById(saveId)?.focus();
                }}
              >
                <Icon name="close" />
              </Button>
            </>
          )}
        </div>
      ) : (
        <p className={styles.notice} aria-live="polite">
          {notice}
        </p>
      )}
      <PostDialog
        open={dialog === "remove"}
        title="Убрать из сохранённого?"
        onClose={close}
      >
        <div className={accounts.form}>
          <p>
            Мем исчезнет из «Сохранённого» и всех ваших коллекций. Лайк
            останется.
          </p>
          <div className={accounts.actions}>
            <Button
              onClick={() => {
                close();
                save.set(false);
              }}
            >
              Убрать
            </Button>
            <Button variant="secondary" onClick={close}>
              Отмена
            </Button>
          </div>
        </div>
      </PostDialog>
      <OrganizeDialog
        postId={post.id}
        open={dialog === "organize"}
        onClose={close}
        onDone={(text) => {
          close();
          setNotice(text);
        }}
      />
    </>
  );
}
