import type { ApiErrorBody } from "../types";

// Тела ошибок по примерам components.responses (E400…E500) из docs/openapi.json.
// Совпадение проверяет контрактный тест fixtureTransport.test.ts.
export const fixtureErrorBodies = {
  400: { code: "INVALID_INPUT", message: "Некорректный запрос." },
  401: { code: "AUTH_REQUIRED", message: "Требуется вход или новая сессия." },
  403: {
    code: "FORBIDDEN",
    message: "Недостаточно прав или неверный CSRF-токен.",
  },
  404: { code: "NOT_FOUND", message: "Ресурс недоступен." },
  409: { code: "CONFLICT", message: "Конфликт с текущим состоянием." },
  410: { code: "RUN_EXPIRED", message: "Откройте ленту заново." },
  413: { code: "TOO_LARGE", message: "Файл слишком большой." },
  415: { code: "UNSUPPORTED_MEDIA", message: "Формат не поддерживается." },
  422: { code: "INVALID_DATA", message: "Проверьте данные формы." },
  429: { code: "RATE_LIMITED", message: "Повторите позже." },
  500: { code: "INTERNAL_ERROR", message: "Внутренняя ошибка." },
} satisfies Record<number, ApiErrorBody>;

export type FixtureErrorStatus = keyof typeof fixtureErrorBodies;
