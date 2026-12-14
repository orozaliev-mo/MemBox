import {
  ApiError,
  NetworkError,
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

export type SessionState =
  | { status: "loading" }
  | { status: "ready"; session: SessionView }
  | { status: "unavailable"; error: ApiClientError | Error };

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

  /** GET /session при запуске. Параллельные вызовы делят один запрос. */
  loadSession(): Promise<SessionView>;
  /** Ответ POST /session или POST /accounts (формы MB-203). Всегда сбрасывает приватные данные. */
  applySession(session: Session): SessionView;
  /** После DELETE /session: открыть гостевую сессию. Всегда сбрасывает приватные данные. */
  refreshSession(): Promise<SessionView>;
  /** Текущее состояние сессии, стабильный объект для useSyncExternalStore. */
  getSession(): SessionState;
  /** Изменение состояния сессии. */
  subscribe(listener: () => void): () => void;
  /** Смена пользователя: данные прежнего не должны оставаться в кеше. */
  onPrivateDataReset(listener: () => void): () => void;
}

type Method = "GET" | "POST" | "PUT" | "DELETE";

// 401 на этих маршрутах означает неверные данные входа, а не истёкшую сессию.
const credentialRoutes = new Set(["POST /session", "POST /accounts"]);

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return (
    signal?.aborted === true ||
    (error instanceof DOMException && error.name === "AbortError")
  );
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

function isSession(value: unknown): value is Session {
  if (!value || typeof value !== "object") return false;
  const session = value as Record<string, unknown>;
  return (
    typeof session.authenticated === "boolean" &&
    typeof session.csrfToken === "string" &&
    typeof session.expiresAt === "string"
  );
}

/** Кто пользователь: смена этого значения требует очистки приватного кеша. */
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

export function createApiClient(options: {
  transport: Transport;
  baseUrl?: string;
}): ApiClient {
  const { transport, baseUrl = "/api" } = options;

  // CSRF-токен живёт только в замыкании: не в Storage, URL, состоянии React или журналах.
  let csrfToken: string | null = null;
  let identity: string | null = null;
  let generation = 0;
  let state: SessionState = { status: "loading" };
  // Версия сессии растёт при каждом применении сессии и при начале выхода.
  // Ответ GET /session, начатый при старой версии, устарел и не применяется.
  let sessionVersion = 0;
  let sessionRequest: { promise: Promise<Session>; version: number } | null =
    null;
  const listeners = new Set<() => void>();
  const resetListeners = new Set<() => void>();

  function setState(next: SessionState) {
    state = next;
    for (const listener of [...listeners]) listener();
  }

  function setSession(session: Session, forceReset: boolean): SessionView {
    const nextIdentity = identityOf(session);
    const changed = identity !== null && identity !== nextIdentity;
    csrfToken = session.csrfToken;
    identity = nextIdentity;
    sessionVersion += 1;
    if (forceReset || changed) {
      generation += 1;
      for (const listener of [...resetListeners]) listener();
    }
    const view = toView(session);
    setState({ status: "ready", session: view });
    return view;
  }

  async function send(
    method: Method,
    path: ApiPath,
    body: JsonBody | FormData | undefined,
    requestOptions: RequestOptions | undefined,
    token: string | null,
  ): Promise<Response> {
    const headers = new Headers({ Accept: "application/json" });
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers.set("Content-Type", "application/json");
      payload = JSON.stringify(body);
    }
    if (method !== "GET" && token) headers.set("X-CSRF-Token", token);
    const signal = requestOptions?.signal;
    try {
      return await transport(
        `${baseUrl}${path}${buildQuery(requestOptions?.query)}`,
        { method, headers, body: payload, signal },
      );
    } catch (error) {
      if (isAbort(error, signal)) throw error;
      throw new NetworkError({ cause: error });
    }
  }

  async function readBody(response: Response, signal?: AbortSignal) {
    try {
      return await response.text();
    } catch (error) {
      if (isAbort(error, signal)) throw error;
      throw new NetworkError({ cause: error });
    }
  }

  async function toError(response: Response, signal?: AbortSignal) {
    const body = parseJson(await readBody(response, signal));
    return new ApiError(response.status, isApiErrorBody(body) ? body : null);
  }

  async function parse<T>(
    response: Response,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!response.ok) throw await toError(response, signal);
    // Пустое тело допустимо только у 204. Пустой 200 — неожиданный ответ.
    if (response.status === 204) return undefined as T;
    const text = await readBody(response, signal);
    if (text.trim() === "") throw new ResponseFormatError(response.status);
    const value = parseJson(text);
    if (value === undefined) throw new ResponseFormatError(response.status);
    return value as T;
  }

  async function requestSession(): Promise<Session> {
    const response = await send("GET", sessionPath, undefined, undefined, null);
    const value = await parse<unknown>(response);
    if (!isSession(value)) throw new ResponseFormatError(response.status);
    return value;
  }

  /** Один запрос GET /session на всех: параллельные вызовы ждут тот же промис. */
  function sharedSessionRequest() {
    if (!sessionRequest) {
      const entry = {
        version: sessionVersion,
        promise: requestSession().finally(() => {
          if (sessionRequest === entry) sessionRequest = null;
        }),
      };
      sessionRequest = entry;
    }
    return sessionRequest;
  }

  function currentView(): SessionView {
    if (state.status === "ready") return state.session;
    throw new SessionChangedError();
  }

  async function loadSession(): Promise<SessionView> {
    const request = sharedSessionRequest();
    try {
      const session = await request.promise;
      // Пока шёл запрос, применили более новую сессию (вход, выход или
      // другой ответ): этот ответ устарел и не перезаписывает её.
      if (request.version !== sessionVersion) return currentView();
      return setSession(session, false);
    } catch (error) {
      // До первой успешной загрузки отмечаем сессию недоступной (например, 404 до MB-102).
      if (state.status !== "ready" && request.version === sessionVersion)
        setState({ status: "unavailable", error: error as Error });
      throw error;
    }
  }

  /**
   * Перечитывает сессию после входа или выхода. Данные прежнего пользователя
   * и его CSRF-токен убираются до запроса: если GET /session не удался,
   * экран и кэш уже не показывают чужие данные, а следующее изменение
   * сначала загрузит сессию. Свой ответ применяется, только если за время
   * запроса сессию не сменили (applySession или другой refreshSession).
   */
  async function refreshSession(): Promise<SessionView> {
    csrfToken = null;
    identity = null;
    sessionVersion += 1;
    generation += 1;
    for (const listener of [...resetListeners]) listener();
    setState({ status: "loading" });
    const version = sessionVersion;
    const entry = { version, promise: requestSession() };
    sessionRequest = entry;
    try {
      const session = await entry.promise;
      if (version !== sessionVersion) return currentView();
      return setSession(session, false);
    } catch (error) {
      if (version === sessionVersion)
        setState({ status: "unavailable", error: error as Error });
      throw error;
    } finally {
      if (sessionRequest === entry) sessionRequest = null;
    }
  }

  async function request<T>(
    method: Method,
    path: ApiPath,
    body?: JsonBody | FormData,
    requestOptions?: RequestOptions,
  ): Promise<T> {
    const signal = requestOptions?.signal;
    const mutation = method !== "GET";
    if (mutation && csrfToken === null) {
      // Ошибка до отправки — известный отказ: на сервер изменение не уходило.
      try {
        await loadSession();
      } catch (cause) {
        throw new RequestNotSentError({ cause });
      }
    }
    const startedIn = generation;

    const sentToken = csrfToken;
    let response = await send(method, path, body, requestOptions, sentToken);

    if (mutation && response.status === 403) {
      // API.md: при 403 на изменение перечитать сессию и обновить токен.
      // Повтор ровно один, для того же пользователя и только с новым токеном:
      // при прежнем токене 403 означает нехватку прав, а не устаревший CSRF.
      const before = identity;
      const refreshed = await loadSession().then(
        () => true,
        () => false,
      );
      if (!refreshed || identity !== before || csrfToken === sentToken)
        throw await toError(response, signal);
      response = await send(method, path, body, requestOptions, csrfToken);
    } else if (
      response.status === 401 &&
      !credentialRoutes.has(`${method} ${path}`)
    ) {
      // Сессия могла истечь: перечитать её, сам запрос не повторять.
      const error = await toError(response, signal);
      await loadSession().catch(() => undefined);
      throw error;
    }

    const result = await parse<T>(response, signal);
    if (generation !== startedIn) throw new SessionChangedError();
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
      if (!isSession(session)) throw new ResponseFormatError(200);
      return setSession(session, true);
    },
    refreshSession,
    getSession: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onPrivateDataReset(listener) {
      resetListeners.add(listener);
      return () => resetListeners.delete(listener);
    },
  };
}
