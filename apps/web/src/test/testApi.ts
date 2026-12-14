import { createApiClient } from "../api/client";
import { createQueryClient } from "../api/queryClient";
import {
  createMockTransport,
  guestSession,
  json,
  type TransportCall,
} from "./mockTransport";

type Respond = Parameters<typeof createMockTransport>[0];

/** По умолчанию: гостевая сессия и доступный сервер, остальное — 404. */
export const defaultRespond: Respond = (call: TransportCall) => {
  if (call.method === "GET" && call.url === "/api/session")
    return json(200, guestSession());
  if (call.method === "GET" && call.url === "/api/health")
    return json(200, { status: "ok" });
  return json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
};

/** Клиент API и QueryClient с подменённым транспортом, без сети. */
export function createTestApi(respond: Respond = defaultRespond) {
  const mock = createMockTransport(respond);
  const api = createApiClient({ transport: mock.transport });
  const queryClient = createQueryClient(api);
  return { api, queryClient, ...mock };
}
