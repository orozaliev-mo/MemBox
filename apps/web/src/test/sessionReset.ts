import type { ApiClient } from "../api/client";

/**
 * Вызывает fn при каждой смене эпохи сессии: в этот момент SessionScope
 * отбрасывает приватные данные прежней эпохи.
 */
export function onSessionReset(api: ApiClient, fn: () => void): () => void {
  let epoch = api.getSession().epoch;
  return api.subscribe(() => {
    const next = api.getSession().epoch;
    if (next === epoch) return;
    epoch = next;
    fn();
  });
}
