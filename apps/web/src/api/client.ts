import {
  ApiError,
  NetworkError,
  RequestAbortedError,
  RequestNotSentError,
  ResponseFormatError,
  SessionChangedError,
  SessionNotConfirmedError,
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
  /**
   * Ручное восстановление (кнопка «Повторить» в MB-203): один GET /session
   * текущей эпохи, без повторов; объединяется с уже идущим запросом.
   * Успех снимает предохранитель после 401 (И8).
   */
  recheckSession(): Promise<SessionView>;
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

// OpenAPI format uuid: 8-4-4-4-12 шестнадцатеричных цифр, без требования версии.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// OpenAPI format date-time (RFC 3339): дата, T, время с секундами, пояс.
const dateTime =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/;

/** Date.parse принимает «1», «2026», 30 февраля и 24:00 — поэтому разбор по частям. */
function isDateTime(value: string): boolean {
  const m = dateTime.exec(value);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const daysInMonth = new Date(Date.UTC(year!, month!, 0)).getUTCDate();
  return (
    month! >= 1 &&
    month! <= 12 &&
    day! >= 1 &&
    day! <= daysInMonth &&
    hour! <= 23 &&
    minute! <= 59 &&
    second! <= 59 &&
    (m[9] === undefined || (Number(m[9]) <= 23 && Number(m[10]) <= 59))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Session по OpenAPI, собранная явно по полям схемы: лишние поля не
 * переносятся. Токен непустой, из видимых символов ASCII; expiresAt —
 * date-time по RFC 3339; user.id — uuid. Гость без user, role и interestsDone; у участника все три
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
    !isDateTime(expiresAt)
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
    !uuid.test(user.id) ||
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
    ? `user:${session.user?.id.toLowerCase() ?? ""}:${session.role ?? ""}`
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
 *     refreshSession, обнаруженной смене личности в ready и когда
 *     действующую сессию не удалось подтвердить. Подтверждение сессии из
 *     loading или unavailable и обновление токена у того же пользователя
 *     эпоху не меняют.
 * И2. Смена эпохи атомарна: токен и личность заменяются или обнуляются,
 *     запрос сессии прошлой эпохи отсоединяется, состояние публикуется.
 * И3. Операция запоминает эпоху синхронно при вызове.
 * И4. Эпоха сверяется после ожидания сессии, непосредственно перед
 *     передачей в транспорт: сменилась — RequestNotSentError, ничего не
 *     отправлено. Перед повтором эпоха сверяется снова: предыдущая попытка
 *     ушла — повтора нет, ошибка по её известному результату.
 * И5. Ответы, ошибки и 401 прошлой эпохи не меняют сессию и не запускают
 *     проверку.
 * И6. Сессию не удалось подтвердить: если она была ready — новая эпоха,
 *     токен обнулён, состояние unavailable (приватные данные были).
 *     Если готовой сессии не было, эпоха не меняется.
 * И7. Запрос GET /session объединяется только внутри своей эпохи; его
 *     поздний результат и finally не трогают следующую эпоху. Если эпоха
 *     сменилась, любой его исход — SessionChangedError.
 * И8. Эпоха, созданная проверкой после 401, — с предохранителем. 401 в ней
 *     тоже проверяет сессию: тот же пользователь — эпоха остаётся; другая
 *     личность или сбой — новая эпоха и конечное unavailable без токена.
 *     Цикл невозможен: в unavailable чтения идут без cookie (И9) и 401
 *     проверок не запускают. Выход: applySession, refreshSession,
 *     recheckSession (снимает предохранитель) или изменение, которое ждёт
 *     сессию (C2/D1).
 * И9. Пока сессия не подтверждена (loading, unavailable), чтения уходят
 *     без cookie (credentials: "omit"): сервер видит гостя, приватных
 *     данных нет (C2). GET /session и изменения — с cookie. 401 на запрос
 *     без cookie — обычный ApiError. После подтверждения SessionScope
 *     отменяет чтения в полёте и перезапрашивает данные с cookie, без
 *     перемонтирования: поздний гостевой ответ на экран не попадает.
 * И10. Изменение, вызванное в unavailable или во время выхода, после
 *     подтверждения сессии не отправляется: RequestNotSentError с
 *     SessionNotConfirmedError (D1). Исключения: вход и регистрация, а
 *     также запуск, когда сессия ещё ни разу не была известна.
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
  // И8: эпоха создана проверкой после 401.
  let guarded = false;
  // И10: сессия уже была подтверждена хотя бы раз (запуск закончился).
  let confirmedOnce = false;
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
    guarded = false;
  }

  function publishReady(session: Session): SessionView {
    csrfToken = session.csrfToken;
    identity = identityOf(session);
    confirmedOnce = true;
    const view = toView(session);
    publish({ status: "ready", epoch, session: view });
    return view;
  }

  /**
   * Ответ GET /session текущей эпохи. Другая личность в ready — новая
   * эпоха (И1). Для проверки после 401 эпоха получает предохранитель, а в
   * эпохе с предохранителем вторая смена личности даёт конечное
   * unavailable (И8).
   */
  function acceptFetched(session: Session, after401: boolean): SessionView {
    if (identity !== null && identity !== identityOf(session)) {
      const repeated = after401 && guarded;
      beginEpoch();
      guarded = after401;
      if (repeated) {
        const error = new SessionChangedError();
        publish({ status: "unavailable", epoch, error });
        throw error;
      }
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
    credentials: RequestCredentials,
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
        credentials,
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
    // 429: Retry-After в секундах (API.md). HTTP-дату и прочее не принимаем.
    const retryAfter = response.headers.get("Retry-After")?.trim() ?? "";
    const seconds = /^\d+$/.test(retryAfter) ? Number(retryAfter) : 0;
    return new ApiError(
      response.status,
      isApiErrorBody(body) ? body : null,
      response.status === 429 && seconds >= 1
        ? { retryAfterSeconds: seconds }
        : undefined,
    );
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
      "same-origin",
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
   * готовой сессии после 401: новая эпоха и unavailable (И6, И8).
   */
  async function checkSession(after401: boolean): Promise<SessionView> {
    const entry = currentSessionRequest();
    let session: Session;
    try {
      session = await entry.promise;
    } catch (error) {
      if (entry.epoch !== epoch) throw new SessionChangedError();
      if (state.status !== "ready") {
        publish({ status: "unavailable", epoch, error: error as Error });
      } else if (after401) {
        beginEpoch();
        guarded = true;
        publish({ status: "unavailable", epoch, error: error as Error });
      }
      throw error;
    }
    if (entry.epoch !== epoch) throw new SessionChangedError();
    return acceptFetched(session, after401);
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

  /** Ручная перепроверка: один GET /session текущей эпохи, без повторов. */
  async function recheckSession(): Promise<SessionView> {
    try {
      const view = await checkSession(false);
      guarded = false;
      return view;
    } catch (error) {
      if (error instanceof SessionChangedError && state.status === "ready")
        return state.session;
      throw error;
    }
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
    // И10: вызвано без подтверждённой сессии (не при запуске).
    const unconfirmed =
      state.status === "unavailable" ||
      (state.status === "loading" && confirmedOnce);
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
      // И4: подписчики состояния могли синхронно сменить сессию
      // (applySession) между ответом GET /session и этой строкой.
      if (epoch !== opEpoch) throw notSent(new SessionChangedError());
      if (unconfirmed && !credentialRoutes.has(key))
        throw notSent(new SessionNotConfirmedError());
    }
    if (mutation && signal?.aborted) throw notSent(abortReason(signal));

    const sentToken = csrfToken;
    // И9: без подтверждённой сессии чтение идёт без cookie.
    const withCookie = mutation || state.status === "ready";
    let response = await dispatch(
      prepared,
      sentToken,
      signal,
      withCookie ? "same-origin" : "omit",
    );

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
      response = await dispatch(prepared, csrfToken, signal, "same-origin");
    }

    if (response.status === 401 && withCookie && !credentialRoutes.has(key)) {
      // Окончательный 401 после любой попытки: сессия могла истечь.
      // Сам запрос не повторяется. 401 прошлой эпохи ничего не меняет (И5),
      // 401 без cookie — обычная ошибка (И9).
      const error = await toError(response, signal, mutation);
      if (epoch === opEpoch) await checkSession(true).catch(() => undefined);
      throw error;
    }

    const result = await parse<T>(response, signal, mutation);
    if (epoch !== opEpoch) throw new SessionChangedError();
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
    recheckSession,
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
