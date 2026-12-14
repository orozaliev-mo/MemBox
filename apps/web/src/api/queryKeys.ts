import type { QueryParams } from "./client";

/**
 * Ключи TanStack Query для ответов API. Одинаковы для настоящего API и фикстур:
 * режим выбирается транспортом под клиентом. Все ключи начинаются с "api"
 * и повторяют путь ресурса, поэтому один ресурс получает один ключ.
 * При смене пользователя кеш очищается целиком (queryClient.ts),
 * так что и ключ в обход фабрики не переживёт смену аккаунта.
 */
export function apiKey(path: string, params?: QueryParams) {
  const segments = path.split("/").filter(Boolean);
  return params ? ["api", ...segments, params] : ["api", ...segments];
}

export const queryKeys = {
  all: ["api"] as const,
  /** Служебная проверка сервера, вне OpenAPI. */
  health: () => apiKey("/health"),
};
