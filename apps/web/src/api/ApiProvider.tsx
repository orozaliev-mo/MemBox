import { useEffect, type ReactNode } from "react";
import type { ApiClient } from "./client";
import { ApiContext } from "./ApiContext";

/**
 * Даёт экранам общий клиент и один раз загружает сессию (GET /session).
 * Если сессия недоступна (404 до MB-102 или сбой сети), оболочка
 * открывается без экрана ошибки и без повторов: состояние "unavailable".
 */
export function ApiProvider({
  client,
  children,
}: {
  client: ApiClient;
  children: ReactNode;
}) {
  useEffect(() => {
    if (client.getSession().status === "loading")
      client.loadSession().catch(() => undefined);
  }, [client]);
  return <ApiContext.Provider value={client}>{children}</ApiContext.Provider>;
}
