import { useQuery } from "@tanstack/react-query";
import { Button } from "../Button/Button";

async function checkHealth() {
  const response = await fetch("/api/health");
  if (!response.ok) throw new Error("Сервер недоступен");
  const body: unknown = await response.json();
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
  const health = useQuery({
    queryKey: ["health"],
    queryFn: checkHealth,
    retry: false,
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
