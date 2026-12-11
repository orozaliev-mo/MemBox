import { useQuery } from "@tanstack/react-query";
import styles from "./App.module.css";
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
export function App() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: checkHealth,
    retry: false,
  });
  return (
    <main className={styles.page}>
      <h1>MemBox</h1>
      <p role="status">
        {health.isPending
          ? "Проверяем соединение…"
          : health.isError
            ? "Сервер недоступен"
            : "Сервер доступен"}
      </p>
      {health.isError && (
        <button onClick={() => void health.refetch()}>Повторить</button>
      )}
    </main>
  );
}
