import { apiPath, type ApiPath } from "./apiPath";
import type { QueryParams } from "./client";

/**
 * Ключи TanStack Query для ответов API. Одинаковы для настоящего API и фикстур:
 * режим выбирается транспортом под клиентом. Все ключи начинаются с "api"
 * и повторяют путь ресурса, поэтому один ресурс получает один ключ.
 * При смене пользователя неактивные записи удаляются, а активные сбрасываются
 * (queryClient.ts), так что и ключ в обход фабрики не переживёт смену аккаунта.
 * Путь принимается только как ApiPath (apiPath`...`).
 */
export function apiKey(path: ApiPath, params?: QueryParams) {
  const segments = path.split("/").filter(Boolean);
  return params ? ["api", ...segments, params] : ["api", ...segments];
}

export const queryKeys = {
  all: ["api"] as const,
  /** Служебная проверка сервера, вне OpenAPI. */
  health: () => apiKey(apiPath`/health`),
};
