import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { ApiError } from "../../api/errors";
import { VIEWS_BATCH, addGuestViews } from "./feed";

/**
 * Очередь фактических просмотров одной эпохи сессии. Привязана к её
 * QueryClient (SessionScope): после смены аккаунта очередь новая, а при
 * возврате к ленте «Назад» уже учтённые карточки не отправляются снова.
 */
interface Queue {
  seen: Set<string>;
  pending: string[];
  busy: boolean;
}

const queues = new WeakMap<QueryClient, Queue>();

/**
 * Возвращает view(postId) — отметить просмотр середины изображения — и
 * flush() — один раз отправить неподтверждённые ID («Проверить новые»).
 * Каждый ID — один раз за эпоху. POST /views уходит с runId пакетами до 100,
 * один запрос в полёте; накопленное за время запроса уходит следующим пакетом.
 * Сеть, неизвестный исход, 5xx — ID остаются и уйдут со следующим
 * просмотром; повтор безопасен. 404 и 410 (контекст истёк) — ID остаются,
 * странице сообщается onExpired(runId): она открывает новый контекст, и
 * остаток уходит с новым runId. Прочие 4xx повтор не исправит — пакет
 * снимается, цикла нет.
 * Гость дополнительно сохраняет просмотр в браузере (feed.ts).
 */
export function useViews(
  runId: string | undefined,
  onConfirmed: () => void,
  onExpired: (runId: string) => void,
) {
  const api = useApiClient();
  const client = useQueryClient();
  let queue = queues.get(client);
  if (!queue) {
    queue = { seen: new Set(), pending: [], busy: false };
    queues.set(client, queue);
  }
  const latest = useRef({ runId, onConfirmed, onExpired, queue });
  latest.current = { runId, onConfirmed, onExpired, queue };

  const flush = useCallback(async () => {
    const { queue, runId } = latest.current;
    if (queue.busy || !runId || !queue.pending.length) return;
    queue.busy = true;
    const drop = (batch: string[]) => {
      queue.pending = queue.pending.filter((id) => !batch.includes(id));
    };
    try {
      while (queue.pending.length) {
        const batch = queue.pending.slice(0, VIEWS_BATCH);
        try {
          await api.post(apiPath`/views`, { postIds: batch, runId });
        } catch (error) {
          if (!(error instanceof ApiError) || error.status >= 500) return;
          if (error.status === 404 || error.status === 410)
            latest.current.onExpired(runId);
          else drop(batch);
          return;
        }
        drop(batch);
        latest.current.onConfirmed();
      }
    } finally {
      queue.busy = false;
    }
  }, [api]);

  // Новый контекст (после 410) — отправить то, что осталось от прежнего.
  useEffect(() => {
    void flush();
  }, [runId, flush]);

  const view = useCallback(
    (postId: string) => {
      const { queue } = latest.current;
      if (queue.seen.has(postId)) return;
      queue.seen.add(postId);
      const session = api.getSession();
      if (session.status === "ready" && !session.session.authenticated)
        addGuestViews([postId]);
      queue.pending.push(postId);
      void flush();
    },
    [api, flush],
  );
  return { view, flush };
}
