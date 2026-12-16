import { CancelledError, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useApiClient, useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError } from "../../api/errors";
import { apiKey } from "../../api/queryKeys";
import { markPost } from "../library/library";
import { formError } from "./formError";
import { readAccountState } from "./intent";
import styles from "./accounts.module.css";

/**
 * Повтор лайка или сохранения после входа. Живёт внутри SessionScope и
 * получает намерение из location.state, которое форма входа передала вместе
 * с переходом. Сначала запись истории заменяется без намерения, с меткой
 * resumed: лента на ней не предлагает интересы (ADR MB-205). «Назад»,
 * перезагрузка и повторная отрисовка его не повторяют. Затем проверка мема
 * (GET /posts/{id}) и один идемпотентный PUT. Выполняется только в эпохе
 * входа: если сессия сменилась до PUT (вошёл другой пользователь) — ничего
 * не отправляется.
 * Жалоба и создание не отправляются: resume остаётся в state для формы
 * жалобы (MB-207) и диалога «Новая публикация» (CreatePost).
 */
export function ResumeIntent() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const session = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const handled = useRef<string | null>(null);
  const [notice, setNotice] = useState<{ path: string; text: string }>();
  const path = location.pathname + location.search + location.hash;

  useEffect(() => {
    const { resume: intent, epoch } = readAccountState(location.state);
    if (
      !intent ||
      intent.type === "report" ||
      intent.type === "create" ||
      session.status !== "ready"
    )
      return;
    // Повторный запуск эффекта до замены записи (новое состояние сессии).
    if (handled.current === location.key) return;
    handled.current = location.key;
    navigate(path, { replace: true, state: { resumed: true } });
    if (!session.session.authenticated) return;

    const { type, postId } = intent;
    const show = (text: string) => setNotice({ path, text });
    const postKey = apiKey(apiPath`/posts/${postId}`);
    void (async () => {
      try {
        await queryClient.fetchQuery({
          queryKey: postKey,
          queryFn: ({ signal }) =>
            api.get(apiPath`/posts/${postId}`, { signal }),
        });
        // Сессия сменилась после входа (в том числе до замены записи) —
        // намерение не для этого пользователя.
        if (api.getSession().epoch !== epoch) return;
        await api.put(
          type === "like"
            ? apiPath`/me/like/${postId}`
            : apiPath`/me/saved/${postId}`,
        );
        // Карточки в закешированных списках — сразу отмечены (ревью MB-208, L1).
        markPost(
          queryClient,
          postId,
          type === "like" ? { liked: true } : { saved: true },
        );
        show(type === "like" ? "Лайк поставлен." : "Мем сохранён.");
        void queryClient.invalidateQueries({ queryKey: postKey });
        // Порция списка, запрошенная до PUT, может прийти после него и
        // затереть отметку (N2): после ответов, которые уже в пути, списки
        // перечитываются один раз. Повтор раньше присоединился бы к тому же
        // запросу ленты (loadOnce).
        const fetching = queryClient
          .getQueryCache()
          .findAll({ queryKey: ["api"], fetchStatus: "fetching" });
        await Promise.allSettled(fetching.map((query) => query.promise));
        void queryClient.invalidateQueries({
          queryKey: ["api"],
          predicate: (query) =>
            Array.isArray((query.state.data as { pages?: unknown })?.pages),
        });
      } catch (error) {
        if (error instanceof CancelledError) return;
        show(
          error instanceof ApiError && error.status === 404
            ? "Мем недоступен. Действие не выполнено."
            : formError(error).message,
        );
      }
    })();
  }, [location, path, session, navigate, api, queryClient]);

  return (
    // Живая область всегда в дереве; без role="status" по той же причине, что баннер.
    <p className={styles.notice} aria-live="polite" aria-atomic="true">
      {notice?.path === path ? notice.text : ""}
    </p>
  );
}
