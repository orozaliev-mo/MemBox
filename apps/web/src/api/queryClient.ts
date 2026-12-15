import { QueryClient } from "@tanstack/react-query";

/**
 * QueryClient одной эпохи сессии (создаёт SessionScope).
 *
 * Повторов по умолчанию нет ни у запросов, ни у изменений: правила
 * повторов задаются по операциям (API.md), лента повторяет порцию по кнопке
 * с тем же номером, создание публикации и коллекции нельзя повторять само.
 * Экран, которому повтор безопасен, включает его у себя явно.
 * Фоновая перезагрузка при возврате на вкладку и восстановлении сети
 * выключена по той же причине (ARCHITECTURE.md). networkMode "always":
 * без сети запрос сразу завершается NetworkError, а не ждёт подключения.
 *
 * Приватные данные изолирует SessionScope: на каждую эпоху сессии —
 * новый QueryClient, клиент прошлой эпохи очищается.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        networkMode: "always",
      },
      mutations: { retry: false, networkMode: "always" },
    },
  });
}
