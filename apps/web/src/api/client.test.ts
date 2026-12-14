// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiPath } from "./apiPath";
import { createApiClient } from "./client";
import {
  ApiClientError,
  ApiError,
  NetworkError,
  ResponseFormatError,
  SessionChangedError,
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
    api.onPrivateDataReset(resets);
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
    api.onPrivateDataReset(resets);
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
    expect(api.getSession()).toEqual({ status: "loading" });
    const view = await api.loadSession();
    expect(view).not.toHaveProperty("csrfToken");
    expect(api.getSession()).toEqual({ status: "ready", session: view });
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
    api.onPrivateDataReset(resets);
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
    api.onPrivateDataReset(resets);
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
    api.onPrivateDataReset(resets);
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
    api.onPrivateDataReset(resets);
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
