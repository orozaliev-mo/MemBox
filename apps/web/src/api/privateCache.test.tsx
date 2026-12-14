// @vitest-environment jsdom
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ApiProvider } from "./ApiProvider";
import { useApiClient } from "./ApiContext";
import { ApiError } from "./errors";
import { apiPath } from "./apiPath";
import { apiKey } from "./queryKeys";
import { createTestApi } from "../test/testApi";
import {
  guestSession,
  json,
  memberSession,
  type TransportCall,
} from "../test/mockTransport";

// R1: смонтированный экран не должен показывать данные прежнего пользователя.

afterEach(cleanup);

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

function setup() {
  let who: "alice" | "bob" | "guest" = "alice";
  const respond = (call: TransportCall) => {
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
  render(
    <ApiProvider client={testApi.api}>
      <QueryClientProvider client={testApi.queryClient}>
        <Saved />
      </QueryClientProvider>
    </ApiProvider>,
  );
  const cacheText = () =>
    JSON.stringify(
      testApi.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    );
  return {
    ...testApi,
    cacheText,
    serverIs: (next: typeof who) => {
      who = next;
    },
  };
}

it("вход другого пользователя: экран перезапрашивает данные от новой сессии", async () => {
  const { api, queryClient, cacheText, serverIs } = setup();
  expect(await screen.findByText("Сохранено: alice")).toBeTruthy();
  serverIs("bob");
  act(() => {
    api.applySession(bob);
  });
  expect(await screen.findByText("Сохранено: bob")).toBeTruthy();
  expect(screen.queryByText(/alice/)).toBeNull();
  expect(queryClient.getQueryData(apiKey("/me/saved"))).toEqual({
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
  const { api, queryClient } = setup();
  await screen.findByText("Сохранено: alice");
  queryClient
    .getMutationCache()
    .build(queryClient, { mutationFn: async () => "alice" });
  expect(queryClient.getMutationCache().getAll()).toHaveLength(1);
  act(() => {
    api.applySession(bob);
  });
  expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
});
