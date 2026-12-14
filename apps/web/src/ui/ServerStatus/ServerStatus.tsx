import { useQuery } from "@tanstack/react-query";
import { apiPath } from "../../api/apiPath";
import { useApiClient } from "../../api/ApiContext";
import type { ApiClient } from "../../api/client";
import { queryKeys } from "../../api/queryKeys";
import { Button } from "../Button/Button";

// GET /api/health — служебная проверка сервера (apps/api/src/app.ts).
// В OpenAPI этого пути нет, он вне контракта (вопрос тимлиду).
async function checkHealth(api: ApiClient, signal: AbortSignal) {
  const body = await api.get<unknown>(apiPath`/health`, { signal });
  if (
    !body ||
    typeof body !== "object" ||
    !("status" in body) ||
    body.status !== "ok"
  )
    throw new Error("Неожиданный ответ");
  return body.status;
}

/**
 * Проверка связи с настоящим API (перенесена со стартовой страницы).
 * Остаётся на заглушке ленты, пока MB-205 не подключит экран ленты.
 */
export function ServerStatus() {
  const api = useApiClient();
  const health = useQuery({
    queryKey: queryKeys.health(),
    queryFn: ({ signal }) => checkHealth(api, signal),
  });
  return (
    <>
      <p role="status">
        {health.isPending
          ? "Проверяем соединение…"
          : health.isError
            ? "Сервер недоступен"
            : "Сервер доступен"}
      </p>
      {health.isError && (
        <Button variant="secondary" onClick={() => void health.refetch()}>
          Повторить
        </Button>
      )}
    </>
  );
}
