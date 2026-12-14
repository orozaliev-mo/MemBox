import { createContext, useContext, useSyncExternalStore } from "react";
import type { ApiClient, SessionState } from "./client";

export const ApiContext = createContext<ApiClient | null>(null);

/** Общий клиент API. Экран не знает, настоящий это API или фикстуры. */
export function useApiClient(): ApiClient {
  const client = useContext(ApiContext);
  if (!client) throw new Error("useApiClient используется вне ApiProvider");
  return client;
}

/** Состояние сессии без CSRF-токена. */
export function useSession(): SessionState {
  const client = useApiClient();
  return useSyncExternalStore(client.subscribe, client.getSession);
}
