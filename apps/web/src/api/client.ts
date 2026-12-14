import {
  ApiError,
  NetworkError,
  RequestAbortedError,
  RequestNotSentError,
  ResponseFormatError,
  SessionChangedError,
  isApiErrorBody,
  type ApiClientError,
} from "./errors";
import { apiPath, type ApiPath } from "./apiPath";
import type { Transport } from "./transport";
import type { Session, SessionView } from "./types";

const sessionPath = apiPath`/session`;

export type JsonBody = Record<string, unknown> | readonly unknown[];
export type QueryParams = Record<string, string | number | boolean | undefined>;

export interface RequestOptions {
  query?: QueryParams;
  signal?: AbortSignal;
}

/**
 * Состояние сессии. epoch — эпоха сессии: меняется при входе
 * (applySession, в том числе повторном в тот же аккаунт), начале выхода
 * (refreshSession), обнаруженной смене пользователя или роли и когда
 * действующую сессию не удалось подтвердить. Обновление CSRF-токена
 * у того же пользователя эпоху не меняет. SessionScope перемонтирует
 * приватную часть дерева при смене эпохи.
 */
export type SessionState =
  | { status: "loading"; epoch: number }
  | { status: "ready"; epoch: number; session: SessionView }
  | { status: "unavailable"; epoch: number; error: ApiClientError | Error };

export interface ApiClient {
  get<T>(path: ApiPath, options?: RequestOptions): Promise<T>;
  post<T = void>(
    path: ApiPath,
    body?: JsonBody | FormData,
    options?: RequestOptions,
  ): Promise<T>;
  put<T = void>(
    path: ApiPath,
    body?: JsonBody | FormData,
    options?: RequestOptions,
  ): Promise<T>;
  delete<T = void>(path: ApiPath, options?: RequestOptions): Promise<T>;

  /**
   * GET /session. Параллельные вызовы в одной эпохе делят один запрос.
   * Если эпоха сменилась во время ожидания, отвечает сессией новой эпохи.
   */
  loadSession(): Promise<SessionView>;
  /** Ответ POST /session или POST /accounts (формы MB-203). Всегда новая эпоха. */
  applySession(session: Session): SessionView;
  /** После DELETE /session: новая эпоха до запроса, затем гостевая сессия. */
  refreshSession(): Promise<SessionView>;
  /** Текущее состояние сессии, стабильный объект для useSyncExternalStore. */
  getSession(): SessionState;
  /** Изменение состояния сессии. */
  subscribe(listener: () => void): () => void;
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

// 401 на этих маршрутах означает неверные данные входа, а не истёкшую сессию.
const credentialRoutes = new Set(["POST /session", "POST /accounts"]);

function isAbort(error: unknown, signal?: AbortSignal | null): boolean {
  return (
    signal?.aborted === true ||
    (error instanceof DOMException && error.name === "AbortError")
  );
}

/** Причина отмены как AbortError, даже если signal.reason не задан. */
function abortReason(signal: AbortSignal): unknown {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("The operation was aborted.", "AbortError");
}

/** Ожидание, которое прерывается отменой сигнала. */
function untilAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function buildQuery(query?: QueryParams): string {
  if (!query) return "";
  // encodeURIComponent, а не URLSearchParams: пробел как %20, # как %23 (API.md).
  const pairs = Object.entries(query)
    .filter(([, value]) => value !== undefined)
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`,
    );
  return pairs.length ? `?${pairs.join("&")}` : "";
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const roles = new Set(["member", "moderator"]);
// CSRF-токен уходит в заголовок: только видимые символы ASCII, без пробелов.
const visibleAscii = /^[\x21-\x7E]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Session по OpenAPI, собранная явно по полям схемы: лишние поля не
 * переносятся. Токен непустой, из видимых символов ASCII; expiresAt —
 * дата. Гость без user, role и interestsDone; у участника все три
 * обязательны. Иначе null.
 */
function parseSession(value: unknown): Session | null {
  if (!isRecord(value)) return null;
  const { authenticated, csrfToken, expiresAt } = value;
  if (
    typeof authenticated !== "boolean" ||
    typeof csrfToken !== "string" ||
    !visibleAscii.test(csrfToken) ||
    typeof expiresAt !== "string" ||
    Number.isNaN(Date.parse(expiresAt))
  )
    return null;
  if (!authenticated) {
    // Поле со значением undefined в JSON не передаётся — его нет.
    if (
      value.user !== undefined ||
      value.role !== undefined ||
      value.interestsDone !== undefined
    )
      return null;
    return { authenticated, csrfToken, expiresAt };
  }
  const { user, role, interestsDone } = value;
  if (
    !isRecord(user) ||
    typeof user.id !== "string" ||
    typeof user.nickname !== "string" ||
    typeof role !== "string" ||
    !roles.has(role) ||
    typeof interestsDone !== "boolean"
  )
    return null;
  return {
    authenticated,
    csrfToken,
    expiresAt,
    user: { id: user.id, nickname: user.nickname },
    role: role as Session["role"],
    interestsDone,
  };
}

/** Кто пользователь: смена этого значения начинает новую эпоху. */
function identityOf(session: Session): string {
  return session.authenticated
    ? `user:${session.user?.id ?? ""}:${session.role ?? ""}`
    : "guest";
}

function toView(session: Session): SessionView {
  const { csrfToken: _token, ...view } = session;
  void _token;
  return view;
}

/** Запрос, подготовленный к передаче в транспорт (без CSRF-токена). */
interface Prepared {
  url: string;
  method: Method;
  headers: Headers;
  body: BodyInit | undefined;
}

/**
 * Жизненный цикл сессии и операции.
 *
 * И1. Одна эпоха сессии (epoch). Растёт при applySession, начале
 *     refreshSession, обнаруженной смене личности, переходе unavailable →
 *     ready и когда действующую сессию не удалось подтвердить. Обновление
 *     токена у того же пользователя эпоху не меняет.
 * И2. Смена эпохи атомарна: токен и личность заменяются или обнуляются,
 *     запрос сессии прошлой эпохи отсоединяется, состояние публикуется.
 * И3. Операция запоминает эпоху синхронно при вызове.
 * И4. Перед каждой передачей в транспорт эпоха сверяется. Ничего не
 *     отправлено — RequestNotSentError; предыдущая попытка ушла — повтора
 *     нет, ошибка по её известному результату.
 * И5. Ответы, ошибки и 401 прошлой эпохи не меняют сессию и не запускают
 *     проверку.
 * И6. Сессию не удалось подтвердить: если она была ready — новая эпоха,
 *     токен обнулён, состояние unavailable. Если готовой сессии не было,
 *     эпоха не меняется сразу. «Нет готовой сессии» не означает «нет
 *     приватных данных»: запросы по cookie могли их получить. Поэтому
 *     первая готовая сессия после unavailable начинает новую эпоху (C2).
 * И7. Запрос GET /session объединяется только внутри своей эпохи; его
 *     поздний результат и finally не трогают следующую эпоху. Если эпоха
 *     сменилась, любой его исход — SessionChangedError.
 * И8. Эпоха, созданная проверкой после 401, не меняется следующим 401:
 *     такой 401 проверку не запускает. Предохранитель снимают
 *     applySession, refreshSession, любая другая смена эпохи и успешный
 *     ответ пути, получившего 401 в этой эпохе. Иначе постоянный 401 при
 *     чередующихся ответах GET /session давал бы бесконечный цикл.
 */
export function createApiClient(options: {
  transport: Transport;
  baseUrl?: string;
}): ApiClient {
  const { transport, baseUrl = "/api" } = options;

  // CSRF-токен живёт только в замыкании: не в Storage, URL, состоянии React или журналах.
  let epoch = 0;
  let csrfToken: string | null = null;
  let identity: string | null = null;
  let state: SessionState = { status: "loading", epoch };
  let sessionRequest: { epoch: number; promise: Promise<Session> } | null =
    null;
  // И8: эпоха создана проверкой после 401. Пока не null, следующий 401
  // в этой эпохе проверку не запускает. Содержит «МЕТОД путь», получившие
  // 401; успешный ответ одного из них снимает предохранитель.
  let after401: Set<string> | null = null;
  const listeners = new Set<() => void>();

  function publish(next: SessionState) {
    state = next;
    for (const listener of [...listeners]) listener();
  }

  /** И2: новая эпоха. Состояние публикует вызывающий. */
  function beginEpoch() {
    epoch += 1;
    csrfToken = null;
    identity = null;
    sessionRequest = null;
    after401 = null;
  }

  function publishReady(session: Session): SessionView {
    csrfToken = session.csrfToken;
    identity = identityOf(session);
    const view = toView(session);
    publish({ status: "ready", epoch, session: view });
    return view;
  }

  /**
   * Ответ GET /session текущей эпохи. Новая эпоха, если сменилась личность
   * или сессия была недоступна (C2): данные, полученные без подтверждённой
   * сессии, могли принадлежать другому пользователю.
   */
  function acceptFetched(
    session: Session,
    onNewEpoch?: () => void,
  ): SessionView {
    if (
      state.status === "unavailable" ||
      (identity !== null && identity !== identityOf(session))
    ) {
      beginEpoch();
      onNewEpoch?.();
    }
    return publishReady(session);
  }

  function prepare(
    method: Method,
    path: ApiPath,
    body: JsonBody | FormData | undefined,
    query: QueryParams | undefined,
  ): Prepared {
    const headers = new Headers({ Accept: "application/json" });
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers.set("Content-Type", "application/json");
      payload = JSON.stringify(body);
    }
    return {
      url: `${baseUrl}${path}${buildQuery(query)}`,
      method,
      headers,
      body: payload,
    };
  }

  /** Передача в транспорт. С этого момента сервер мог получить запрос. */
  async function dispatch(
    prepared: Prepared,
    token: string | null,
    signal: AbortSignal | undefined,
  ): Promise<Response> {
    const mutation = prepared.method !== "GET";
    const headers = new Headers(prepared.headers);
    if (mutation && token) headers.set("X-CSRF-Token", token);
    try {
      return await transport(prepared.url, {
        method: prepared.method,
        headers,
        body: prepared.body,
        signal,
      });
    } catch (error) {
      if (isAbort(error, signal)) {
        if (mutation) throw new RequestAbortedError({ cause: error });
        throw error;
      }
      throw new NetworkError({ cause: error });
    }
  }

  /** Чтение тела. Отмена изменения после получения статуса — по статусу. */
  async function readBody(
    response: Response,
    signal: AbortSignal | undefined,
    mutation: boolean,
  ) {
    try {
      return await response.text();
    } catch (error) {
      if (isAbort(error, signal)) {
        if (!mutation) throw error;
        // Статус получен: отказ известен. Успех без тела — исход неизвестен.
        if (!response.ok)
          throw new ApiError(response.status, null, { cause: error });
        throw new RequestAbortedError({ cause: error });
      }
      // Статус получен, тело оборвалось (C6): отказ известен по статусу;
      // 502/503/504 без тела остаются с неизвестным исходом (ApiError).
      if (!response.ok)
        throw new ApiError(response.status, null, { cause: error });
      throw new NetworkError({ cause: error });
    }
  }

  async function toError(
    response: Response,
    signal: AbortSignal | undefined,
    mutation: boolean,
  ) {
    const body = parseJson(await readBody(response, signal, mutation));
    return new ApiError(response.status, isApiErrorBody(body) ? body : null);
  }

  async function parse<T>(
    response: Response,
    signal: AbortSignal | undefined,
    mutation: boolean,
  ): Promise<T> {
    if (!response.ok) throw await toError(response, signal, mutation);
    // Пустое тело допустимо только у 204. Пустой 200 — неожиданный ответ.
    if (response.status === 204) return undefined as T;
    const text = await readBody(response, signal, mutation);
    const value = parseJson(text);
    if (value === undefined) throw new ResponseFormatError(response.status);
    return value as T;
  }

  async function requestSession(): Promise<Session> {
    const response = await dispatch(
      prepare("GET", sessionPath, undefined, undefined),
      null,
      undefined,
    );
    const value = await parse<unknown>(response, undefined, false);
    const session = parseSession(value);
    if (!session) throw new ResponseFormatError(response.status);
    return session;
  }

  /** И7: запрос GET /session текущей эпохи, общий для её вызовов. */
  function currentSessionRequest() {
    if (sessionRequest?.epoch === epoch) return sessionRequest;
    const entry = { epoch, promise: requestSession() };
    const detach = () => {
      if (sessionRequest === entry) sessionRequest = null;
    };
    entry.promise.then(detach, detach);
    sessionRequest = entry;
    return entry;
  }

  /**
   * Проверка сессии в текущей эпохе (И5, И7). Если эпоха сменилась, пока шёл
   * запрос, любой его результат — успех или ошибка — даёт SessionChangedError
   * (C3). Сбой без готовой сессии: unavailable в той же эпохе. Сбой при
   * готовой сессии: новая эпоха и unavailable, только при resetIfReady (И6).
   * onNewEpoch вызывается, если эпоху сменила сама проверка.
   */
  async function checkSession(
    resetIfReady: boolean,
    onNewEpoch?: () => void,
  ): Promise<SessionView> {
    const entry = currentSessionRequest();
    let session: Session;
    try {
      session = await entry.promise;
    } catch (error) {
      if (entry.epoch !== epoch) throw new SessionChangedError();
      if (state.status !== "ready") {
        publish({ status: "unavailable", epoch, error: error as Error });
      } else if (resetIfReady) {
        beginEpoch();
        onNewEpoch?.();
        publish({ status: "unavailable", epoch, error: error as Error });
      }
      throw error;
    }
    if (entry.epoch !== epoch) throw new SessionChangedError();
    return acceptFetched(session, onNewEpoch);
  }

  /** Сессия текущей эпохи; если эпоху сменили во время запроса — следующей. */
  async function loadSession(): Promise<SessionView> {
    for (;;) {
      try {
        return await checkSession(false);
      } catch (error) {
        if (!(error instanceof SessionChangedError)) throw error;
        // C3: эпоху сменили, пока шёл запрос. Готовая сессия — ответ,
        // иначе дождаться запроса новой эпохи.
        if (state.status === "ready") return state.session;
      }
    }
  }

  async function refreshSession(): Promise<SessionView> {
    // Данные прежнего пользователя и его токен убираются до запроса:
    // если GET /session не удался, чужих данных уже нет (N1).
    beginEpoch();
    publish({ status: "loading", epoch });
    return loadSession();
  }

  async function request<T>(
    method: Method,
    path: ApiPath,
    body?: JsonBody | FormData,
    requestOptions?: RequestOptions,
  ): Promise<T> {
    const opEpoch = epoch; // И3: синхронно, до первого await.
    const signal = requestOptions?.signal;
    const mutation = method !== "GET";
    const key = `${method} ${path}`;
    const notSent = (cause: unknown) => new RequestNotSentError({ cause });

    let prepared: Prepared;
    try {
      prepared = prepare(method, path, body, requestOptions?.query);
    } catch (cause) {
      throw notSent(cause);
    }

    if (mutation && csrfToken === null) {
      try {
        await untilAborted(checkSession(false), signal);
      } catch (cause) {
        throw notSent(cause);
      }
    }
    // И4: перед первой передачей.
    if (epoch !== opEpoch) throw notSent(new SessionChangedError());
    if (mutation && signal?.aborted) throw notSent(abortReason(signal));

    const sentToken = csrfToken;
    let response = await dispatch(prepared, sentToken, signal);

    if (mutation && response.status === 403) {
      // API.md: при 403 на изменение перечитать сессию и обновить токен.
      // Повтор один, в той же эпохе и только с новым токеном: при прежнем
      // токене 403 означает нехватку прав, а не устаревший CSRF.
      const rejected = () => toError(response, signal, mutation);
      if (epoch !== opEpoch) throw await rejected();
      const refreshed = await checkSession(false).then(
        () => true,
        () => false,
      );
      // И4: перед повтором. Первая попытка ушла — ответ по её результату.
      if (
        !refreshed ||
        epoch !== opEpoch ||
        csrfToken === sentToken ||
        signal?.aborted
      )
        throw await rejected();
      response = await dispatch(prepared, csrfToken, signal);
    }

    if (response.status === 401 && !credentialRoutes.has(key)) {
      // Окончательный 401 после любой попытки: сессия могла истечь.
      // Сам запрос не повторяется. 401 прошлой эпохи ничего не меняет (И5).
      const error = await toError(response, signal, mutation);
      if (epoch === opEpoch) {
        if (after401) after401.add(key);
        else
          await checkSession(true, () => {
            after401 = new Set([key]);
          }).catch(() => undefined);
      }
      throw error;
    }

    const result = await parse<T>(response, signal, mutation);
    if (epoch !== opEpoch) throw new SessionChangedError();
    // Путь, получивший 401, теперь отвечает успешно: предохранитель снят.
    if (after401?.has(key)) after401 = null;
    return result;
  }

  return {
    get: (path, requestOptions) =>
      request("GET", path, undefined, requestOptions),
    post: (path, body, requestOptions) =>
      request("POST", path, body, requestOptions),
    put: (path, body, requestOptions) =>
      request("PUT", path, body, requestOptions),
    delete: (path, requestOptions) =>
      request("DELETE", path, undefined, requestOptions),
    loadSession,
    applySession(session) {
      const parsed = parseSession(session);
      if (!parsed) throw new ResponseFormatError(200);
      beginEpoch();
      return publishReady(parsed);
    },
    refreshSession,
    getSession: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
