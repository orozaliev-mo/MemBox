import { QueryClient } from "@tanstack/react-query";
import type { ApiClient } from "./client";

/**
 * Общий QueryClient приложения.
 *
 * Повторов по умолчанию нет ни у запросов, ни у изменений: правила
 * повторов задаются по операциям (API.md), лента повторяет порцию по кнопке
 * с тем же номером, создание публикации и коллекции нельзя повторять само.
 * Экран, которому повтор безопасен, включает его у себя явно.
 * Фоновая перезагрузка при возврате на вкладку и восстановлении сети
 * выключена по той же причине (ARCHITECTURE.md). networkMode "always":
 * без сети запрос сразу завершается NetworkError, а не ждёт подключения.
 *
 * При смене пользователя кеш очищается целиком: ответы содержат поля
 * текущего зрителя (liked, saved, owner), их нельзя показывать другому.
 */
export function createQueryClient(api?: ApiClient): QueryClient {
  const queryClient = new QueryClient({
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
  api?.onPrivateDataReset(() => {
    void queryClient.cancelQueries();
    queryClient.clear();
  });
  return queryClient;
}
