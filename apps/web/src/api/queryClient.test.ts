// @vitest-environment jsdom
import { apiPath } from "./apiPath";
// jsdom: в node TanStack считает себя сервером и сам отключает повторы.
import {
  QueryObserver,
  focusManager,
  onlineManager,
} from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "./client";
import { createQueryClient } from "./queryClient";
import { apiKey, queryKeys } from "./queryKeys";
import {
  createMockTransport,
  guestSession,
  json,
  memberSession,
  networkFailure,
} from "../test/mockTransport";

describe("настройки по умолчанию", () => {
  it("изменение с сетевым сбоем выполняется один раз", async () => {
    const { transport, callsTo } = createMockTransport((call) =>
      call.url === "/api/session"
        ? json(200, guestSession())
        : networkFailure(),
    );
    const api = createApiClient({ transport });
    const client = createQueryClient(api);
    const mutation = client.getMutationCache().build(client, {
      mutationFn: () => api.post(apiPath`/me/collections`, { name: "x" }),
    });
    await expect(mutation.execute(undefined)).rejects.toThrow();
    expect(callsTo("POST", "/api/me/collections")).toHaveLength(1);
  });

  it.each([
    [
      "404",
      () => json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." }),
    ],
    [
      "400",
      () =>
        json(400, { code: "INVALID_INPUT", message: "Некорректный запрос." }),
    ],
    ["сетевой сбой", networkFailure],
  ])("запрос экрана с ошибкой «%s» не повторяется", async (_name, reply) => {
    const { transport, calls } = createMockTransport(reply);
    const api = createApiClient({ transport });
    const client = createQueryClient(api);
    // Наблюдатель, как у useQuery: у fetchQuery повторы выключены всегда.
    const observer = new QueryObserver(client, {
      queryKey: apiKey(apiPath`/posts/1`),
      queryFn: ({ signal }) => api.get(apiPath`/posts/1`, { signal }),
    });
    const unsubscribe = observer.subscribe(() => undefined);
    // С повторами TanStack (1 с, 2 с, 4 с) ошибка не наступила бы за 3 с.
    await vi.waitFor(
      () => expect(observer.getCurrentResult().isError).toBe(true),
      { timeout: 3000 },
    );
    expect(calls).toHaveLength(1);
    unsubscribe();
  });

  it.each([
    [
      "возврат фокуса на вкладку",
      () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      },
      () => focusManager.setFocused(undefined),
    ],
    [
      "восстановление сети",
      () => {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      },
      () => onlineManager.setOnline(true),
    ],
  ])("%s не перезапрашивает данные", async (_name, trigger, reset) => {
    const { transport, calls } = createMockTransport(() =>
      json(200, { id: "1" }),
    );
    const api = createApiClient({ transport });
    const client = createQueryClient(api);
    // mount подписывает QueryClient на фокус и сеть, как QueryClientProvider.
    client.mount();
    const observer = new QueryObserver(client, {
      queryKey: apiKey(apiPath`/posts/1`),
      queryFn: ({ signal }) => api.get(apiPath`/posts/1`, { signal }),
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() =>
      expect(observer.getCurrentResult().isSuccess).toBe(true),
    );
    trigger();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toHaveLength(1);
    unsubscribe();
    client.unmount();
    reset();
  });
});

describe("приватный кеш", () => {
  async function seeded() {
    let session: object = memberSession();
    const { transport } = createMockTransport(() => json(200, session));
    const api = createApiClient({ transport });
    const client = createQueryClient(api);
    await api.loadSession();
    client.setQueryData(apiKey(apiPath`/me/saved`), { items: ["личное"] });
    client.setQueryData(apiKey(apiPath`/posts/1`), { liked: true });
    return {
      api,
      client,
      setServerSession: (next: object) => {
        session = next;
      },
    };
  }

  it("смена пользователя очищает весь кеш, включая ответы с полями зрителя", async () => {
    const { api, client } = await seeded();
    api.applySession(
      memberSession("x", "00000000-0000-4000-8000-0000000000bb"),
    );
    expect(client.getQueryData(apiKey(apiPath`/me/saved`))).toBeUndefined();
    expect(client.getQueryData(apiKey(apiPath`/posts/1`))).toBeUndefined();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
  });

  it("выход: refreshSession открывает гостевую сессию и очищает кеш", async () => {
    const { api, client, setServerSession } = await seeded();
    setServerSession(guestSession());
    await api.refreshSession();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
  });

  it("ключ, собранный экраном вручную мимо фабрики, тоже очищается", async () => {
    const { api, client } = await seeded();
    client.setQueryData(["самодельный"], 1);
    api.applySession(guestSession());
    expect(client.getQueryData(["самодельный"])).toBeUndefined();
  });

  it("повторная загрузка той же сессии кеш не трогает", async () => {
    const { api, client } = await seeded();
    await api.loadSession();
    expect(client.getQueryData(apiKey(apiPath`/me/saved`))).toEqual({
      items: ["личное"],
    });
  });
});

describe("ключи", () => {
  it("все ключи API начинаются с корня api и повторяют путь", () => {
    expect(queryKeys.all).toEqual(["api"]);
    expect(queryKeys.health()).toEqual(["api", "health"]);
    expect(apiKey(apiPath`/me/collections/c1/posts`)).toEqual([
      "api",
      "me",
      "collections",
      "c1",
      "posts",
    ]);
    expect(apiKey(apiPath`/search`, { q: "#тег" })).toEqual([
      "api",
      "search",
      { q: "#тег" },
    ]);
  });
});
