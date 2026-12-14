// @vitest-environment jsdom
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { writeFileSync } from "node:fs";
import { useState, type ReactNode } from "react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "./ApiProvider";
import { useApiClient } from "./ApiContext";
import { apiPath } from "./apiPath";
import type { ApiClient } from "./client";
import {
  ApiError,
  RequestNotSentError,
  SessionNotConfirmedError,
} from "./errors";
import { SessionScope } from "./SessionScope";
import type { Session } from "./types";
import { createTestApi } from "../test/testApi";
import {
  guestSession,
  json,
  memberSession,
  networkFailure,
  text,
  type TransportCall,
} from "../test/mockTransport";

// Решения тимлида по D1/D2 (14.12): пока сессия не подтверждена, чтения
// уходят без cookie; подтверждение перезапрашивает данные без
// перемонтирования; вход и регистрация после восстановления уходят,
// прочие изменения — нет; 401 в эпохе с предохранителем проверяет сессию.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const ALICE = "00000000-0000-4000-8000-0000000000a1";
const BOB = "00000000-0000-4000-8000-0000000000b2";
const alice = memberSession("alice-token", ALICE);
const bob = memberSession("bob-token", BOB);
const authRequired = () =>
  json(401, { code: "AUTH_REQUIRED", message: "Требуется вход." });

type Who = "alice" | "bob" | "guest";

/**
 * Сервер с cookie: личность хранит сервер. Запрос без cookie
 * (credentials: "omit") сервер видит как гостевой.
 */
function server(start: Who = "alice") {
  let who: Who = start;
  let sessionFails = false;
  let loginReply: { promise: Promise<Response>; resolve: () => void } | null =
    null;
  const sessionOf = (w: Who) =>
    w === "alice" ? alice : w === "bob" ? bob : guestSession("guest-token");
  const respond = (call: TransportCall) => {
    const key = `${call.method} ${call.url}`;
    const viewer: Who = call.credentials === "omit" ? "guest" : who;
    if (key === "GET /api/session")
      return sessionFails ? networkFailure() : json(200, sessionOf(who));
    if (key === "POST /api/session") {
      let resolve!: () => void;
      const promise = new Promise<Response>((ok) => {
        resolve = () => {
          who = "alice";
          ok(json(200, alice));
        };
      });
      loginReply = { promise, resolve };
      return promise;
    }
    if (key === "GET /api/posts") return json(200, { items: ["публичное"] });
    if (key === "GET /api/me/saved")
      return viewer === "guest" ? authRequired() : json(200, { owner: viewer });
    if (key === "POST /api/me/collections")
      return viewer === "guest" ? authRequired() : json(201, { name: "новая" });
    return json(404, { code: "NOT_FOUND", message: "Нет." });
  };
  return {
    respond,
    set: (next: Who) => {
      who = next;
    },
    sessionFails: (fails: boolean) => {
      sessionFails = fails;
    },
    finishLogin: () => loginReply?.resolve(),
  };
}

function scopeProbe() {
  const ref: { current: QueryClient | null } = { current: null };
  function Probe() {
    ref.current = useQueryClient();
    return null;
  }
  return { Probe, client: () => ref.current! };
}

function mount(api: ApiClient, children: ReactNode) {
  return render(
    <ApiProvider client={api}>
      <SessionScope>{children}</SessionScope>
    </ApiProvider>,
  );
}

function LoginForm() {
  const api = useApiClient();
  const [email, setEmail] = useState("");
  const login = useMutation({
    mutationFn: (value: string) =>
      api.post<Session>(apiPath`/session`, { email: value, password: "x" }),
    onSuccess: (session) => api.applySession(session),
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        login.mutate(email);
      }}
    >
      <input
        aria-label="Почта"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
      <button type="submit">Войти</button>
      <p>{`Вход: ${login.status}`}</p>
      {login.error && <p role="alert">{login.error.message}</p>}
    </form>
  );
}

function CollectionForm({ onError }: { onError: (e: unknown) => void }) {
  const api = useApiClient();
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: (value: string) =>
      api.post(apiPath`/me/collections`, { name: value }),
    onError,
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate(name);
      }}
    >
      <input
        aria-label="Название"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <button type="submit">Создать</button>
      {create.error instanceof Error && (
        <p role="alert">{create.error.message}</p>
      )}
    </form>
  );
}

function Screen() {
  const api = useApiClient();
  const saved = useQuery({
    queryKey: ["me", "saved"],
    queryFn: ({ signal }) =>
      api.get<{ owner: string }>(apiPath`/me/saved`, { signal }),
  });
  const posts = useQuery({
    queryKey: ["posts"],
    queryFn: ({ signal }) =>
      api.get<{ items: string[] }>(apiPath`/posts`, { signal }),
  });
  return (
    <section>
      <p>
        {saved.data
          ? `Сохранено: ${saved.data.owner}`
          : saved.error instanceof ApiError
            ? `Сохранено: ошибка ${saved.error.status}`
            : "Сохранено: —"}
      </p>
      <p>{`Лента: ${posts.data?.items.join(", ") ?? "—"}`}</p>
      <input aria-label="Черновик" />
    </section>
  );
}

const flush = () => act(() => vi.advanceTimersByTimeAsync(50));

describe("D1: вход после сбоя сессии", () => {
  it("выход со сбоем GET /session → ввод почты → «Войти»: один POST, поле не очищено до успеха, после успеха новая эпоха", async () => {
    vi.useFakeTimers();
    const srv = server("alice");
    const { api, callsTo } = createTestApi(srv.respond);
    await api.loadSession();
    mount(api, <LoginForm />);

    srv.set("guest");
    srv.sessionFails(true);
    await act(() => api.refreshSession().catch(() => undefined));
    expect(api.getSession().status).toBe("unavailable");

    srv.sessionFails(false);
    const field = screen.getByLabelText<HTMLInputElement>("Почта");
    fireEvent.change(field, { target: { value: "alice@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Войти" }));
    await flush();

    expect(callsTo("POST", "/api/session")).toHaveLength(1);
    expect(screen.getByLabelText<HTMLInputElement>("Почта").value).toBe(
      "alice@example.com",
    );
    expect(screen.getByText("Вход: pending")).toBeTruthy();
    const before = api.getSession().epoch;

    srv.finishLogin();
    await flush();
    expect(api.getSession()).toMatchObject({
      status: "ready",
      epoch: before + 1,
      session: { user: { id: ALICE } },
    });
    expect(callsTo("POST", "/api/session")).toHaveLength(1);
  });

  it("сбой GET /session при запуске → «Войти»: один POST, поле не очищено до успеха", async () => {
    vi.useFakeTimers();
    const srv = server("guest");
    srv.sessionFails(true);
    const { api, callsTo } = createTestApi(srv.respond);
    mount(api, <LoginForm />);
    await flush();
    expect(api.getSession().status).toBe("unavailable");

    srv.sessionFails(false);
    fireEvent.change(screen.getByLabelText("Почта"), {
      target: { value: "alice@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Войти" }));
    await flush();
    expect(callsTo("POST", "/api/session")).toHaveLength(1);
    expect(screen.getByLabelText<HTMLInputElement>("Почта").value).toBe(
      "alice@example.com",
    );
    srv.finishLogin();
    await flush();
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { user: { id: ALICE } },
    });
  });
});

describe("unavailable: чтения без cookie, подтверждение без перемонтирования", () => {
  it("GET без cookie, данных /me нет, 401 без cookie не проверяет сессию; recheckSession → ready: тот же QueryClient, ввод сохранён, данные с cookie", async () => {
    vi.useFakeTimers();
    const srv = server("alice");
    srv.sessionFails(true);
    const { api, calls, callsTo } = createTestApi(srv.respond);
    const probe = scopeProbe();
    mount(
      api,
      <>
        <probe.Probe />
        <Screen />
      </>,
    );
    await flush();
    expect(api.getSession().status).toBe("unavailable");

    const reads = calls.filter((c) => c.url !== "/api/session");
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((c) => c.credentials === "omit")).toBe(true);
    expect(
      callsTo("GET", "/api/session").every(
        (c) => c.credentials === "same-origin",
      ),
    ).toBe(true);
    expect(screen.getByText("Сохранено: ошибка 401")).toBeTruthy();
    expect(screen.getByText("Лента: публичное")).toBeTruthy();
    // 401 на запрос без cookie — обычная ошибка, без проверки сессии.
    expect(callsTo("GET", "/api/session")).toHaveLength(1);

    const client = probe.client();
    fireEvent.change(screen.getByLabelText("Черновик"), {
      target: { value: "черновик" },
    });
    srv.sessionFails(false);
    await act(() => api.recheckSession());
    await flush();

    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { user: { id: ALICE } },
    });
    expect(probe.client()).toBe(client);
    expect(screen.getByLabelText<HTMLInputElement>("Черновик").value).toBe(
      "черновик",
    );
    const saved = callsTo("GET", "/api/me/saved");
    expect(saved.at(-1)?.credentials).toBe("same-origin");
    expect(screen.getByText("Сохранено: alice")).toBeTruthy();
    expect(callsTo("GET", "/api/session")).toHaveLength(2);
  });

  it("изменение, вызванное в unavailable (не вход): после восстановления 0 запросов, RequestNotSentError, ввод сохранён", async () => {
    vi.useFakeTimers();
    const srv = server("alice");
    srv.sessionFails(true);
    const { api, callsTo } = createTestApi(srv.respond);
    const errors: unknown[] = [];
    mount(api, <CollectionForm onError={(e) => errors.push(e)} />);
    await flush();
    expect(api.getSession().status).toBe("unavailable");
    const epoch = api.getSession().epoch;

    srv.sessionFails(false);
    fireEvent.change(screen.getByLabelText("Название"), {
      target: { value: "Коты" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Создать" }));
    await flush();

    expect(api.getSession()).toMatchObject({ status: "ready", epoch });
    expect(callsTo("POST", "/api/me/collections")).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(RequestNotSentError);
    expect((errors[0] as Error).cause).toBeInstanceOf(SessionNotConfirmedError);
    expect(screen.getByLabelText<HTMLInputElement>("Название").value).toBe(
      "Коты",
    );
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});

describe("D2: проверки после 401 в эпохе с предохранителем", () => {
  it("D2a: вторая смена личности в эпохе с предохранителем → конечное unavailable, приватных данных на экране нет", async () => {
    vi.useFakeTimers();
    const srv = server("bob");
    const { api, callsTo } = createTestApi((call) =>
      // Первый запрос Alice к /me/saved: сессия на сервере уже Bob.
      call.url === "/api/me/saved" &&
      callsTo("GET", "/api/me/saved").length === 1
        ? authRequired()
        : srv.respond(call),
    );
    api.applySession(alice);
    const probe = scopeProbe();
    mount(
      api,
      <>
        <probe.Probe />
        <Screen />
      </>,
    );
    await flush();
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { user: { id: BOB } },
    });
    expect(screen.getByText("Сохранено: bob")).toBeTruthy();

    // Сессия Bob истекает.
    srv.set("guest");
    await act(() => probe.client().refetchQueries());
    await flush();

    expect(api.getSession().status).toBe("unavailable");
    expect(screen.queryByText("Сохранено: bob")).toBeNull();
    // Две проверки: после первого и после второго 401; цикла нет.
    const checks = callsTo("GET", "/api/session").length;
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(callsTo("GET", "/api/session")).toHaveLength(checks);
  });

  it("D2b: из конечного unavailable 401 проверок не запускают; recheckSession выводит в ready", async () => {
    vi.useFakeTimers();
    const srv = server("alice");
    const { api, callsTo } = createTestApi(srv.respond);
    api.applySession(alice);
    const probe = scopeProbe();
    mount(
      api,
      <>
        <probe.Probe />
        <Screen />
      </>,
    );
    await flush();
    srv.sessionFails(true);
    srv.set("guest");
    await act(() => probe.client().refetchQueries());
    await flush();
    expect(api.getSession().status).toBe("unavailable");
    const checks = callsTo("GET", "/api/session").length;

    srv.sessionFails(false);
    srv.set("alice");
    for (let i = 0; i < 3; i += 1) {
      await act(() => probe.client().refetchQueries());
      await flush();
    }
    expect(callsTo("GET", "/api/session")).toHaveLength(checks);
    expect(api.getSession().status).toBe("unavailable");

    await act(() => api.recheckSession());
    await flush();
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { user: { id: ALICE } },
    });
    expect(callsTo("GET", "/api/session")).toHaveLength(checks + 1);
    expect(screen.getByText("Сохранено: alice")).toBeTruthy();
  });

  it("после recheckSession проверки после 401 снова обычные: смена личности даёт ready новой личности, а не конечное unavailable", async () => {
    let next: object = alice;
    const { api, callsTo } = createTestApi((call) => {
      if (call.url === "/api/session") return json(200, next);
      return authRequired();
    });
    api.applySession(bob);
    // Первая смена личности после 401: эпоха с предохранителем.
    await api.get(apiPath`/me/saved`).catch(() => undefined);
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { user: { id: ALICE } },
    });
    await api.recheckSession();
    next = bob;
    await api.get(apiPath`/me/saved`).catch(() => undefined);
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { user: { id: BOB } },
    });
    expect(callsTo("GET", "/api/session")).toHaveLength(3);
  });

  it("recheckSession: один GET /session без повторов, объединяется с текущим запросом эпохи", async () => {
    const srv = server("alice");
    srv.sessionFails(true);
    const { api, callsTo } = createTestApi(srv.respond);
    await api.loadSession().catch(() => undefined);
    expect(callsTo("GET", "/api/session")).toHaveLength(1);

    await expect(api.recheckSession()).rejects.toThrow();
    expect(callsTo("GET", "/api/session")).toHaveLength(2);
    expect(api.getSession().status).toBe("unavailable");

    srv.sessionFails(false);
    const [a, b] = await Promise.all([
      api.recheckSession(),
      api.recheckSession(),
    ]);
    expect(a).toEqual(b);
    expect(callsTo("GET", "/api/session")).toHaveLength(3);
  });
});

// ── Подтверждение сессии, пока летят чтения без cookie ──────────────────
// TanStack Query v5: invalidateQueries отменяет запрос в полёте, только
// если у запроса уже есть данные; при первой загрузке он присоединяется к
// летящему гостевому запросу. Поэтому SessionScope сначала отменяет
// чтения, потом перезапрашивает их.

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((ok) => (resolve = ok));
  return { promise, resolve };
}

/** Чтения и всё, что экран показал за время теста. */
function Reads({ shown }: { shown: string[] }) {
  const api = useApiClient();
  const saved = useQuery({
    queryKey: ["me", "saved"],
    queryFn: ({ signal }) =>
      api.get<{ owner: string }>(apiPath`/me/saved`, { signal }),
  });
  const posts = useQuery({
    queryKey: ["posts"],
    queryFn: ({ signal }) =>
      api.get<{ items: string[] }>(apiPath`/posts`, { signal }),
  });
  const savedText = saved.data
    ? `Сохранено: ${saved.data.owner}`
    : saved.error instanceof ApiError
      ? `Сохранено: ошибка ${saved.error.status}`
      : "Сохранено: —";
  const postsText = `Лента: ${posts.data?.items.join(", ") ?? "—"}`;
  shown.push(savedText, postsText);
  return (
    <>
      <p>{savedText}</p>
      <p>{postsText}</p>
    </>
  );
}

function confirmWhileReading(options: {
  member: boolean;
  cookieDeferred: boolean;
}) {
  const sessionBody = options.member ? alice : guestSession("g");
  const session = deferredResponse();
  const guest = new Map<string, ReturnType<typeof deferredResponse>>();
  const cookie = new Map<string, ReturnType<typeof deferredResponse>>();
  let sessionCalls = 0;
  const mock = createTestApi((call) => {
    if (call.url === "/api/session") {
      sessionCalls += 1;
      // Новый Response на каждый ответ: тело читается один раз.
      return sessionCalls === 1 ? session.promise : json(200, sessionBody);
    }
    if (call.credentials === "omit") {
      const reply = deferredResponse();
      guest.set(call.url, reply);
      return reply.promise;
    }
    if (options.cookieDeferred) {
      const reply = deferredResponse();
      cookie.set(call.url, reply);
      return reply.promise;
    }
    return cookieReply(call.url, options.member);
  });
  return {
    ...mock,
    guest,
    cookie,
    confirm: () => session.resolve(json(200, sessionBody)),
  };
}

function guestReply(url: string) {
  return url === "/api/posts"
    ? json(200, { items: ["гостевая"] })
    : authRequired();
}

function cookieReply(url: string, member: boolean) {
  if (url === "/api/posts") return json(200, { items: ["с cookie"] });
  // /me/saved: участник получает свои данные, гость — 401.
  return member ? json(200, { owner: "alice" }) : authRequired();
}

const reads = (calls: TransportCall[], credentials: string) =>
  calls.filter(
    (c) => c.url !== "/api/session" && c.credentials === credentials,
  );

describe("подтверждение сессии, пока летят чтения без cookie", () => {
  it("1: сессия участника → по одному перезапросу с cookie → данные с cookie; поздние гостевые ответы экран не меняют", async () => {
    vi.useFakeTimers();
    const shown: string[] = [];
    const t = confirmWhileReading({
      member: true,
      cookieDeferred: false,
    });
    mount(t.api, <Reads shown={shown} />);
    await flush();
    expect(reads(t.calls, "omit")).toHaveLength(2);
    expect(t.api.getSession().status).toBe("loading");

    t.confirm();
    await flush();
    expect(
      t
        .callsTo("GET", "/api/me/saved")
        .filter((c) => c.credentials === "same-origin"),
    ).toHaveLength(1);
    expect(
      t
        .callsTo("GET", "/api/posts")
        .filter((c) => c.credentials === "same-origin"),
    ).toHaveLength(1);
    expect(screen.getByText("Сохранено: alice")).toBeTruthy();
    expect(screen.getByText("Лента: с cookie")).toBeTruthy();

    t.guest.get("/api/me/saved")!.resolve(guestReply("/api/me/saved"));
    t.guest.get("/api/posts")!.resolve(guestReply("/api/posts"));
    await flush();
    expect(screen.getByText("Сохранено: alice")).toBeTruthy();
    expect(screen.getByText("Лента: с cookie")).toBeTruthy();
    expect(t.callsTo("GET", "/api/session")).toHaveLength(1);
    expect(t.api.getSession().status).toBe("ready");
    expect(reads(t.calls, "same-origin")).toHaveLength(2);
  });

  it("2: поздний гостевой ответ приходит раньше ответа с cookie — гостевые данные не показываются ни в какой момент", async () => {
    vi.useFakeTimers();
    const shown: string[] = [];
    const t = confirmWhileReading({
      member: true,
      cookieDeferred: true,
    });
    mount(t.api, <Reads shown={shown} />);
    await flush();
    t.confirm();
    await flush();
    expect(reads(t.calls, "same-origin")).toHaveLength(2);

    t.guest.get("/api/me/saved")!.resolve(guestReply("/api/me/saved"));
    t.guest.get("/api/posts")!.resolve(guestReply("/api/posts"));
    await flush();
    t.cookie.get("/api/me/saved")!.resolve(json(200, { owner: "alice" }));
    t.cookie.get("/api/posts")!.resolve(json(200, { items: ["с cookie"] }));
    await flush();

    expect(screen.getByText("Сохранено: alice")).toBeTruthy();
    expect(screen.getByText("Лента: с cookie")).toBeTruthy();
    expect(shown).not.toContain("Лента: гостевая");
    expect(shown).not.toContain("Сохранено: ошибка 401");
    expect(t.callsTo("GET", "/api/session")).toHaveLength(1);
  });

  it("3: подтверждение гостевой сессии — публичные чтения перезапрашиваются с cookie, итог — ответ с cookie", async () => {
    vi.useFakeTimers();
    const shown: string[] = [];
    const t = confirmWhileReading({
      member: false,
      cookieDeferred: false,
    });
    mount(t.api, <Reads shown={shown} />);
    await flush();
    t.confirm();
    await flush();
    t.guest.get("/api/posts")!.resolve(guestReply("/api/posts"));
    t.guest.get("/api/me/saved")!.resolve(guestReply("/api/me/saved"));
    await flush();

    expect(
      t
        .callsTo("GET", "/api/posts")
        .filter((c) => c.credentials === "same-origin"),
    ).toHaveLength(1);
    expect(screen.getByText("Лента: с cookie")).toBeTruthy();
    expect(shown).not.toContain("Лента: гостевая");
    expect(t.api.getSession()).toMatchObject({
      status: "ready",
      session: { authenticated: false },
    });
  });
});

// ── Таблица циклов ревьюера ─────────────────────────────────────────────
// Защищённый путь всегда отвечает 401. Старт из ready (applySession Alice)
// или из unavailable (первый GET /session падает); с /health и без.
// Транспорт ограничен 300 вызовами.

type Answer = "alice" | "bob" | "guest" | "fail" | "404" | "schema" | "html";
const variants: [string, Answer[]][] = [
  ["тот же участник", ["alice"]],
  ["гость", ["guest"]],
  ["сетевой сбой", ["fail"]],
  ["404", ["404"]],
  ["неверная схема", ["schema"]],
  ["HTML", ["html"]],
  ["Alice/Bob, Bob первым", ["bob", "alice"]],
  ["Alice/Bob, Alice первой", ["alice", "bob"]],
  ["Alice/гость, гость первым", ["guest", "alice"]],
  ["гость/Bob", ["guest", "bob"]],
  ["сбой/гость", ["fail", "guest"]],
  ["сбой/Bob", ["fail", "bob"]],
  ["Bob/сбой", ["bob", "fail"]],
];
const modes = [
  { start: "ready", health: false },
  { start: "ready", health: true },
  { start: "unavailable", health: false },
  { start: "unavailable", health: true },
] as const;

function answer(a: Answer) {
  if (a === "alice") return json(200, alice);
  if (a === "bob") return json(200, bob);
  if (a === "guest") return json(200, guestSession("g"));
  if (a === "fail") return networkFailure();
  if (a === "404") return json(404, { code: "NOT_FOUND", message: "Нет." });
  if (a === "schema") return json(200, { authenticated: "да" });
  return text(200, "<!doctype html><p>прокси</p>");
}

function Saved() {
  const api = useApiClient();
  const saved = useQuery({
    queryKey: ["me", "saved"],
    queryFn: ({ signal }) => api.get(apiPath`/me/saved`, { signal }),
  });
  return <p>{saved.status}</p>;
}

function Health() {
  const api = useApiClient();
  useQuery({
    queryKey: ["health"],
    queryFn: ({ signal }) => api.get(apiPath`/health`, { signal }),
  });
  return null;
}

const loopTable: string[] = [];
// MB_LOOP_TABLE=путь — записать таблицу для отчёта.
afterAll(() => {
  const target = process.env.MB_LOOP_TABLE;
  if (target) writeFileSync(target, loopTable.join("\n"));
});

describe.each(variants)("циклы: /session — %s", (name, answers) => {
  it.each(modes)(
    "старт $start, health $health: число вызовов к 400 и 800 мс одинаковое",
    async ({ start, health }) => {
      vi.useFakeTimers();
      let total = 0;
      let sessions = 0;
      const { api } = createTestApi((call) => {
        total += 1;
        if (total > 300) return new Promise<Response>(() => undefined);
        if (call.url === "/api/health") return json(200, { status: "ok" });
        if (call.url !== "/api/session") return authRequired();
        sessions += 1;
        if (start === "unavailable" && sessions === 1) return networkFailure();
        const offset = start === "unavailable" ? 2 : 1;
        return answer(answers[(sessions - offset) % answers.length]!);
      });
      if (start === "ready") api.applySession(alice);
      mount(
        api,
        <>
          {health && <Health />}
          <Saved />
        </>,
      );
      await act(() => vi.advanceTimersByTimeAsync(400));
      const at400 = total;
      await act(() => vi.advanceTimersByTimeAsync(400));
      expect(total).toBe(at400);
      expect(total).toBeLessThan(300);
      loopTable.push(
        `${name}\t${start}${health ? "+health" : ""}\t${at400}=${total}\t${api.getSession().status}`,
      );
    },
  );
});
