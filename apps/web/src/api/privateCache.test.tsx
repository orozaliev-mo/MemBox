// @vitest-environment jsdom
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider } from "./ApiProvider";
import { SessionScope } from "./SessionScope";
import { useApiClient } from "./ApiContext";
import { ApiError, NetworkError } from "./errors";
import { apiPath } from "./apiPath";
import { apiKey } from "./queryKeys";
import { createTestApi } from "../test/testApi";
import { onSessionReset } from "../test/sessionReset";
import {
  guestSession,
  json,
  memberSession,
  networkFailure,
  type TransportCall,
} from "../test/mockTransport";

// R1: смонтированный экран не должен показывать данные прежнего пользователя.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const alice = memberSession(
  "alice-token",
  "00000000-0000-4000-8000-0000000000a1",
);
const bob = memberSession("bob-token", "00000000-0000-4000-8000-0000000000b2");

function Saved() {
  const api = useApiClient();
  const saved = useQuery({
    queryKey: apiKey(apiPath`/me/saved`),
    queryFn: ({ signal }) =>
      api.get<{ owner: string }>(apiPath`/me/saved`, { signal }),
  });
  if (saved.isError)
    return (
      <p>Ошибка {saved.error instanceof ApiError ? saved.error.status : "?"}</p>
    );
  return <p>{saved.data ? `Сохранено: ${saved.data.owner}` : "Загрузка"}</p>;
}

/** Даёт тесту QueryClient, который сейчас действует внутри SessionScope. */
function scopeProbe() {
  const ref: { current: QueryClient | null } = { current: null };
  function Probe() {
    ref.current = useQueryClient();
    return null;
  }
  const client = () => {
    if (!ref.current) throw new Error("SessionScope не смонтирован");
    return ref.current;
  };
  return { Probe, client };
}

type SessionFailure = null | "network" | 500 | 404;

function setup() {
  let who: "alice" | "bob" | "guest" = "alice";
  let sessionFailure: SessionFailure = null;
  const respond = (call: TransportCall) => {
    if (call.url === "/api/session" && sessionFailure === "network")
      return networkFailure();
    if (call.url === "/api/session" && sessionFailure === 500)
      return json(500, {
        code: "INTERNAL_ERROR",
        message: "Внутренняя ошибка.",
      });
    if (call.url === "/api/session" && sessionFailure === 404)
      return json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
    if (call.url === "/api/session")
      return json(
        200,
        who === "alice" ? alice : who === "bob" ? bob : guestSession(),
      );
    if (call.url === "/api/me/saved")
      return who === "guest"
        ? json(401, { code: "AUTH_REQUIRED", message: "Требуется вход." })
        : json(200, { owner: who });
    return json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
  };
  const testApi = createTestApi(respond);
  const probe = scopeProbe();
  render(
    <ApiProvider client={testApi.api}>
      <SessionScope>
        <probe.Probe />
        <Saved />
      </SessionScope>
    </ApiProvider>,
  );
  const cacheText = () =>
    JSON.stringify(
      probe
        .client()
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    );
  return {
    ...testApi,
    scopeClient: probe.client,
    cacheText,
    serverIs: (next: typeof who) => {
      who = next;
    },
    sessionFails: (next: SessionFailure) => {
      sessionFailure = next;
    },
  };
}

it("вход другого пользователя: экран перезапрашивает данные от новой сессии", async () => {
  const { api, scopeClient, cacheText, serverIs } = setup();
  expect(await screen.findByText("Сохранено: alice")).toBeTruthy();
  serverIs("bob");
  act(() => {
    api.applySession(bob);
  });
  expect(await screen.findByText("Сохранено: bob")).toBeTruthy();
  expect(screen.queryByText(/alice/)).toBeNull();
  expect(scopeClient().getQueryData(apiKey(apiPath`/me/saved`))).toEqual({
    owner: "bob",
  });
  expect(cacheText()).not.toContain("alice");
});

it("выход: экран получает гостевой ответ, данных прежнего пользователя нет", async () => {
  const { api, cacheText, serverIs } = setup();
  expect(await screen.findByText("Сохранено: alice")).toBeTruthy();
  serverIs("guest");
  await act(() => api.refreshSession());
  expect(await screen.findByText("Ошибка 401")).toBeTruthy();
  expect(screen.queryByText(/alice/)).toBeNull();
  expect(cacheText()).not.toContain("alice");
});

it("кеш изменений очищается при смене пользователя", async () => {
  const { api, scopeClient } = setup();
  await screen.findByText("Сохранено: alice");
  const aliceClient = scopeClient();
  aliceClient
    .getMutationCache()
    .build(aliceClient, { mutationFn: async () => "alice" });
  expect(aliceClient.getMutationCache().getAll()).toHaveLength(1);
  act(() => {
    api.applySession(bob);
  });
  expect(aliceClient.getMutationCache().getAll()).toHaveLength(0);
  expect(scopeClient().getMutationCache().getAll()).toHaveLength(0);
});

it.each([
  ["сетевой сбой", "network", NetworkError],
  ["500", 500, ApiError],
  ["404", 404, ApiError],
] as const)(
  "N1: выход при сбое GET /session (%s) всё равно убирает данные прежнего пользователя",
  async (_name, failure, errorType) => {
    const { api, cacheText, calls, serverIs, sessionFails } = setup();
    expect(await screen.findByText("Сохранено: alice")).toBeTruthy();
    // DELETE /session уже выполнен: сервер больше не знает alice.
    serverIs("guest");
    sessionFails(failure);
    let error: unknown;
    await act(async () => {
      error = await api.refreshSession().catch((e: unknown) => e);
    });
    expect(error).toBeInstanceOf(errorType);
    expect(api.getSession()).toMatchObject({ status: "unavailable" });
    expect(cacheText()).not.toContain("alice");
    await waitFor(() => expect(screen.queryByText(/alice/)).toBeNull());
    // Следующее изменение не уходит с токеном alice: сначала загрузка сессии.
    const before = calls.length;
    await api.put(apiPath`/me/like/${"p1"}`).catch(() => undefined);
    const after = calls.slice(before);
    expect(after[0]).toMatchObject({ method: "GET", url: "/api/session" });
    expect(
      calls.some(
        (c) =>
          c.headers.get("X-CSRF-Token") === "alice-token" && c.method === "PUT",
      ),
    ).toBe(false);
  },
);

it("N1: успешный выход сбрасывает приватные данные ровно один раз", async () => {
  const { api, serverIs } = setup();
  expect(await screen.findByText("Сохранено: alice")).toBeTruthy();
  const resets = vi.fn();
  onSessionReset(api, resets);
  serverIs("guest");
  await act(() => api.refreshSession());
  expect(resets).toHaveBeenCalledTimes(1);
  expect(api.getSession()).toMatchObject({
    status: "ready",
    session: { authenticated: false },
  });
});

it.each([
  {
    name: "401 приходит после сбоя выхода — одно новое чтение сессии",
    sessionDelayMs: 0,
    savedDelayMs: 100,
    sessionCalls: 3,
    // C2: гость после unavailable — новая эпоха, /me/saved перезапрошен;
    // его 401 в эпохе, созданной проверкой после 401, проверку не
    // запускает (И8).
    savedCalls: 3,
    finalStatus: "ready",
  },
  {
    name: "401 приходит во время сбойного запроса — присоединяется к нему",
    sessionDelayMs: 100,
    savedDelayMs: 0,
    sessionCalls: 2,
    savedCalls: 2,
    finalStatus: "unavailable",
  },
] as const)(
  "N1: $name, без цикла запросов",
  async ({
    sessionDelayMs,
    savedDelayMs,
    sessionCalls,
    savedCalls,
    finalStatus,
  }) => {
    vi.useFakeTimers();
    let sessionCount = 0;
    let loggedOut = false;
    // Сессия: участник при запуске, сбой сети при выходе, дальше гость.
    const { api, callsTo } = createTestApi((call) => {
      if (call.url === "/api/session") {
        sessionCount += 1;
        if (sessionCount === 1) return json(200, alice);
        if (sessionCount === 2)
          return new Promise<Response>((_resolve, reject) =>
            setTimeout(() => reject(networkFailure()), sessionDelayMs),
          );
        return json(200, guestSession());
      }
      if (!loggedOut) return json(200, { owner: "alice" });
      return new Promise<Response>((resolve) =>
        setTimeout(
          () =>
            resolve(
              json(401, { code: "AUTH_REQUIRED", message: "Требуется вход." }),
            ),
          savedDelayMs,
        ),
      );
    });
    await act(() => api.loadSession());
    render(
      <ApiProvider client={api}>
        <SessionScope>
          <Saved />
        </SessionScope>
      </ApiProvider>,
    );
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByText("Сохранено: alice")).toBeTruthy();

    // DELETE /session выполнен: сервер больше не знает alice.
    loggedOut = true;
    let error: unknown;
    await act(async () => {
      const refreshing = api.refreshSession().catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(500);
      error = await refreshing;
    });
    expect(error).toBeInstanceOf(NetworkError);

    expect(callsTo("GET", "/api/session")).toHaveLength(sessionCalls);
    // /me/saved: первый показ, перезапрос после сброса и, если гость
    // загружен после unavailable, ещё один — в новой эпохе.
    expect(callsTo("GET", "/api/me/saved")).toHaveLength(savedCalls);
    expect(screen.queryByText(/Сохранено/)).toBeNull();
    expect(screen.getByText("Ошибка 401")).toBeTruthy();
    expect(api.getSession().status).toBe(finalStatus);
  },
);
