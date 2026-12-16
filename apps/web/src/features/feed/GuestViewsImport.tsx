import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Outlet } from "react-router";
import { useApiClient, useSession } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import type { ApiClient } from "../../api/client";
import { chunks, claimGuestViews, forgetViews } from "./feed";

/**
 * Импорт эпохи привязан к её QueryClient (SessionScope пересоздаёт его при
 * смене сессии): лента новой эпохи не ждёт импорт прошлой.
 */
const imports = new WeakMap<QueryClient, Promise<void>>();

/**
 * Импорт гостевых просмотров в аккаунт (API.md, «Выдача ленты», п. 3),
 * один на эпоху вошедшего участника. Гостевой список закрепляется за ним и
 * уходит POST /views без runId пакетами по 100. После 204 удаляются только
 * ID этого пакета; при сбое остаток ждёт следующего входа или загрузки
 * этого же аккаунта. Смена эпохи до отправки — клиент пакет не отправит
 * (И4), поэтому список одного аккаунта не попадёт в другой.
 * Промис завершается и при сбое: лента ждёт импорт, но не блокируется им.
 */
export function importGuestViews(
  client: QueryClient,
  api: ApiClient,
  userId: string,
) {
  let done = imports.get(client);
  if (!done) {
    done = (async () => {
      for (const batch of chunks(claimGuestViews(userId))) {
        await api.post(apiPath`/views`, { postIds: batch });
        forgetViews(userId, batch);
      }
    })().catch(() => undefined);
    imports.set(client, done);
  }
  return done;
}

/** Layout-маршрут внутри SessionScope: импорт после входа на любой странице. */
export function GuestViewsImport() {
  const api = useApiClient();
  const client = useQueryClient();
  const session = useSession();
  const userId =
    session.status === "ready" && session.session.authenticated
      ? session.session.user?.id
      : undefined;

  useEffect(() => {
    if (userId) void importGuestViews(client, api, userId);
  }, [client, api, userId]);

  return <Outlet />;
}
