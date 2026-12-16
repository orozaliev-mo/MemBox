import { useEffect } from "react";
import { useApiClient, useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import { chunks, claimGuestViews, forgetViews } from "./feed";

/**
 * Импорт гостевых просмотров в аккаунт (API.md, «Выдача ленты», п. 3).
 * В каждой эпохе вошедшего участника гостевой список закрепляется за ним и
 * уходит POST /views без runId пакетами по 100. После 204 удаляются только
 * ID этого пакета; при сбое остаток ждёт следующего входа или загрузки
 * этого же аккаунта. Смена эпохи до отправки — клиент пакет не отправит
 * (И4), поэтому список одного аккаунта не попадёт в другой.
 * Вне SessionScope: нужны только клиент и сессия, без QueryClient.
 */
export function GuestViewsImport() {
  const api = useApiClient();
  const session = useSession();
  const userId =
    session.status === "ready" && session.session.authenticated
      ? session.session.user?.id
      : undefined;
  const { epoch } = session;

  useEffect(() => {
    if (!userId) return;
    const ids = claimGuestViews(userId);
    void (async () => {
      for (const batch of chunks(ids)) {
        try {
          await api.post(apiPath`/views`, { postIds: batch });
        } catch {
          return;
        }
        forgetViews(userId, batch);
      }
    })();
  }, [api, userId, epoch]);

  return null;
}
