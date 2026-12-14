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
 * При смене пользователя сбрасывается весь кеш: ответы содержат поля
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
    // Остановить запросы прежней сессии.
    void queryClient.cancelQueries();
    // Неактивные записи удалить. Активные (смонтированные useQuery)
    // вернуть к начальному состоянию и перезапросить уже от новой сессии:
    // clear() убрал бы запись из кеша, но экран продолжил бы показывать
    // данные прежнего пользователя.
    queryClient.removeQueries({ type: "inactive" });
    void queryClient.resetQueries();
    queryClient.getMutationCache().clear();
  });
  return queryClient;
}
