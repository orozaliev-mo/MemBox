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
  readonly outcome: Outcome;

  constructor(status: number, body: ApiErrorBody | null) {
    super(body?.message ?? `Сервер вернул ошибку ${status}.`);
    this.status = status;
    this.code = body?.code ?? "UNEXPECTED_RESPONSE";
    if (body?.field !== undefined) this.field = body.field;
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
 * Изменение не передано в транспорт: не удалось подготовить сессию
 * (предварительный GET /session не удался, сессия недоступна или сменилась
 * во время ожидания). На сервер запрос не уходил, исход известен — отказ.
 * Исходная причина сохранена в cause. Сессию клиент повторно не загружает.
 */
export class RequestNotSentError extends ApiClientError {
  readonly name = "RequestNotSentError";
  readonly outcome = "rejected" as const;

  constructor(options: { cause: unknown }) {
    super("Запрос не отправлен: не удалось получить сессию.", options);
  }
}

/**
 * Единое условие для экранов: исход неизвестен, повтор только по выбору пользователя.
 * Истинно, только если сам запрос был передан в транспорт и ответ не позволяет
 * понять результат: NetworkError, 502/503/504 без тела по схеме Error,
 * ResponseFormatError и SessionChangedError (ответ пришёл после смены сессии).
 * Любая ошибка до отправки — RequestNotSentError с outcome "rejected":
 * сервер ничего не получал, форму можно отправить повторно.
 *
 * Отмена по сигналу вызывающего (AbortError) сюда не входит: клиент
 * пробрасывает её как есть. Но отменённое изменение могло дойти до сервера,
 * поэтому экраны не должны отменять мутации создания (POST публикации
 * и коллекции). Клиентского тайм-аута нет: это вопрос тимлиду.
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
