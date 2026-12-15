import type { ApiErrorBody } from "./types";

/**
 * Исход операции для экранов.
 * rejected — сервер ответил отказом, изменений нет.
 * unknown — ответа нет или его нельзя прочитать: сервер мог выполнить запрос.
 * Создание публикации и коллекции при unknown не отправляется повторно само,
 * экран предлагает проверить профиль или библиотеку (API.md).
 */
export type Outcome = "rejected" | "unknown";

/** Общий предок ошибок клиента API. */
export abstract class ApiClientError extends Error {
  abstract readonly outcome: Outcome;
}

/** Статусы шлюза: без тела по схеме Error ответ мог прийти после выполнения запроса. */
const gatewayStatuses = new Set([502, 503, 504]);

/** Сервер (или прокси) ответил статусом ошибки. */
export class ApiError extends ApiClientError {
  readonly name = "ApiError";
  readonly status: number;
  readonly code: string;
  readonly field?: string;
  /** 429: Retry-After в секундах (целое ≥ 1), иначе нет. */
  readonly retryAfterSeconds?: number;
  readonly outcome: Outcome;

  constructor(
    status: number,
    body: ApiErrorBody | null,
    options?: { cause?: unknown; retryAfterSeconds?: number },
  ) {
    super(body?.message ?? `Сервер вернул ошибку ${status}.`, options);
    this.status = status;
    this.code = body?.code ?? "UNEXPECTED_RESPONSE";
    if (body?.field !== undefined) this.field = body.field;
    if (options?.retryAfterSeconds !== undefined)
      this.retryAfterSeconds = options.retryAfterSeconds;
    this.outcome =
      !body && gatewayStatuses.has(status) ? "unknown" : "rejected";
  }
}

/** Ответа нет: обрыв соединения, сеть недоступна. */
export class NetworkError extends ApiClientError {
  readonly name = "NetworkError";
  readonly outcome = "unknown" as const;

  constructor(options?: { cause?: unknown }) {
    super("Нет ответа от сервера. Проверьте подключение.", options);
  }
}

/** Успешный статус, но тело нельзя прочитать как ожидаемые данные. */
export class ResponseFormatError extends ApiClientError {
  readonly name = "ResponseFormatError";
  readonly status: number;
  readonly outcome = "unknown" as const;

  constructor(status: number) {
    super("Сервер вернул ответ в неожиданном формате.");
    this.status = status;
  }
}

/**
 * Ответ пришёл после смены пользователя: он относится к прежней сессии
 * и не должен попасть в кеш нового пользователя.
 */
export class SessionChangedError extends ApiClientError {
  readonly name = "SessionChangedError";
  readonly outcome = "unknown" as const;

  constructor() {
    super("Сессия изменилась во время запроса.");
  }
}

/**
 * Изменение вызвано, когда сессия не была подтверждена (unavailable или
 * выход в процессе). После восстановления сессии клиент его не отправляет:
 * оно не уходит от имени сессии, которой пользователь не видел.
 * Бывает только в cause у RequestNotSentError. Вход и регистрация
 * (POST /session, POST /accounts) этого правила не имеют.
 */
export class SessionNotConfirmedError extends ApiClientError {
  readonly name = "SessionNotConfirmedError";
  readonly outcome = "rejected" as const;

  constructor() {
    super("Сессия не была подтверждена. Повторите действие.");
  }
}

/**
 * Запрос не передан в транспорт, на сервер он не уходил: исход известен — отказ.
 * Причина в cause:
 * - предварительный GET /session не удался (NetworkError, ApiError,
 *   ResponseFormatError) или сессия недоступна;
 * - сессия сменилась до отправки (SessionChangedError);
 * - изменение вызвано без подтверждённой сессии (SessionNotConfirmedError);
 * - вызывающий отменил изменение до отправки (AbortError);
 * - URL или тело нельзя подготовить (URIError, TypeError сериализации).
 * Сессию клиент повторно не загружает, форму можно отправить снова.
 */
export class RequestNotSentError extends ApiClientError {
  readonly name = "RequestNotSentError";
  readonly outcome = "rejected" as const;

  constructor(options: { cause: unknown }) {
    super("Запрос не отправлен.", options);
  }
}

/**
 * Изменение передано в транспорт и отменено вызывающим до подтверждённого
 * результата: сервер мог его выполнить. AbortError сохранён в cause.
 * Отмена GET остаётся обычным AbortError.
 */
export class RequestAbortedError extends ApiClientError {
  readonly name = "RequestAbortedError";
  readonly outcome = "unknown" as const;

  constructor(options: { cause: unknown }) {
    super("Запрос отменён, результат неизвестен.", options);
  }
}

/**
 * Единое условие для экранов: исход неизвестен, повтор только по выбору пользователя.
 * Истинно, только если запрос был передан в транспорт и результат не
 * подтверждён: NetworkError, 502/503/504 без тела по схеме Error,
 * ResponseFormatError, SessionChangedError (ответ пришёл после смены сессии)
 * и RequestAbortedError (изменение отменено после отправки).
 * Любая ошибка до передачи в транспорт — RequestNotSentError с outcome
 * "rejected": сервер ничего не получал, форму можно отправить повторно.
 *
 * Отмена GET — обычный AbortError, неизвестным исходом не считается.
 * Отмена уже отправленного изменения даёт неизвестный исход, поэтому
 * экраны не отменяют мутации создания (POST публикации и коллекции).
 * Общего клиентского тайм-аута нет.
 */
export function isOutcomeUnknown(error: unknown): boolean {
  return error instanceof ApiClientError && error.outcome === "unknown";
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (!value || typeof value !== "object") return false;
  const body = value as Record<string, unknown>;
  return (
    typeof body.code === "string" &&
    typeof body.message === "string" &&
    (body.field === undefined || typeof body.field === "string")
  );
}
