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
  waitFor,
} from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "./ApiProvider";
import { useApiClient } from "./ApiContext";
import { apiPath } from "./apiPath";
import type { ApiClient } from "./client";
import { ApiError } from "./errors";
import { apiKey } from "./queryKeys";
import { SessionScope } from "./SessionScope";
import { createTestApi } from "../test/testApi";
import {
  empty,
  guestSession,
  json,
  memberSession,
  networkFailure,
  type TransportCall,
} from "../test/mockTransport";
import { renderApp, stubSystemTheme } from "../ui/testing/renderApp";

// TL-3, B, C: изоляция смонтированных наблюдателей по сессии.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ALICE = "00000000-0000-4000-8000-0000000000a1";
const BOB = "00000000-0000-4000-8000-0000000000b2";
const alice = memberSession("alice-token", ALICE);
const bob = memberSession("bob-token", BOB);
const savedKey = apiKey(apiPath`/me/saved`);
const authRequired = () =>
  json(401, { code: "AUTH_REQUIRED", message: "Требуется вход." });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ok) => (resolve = ok));
  return { promise, resolve };
}

/** Даёт тесту QueryClient, который сейчас действует внутри SessionScope. */
function scopeProbe() {
  const ref: { current: QueryClient | null } = { current: null };
  function Probe() {
    ref.current = useQueryClient();
    return null;
  }
  return { Probe, client: () => ref.current! };
}

function mount(api: ApiClient, children: React.ReactNode) {
  return render(
    <ApiProvider client={api}>
      <SessionScope>{children}</SessionScope>
    </ApiProvider>,
  );
}

function CreateCollection({ name }: { name: string }) {
  const api = useApiClient();
  const create = useMutation({
    mutationFn: (value: string) =>
      api.post<{ name: string }>(apiPath`/me/collections`, { name: value }),
  });
  return (
    <div>
      <button onClick={() => create.mutate(name)}>Создать</button>
      <p>
        {create.data
          ? `Создано: ${create.data.name}`
          : create.isPending
            ? "Сохраняем"
            : "Нет результата"}
      </p>
      <p>{create.variables ? `Ввод: ${create.variables}` : "Ввод пуст"}</p>
    </div>
  );
}

it("TL-3: завершённый useMutation — результат и переменные Alice не видны после входа Bob", async () => {
  const { api } = createTestApi((call) =>
    call.method === "POST"
      ? json(201, { name: "Коты Alice" })
      : json(200, alice),
  );
  api.applySession(alice);
  mount(api, <CreateCollection name="Коты Alice" />);
  fireEvent.click(screen.getByText("Создать"));
  expect(await screen.findByText("Создано: Коты Alice")).toBeTruthy();
  expect(screen.getByText("Ввод: Коты Alice")).toBeTruthy();

  act(() => {
    api.applySession(bob);
  });
  expect(screen.queryByText(/Alice/)).toBeNull();
  expect(screen.getByText("Нет результата")).toBeTruthy();
  expect(screen.getByText("Ввод пуст")).toBeTruthy();
});

it("TL-3: незавершённый useMutation и поздние колбэки не попадают в сессию Bob", async () => {
  const late = deferred<{ name: string }>();
  const onMutateSuccess = vi.fn();
  const probe = scopeProbe();
  function Pending() {
    const queryClient = useQueryClient();
    const cached = useQuery({
      queryKey: savedKey,
      queryFn: () => Promise.resolve({ name: "с сервера" }),
      enabled: false,
    });
    const create = useMutation({
      mutationFn: () => late.promise,
      // Колбэк опций пишет в кеш того QueryClient, где мутация начата.
      onSuccess: (data) => queryClient.setQueryData(savedKey, data),
    });
    return (
      <div>
        <button
          onClick={() =>
            create.mutate(undefined, { onSuccess: onMutateSuccess })
          }
        >
          Создать
        </button>
        <p>{create.isPending ? "Сохраняем" : "Ожидания нет"}</p>
        <p>{cached.data ? `Кеш: ${cached.data.name}` : "Кеш пуст"}</p>
      </div>
    );
  }
  const { api } = createTestApi(() => json(200, alice));
  api.applySession(alice);
  mount(
    api,
    <>
      <probe.Probe />
      <Pending />
    </>,
  );
  fireEvent.click(screen.getByText("Создать"));
  expect(await screen.findByText("Сохраняем")).toBeTruthy();

  act(() => {
    api.applySession(bob);
  });
  expect(screen.getByText("Ожидания нет")).toBeTruthy();

  await act(async () => {
    late.resolve({ name: "Коты Alice" });
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  expect(screen.queryByText(/Alice/)).toBeNull();
  expect(screen.getByText("Кеш пуст")).toBeTruthy();
  expect(probe.client().getQueryData(savedKey)).toBeUndefined();
  expect(onMutateSuccess).not.toHaveBeenCalled();
});

it("TL-3: useQuery с enabled: false — данные Alice не остаются после смены сессии", async () => {
  const probe = scopeProbe();
  function Draft() {
    const draft = useQuery({
      queryKey: savedKey,
      queryFn: () => Promise.resolve({ owner: "сервер" }),
      enabled: false,
    });
    return (
      <p>{draft.data ? `Черновик: ${draft.data.owner}` : "Черновика нет"}</p>
    );
  }
  const { api } = createTestApi(() => json(200, alice));
  api.applySession(alice);
  mount(
    api,
    <>
      <probe.Probe />
      <Draft />
    </>,
  );
  act(() => {
    probe.client().setQueryData(savedKey, { owner: "Alice" });
  });
  expect(await screen.findByText("Черновик: Alice")).toBeTruthy();

  act(() => {
    api.applySession(bob);
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(screen.queryByText(/Alice/)).toBeNull();
  expect(probe.client().getQueryData(savedKey)).toBeUndefined();
});

it("TL-3: активные запросы — сразу после входа Bob нет данных Alice и нет смеси «Bob | Alice»", async () => {
  let who = "Alice";
  const respond = (call: TransportCall) => {
    if (call.url === "/api/session") return json(200, alice);
    if (call.url === "/api/me/saved") return json(200, { owner: who });
    // Профиль Bob приходит позже, чем сохранённое.
    return new Promise<Response>((resolve) =>
      setTimeout(() => resolve(json(200, { owner: who })), 30),
    );
  };
  function Owner({
    label,
    path,
  }: {
    label: string;
    path: "saved" | "profile";
  }) {
    const api = useApiClient();
    const target = path === "saved" ? apiPath`/me/saved` : apiPath`/me/profile`;
    const query = useQuery({
      queryKey: apiKey(target),
      queryFn: ({ signal }) => api.get<{ owner: string }>(target, { signal }),
    });
    return (
      <span>
        {label}: {query.data?.owner ?? "…"}
      </span>
    );
  }
  const { api } = createTestApi(respond);
  api.applySession(alice);
  const { container } = mount(
    api,
    <p>
      <Owner label="A" path="saved" /> | <Owner label="B" path="profile" />
    </p>,
  );
  await waitFor(() =>
    expect(container.textContent).toBe("A: Alice | B: Alice"),
  );

  const snapshots: string[] = [];
  const observer = new MutationObserver(() =>
    snapshots.push(container.textContent ?? ""),
  );
  observer.observe(container, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  who = "Bob";
  act(() => {
    api.applySession(bob);
  });
  // Сразу после смены сессии, до ответов сервера.
  expect(container.textContent).not.toContain("Alice");
  await waitFor(() => expect(container.textContent).toBe("A: Bob | B: Bob"));
  observer.disconnect();
  expect(snapshots.length).toBeGreaterThan(0);
  expect(snapshots.filter((text) => text.includes("Alice"))).toEqual([]);
});

it("TL-3: выход со сбоем GET /session — наблюдатели Alice не сохраняются", async () => {
  const { api } = createTestApi((call) => {
    if (call.url === "/api/session") return networkFailure();
    if (call.method === "POST") return json(201, { name: "Коты Alice" });
    return authRequired();
  });
  api.applySession(alice);
  mount(api, <CreateCollection name="Коты Alice" />);
  fireEvent.click(screen.getByText("Создать"));
  expect(await screen.findByText("Создано: Коты Alice")).toBeTruthy();

  await act(() => api.refreshSession().catch(() => undefined));
  expect(api.getSession()).toMatchObject({ status: "unavailable" });
  expect(screen.queryByText(/Alice/)).toBeNull();
});

it("B: обновление токена у того же пользователя не перемонтирует границу — ввод сохранён", async () => {
  let token = "alice-token";
  let mounts = 0;
  const { api, calls } = createTestApi((call, attempt) => {
    if (call.url === "/api/session")
      return json(200, memberSession(token, ALICE));
    if (attempt === 0) {
      token = "alice-token-2";
      return json(403, { code: "FORBIDDEN", message: "Неверный CSRF-токен." });
    }
    return empty(204);
  });
  function Form() {
    const api = useApiClient();
    const [value, setValue] = useState("");
    const like = useMutation({
      mutationFn: () => api.put(apiPath`/me/like/${"1"}`),
    });
    useEffect(() => {
      mounts += 1;
    }, []);
    return (
      <div>
        <input
          aria-label="Подпись"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <button onClick={() => like.mutate()}>Отправить</button>
        <p>{like.isSuccess ? "Готово" : "Не отправлено"}</p>
      </div>
    );
  }
  api.applySession(memberSession("alice-token", ALICE));
  mount(api, <Form />);
  fireEvent.change(screen.getByLabelText("Подпись"), {
    target: { value: "черновик подписи" },
  });
  fireEvent.click(screen.getByText("Отправить"));
  expect(await screen.findByText("Готово")).toBeTruthy();

  const puts = calls.filter((c) => c.method === "PUT");
  expect(puts.map((c) => c.headers.get("X-CSRF-Token"))).toEqual([
    "alice-token",
    "alice-token-2",
  ]);
  expect((screen.getByLabelText("Подпись") as HTMLInputElement).value).toBe(
    "черновик подписи",
  );
  expect(mounts).toBe(1);
});

it("TL-6: без цикла — /session недоступен, защищённый путь отвечает 401 (500 мс)", async () => {
  vi.useFakeTimers();
  function Saved() {
    const api = useApiClient();
    const saved = useQuery({
      queryKey: savedKey,
      queryFn: ({ signal }) => api.get(apiPath`/me/saved`, { signal }),
    });
    return (
      <p>
        {saved.error instanceof ApiError
          ? `Ошибка ${saved.error.status}`
          : "Загрузка"}
      </p>
    );
  }
  const { api, callsTo } = createTestApi((call) =>
    call.url === "/api/session" ? networkFailure() : authRequired(),
  );
  api.applySession(alice);
  mount(api, <Saved />);
  await act(() => vi.advanceTimersByTimeAsync(500));

  // 401 → проверка сессии не удалась → сброс → перезапрос → 401. Эпоху
  // создала проверка после 401, поэтому второй 401 проверку не запускает
  // (И8, C1): /session запрошен один раз после applySession.
  expect(callsTo("GET", "/api/me/saved")).toHaveLength(2);
  expect(callsTo("GET", "/api/session")).toHaveLength(1);
  expect(api.getSession()).toMatchObject({ status: "unavailable" });
  expect(screen.getByText("Ошибка 401")).toBeTruthy();
});

it("C: фокус внутри <main> при смене сессии переходит на <main>; адрес, тема и <main> сохраняются", async () => {
  stubSystemTheme(true);
  const { api } = renderApp("/нет-такой-страницы");
  const link = await screen.findByRole("link", { name: "Перейти в ленту" });
  const main = document.getElementById("main");
  const theme = document.documentElement.dataset.theme;
  link.focus();
  expect(document.activeElement).toBe(link);

  act(() => {
    api.applySession(bob);
  });
  expect(document.getElementById("main")).toBe(main);
  expect(
    screen.getByRole("heading", { name: "Страница не найдена" }),
  ).toBeTruthy();
  expect(document.documentElement.dataset.theme).toBe(theme);
  expect(link.isConnected).toBe(false);
  expect(document.activeElement).toBe(main);
});

it("C: фокус вне <main> (навигация) при смене сессии не трогается", async () => {
  stubSystemTheme(false);
  const { api } = renderApp("/collections");
  const nav = await screen.findByRole("navigation", {
    name: "Основная навигация",
  });
  const navLink = nav.querySelector("a")!;
  navLink.focus();
  expect(document.activeElement).toBe(navLink);

  act(() => {
    api.applySession(bob);
  });
  expect(document.activeElement).toBe(navLink);
  expect(screen.getByRole("heading", { name: "Коллекции" })).toBeTruthy();
});

// Перенесено из queryClient.test.ts («приватный кеш»): кеш теперь привязан
// к эпохе сессии в SessionScope, проверки те же.
/** Показывает кеш текущей эпохи без запросов (enabled: false). */
function CachedView() {
  const saved = useQuery<{ items: string[] }>({
    queryKey: apiKey(apiPath`/me/saved`),
    queryFn: () => Promise.reject(new Error("не запрашивается")),
    enabled: false,
  });
  const post = useQuery<{ liked: boolean }>({
    queryKey: apiKey(apiPath`/posts/1`),
    queryFn: () => Promise.reject(new Error("не запрашивается")),
    enabled: false,
  });
  const manual = useQuery<number>({
    queryKey: ["самодельный"],
    queryFn: () => Promise.reject(new Error("не запрашивается")),
    enabled: false,
  });
  return (
    <ul>
      <li>{`Сохранено: ${saved.data?.items.join(", ") ?? "—"}`}</li>
      <li>{`Нравится: ${post.data ? String(post.data.liked) : "—"}`}</li>
      <li>{`Самодельный: ${manual.data ?? "—"}`}</li>
    </ul>
  );
}

// C12: к проверке QueryClient через scopeProbe добавлено наблюдаемое
// поведение — что видно на экране и сколько запросов ушло.
describe("приватный кеш по эпохе сессии", () => {
  async function seeded() {
    let session: object = memberSession();
    const { api, calls } = createTestApi(() => json(200, session));
    await api.loadSession();
    const probe = scopeProbe();
    mount(
      api,
      <>
        <probe.Probe />
        <CachedView />
      </>,
    );
    const client = probe.client();
    act(() => {
      client.setQueryData(apiKey(apiPath`/me/saved`), { items: ["личное"] });
      client.setQueryData(apiKey(apiPath`/posts/1`), { liked: true });
      client.setQueryData(["самодельный"], 1);
    });
    // Уведомления TanStack Query приходят через setTimeout(0).
    expect(await screen.findByText("Сохранено: личное")).toBeTruthy();
    expect(screen.getByText("Нравится: true")).toBeTruthy();
    expect(screen.getByText("Самодельный: 1")).toBeTruthy();
    return {
      api,
      client,
      scopeClient: probe.client,
      sessionCalls: () => calls.filter((c) => c.url === "/api/session").length,
      otherCalls: () => calls.filter((c) => c.url !== "/api/session").length,
      setServerSession: (next: object) => {
        session = next;
      },
    };
  }

  async function expectNothingShown() {
    expect(await screen.findByText("Сохранено: —")).toBeTruthy();
    expect(screen.getByText("Нравится: —")).toBeTruthy();
    expect(screen.getByText("Самодельный: —")).toBeTruthy();
  }

  it("смена пользователя очищает весь кеш, включая ответы с полями зрителя", async () => {
    const { api, client, scopeClient, sessionCalls, otherCalls } =
      await seeded();
    act(() => {
      api.applySession(
        memberSession("x", "00000000-0000-4000-8000-0000000000bb"),
      );
    });
    expect(client.getQueryData(apiKey(apiPath`/me/saved`))).toBeUndefined();
    expect(client.getQueryData(apiKey(apiPath`/posts/1`))).toBeUndefined();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(scopeClient()).not.toBe(client);
    // Новый клиент содержит только пустые наблюдатели CachedView.
    expect(
      scopeClient()
        .getQueryCache()
        .getAll()
        .every((q) => q.state.data === undefined),
    ).toBe(true);
    await expectNothingShown();
    expect(sessionCalls()).toBe(1);
    expect(otherCalls()).toBe(0);
  });

  it("выход: refreshSession открывает гостевую сессию и очищает кеш", async () => {
    const { api, client, scopeClient, setServerSession, sessionCalls } =
      await seeded();
    setServerSession(guestSession());
    await act(() => api.refreshSession());
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(
      scopeClient()
        .getQueryCache()
        .getAll()
        .every((q) => q.state.data === undefined),
    ).toBe(true);
    await expectNothingShown();
    expect(api.getSession()).toMatchObject({
      status: "ready",
      session: { authenticated: false },
    });
    expect(sessionCalls()).toBe(2);
  });

  it("ключ, собранный экраном вручную мимо фабрики, тоже очищается", async () => {
    const { api, client, scopeClient, otherCalls } = await seeded();
    act(() => {
      api.applySession(guestSession());
    });
    expect(client.getQueryData(["самодельный"])).toBeUndefined();
    expect(scopeClient().getQueryData(["самодельный"])).toBeUndefined();
    expect(await screen.findByText("Самодельный: —")).toBeTruthy();
    expect(otherCalls()).toBe(0);
  });

  it("повторная загрузка той же сессии кеш не трогает", async () => {
    const { api, client, scopeClient, sessionCalls } = await seeded();
    const before = sessionCalls();
    await act(() => api.loadSession());
    expect(scopeClient()).toBe(client);
    expect(client.getQueryData(apiKey(apiPath`/me/saved`))).toEqual({
      items: ["личное"],
    });
    expect(screen.getByText("Сохранено: личное")).toBeTruthy();
    expect(screen.getByText("Нравится: true")).toBeTruthy();
    expect(screen.getByText("Самодельный: 1")).toBeTruthy();
    expect(sessionCalls()).toBe(before + 1);
  });
});

// ── Ревью C1–C12 ────────────────────────────────────────────────────────

/** Предохранитель теста: после limit вызовов транспорт перестаёт отвечать, цикл не вешает воркер. */
function capped(
  respond: (
    call: TransportCall,
    n: number,
  ) => Response | Error | Promise<Response>,
  limit = 60,
) {
  let n = 0;
  return (call: TransportCall) => {
    n += 1;
    if (n > limit) return new Promise<Response>(() => undefined);
    return respond(call, n);
  };
}

function SavedOwner() {
  const api = useApiClient();
  const saved = useQuery({
    queryKey: savedKey,
    queryFn: ({ signal }) =>
      api.get<{ owner: string }>(apiPath`/me/saved`, { signal }),
  });
  if (saved.data) return <p>Сохранено: {saved.data.owner}</p>;
  return (
    <p>
      {saved.error instanceof ApiError
        ? `Ошибка ${saved.error.status}`
        : "Загрузка"}
    </p>
  );
}

function Health() {
  const api = useApiClient();
  const health = useQuery({
    queryKey: apiKey(apiPath`/health`),
    queryFn: ({ signal }) => api.get(apiPath`/health`, { signal }),
  });
  return <p>{health.isSuccess ? "Сервер доступен" : "Проверка"}</p>;
}

it.each([
  ["гость и Alice", [guestSession("g"), alice]],
  ["Bob и Alice", [bob, alice]],
] as const)(
  "C1: постоянный 401, GET /session чередует личности (%s) — без цикла, счётчики за 500 и 1000 мс равны",
  async (_name, sessions) => {
    vi.useFakeTimers();
    let sessionCalls = 0;
    const { api, callsTo } = createTestApi(
      capped((call) => {
        if (call.url !== "/api/session") return authRequired();
        const next = sessions[sessionCalls % sessions.length]!;
        sessionCalls += 1;
        return json(200, next);
      }),
    );
    api.applySession(alice);
    mount(api, <SavedOwner />);
    await act(() => vi.advanceTimersByTimeAsync(500));
    const at500 = [
      callsTo("GET", "/api/session").length,
      callsTo("GET", "/api/me/saved").length,
    ];
    await act(() => vi.advanceTimersByTimeAsync(500));
    const at1000 = [
      callsTo("GET", "/api/session").length,
      callsTo("GET", "/api/me/saved").length,
    ];
    expect(at1000).toEqual(at500);
    // 401 → проверка → новая эпоха с предохранителем → перезапрос → 401 →
    // проверка (И8, D2) → вторая смена личности → конечное unavailable →
    // перезапрос без cookie → 401 без проверки (И9).
    expect(at1000).toEqual([2, 3]);
    expect(api.getSession().status).toBe("unavailable");
    expect(screen.getByText("Ошибка 401")).toBeTruthy();
  },
);

// C1, повтор петель ревью: защищённый путь всегда отвечает 401, GET /session
// отвечает по-разному. Счётчики за 400 и 800 мс равны — цикла нет.
it.each([
  { answer: "тот же участник", reply: () => json(200, alice), want: [1, 1] },
  // Гость дважды: вторая проверка (И8) подтверждает того же гостя.
  { answer: "гость", reply: () => json(200, guestSession("g")), want: [2, 2] },
  { answer: "сетевой сбой", reply: () => networkFailure(), want: [1, 2] },
  {
    answer: "404",
    reply: () => json(404, { code: "NOT_FOUND", message: "Нет." }),
    want: [1, 2],
  },
  {
    answer: "неверная схема",
    reply: () => json(200, { authenticated: "да" }),
    want: [1, 2],
  },
  {
    answer: "HTML",
    reply: () =>
      new Response("<!doctype html><p>прокси</p>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
    want: [1, 2],
  },
  {
    answer: "чередование личностей",
    reply: (n: number) => json(200, n % 2 ? guestSession("g") : bob),
    // Вторая смена личности — конечное unavailable, дальше без cookie.
    want: [2, 3],
  },
])(
  "C1, петли: постоянный 401, GET /session — $answer: счётчики за 400 и 800 мс равны",
  async ({ reply, want }) => {
    vi.useFakeTimers();
    let sessionCalls = 0;
    const { api, callsTo } = createTestApi(
      capped((call) => {
        if (call.url !== "/api/session") return authRequired();
        sessionCalls += 1;
        return reply(sessionCalls);
      }),
    );
    api.applySession(alice);
    mount(api, <SavedOwner />);
    const counts = () => [
      callsTo("GET", "/api/session").length,
      callsTo("GET", "/api/me/saved").length,
    ];
    await act(() => vi.advanceTimersByTimeAsync(400));
    const at400 = counts();
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(counts()).toEqual(at400);
    expect(at400).toEqual(want);
    expect(screen.getByText("Ошибка 401")).toBeTruthy();
  },
);

it("C1: успешный ответ другого пути (health) не снимает предохранитель — цикла нет", async () => {
  vi.useFakeTimers();
  let sessionCalls = 0;
  const { api, callsTo } = createTestApi(
    capped((call) => {
      if (call.url === "/api/health") return json(200, { status: "ok" });
      if (call.url !== "/api/session") return authRequired();
      sessionCalls += 1;
      return json(200, sessionCalls % 2 ? guestSession("g") : alice);
    }),
  );
  api.applySession(alice);
  mount(
    api,
    <>
      <Health />
      <SavedOwner />
    </>,
  );
  await act(() => vi.advanceTimersByTimeAsync(500));
  const at500 = [
    callsTo("GET", "/api/session").length,
    callsTo("GET", "/api/me/saved").length,
    callsTo("GET", "/api/health").length,
  ];
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect([
    callsTo("GET", "/api/session").length,
    callsTo("GET", "/api/me/saved").length,
    callsTo("GET", "/api/health").length,
  ]).toEqual(at500);
  // Две проверки (И8): гость, затем Alice — вторая смена личности даёт
  // конечное unavailable; дальше чтения без cookie (И9). /health — по
  // одному разу на каждую из трёх эпох.
  expect(at500).toEqual([2, 3, 3]);
  expect(api.getSession().status).toBe("unavailable");
});

// C2 по решению тимлида (14.12): гарантия прежняя — данных прошлой
// личности на экране нет, — но обеспечивают её чтения без cookie (И9),
// а не новая эпоха. Сервер здесь различает запросы с cookie и без.
it("C2: запуск со сбоем GET /session, cookie Alice, затем загрузка дала гостя — данных Alice на экране нет", async () => {
  let sessionCalls = 0;
  let who = "alice";
  const { api, calls } = createTestApi((call) => {
    if (call.url === "/api/session") {
      sessionCalls += 1;
      return sessionCalls === 1
        ? networkFailure()
        : json(200, guestSession("g"));
    }
    if (call.credentials === "omit") return authRequired();
    return who === "alice" ? json(200, { owner: "alice" }) : authRequired();
  });
  await act(() => api.loadSession().catch(() => undefined));
  expect(api.getSession().status).toBe("unavailable");
  mount(api, <SavedOwner />);
  expect(await screen.findByText("Ошибка 401")).toBeTruthy();
  expect(screen.queryByText(/alice/)).toBeNull();
  expect(
    calls
      .filter((c) => c.url === "/api/me/saved")
      .every((c) => c.credentials === "omit"),
  ).toBe(true);

  who = "guest";
  await act(() => api.loadSession());
  expect(api.getSession()).toMatchObject({
    status: "ready",
    session: { authenticated: false },
  });
  await waitFor(() =>
    expect(
      calls.filter((c) => c.url === "/api/me/saved").at(-1)?.credentials,
    ).toBe("same-origin"),
  );
  expect(screen.queryByText(/alice/)).toBeNull();
});
