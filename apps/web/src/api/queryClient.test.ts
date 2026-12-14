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
    const client = createQueryClient();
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
    const client = createQueryClient();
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
    const client = createQueryClient();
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
