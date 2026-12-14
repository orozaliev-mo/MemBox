// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiProvider } from "./ApiProvider";
import { useApiClient, useSession } from "./ApiContext";
import { renderApp, stubSystemTheme } from "../ui/testing/renderApp";
import { defaultRespond, createTestApi } from "../test/testApi";
import { json, memberSession } from "../test/mockTransport";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("до появления маршрута сессии (404) оболочка открывается без ошибки и без повторов", async () => {
  stubSystemTheme(false);
  const { callsTo } = renderApp("/", {
    respond: (call, attempt) =>
      call.url === "/api/session"
        ? json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." })
        : defaultRespond(call, attempt),
  });
  expect(screen.getByRole("heading", { level: 1, name: "Лента" })).toBeTruthy();
  expect(await screen.findByText("Сервер доступен")).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(callsTo("GET", "/api/session")).toHaveLength(1);
  expect(screen.queryByRole("alert")).toBeNull();
});

function SessionProbe() {
  const state = useSession();
  useApiClient();
  return (
    <p data-testid="probe">
      {state.status === "ready"
        ? String(state.session.authenticated)
        : state.status}
    </p>
  );
}

it("провайдер загружает сессию один раз, хуки читают её состояние", async () => {
  const { api, callsTo } = createTestApi(() => json(200, memberSession()));
  render(
    <ApiProvider client={api}>
      <SessionProbe />
    </ApiProvider>,
  );
  expect(screen.getByTestId("probe").textContent).toBe("loading");
  expect(await screen.findByText("true")).toBeTruthy();
  expect(callsTo("GET", "/api/session")).toHaveLength(1);
  act(() => {
    api.applySession({
      ...memberSession(),
      authenticated: false,
      user: undefined,
      role: undefined,
      interestsDone: undefined,
    });
  });
  expect(screen.getByTestId("probe").textContent).toBe("false");
});

it("useApiClient вне провайдера сообщает об ошибке подключения", () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(() => render(<SessionProbe />)).toThrow(/ApiProvider/);
});
