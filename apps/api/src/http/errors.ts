import type { ErrorRequestHandler } from "express";

const clientErrors = {
  INVALID_INPUT: [400, "Некорректный запрос."],
  AUTH_REQUIRED: [401, "Требуется вход или новая сессия."],
  FORBIDDEN: [403, "Недостаточно прав или неверный CSRF-токен."],
  NOT_FOUND: [404, "Ресурс недоступен."],
  CONFLICT: [409, "Конфликт с текущим состоянием."],
  RUN_EXPIRED: [410, "Откройте ленту заново."],
  TOO_LARGE: [413, "Файл слишком большой."],
  UNSUPPORTED_MEDIA: [415, "Формат не поддерживается."],
  INVALID_DATA: [422, "Проверьте данные формы."],
  RATE_LIMITED: [429, "Повторите позже."],
} as const;

type ClientErrorCode = keyof typeof clientErrors;

// A custom message and field must be safe to return to the caller.
export class HttpError extends Error {
  readonly code: ClientErrorCode;
  readonly field?: string;

  constructor(
    code: ClientErrorCode,
    message: string = clientErrors[code][1],
    field?: string,
  ) {
    super(message);
    this.code = code;
    this.field = field;
  }
}

export const handleApiError: ErrorRequestHandler = (
  error: unknown,
  _request,
  response,
  next,
) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  if (error instanceof HttpError) {
    const { code, message, field } = error;
    response.status(clientErrors[code][0]).json({ code, message, field });
    return;
  }
  // Express marks URI decoding errors in route parameters with status 400.
  if (error instanceof URIError && "status" in error && error.status === 400) {
    const [status, message] = clientErrors.INVALID_INPUT;
    response.status(status).json({ code: "INVALID_INPUT", message });
    return;
  }
  response
    .status(500)
    .json({ code: "INTERNAL_ERROR", message: "Внутренняя ошибка." });
};
