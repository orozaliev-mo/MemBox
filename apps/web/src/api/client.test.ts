// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiPath } from "./apiPath";
import { onSessionReset } from "../test/sessionReset";
import { createApiClient } from "./client";
import {
  ApiClientError,
  ApiError,
  NetworkError,
  RequestNotSentError,
  ResponseFormatError,
  SessionChangedError,
  SessionNotConfirmedError,
  isOutcomeUnknown,
} from "./errors";
import {
  createMockTransport,
  empty,
  guestSession,
  json,
  memberSession,
  networkFailure,
  text,
  type TransportCall,
} from "../test/mockTransport";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const isSession = (c: TransportCall) =>
  c.url === "/api/session" && c.method === "GET";
const forbidden = () =>
  json(403, {
    code: "FORBIDDEN",
    message: "Недостаточно прав или неверный CSRF-токен.",
  });

describe("CSRF", () => {
  it("токен из GET /session уходит в POST, PUT и DELETE, включая multipart, и не уходит в GET", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession("t-1")) : empty(204),
    );
    const api = createApiClient({ transport });
    await api.loadSession();

    await api.get(apiPath`/posts/1`);
    await api.post(apiPath`/views`, { postIds: [] });
    await api.put(apiPath`/me/saved/1`);
    await api.delete(apiPath`/me/saved/1`);
    const form = new FormData();
    form.append("metadata", "{}");
    await api.post(apiPath`/posts`, form);

    const byMethod = (m: string) =>
      calls.filter((c) => c.method === m && !isSession(c));
    expect(byMethod("GET").map((c) => c.headers.get("X-CSRF-Token"))).toEqual([
      null,
    ]);
    for (const c of [
      ...byMethod("POST"),
      ...byMethod("PUT"),
      ...byMethod("DELETE"),
    ])
      expect(c.headers.get("X-CSRF-Token")).toBe("t-1");
    expect(calls).toHaveLength(6);
  });

  it("JSON отправляется с Content-Type, у FormData заголовок ставит браузер", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession()) : empty(204),
    );
    const api = createApiClient({ transport });
    await api.post(apiPath`/views`, { postIds: ["a"] });
    await api.post(apiPath`/posts`, new FormData());
    const [jsonCall, formCall] = calls.filter((c) => !isSession(c)) as [
      TransportCall,
      TransportCall,
    ];
    expect(jsonCall.headers.get("Content-Type")).toBe("application/json");
    expect(jsonCall.body).toBe('{"postIds":["a"]}');
    expect(formCall.headers.get("Content-Type")).toBeNull();
    expect(formCall.body).toBeInstanceOf(FormData);
  });

  it("без загруженной сессии изменение сначала получает токен", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession("lazy")) : empty(204),
    );
    const api = createApiClient({ transport });
    await api.put(apiPath`/me/like/1`);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/session",
      "PUT /api/me/like/1",
    ]);
    expect(calls[1]!.headers.get("X-CSRF-Token")).toBe("lazy");
  });

  it("токен не попадает в Storage, URL, ответ сессии и текст ошибок", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, memberSession("secret-token")) : forbidden(),
    );
    const api = createApiClient({ transport });
    const session = await api.loadSession();
    const error = await api
      .post(apiPath`/me/collections`, { name: "x" })
      .catch((e) => e);

    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(calls.some((c) => c.url.includes("secret-token"))).toBe(false);
    expect(JSON.stringify(session)).not.toContain("secret-token");
    expect(JSON.stringify(api.getSession())).not.toContain("secret-token");
    expect(String(error) + JSON.stringify(error)).not.toContain("secret-token");
  });
});

describe("403 на изменение", () => {
  it("перечитывает сессию и повторяет изменение один раз с новым токеном", async () => {
    let token = "old";
    const { transport, calls } = createMockTransport((call, attempt) => {
      if (isSession(call)) return json(200, memberSession(token));
      if (attempt === 0) {
        token = "new";
        return forbidden();
      }
      return empty(204);
    });
    const api = createApiClient({ transport });
    await api.loadSession();
    await expect(api.put(apiPath`/me/saved/1`)).resolves.toBeUndefined();
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.headers.get("X-CSRF-Token"))).toEqual([
      "old",
      "new",
    ]);
    expect(calls.filter(isSession)).toHaveLength(2);
  });

  it("второй 403 отдаётся вызывающему: ровно две попытки изменения", async () => {
    let sessions = 0;
    const { transport, calls } = createMockTransport((call) => {
      if (!isSession(call)) return forbidden();
      sessions += 1;
      return json(200, memberSession(`token-${sessions}`));
    });
    const api = createApiClient({ transport });
    await api.loadSession();
    const error = await api
      .delete(apiPath`/me/like/1`)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 403,
      code: "FORBIDDEN",
      outcome: "rejected",
    });
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(2);
    expect(calls.filter(isSession)).toHaveLength(2);
  });

  it("R4: если токен после перечитывания не изменился, повтора нет", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, memberSession("same")) : forbidden(),
    );
    const api = createApiClient({ transport });
    await api.loadSession();
    await expect(api.put(apiPath`/me/saved/1`)).rejects.toMatchObject({
      status: 403,
    });
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    // Один GET /session при запуске и один после 403.
    expect(calls.filter(isSession)).toHaveLength(2);
  });

  it("если после перечитывания сессии пользователь сменился, повтора нет", async () => {
    let sessions = 0;
    const { transport, calls } = createMockTransport((call) => {
      if (!isSession(call)) return forbidden();
      sessions += 1;
      return json(
        200,
        sessions === 1
          ? memberSession("a", "00000000-0000-4000-8000-0000000000aa")
          : memberSession("b", "00000000-0000-4000-8000-0000000000bb"),
      );
    });
    const api = createApiClient({ transport });
    const resets = vi.fn();
    onSessionReset(api, resets);
    await api.loadSession();
    await expect(api.put(apiPath`/me/saved/1`)).rejects.toMatchObject({
      status: 403,
    });
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    expect(resets).toHaveBeenCalledTimes(1);
  });

  it("GET с 403 не повторяется и сессию не перечитывает", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, memberSession()) : forbidden(),
    );
    const api = createApiClient({ transport });
    await api.loadSession();
    await expect(api.get(apiPath`/moderation/reports`)).rejects.toMatchObject({
      status: 403,
    });
    expect(calls).toHaveLength(2);
  });

  it("параллельные изменения с 403 перечитывают сессию одним запросом", async () => {
    let token = "old";
    let resolveSession: (() => void) | undefined;
    const { transport, calls } = createMockTransport((call, attempt) => {
      if (isSession(call)) {
        if (calls.filter(isSession).length === 1)
          return json(200, memberSession(token));
        // Второй запрос сессии отвечает не сразу: оба изменения успевают получить 403.
        return new Promise<Response>((resolve) => {
          resolveSession = () => resolve(json(200, memberSession(token)));
        });
      }
      if (attempt === 0) {
        token = "new";
        return forbidden();
      }
      return empty(204);
    });
    const api = createApiClient({ transport });
    await api.loadSession();
    const both = Promise.all([
      api.put(apiPath`/me/saved/1`),
      api.put(apiPath`/me/like/1`),
    ]);
    await vi.waitFor(() => expect(resolveSession).toBeDefined());
    await new Promise((r) => setTimeout(r, 0));
    resolveSession?.();
    await both;
    expect(calls.filter(isSession)).toHaveLength(2);
    expect(calls.filter((c) => c.url === "/api/me/saved/1")).toHaveLength(2);
    expect(calls.filter((c) => c.url === "/api/me/like/1")).toHaveLength(2);
  });

  it("параллельные изменения без токена получают сессию одним запросом", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession()) : empty(204),
    );
    const api = createApiClient({ transport });
    await Promise.all([
      api.put(apiPath`/me/saved/1`),
      api.put(apiPath`/me/like/1`),
      api.post(apiPath`/views`, {}),
    ]);
    expect(calls.filter(isSession)).toHaveLength(1);
  });
});

describe("401", () => {
  it("на /me при участнике: запрос не повторяется, сессия перечитана, приватные данные сброшены", async () => {
    let sessions = 0;
    const { transport, calls } = createMockTransport((call) => {
      if (isSession(call)) {
        sessions += 1;
        return json(200, sessions === 1 ? memberSession() : guestSession());
      }
      return json(401, {
        code: "AUTH_REQUIRED",
        message: "Требуется вход или новая сессия.",
      });
    });
    const api = createApiClient({ transport });
    const resets = vi.fn();
    onSessionReset(api, resets);
    await api.loadSession();
    await expect(api.get(apiPath`/me/saved`)).rejects.toMatchObject({
      status: 401,
      code: "AUTH_REQUIRED",
    });
    expect(calls.filter((c) => c.url === "/api/me/saved")).toHaveLength(1);
    expect(calls.filter(isSession)).toHaveLength(2);
    expect(resets).toHaveBeenCalledTimes(1);
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { authenticated: false },
    });
  });

  it("на POST /session и POST /accounts — неверные данные: сессия не перечитывается", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call)
        ? json(200, guestSession())
        : json(401, {
            code: "AUTH_REQUIRED",
            message: "Неверная почта или пароль.",
          }),
    );
    const api = createApiClient({ transport });
    await api.loadSession();
    await expect(
      api.post(apiPath`/session`, { email: "a", password: "b" }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(api.post(apiPath`/accounts`, {})).rejects.toMatchObject({
      status: 401,
    });
    expect(calls.filter(isSession)).toHaveLength(1);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
  });
});

describe("ответы и ошибки", () => {
  const withReply = (reply: () => Response | Error) =>
    createApiClient({
      transport: createMockTransport((call) =>
        isSession(call) ? json(200, guestSession()) : reply(),
      ).transport,
    });

  it("разбирает тело Error: status, code, message, field", async () => {
    const api = withReply(() =>
      json(422, {
        code: "INVALID_DATA",
        message: "Укажите источник.",
        field: "metadata.source",
      }),
    );
    const error = await api
      .post(apiPath`/posts`, new FormData())
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({
      status: 422,
      code: "INVALID_DATA",
      message: "Укажите источник.",
      field: "metadata.source",
      outcome: "rejected",
    });
    expect(isOutcomeUnknown(error)).toBe(false);
  });

  it("204 возвращает undefined без разбора JSON", async () => {
    expect(
      await withReply(() => empty(204)).put(apiPath`/me/like/1`),
    ).toBeUndefined();
  });

  it("R6: пустое тело при 200 — ResponseFormatError с неизвестным исходом", async () => {
    for (const reply of [
      () => text(200, "", "application/json"),
      () => empty(200),
    ]) {
      const error = await withReply(reply)
        .get(apiPath`/x`)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ResponseFormatError);
      expect(isOutcomeUnknown(error)).toBe(true);
    }
  });

  it("успешный JSON возвращается как данные", async () => {
    const api = withReply(() => json(200, { id: "p1" }));
    expect(await api.get(apiPath`/posts/p1`)).toEqual({ id: "p1" });
  });

  it("ошибка без тела по схеме Error становится понятной ApiError", async () => {
    const error = await withReply(() => text(500, "<h1>Internal</h1>"))
      .get(apiPath`/x`)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 500,
      code: "UNEXPECTED_RESPONSE",
      outcome: "rejected",
    });
    expect((error as Error).message).toContain("500");
  });

  it.each([502, 503, 504])(
    "%i без тела Error — исход неизвестен",
    async (status) => {
      const error = await withReply(() => text(status, "Bad gateway"))
        .post(apiPath`/posts`, new FormData())
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ status, outcome: "unknown" });
      expect(isOutcomeUnknown(error)).toBe(true);
    },
  );

  it("5xx с телом по схеме Error — обычный отказ", async () => {
    const error = await withReply(() =>
      json(503, { code: "INTERNAL_ERROR", message: "Внутренняя ошибка." }),
    )
      .get(apiPath`/x`)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "INTERNAL_ERROR",
      outcome: "rejected",
    });
    expect(isOutcomeUnknown(error)).toBe(false);
  });

  it("сетевой сбой — отдельный тип с неизвестным исходом", async () => {
    const error = await withReply(networkFailure)
      .post(apiPath`/me/collections`, { name: "x" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect(error).not.toBeInstanceOf(ApiError);
    expect(isOutcomeUnknown(error)).toBe(true);
  });

  it("успешный ответ, который нельзя прочитать, — ResponseFormatError", async () => {
    const error = await withReply(() => text(200, "<html></html>"))
      .get(apiPath`/x`)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ResponseFormatError);
    expect(isOutcomeUnknown(error)).toBe(true);
  });

  it("isOutcomeUnknown ложна для посторонних значений", () => {
    expect(isOutcomeUnknown(new Error("x"))).toBe(false);
    expect(isOutcomeUnknown(undefined)).toBe(false);
  });
});

describe("адрес и параметры", () => {
  it("кодирует query: # становится %23, undefined пропускается", async () => {
    const { transport, calls } = createMockTransport(() => json(200, {}));
    const api = createApiClient({ transport });
    await api.get(apiPath`/search`, {
      query: { q: "#созвон", categoryId: undefined, limit: 20 },
    });
    expect(calls[0]!.url).toBe(
      `/api/search?q=%23${encodeURIComponent("созвон")}&limit=20`,
    );
    expect(calls[0]!.url).not.toContain("categoryId");
  });

  it("передаёт AbortSignal в транспорт и пробрасывает отмену как есть", async () => {
    const controller = new AbortController();
    const { transport, calls } = createMockTransport((call) => {
      return new Promise<Response>((_resolve, reject) => {
        call.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    });
    const api = createApiClient({ transport });
    const pending = api.get(apiPath`/posts/1`, { signal: controller.signal });
    controller.abort();
    const error = await pending.catch((e: unknown) => e);
    expect(calls[0]!.signal).toBe(controller.signal);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
    expect(error).not.toBeInstanceOf(NetworkError);
  });
});

describe("сессия", () => {
  it("состояние: загрузка, затем данные без токена", async () => {
    const { transport } = createMockTransport(() =>
      json(200, memberSession("tok")),
    );
    const api = createApiClient({ transport });
    expect(api.getSession()).toEqual({ status: "loading", epoch: 0 });
    const view = await api.loadSession();
    expect(view).not.toHaveProperty("csrfToken");
    expect(api.getSession()).toEqual({
      status: "ready",
      epoch: 0,
      session: view,
    });
  });

  it("404 до появления маршрута сессии: состояние unavailable, без повторов", async () => {
    const { transport, calls } = createMockTransport(() =>
      json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." }),
    );
    const api = createApiClient({ transport });
    await expect(api.loadSession()).rejects.toMatchObject({ status: 404 });
    expect(api.getSession()).toMatchObject({ status: "unavailable" });
    expect(calls).toHaveLength(1);
  });

  it("ответ сессии не по схеме — ResponseFormatError", async () => {
    const { transport } = createMockTransport(() =>
      json(200, { status: "ok" }),
    );
    const api = createApiClient({ transport });
    await expect(api.loadSession()).rejects.toBeInstanceOf(ResponseFormatError);
  });

  it("applySession и refreshSession всегда сбрасывают приватные данные", async () => {
    const { transport } = createMockTransport(() => json(200, guestSession()));
    const api = createApiClient({ transport });
    const resets = vi.fn();
    onSessionReset(api, resets);
    await api.loadSession();
    expect(resets).not.toHaveBeenCalled();
    api.applySession(memberSession());
    expect(resets).toHaveBeenCalledTimes(1);
    await api.refreshSession();
    expect(resets).toHaveBeenCalledTimes(2);
  });

  it("обновление токена у того же пользователя приватные данные не сбрасывает", async () => {
    let token = "a";
    const { transport } = createMockTransport((call, attempt) => {
      if (isSession(call)) return json(200, memberSession(token));
      if (attempt === 0) {
        token = "b";
        return forbidden();
      }
      return empty(204);
    });
    const api = createApiClient({ transport });
    const resets = vi.fn();
    onSessionReset(api, resets);
    await api.loadSession();
    await api.put(apiPath`/me/like/1`);
    expect(resets).not.toHaveBeenCalled();
  });

  it("ответ на запрос, начатый до смены пользователя, отклоняется", async () => {
    let release: ((r: Response) => void) | undefined;
    const { transport } = createMockTransport((call) =>
      isSession(call)
        ? json(200, guestSession())
        : new Promise<Response>((resolve) => {
            release = resolve;
          }),
    );
    const api = createApiClient({ transport });
    await api.loadSession();
    const pending = api.get(apiPath`/me/saved`);
    await vi.waitFor(() => expect(release).toBeDefined());
    api.applySession(memberSession());
    release?.(json(200, { items: ["чужое"] }));
    const error = await pending.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SessionChangedError);
  });

  it("R2: устаревший ответ GET /session не перезаписывает более новую сессию", async () => {
    let sessionCalls = 0;
    let releaseStale: (() => void) | undefined;
    const { transport, calls } = createMockTransport((call) => {
      if (isSession(call)) {
        sessionCalls += 1;
        if (sessionCalls === 1) return json(200, memberSession("m-1"));
        // Перечитывание после 401 отвечает гостем, но уже после входа.
        return new Promise<Response>((resolve) => {
          releaseStale = () => resolve(json(200, guestSession("stale-guest")));
        });
      }
      if (call.url === "/api/me/saved")
        return json(401, { code: "AUTH_REQUIRED", message: "Требуется вход." });
      return empty(204);
    });
    const api = createApiClient({ transport });
    const resets = vi.fn();
    onSessionReset(api, resets);
    await api.loadSession();
    const failed = api.get(apiPath`/me/saved`).catch((e: unknown) => e);
    await vi.waitFor(() => expect(releaseStale).toBeDefined());
    api.applySession(
      memberSession("m-2", "00000000-0000-4000-8000-0000000000cc"),
    );
    expect(resets).toHaveBeenCalledTimes(1);
    releaseStale?.();
    await failed;
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: {
        authenticated: true,
        user: { id: "00000000-0000-4000-8000-0000000000cc" },
      },
    });
    expect(resets).toHaveBeenCalledTimes(1);
    await api.put(apiPath`/me/like/1`);
    expect(calls.at(-1)?.headers.get("X-CSRF-Token")).toBe("m-2");
  });

  it("R2: refreshSession применяет собственный ответ, а не старый запрос в полёте", async () => {
    let sessionCalls = 0;
    let releaseOld: (() => void) | undefined;
    const { transport } = createMockTransport(() => {
      sessionCalls += 1;
      if (sessionCalls === 1)
        return new Promise<Response>((resolve) => {
          releaseOld = () => resolve(json(200, memberSession("old-member")));
        });
      return json(200, guestSession("after-logout"));
    });
    const api = createApiClient({ transport });
    const oldLoad = api.loadSession();
    await vi.waitFor(() => expect(releaseOld).toBeDefined());
    const view = await api.refreshSession();
    expect(view).toMatchObject({ authenticated: false });
    releaseOld?.();
    await oldLoad;
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { authenticated: false },
    });
  });

  it("N2: поздний ответ refreshSession не перезаписывает вход нового пользователя", async () => {
    let releaseGuest: (() => void) | undefined;
    const { transport, calls } = createMockTransport((call) => {
      if (isSession(call))
        return new Promise<Response>((resolve) => {
          releaseGuest = () => resolve(json(200, guestSession("late-guest")));
        });
      return empty(204);
    });
    const api = createApiClient({ transport });
    api.applySession(memberSession("alice-token"));
    const refreshing = api.refreshSession();
    await vi.waitFor(() => expect(releaseGuest).toBeDefined());
    api.applySession(
      memberSession("bob-token", "00000000-0000-4000-8000-0000000000b2"),
    );
    releaseGuest?.();
    await refreshing.catch(() => undefined);
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { user: { id: "00000000-0000-4000-8000-0000000000b2" } },
    });
    await api.put(apiPath`/me/like/${"1"}`);
    expect(calls.at(-1)?.headers.get("X-CSRF-Token")).toBe("bob-token");
  });

  it("R3: смена роли при том же пользователе сбрасывает приватные данные", async () => {
    const moderator = { ...memberSession(), role: "moderator" as const };
    // Сервер сообщает роль при каждом перечитывании: member → moderator → member.
    const { transport } = createMockTransport((_call, attempt) =>
      json(200, attempt === 1 ? moderator : memberSession()),
    );
    const api = createApiClient({ transport });
    const resets = vi.fn();
    onSessionReset(api, resets);
    await api.loadSession();
    expect(resets).not.toHaveBeenCalled();
    await api.loadSession();
    expect(resets).toHaveBeenCalledTimes(1);
    await api.loadSession();
    expect(resets).toHaveBeenCalledTimes(2);
  });

  it("подписчики узнают об изменении состояния", async () => {
    const { transport } = createMockTransport(() => json(200, guestSession()));
    const api = createApiClient({ transport });
    const listener = vi.fn();
    const unsubscribe = api.subscribe(listener);
    await api.loadSession();
    expect(listener).toHaveBeenCalled();
    unsubscribe();
    listener.mockClear();
    api.applySession(memberSession());
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("M1: исход неизвестен, только если изменение передано в транспорт", () => {
  const isProtected = (c: TransportCall) => c.url === "/api/me/like/1";

  it("изменение ждёт loadSession, начинается выход — отказ без запроса к защищённому пути", async () => {
    const releases: Array<() => void> = [];
    const { transport, calls } = createMockTransport((call) => {
      if (isSession(call))
        return new Promise<Response>((resolve) => {
          releases.push(() => resolve(json(200, guestSession("t"))));
        });
      return empty(204);
    });
    const api = createApiClient({ transport });
    const mutation = api.put(apiPath`/me/like/1`).catch((e: unknown) => e);
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    // Выход начался, пока изменение ждало сессию.
    const refreshing = api.refreshSession();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases[0]?.();
    const error = await mutation;
    releases[1]?.();
    await refreshing;

    expect(isOutcomeUnknown(error)).toBe(false);
    expect(error).toMatchObject({
      name: "RequestNotSentError",
      outcome: "rejected",
    });
    expect((error as Error).cause).toBeInstanceOf(SessionChangedError);
    expect(calls.filter(isProtected)).toHaveLength(0);
  });

  it("предварительный GET /session падает с сетевой ошибкой — отказ без запроса к защищённому пути", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? networkFailure() : empty(204),
    );
    const api = createApiClient({ transport });
    const error = await api.put(apiPath`/me/like/1`).catch((e: unknown) => e);

    expect(isOutcomeUnknown(error)).toBe(false);
    expect(error).toMatchObject({
      name: "RequestNotSentError",
      outcome: "rejected",
    });
    expect((error as Error).cause).toBeInstanceOf(NetworkError);
    expect(calls.filter(isSession)).toHaveLength(1);
    expect(calls.filter(isProtected)).toHaveLength(0);
  });

  it("контроль: изменение ушло в транспорт и получило сетевой сбой — исход неизвестен", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession("t")) : networkFailure(),
    );
    const api = createApiClient({ transport });
    const error = await api.put(apiPath`/me/like/1`).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(NetworkError);
    expect(isOutcomeUnknown(error)).toBe(true);
    expect(calls.filter(isProtected)).toHaveLength(1);
  });
});

// ── Повторное ревью тимлида: TL-1…TL-7 ────────────────────────────────

const ALICE = "00000000-0000-4000-8000-0000000000a1";
const BOB = "00000000-0000-4000-8000-0000000000b2";
const authRequired = () =>
  json(401, { code: "AUTH_REQUIRED", message: "Требуется вход." });
const isCollections = (c: TransportCall) =>
  c.url === "/api/me/collections" && c.method === "POST";
const isLike = (c: TransportCall) => c.url === "/api/me/like/1";
/** Отложенный ответ: тест сам решает, когда он придёт. */
function deferred<T = Response>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("TL-1: повтор после 403 только в той сессии, где началось изменение", () => {
  it.each([
    [
      "вход другого пользователя (Bob)",
      memberSession("bob-token", BOB),
      memberSession("bob-token-2", BOB),
    ],
    [
      "повторный вход в тот же аккаунт с новой сессией",
      memberSession("alice-token-2", ALICE),
      memberSession("alice-token-3", ALICE),
    ],
  ])(
    "%s до ответа 403: один POST, без GET /session и без повтора",
    async (_name, next, serverSession) => {
      const answer403 = deferred();
      const { transport, calls } = createMockTransport((call) => {
        if (isSession(call)) return json(200, serverSession);
        return answer403.promise;
      });
      const api = createApiClient({ transport });
      api.applySession(memberSession("alice-token", ALICE));
      const creating = api
        .post(apiPath`/me/collections`, { name: "Коты" })
        .catch((e: unknown) => e);
      await vi.waitFor(() =>
        expect(calls.filter(isCollections)).toHaveLength(1),
      );
      api.applySession(next);
      answer403.resolve(forbidden());
      const error = await creating;

      expect(calls.filter(isCollections)).toHaveLength(1);
      expect(calls.filter(isSession)).toHaveLength(0);
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status: 403, outcome: "rejected" });
    },
  );

  it("повторный вход в тот же аккаунт во время проверки после 403: повтора нет", async () => {
    const recheck = deferred();
    const { transport, calls } = createMockTransport((call) => {
      if (isSession(call)) return recheck.promise;
      return forbidden();
    });
    const api = createApiClient({ transport });
    api.applySession(memberSession("alice-token", ALICE));
    const creating = api
      .post(apiPath`/me/collections`, { name: "Коты" })
      .catch((e: unknown) => e);
    await vi.waitFor(() => expect(calls.filter(isSession)).toHaveLength(1));
    api.applySession(memberSession("alice-token-2", ALICE));
    recheck.resolve(json(200, memberSession("alice-token-3", ALICE)));
    const error = await creating;

    expect(calls.filter(isCollections)).toHaveLength(1);
    expect(error).toMatchObject({ status: 403, outcome: "rejected" });
    // Поздний ответ проверки не перезаписал новую сессию.
    await api.put(apiPath`/me/like/1`).catch(() => undefined);
    expect(calls.filter(isLike)[0]?.headers.get("X-CSRF-Token")).toBe(
      "alice-token-2",
    );
  });
});

describe("TL-2: смена сессии во время подготовки изменения", () => {
  it("завершённый вход Bob до ответа предварительного GET /session: ноль запросов к защищённому пути", async () => {
    const first = deferred();
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? first.promise : empty(204),
    );
    const api = createApiClient({ transport });
    const liking = api.put(apiPath`/me/like/1`).catch((e: unknown) => e);
    await vi.waitFor(() => expect(calls.filter(isSession)).toHaveLength(1));
    api.applySession(memberSession("bob-token", BOB));
    first.resolve(json(200, guestSession("old-guest")));
    const error = await liking;

    expect(calls.filter(isLike)).toHaveLength(0);
    expect(error).toMatchObject({
      name: "RequestNotSentError",
      outcome: "rejected",
    });
    expect((error as Error).cause).toBeInstanceOf(SessionChangedError);
    expect(isOutcomeUnknown(error)).toBe(false);
  });

  it("завершённый выход до ответа предварительного GET /session: ноль запросов к защищённому пути", async () => {
    const first = deferred();
    const { transport, calls } = createMockTransport((call, attempt) => {
      if (isSession(call))
        return attempt === 0 ? first.promise : json(200, guestSession("g2"));
      return empty(204);
    });
    const api = createApiClient({ transport });
    const liking = api.put(apiPath`/me/like/1`).catch((e: unknown) => e);
    await vi.waitFor(() => expect(calls.filter(isSession)).toHaveLength(1));
    await api.refreshSession();
    first.resolve(json(200, memberSession("alice-token", ALICE)));
    const error = await liking;

    expect(calls.filter(isLike)).toHaveLength(0);
    expect(error).toMatchObject({ name: "RequestNotSentError" });
    expect((error as Error).cause).toBeInstanceOf(SessionChangedError);
  });
});

describe("TL-4: отмена изменения до передачи в транспорт", () => {
  it("сигнал уже отменён: RequestNotSentError, транспорт не вызывался", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession()) : empty(204),
    );
    const api = createApiClient({ transport });
    await api.loadSession();
    const controller = new AbortController();
    controller.abort();
    const error = await api
      .put(apiPath`/me/like/1`, undefined, { signal: controller.signal })
      .catch((e: unknown) => e);

    expect(calls.filter(isLike)).toHaveLength(0);
    expect(error).toMatchObject({
      name: "RequestNotSentError",
      outcome: "rejected",
    });
    expect((error as Error).cause).toMatchObject({ name: "AbortError" });
    expect(isOutcomeUnknown(error)).toBe(false);
  });

  it("отмена во время ожидания сессии: отказ сразу, изменение не уходит", async () => {
    const first = deferred();
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? first.promise : empty(204),
    );
    const api = createApiClient({ transport });
    const controller = new AbortController();
    const liking = api
      .put(apiPath`/me/like/1`, undefined, { signal: controller.signal })
      .catch((e: unknown) => e);
    await vi.waitFor(() => expect(calls.filter(isSession)).toHaveLength(1));
    controller.abort();
    // Сессия приходит позже отмены — изменение всё равно не отправляется.
    setTimeout(() => first.resolve(json(200, guestSession())), 0);
    const error = await liking;

    expect(calls.filter(isLike)).toHaveLength(0);
    expect(error).toMatchObject({ name: "RequestNotSentError" });
    expect((error as Error).cause).toMatchObject({ name: "AbortError" });
  });
});

describe("TL-5: запрос сессии объединяется только внутри текущей сессии", () => {
  it("401 у Bob запускает новую проверку, а не ждёт старый запрос Alice", async () => {
    const aliceRequest = deferred();
    let sessionCalls = 0;
    const { transport, calls } = createMockTransport((call) => {
      if (isSession(call)) {
        sessionCalls += 1;
        return sessionCalls === 1
          ? aliceRequest.promise
          : json(200, memberSession("bob-token-2", BOB));
      }
      return authRequired();
    });
    const api = createApiClient({ transport });
    const startup = api.loadSession().catch((e: unknown) => e);
    await vi.waitFor(() => expect(calls.filter(isSession)).toHaveLength(1));
    api.applySession(memberSession("bob-token", BOB));

    const error = await api.get(apiPath`/me/saved`).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 401 });
    expect(calls.filter(isSession)).toHaveLength(2);

    // Поздний сбой старого запроса не трогает сессию Bob.
    aliceRequest.reject(networkFailure());
    await startup;
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { user: { id: BOB } },
    });
  });

  it("finally старого запроса не отсоединяет новый: третий вызов присоединяется к новому", async () => {
    const aliceRequest = deferred();
    const bobRequest = deferred();
    let sessionCalls = 0;
    const { transport, calls } = createMockTransport((call) => {
      if (isSession(call)) {
        sessionCalls += 1;
        return sessionCalls === 1 ? aliceRequest.promise : bobRequest.promise;
      }
      return authRequired();
    });
    const api = createApiClient({ transport });
    const startup = api.loadSession().catch((e: unknown) => e);
    await vi.waitFor(() => expect(calls.filter(isSession)).toHaveLength(1));
    api.applySession(memberSession("bob-token", BOB));
    const failed = api.get(apiPath`/me/saved`).catch((e: unknown) => e);
    await vi.waitFor(() => expect(calls.filter(isSession)).toHaveLength(2));

    aliceRequest.resolve(json(200, memberSession("alice-token", ALICE)));
    await startup;
    const third = api.loadSession();
    expect(calls.filter(isSession)).toHaveLength(2);
    bobRequest.resolve(json(200, memberSession("bob-token-2", BOB)));
    await expect(third).resolves.toMatchObject({ user: { id: BOB } });
    await failed;
    expect(calls.filter(isSession)).toHaveLength(2);
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { user: { id: BOB } },
    });
  });
});

describe("TL-6: окончательный 401 защищённой операции", () => {
  it("сценарий A: POST → 403 → новый токен → POST → 401 — сессия проверяется ещё раз", async () => {
    let sessionCalls = 0;
    const { transport, calls } = createMockTransport((call, attempt) => {
      if (isSession(call)) {
        sessionCalls += 1;
        return json(
          200,
          sessionCalls === 1
            ? memberSession("alice-token-2", ALICE)
            : guestSession("guest-after"),
        );
      }
      return attempt === 0 ? forbidden() : authRequired();
    });
    const api = createApiClient({ transport });
    api.applySession(memberSession("alice-token", ALICE));
    const error = await api
      .post(apiPath`/me/collections`, { name: "Коты" })
      .catch((e: unknown) => e);

    expect(error).toMatchObject({ status: 401 });
    expect(calls.filter(isCollections)).toHaveLength(2);
    expect(calls.filter(isSession)).toHaveLength(2);
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { authenticated: false },
    });
  });

  it("сценарий B: GET → 401 → GET /session с сетевой ошибкой — unavailable, токен и данные сброшены", async () => {
    const { transport, calls } = createMockTransport((call) => {
      if (isSession(call)) return networkFailure();
      if (call.url === "/api/me/saved") return authRequired();
      return empty(204);
    });
    const api = createApiClient({ transport });
    const resets = vi.fn();
    onSessionReset(api, resets);
    api.applySession(memberSession("alice-token", ALICE));
    resets.mockClear();

    await expect(api.get(apiPath`/me/saved`)).rejects.toMatchObject({
      status: 401,
    });
    expect(api.getSession()).toMatchObject({ status: "unavailable" });
    expect(resets).toHaveBeenCalledTimes(1);

    // Следующее изменение не уходит с токеном Alice: сначала загрузка сессии.
    const sessionsBefore = calls.filter(isSession).length;
    const error = await api.put(apiPath`/me/like/1`).catch((e: unknown) => e);
    expect(calls.filter(isSession)).toHaveLength(sessionsBefore + 1);
    expect(calls.filter(isLike)).toHaveLength(0);
    expect(error).toMatchObject({ name: "RequestNotSentError" });
  });

  it("поздний 401 прошлой сессии не запускает проверку и не трогает новую сессию", async () => {
    const late401 = deferred();
    const { transport, calls } = createMockTransport((call) => {
      if (isSession(call)) return json(200, guestSession("server-guest"));
      return late401.promise;
    });
    const api = createApiClient({ transport });
    api.applySession(memberSession("alice-token", ALICE));
    const failed = api.get(apiPath`/me/saved`).catch((e: unknown) => e);
    await vi.waitFor(() =>
      expect(calls.filter((c) => c.url === "/api/me/saved")).toHaveLength(1),
    );
    api.applySession(memberSession("bob-token", BOB));
    late401.resolve(authRequired());
    await failed;

    expect(calls.filter(isSession)).toHaveLength(0);
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { user: { id: BOB } },
    });
  });
});

describe("TL-7: проверка Session и ошибки подготовки запроса", () => {
  it.each([
    ["пустой csrfToken", { ...guestSession(""), csrfToken: "" }],
    [
      "участник без user",
      {
        authenticated: true,
        csrfToken: "t",
        expiresAt: "2026-12-18T12:00:00Z",
        role: "member",
        interestsDone: true,
      },
    ],
    ["участник без role", { ...memberSession("t"), role: undefined }],
    ["участник с неизвестной role", { ...memberSession("t"), role: "admin" }],
    [
      "участник без interestsDone",
      { ...memberSession("t"), interestsDone: undefined },
    ],
    ["user без nickname", { ...memberSession("t"), user: { id: ALICE } }],
  ])(
    "%s — ResponseFormatError и состояние unavailable",
    async (_name, body) => {
      const { transport } = createMockTransport(() => json(200, body));
      const api = createApiClient({ transport });
      await expect(api.loadSession()).rejects.toBeInstanceOf(
        ResponseFormatError,
      );
      expect(api.getSession()).toMatchObject({ status: "unavailable" });
      expect(() => api.applySession(body as never)).toThrow(
        ResponseFormatError,
      );
    },
  );

  it("недопустимая строка в query — RequestNotSentError, транспорт не вызывался", async () => {
    const { transport, calls } = createMockTransport(() => json(200, {}));
    const api = createApiClient({ transport });
    const error = await api
      .get(apiPath`/search`, { query: { q: "\uD800" } })
      .catch((e: unknown) => e);
    expect(calls).toHaveLength(0);
    expect(error).toMatchObject({
      name: "RequestNotSentError",
      outcome: "rejected",
    });
    expect((error as Error).cause).toBeInstanceOf(URIError);
    expect(isOutcomeUnknown(error)).toBe(false);
  });

  it("тело, которое нельзя сериализовать, — RequestNotSentError, изменение не ушло", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession()) : empty(204),
    );
    const api = createApiClient({ transport });
    await api.loadSession();
    const error = await api
      .post(apiPath`/me/collections`, { name: 1n } as never)
      .catch((e: unknown) => e);
    expect(calls.filter(isCollections)).toHaveLength(0);
    expect(error).toMatchObject({ name: "RequestNotSentError" });
    expect((error as Error).cause).toBeInstanceOf(TypeError);
  });
});

// ── Ревью C1–C12 ────────────────────────────────────────────────────────

// C2 по решению тимлида (14.12) закрывается не новой эпохой, а чтениями
// без cookie, пока сессия не подтверждена. Гарантия та же: данных другой
// личности нет; изменение, начатое без подтверждённой сессии, не уходит
// от имени сессии, которая появилась потом.
// Финальное ревью: смена эпохи между ожиданием сессии и передачей.
// Подписчик синхронно вызывает applySession(bob), когда сессия становится
// ready: изменение не должно уйти с токеном Bob.
describe("И4: эпоха сверяется после ожидания сессии, перед передачей", () => {
  it.each([
    ["без signal", undefined],
    ["с signal", new AbortController().signal],
  ])(
    "%s: подписчик вызывает applySession(bob) при переходе в ready — 0 запросов, RequestNotSentError(SessionChangedError)",
    async (_name, signal) => {
      const { transport, calls } = createMockTransport((call) =>
        isSession(call)
          ? json(200, memberSession("alice-token", ALICE))
          : empty(204),
      );
      const api = createApiClient({ transport });
      let switched = false;
      api.subscribe(() => {
        if (!switched && api.getSession().status === "ready") {
          switched = true;
          api.applySession(memberSession("bob-token", BOB));
        }
      });
      const error = await api
        .put(apiPath`/me/like/1`, undefined, { signal })
        .catch((e: unknown) => e);

      expect(switched).toBe(true);
      expect(calls.filter(isLike)).toHaveLength(0);
      expect(error).toBeInstanceOf(RequestNotSentError);
      expect((error as Error).cause).toBeInstanceOf(SessionChangedError);
      expect(api.getSession()).toMatchObject({
        status: "ready",
        session: { user: { id: BOB } },
      });
    },
  );
});

describe("C2/D1: изменения без подтверждённой сессии", () => {
  function unavailableThen(next: object) {
    let sessionCalls = 0;
    const mock = createMockTransport((call) => {
      if (isSession(call)) {
        sessionCalls += 1;
        return sessionCalls === 1 ? networkFailure() : json(200, next);
      }
      if (call.url === "/api/session" || call.url === "/api/accounts")
        return json(call.url === "/api/accounts" ? 201 : 200, next);
      return empty(204);
    });
    return { ...mock, api: createApiClient({ transport: mock.transport }) };
  }

  it("изменение, начатое при недоступной сессии, не уходит после её загрузки; эпоха та же", async () => {
    const { api, calls } = unavailableThen(memberSession("alice-token", ALICE));
    await api.loadSession().catch(() => undefined);
    const before = api.getSession().epoch;
    const error = await api.put(apiPath`/me/like/1`).catch((e: unknown) => e);

    expect(api.getSession()).toMatchObject({ status: "ready", epoch: before });
    expect(calls.filter(isLike)).toHaveLength(0);
    expect(error).toBeInstanceOf(RequestNotSentError);
    expect((error as Error).cause).toBeInstanceOf(SessionNotConfirmedError);
    expect(isOutcomeUnknown(error)).toBe(false);
  });

  it.each([
    ["POST /session", apiPath`/session`],
    ["POST /accounts", apiPath`/accounts`],
  ])(
    "%s, начатый при недоступной сессии, уходит после её загрузки с новым токеном",
    async (_name, path) => {
      const { api, calls } = unavailableThen(guestSession("fresh"));
      await api.loadSession().catch(() => undefined);
      await api.post(path, { email: "a@example.com" });
      const sent = calls.filter((c) => c.method === "POST");
      expect(sent).toHaveLength(1);
      expect(sent[0]!.headers.get("X-CSRF-Token")).toBe("fresh");
    },
  );

  it("изменение, начатое во время выхода (loading после refreshSession), не уходит от имени новой сессии", async () => {
    const reply = deferred();
    let sessionCalls = 0;
    const { transport, calls } = createMockTransport((call) => {
      if (isSession(call)) {
        sessionCalls += 1;
        return sessionCalls === 1
          ? json(200, memberSession("alice-token", ALICE))
          : reply.promise;
      }
      return empty(204);
    });
    const api = createApiClient({ transport });
    await api.loadSession();
    const refreshing = api.refreshSession();
    const like = api.put(apiPath`/me/like/1`).catch((e: unknown) => e);
    reply.resolve(json(200, guestSession("g")));
    await refreshing;
    const error = await like;
    expect(calls.filter(isLike)).toHaveLength(0);
    expect(error).toBeInstanceOf(RequestNotSentError);
    expect((error as Error).cause).toBeInstanceOf(SessionNotConfirmedError);
  });

  it("при запуске (сессия ещё не была известна) изменение ждёт сессию и уходит", async () => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession("first")) : empty(204),
    );
    const api = createApiClient({ transport });
    await api.put(apiPath`/me/like/1`);
    expect(calls.filter(isLike)).toHaveLength(1);
  });
});

describe("C3: ошибка запроса прошлой эпохи в loadSession и refreshSession", () => {
  it("двойной refreshSession — оба успешны", async () => {
    const first = deferred();
    const second = deferred();
    let sessionCalls = 0;
    const { transport } = createMockTransport(() => {
      sessionCalls += 1;
      return sessionCalls === 1 ? first.promise : second.promise;
    });
    const api = createApiClient({ transport });
    const one = api.refreshSession();
    const two = api.refreshSession();
    first.resolve(json(200, guestSession("g1")));
    await new Promise((resolve) => setTimeout(resolve, 0));
    second.resolve(json(200, guestSession("g2")));
    await expect(one).resolves.toMatchObject({ authenticated: false });
    await expect(two).resolves.toMatchObject({ authenticated: false });
  });

  it("loadSession → applySession(Bob) → старый запрос падает 500 → loadSession отдаёт сессию Bob", async () => {
    const old = deferred();
    const { transport } = createMockTransport(() => old.promise);
    const api = createApiClient({ transport });
    const loading = api.loadSession();
    api.applySession(memberSession("bob-token", BOB));
    old.resolve(
      json(500, { code: "INTERNAL_ERROR", message: "Внутренняя ошибка." }),
    );
    await expect(loading).resolves.toMatchObject({ user: { id: BOB } });
  });
});

describe("C4: Session собирается по списку полей схемы", () => {
  it("лишние поля в состояние не переносятся", async () => {
    const { transport } = createMockTransport(() =>
      json(200, { ...memberSession("t", ALICE), debug: "внутреннее" }),
    );
    const api = createApiClient({ transport });
    const view = await api.loadSession();
    expect(view).not.toHaveProperty("debug");
    expect(Object.keys(view).sort()).toEqual(
      ["authenticated", "expiresAt", "interestsDone", "role", "user"].sort(),
    );
  });

  it("лишнее поле внутри user тоже не переносится", async () => {
    const { transport } = createMockTransport(() =>
      json(200, {
        ...memberSession("t", ALICE),
        user: { id: ALICE, nickname: "alice", email: "скрыто" },
      }),
    );
    const api = createApiClient({ transport });
    const view = await api.loadSession();
    expect(view.user).toEqual({ id: ALICE, nickname: "alice" });
  });

  it.each([
    ["гость с user", { ...guestSession(), user: { id: ALICE, nickname: "a" } }],
    ["гость с role", { ...guestSession(), role: "member" }],
    ["гость с interestsDone", { ...guestSession(), interestsDone: false }],
    ["expiresAt не дата", { ...guestSession(), expiresAt: "завтра" }],
    // Остаток C4: Date.parse принимает такие строки, схема — нет.
    ["expiresAt «1»", { ...guestSession(), expiresAt: "1" }],
    ["expiresAt «2026»", { ...guestSession(), expiresAt: "2026" }],
    ["expiresAt без времени", { ...guestSession(), expiresAt: "2026-12-11" }],
    [
      "expiresAt без пояса",
      { ...guestSession(), expiresAt: "2026-12-11T12:00:00" },
    ],
    [
      "expiresAt через пробел",
      { ...guestSession(), expiresAt: "2026-12-11 12:00:00Z" },
    ],
    [
      "expiresAt 30 февраля",
      { ...guestSession(), expiresAt: "2026-02-30T12:00:00Z" },
    ],
    [
      "expiresAt 29 февраля невисокосного года",
      { ...guestSession(), expiresAt: "2026-02-29T12:00:00Z" },
    ],
    [
      "expiresAt 24:00",
      { ...guestSession(), expiresAt: "2026-12-11T24:00:00Z" },
    ],
    ["user.id не uuid", memberSession("t", "alice")],
    [
      "user.id без дефисов",
      memberSession("t", "000000000000400080000000000000a1"),
    ],
    [
      "user.id с не-hex символом",
      memberSession("t", "00000000-0000-4000-8000-0000000000g1"),
    ],
  ])("%s — ResponseFormatError", async (_name, body) => {
    const { transport } = createMockTransport(() => json(200, body));
    const api = createApiClient({ transport });
    await expect(api.loadSession()).rejects.toBeInstanceOf(ResponseFormatError);
    expect(() => api.applySession(body as never)).toThrow(ResponseFormatError);
  });
});

describe("C4: строгие date-time и uuid принимают допустимые значения", () => {
  it.each([
    "2028-02-29T00:00:00Z",
    "2026-12-11T23:59:59.123+03:00",
    "2026-12-11T00:00:00-11:30",
  ])("expiresAt %s принимается", async (expiresAt) => {
    const { transport } = createMockTransport(() =>
      json(200, { ...guestSession(), expiresAt }),
    );
    const api = createApiClient({ transport });
    await expect(api.loadSession()).resolves.toMatchObject({ expiresAt });
  });

  it("uuid в верхнем регистре — та же личность, эпоха не меняется", async () => {
    let n = 0;
    const { transport } = createMockTransport(() => {
      n += 1;
      return json(
        200,
        memberSession("t", n === 1 ? ALICE : ALICE.toUpperCase()),
      );
    });
    const api = createApiClient({ transport });
    await api.loadSession();
    const epoch = api.getSession().epoch;
    await api.loadSession();
    expect(api.getSession().epoch).toBe(epoch);
  });
});

describe("C5: csrfToken — непустой, только видимые символы ASCII", () => {
  it.each([
    ["перевод строки", "abc\ndef"],
    ["кириллица", "токен"],
    ["пробел", "abc def"],
  ])("%s — ResponseFormatError, изменение не уходит", async (_name, token) => {
    const { transport, calls } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession(token)) : empty(204),
    );
    const api = createApiClient({ transport });
    await expect(api.loadSession()).rejects.toBeInstanceOf(ResponseFormatError);
    const error = await api.put(apiPath`/me/like/1`).catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "RequestNotSentError" });
    expect(calls.filter(isLike)).toHaveLength(0);
  });
});

describe("C6: статус получен, чтение тела оборвалось сетью", () => {
  const broken = (status: number) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new TypeError("network error"));
        },
      }),
      { status, headers: { "Content-Type": "application/json" } },
    );

  it("409 с оборванным телом — ApiError, отказ известен, причина в cause", async () => {
    const { transport } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession()) : broken(409),
    );
    const api = createApiClient({ transport });
    const error = await api
      .post(apiPath`/me/collections`, { name: "Коты" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, outcome: "rejected" });
    expect((error as Error).cause).toBeInstanceOf(TypeError);
    expect(isOutcomeUnknown(error)).toBe(false);
  });

  it("503 с оборванным телом — ApiError с неизвестным исходом", async () => {
    const { transport } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession()) : broken(503),
    );
    const api = createApiClient({ transport });
    const error = await api
      .post(apiPath`/me/collections`, { name: "Коты" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 503, outcome: "unknown" });
  });
});

describe("MB-203: Retry-After у 429", () => {
  const limited = (retryAfter: string | null) => () =>
    new Response(
      JSON.stringify({ code: "RATE_LIMITED", message: "Повторите позже." }),
      {
        status: 429,
        headers: retryAfter === null ? {} : { "Retry-After": retryAfter },
      },
    );

  it.each([
    ["120", 120],
    ["1", 1],
    [null, undefined],
    ["0", undefined],
    ["1.5", undefined],
    ["Wed, 21 Oct 2026 07:28:00 GMT", undefined],
  ])("Retry-After %s → retryAfterSeconds %s", async (header, expected) => {
    const { transport } = createMockTransport((call) =>
      isSession(call) ? json(200, guestSession()) : limited(header)(),
    );
    const api = createApiClient({ transport });
    const error = await api
      .post(apiPath`/session`, { email: "a@b.c", password: "x" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(429);
    expect((error as ApiError).retryAfterSeconds).toBe(expected);
  });
});
