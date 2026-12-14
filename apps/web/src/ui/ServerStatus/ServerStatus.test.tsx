// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ApiProvider } from "../../api/ApiProvider";
import { SessionScope } from "../../api/SessionScope";
import { createTestApi, defaultRespond } from "../../test/testApi";
import { empty } from "../../test/mockTransport";
import { ServerStatus } from "./ServerStatus";

afterEach(cleanup);

// Сессия подтверждена до монтирования: иначе подтверждение само
// перезапрашивает данные (И9) и кнопку «Повторить» не проверить.
async function renderStatus(respond = defaultRespond) {
  const testApi = createTestApi(respond);
  await testApi.api.loadSession();
  render(
    <ApiProvider client={testApi.api}>
      <SessionScope>
        <ServerStatus />
      </SessionScope>
    </ApiProvider>,
  );
  return testApi;
}

it("показывает успешный ответ API через общий клиент", async () => {
  const { callsTo } = await renderStatus();
  expect(await screen.findByText("Сервер доступен")).toBeTruthy();
  expect(callsTo("GET", "/api/health")).toHaveLength(1);
});

it("при ошибке предлагает повторить запрос", async () => {
  const { callsTo } = await renderStatus((call, attempt) =>
    call.url === "/api/health" && attempt === 0
      ? empty(500)
      : defaultRespond(call, attempt),
  );
  expect(await screen.findByText("Сервер недоступен")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByText("Сервер доступен")).toBeTruthy();
  expect(callsTo("GET", "/api/health")).toHaveLength(2);
});
