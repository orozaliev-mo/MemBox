// @vitest-environment jsdom
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ApiProvider } from "../../api/ApiProvider";
import { createTestApi, defaultRespond } from "../../test/testApi";
import { empty } from "../../test/mockTransport";
import { ServerStatus } from "./ServerStatus";

afterEach(cleanup);

function renderStatus(respond = defaultRespond) {
  const testApi = createTestApi(respond);
  render(
    <ApiProvider client={testApi.api}>
      <QueryClientProvider client={testApi.queryClient}>
        <ServerStatus />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return testApi;
}

it("показывает успешный ответ API через общий клиент", async () => {
  const { callsTo } = renderStatus();
  expect(await screen.findByText("Сервер доступен")).toBeTruthy();
  expect(callsTo("GET", "/api/health")).toHaveLength(1);
});

it("при ошибке предлагает повторить запрос", async () => {
  const { callsTo } = renderStatus((call, attempt) =>
    call.url === "/api/health" && attempt === 0
      ? empty(500)
      : defaultRespond(call, attempt),
  );
  expect(await screen.findByText("Сервер недоступен")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByText("Сервер доступен")).toBeTruthy();
  expect(callsTo("GET", "/api/health")).toHaveLength(2);
});
