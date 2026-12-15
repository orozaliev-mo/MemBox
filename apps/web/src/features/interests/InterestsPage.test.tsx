// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fixtureCategories } from "../../api/fixtures/catalog";
import {
  guestSession,
  json,
  memberSession,
  type TransportCall,
} from "../../test/mockTransport";
import { renderAccounts, type } from "../accounts/renderAccounts";

afterEach(cleanup);

const [work, study, animals] = fixtureCategories.items;
const isInterests = (c: TransportCall) =>
  c.method === "PUT" && c.url === "/api/me/interests";

/** Участник с interestsDone=false; после PUT сервер отдаёт true. */
function server() {
  let done = false;
  return (call: TransportCall) => {
    if (call.method === "GET" && call.url === "/api/session")
      return json(200, { ...memberSession(), interestsDone: done });
    if (call.method === "GET" && call.url === "/api/categories")
      return json(200, fixtureCategories);
    if (isInterests(call)) {
      done = true;
      return new Response(null, { status: 204 });
    }
    return json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
  };
}

async function open(state?: unknown) {
  const view = renderAccounts({ pathname: "/interests", state }, server());
  await screen.findByRole("button", { name: animals!.name });
  return view;
}

describe("интересы", () => {
  it("выбор нескольких → PUT с выбранными id, возврат к from", async () => {
    const { calls, router } = await open({ from: "/search" });
    fireEvent.click(screen.getByRole("button", { name: work!.name }));
    fireEvent.click(screen.getByRole("button", { name: animals!.name }));
    fireEvent.click(screen.getByRole("button", { name: study!.name }));
    fireEvent.click(screen.getByRole("button", { name: study!.name }));
    expect(
      screen
        .getByRole("button", { name: work!.name })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByRole("heading", { name: "Поиск" });
    expect(router.state.location.pathname).toBe("/search");
    expect(JSON.parse(String(calls.find(isInterests)!.body))).toEqual({
      categoryIds: [work!.id, animals!.id],
    });
  });

  it("«Пропустить» → PUT с [] → interestsDone=true в той же эпохе, затем лента", async () => {
    const { calls, api } = await open();
    const epoch = api.getSession().epoch;
    fireEvent.click(screen.getByRole("button", { name: "Пропустить" }));
    await screen.findByRole("heading", { name: "Лента" });
    expect(calls.filter(isInterests)).toHaveLength(1);
    expect(JSON.parse(String(calls.find(isInterests)!.body))).toEqual({
      categoryIds: [],
    });
    const state = api.getSession();
    expect(state.epoch).toBe(epoch);
    expect(state.status === "ready" && state.session.interestsDone).toBe(true);
  });

  it("ошибка сохранения: сообщение, выбор сохранён, без перехода", async () => {
    const respond = server();
    const view = renderAccounts("/interests", (call) =>
      isInterests(call)
        ? json(500, { code: "INTERNAL_ERROR", message: "" })
        : respond(call),
    );
    await screen.findByRole("button", { name: work!.name });
    fireEvent.click(screen.getByRole("button", { name: work!.name }));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByText("Не удалось выполнить действие. Повторите позже.");
    expect(view.router.state.location.pathname).toBe("/interests");
    expect(
      screen
        .getByRole("button", { name: work!.name })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("гость: предложение войти, категории не запрашиваются", async () => {
    const { calls } = renderAccounts("/interests", () =>
      json(200, guestSession()),
    );
    await screen.findByRole("link", { name: "Войдите" });
    expect(calls.some((c) => c.url === "/api/categories")).toBe(false);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Пропустить" })).toBeNull(),
    );
  });

  it("A5: гость → «Войдите» → вход → снова /interests", async () => {
    let member = false;
    const respond = server();
    const { router } = renderAccounts("/interests", (call) => {
      if (call.method === "POST" && call.url === "/api/session") {
        member = true;
        return json(200, memberSession());
      }
      if (!member && call.url === "/api/session")
        return json(200, guestSession());
      return respond(call);
    });
    fireEvent.click(await screen.findByRole("link", { name: "Войдите" }));
    await screen.findByRole("heading", { name: "Вход" });
    type("Почта", "alice@example.com");
    type("Пароль", "correct horse battery staple");
    fireEvent.click(screen.getByRole("button", { name: "Войти" }));
    await screen.findByRole("button", { name: animals!.name });
    expect(router.state.location.pathname).toBe("/interests");
  });
});
