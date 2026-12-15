// @vitest-environment jsdom
import { useQuery } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useApiClient } from "../../api/ApiContext";
import { apiPath } from "../../api/apiPath";
import {
  guestSession,
  json,
  memberSession,
  networkFailure,
  type TransportCall,
} from "../../test/mockTransport";
import { renderApp } from "../../ui/testing/renderApp";
import { renderAccounts } from "./renderAccounts";

afterEach(cleanup);

/** Приватные данные: число сохранённых, видно только участнику. */
function SavedCount() {
  const api = useApiClient();
  const saved = useQuery({
    queryKey: ["api", "me", "saved"],
    queryFn: ({ signal }) =>
      api.get<{ items: unknown[] }>(apiPath`/me/saved`, { signal }),
  });
  return saved.data ? <p>Сохранено: {saved.data.items.length}</p> : null;
}

describe("выход на /profile", () => {
  it("DELETE /session → refreshSession: гость, приватных данных нет", async () => {
    let member = true;
    const { calls, api } = renderAccounts(
      "/profile",
      (call: TransportCall) => {
        const route = `${call.method} ${call.url}`;
        if (route === "GET /api/session")
          return json(200, member ? memberSession() : guestSession());
        if (route === "DELETE /api/session") {
          member = false;
          return new Response(null, { status: 204 });
        }
        if (route === "GET /api/me/saved")
          return member
            ? json(200, { items: [{}, {}], nextCursor: null })
            : json(401, { code: "AUTH_REQUIRED", message: "" });
        return json(404, { code: "NOT_FOUND", message: "" });
      },
      { profile: <SavedCount /> },
    );
    await screen.findByText("Сохранено: 2");
    fireEvent.click(screen.getByRole("button", { name: "Выйти" }));
    await screen.findByRole("link", { name: "Войти" });
    expect(screen.queryByText(/Сохранено/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Выйти|Выходим/ })).toBeNull();
    const state = api.getSession();
    expect(state.status === "ready" && state.session.authenticated).toBe(false);
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });

  it("сбой выхода: сообщение, участник остаётся", async () => {
    const { api } = renderAccounts("/profile", (call) =>
      call.method === "DELETE" ? networkFailure() : json(200, memberSession()),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Выйти" }));
    await screen.findByText(
      "Ответ сервера не получен. Проверьте подключение и повторите действие.",
    );
    const state = api.getSession();
    expect(state.status === "ready" && state.session.authenticated).toBe(true);
  });

  it("гость на /profile в приложении видит вход и регистрацию", async () => {
    renderApp("/profile");
    await screen.findByRole("link", { name: "Войти" });
    expect(
      screen.getByRole("link", { name: "зарегистрироваться" }),
    ).toBeTruthy();
    // A3: пустые живые области баннера и итога действия остаются в разметке.
    expect(
      document.querySelectorAll('[aria-live="polite"]:empty').length,
    ).toBeGreaterThanOrEqual(2);
  });
});

describe("сессия недоступна", () => {
  it("баннер; «Повторить» вызывает recheckSession; приватного нет", async () => {
    let up = false;
    const { calls, api } = renderAccounts("/interests", (call) =>
      call.url === "/api/session"
        ? up
          ? json(200, { ...memberSession(), interestsDone: false })
          : networkFailure()
        : json(200, { items: [] }),
    );
    await screen.findByText("Не удалось проверить сессию.");
    expect(screen.queryByRole("button", { name: "Пропустить" })).toBeNull();
    expect(calls.some((c) => c.url === "/api/categories")).toBe(false);

    const sessionCalls = () =>
      calls.filter((c) => c.url === "/api/session").length;
    const before = sessionCalls();
    up = true;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    });
    await waitFor(() => expect(api.getSession().status).toBe("ready"));
    expect(sessionCalls()).toBe(before + 1);
    await waitFor(() =>
      expect(screen.queryByText("Не удалось проверить сессию.")).toBeNull(),
    );
    await screen.findByRole("button", { name: "Пропустить" });
  });
});
