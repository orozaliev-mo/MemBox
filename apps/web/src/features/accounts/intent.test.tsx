// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  guestSession,
  json,
  memberSession,
  type TransportCall,
} from "../../test/mockTransport";
import type { ApiClient } from "../../api/client";
import { fixturePost } from "../../api/fixtures/catalog";
import { deferred, renderAccounts, type } from "./renderAccounts";

afterEach(cleanup);

const POST = fixturePost.id;
const BOB = "00000000-0000-4000-8000-0000000000b2";
const notFound = () =>
  json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });

/** Сервер: гость до входа, участник после; мем доступен или скрыт. */
function server(options: { post?: () => Response | Promise<Response> } = {}) {
  let member = false;
  return (call: TransportCall) => {
    const route = `${call.method} ${call.url}`;
    if (route === "GET /api/session")
      return json(200, member ? memberSession() : guestSession());
    if (route === "POST /api/session" || route === "POST /api/accounts") {
      member = true;
      return json(
        route.startsWith("POST /api/session") ? 200 : 201,
        memberSession(),
      );
    }
    if (route === `GET /api/posts/${POST}`)
      return options.post ? options.post() : json(200, fixturePost);
    if (call.method === "PUT" && call.url.startsWith("/api/me/"))
      return new Response(null, { status: 204 });
    return notFound();
  };
}

const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

async function login() {
  await screen.findByRole("heading", { name: "Вход" });
  type("Почта", "member@example.com");
  type("Пароль", "пароль");
  click("Войти");
}

const puts = (calls: TransportCall[]) =>
  calls.filter((c) => c.method === "PUT").map((c) => c.url);

async function guestOnPost(respond = server()) {
  const view = renderAccounts(`/posts/${POST}`, respond);
  await screen.findByRole("heading", { name: `Мем ${POST}` });
  await waitFor(() => expect(view.api.getSession().status).toBe("ready"));
  return view;
}

describe("возврат к исходному действию после входа", () => {
  it("прямая ссылка → «Сохранить» → вход → тот же мем, проверка мема и ровно один PUT", async () => {
    const { calls, router, api } = await guestOnPost();
    click("Сохранить");
    await login();
    await screen.findByText("Мем сохранён.");
    expect(router.state.location.pathname).toBe(`/posts/${POST}`);
    expect(puts(calls)).toEqual([`/api/me/saved/${POST}`]);
    const order = calls.map((c) => `${c.method} ${c.url}`);
    expect(order.indexOf(`GET /api/posts/${POST}`)).toBeLessThan(
      order.indexOf(`PUT /api/me/saved/${POST}`),
    );
    // Намерение убрано из записи истории.
    expect(router.state.location.state).toBeNull();

    // «Назад», «Вперёд» и повторная отрисовка не повторяют действие.
    await act(() => router.navigate(-1));
    await act(() => router.navigate(1));
    await act(() => api.recheckSession());
    await screen.findByRole("heading", { name: `Мем ${POST}` });
    expect(puts(calls)).toEqual([`/api/me/saved/${POST}`]);
  });

  it("состояние сессии обновилось до замены записи: эффект не повторяет PUT", async () => {
    const holder: { api?: ApiClient } = {};
    let checks = 0;
    const base = server();
    const view = await guestOnPost((call) => {
      if (call.url === `/api/posts/${POST}` && !checks++)
        // Тот же пользователь: GET /session публикует состояние в той же
        // эпохе раньше, чем применится замена записи (startTransition).
        void holder.api?.recheckSession();
      return base(call);
    });
    holder.api = view.api;
    click("Сохранить");
    await login();
    await screen.findByText("Мем сохранён.");
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(puts(view.calls)).toEqual([`/api/me/saved/${POST}`]);
  });

  it("другой пользователь вошёл до замены записи: намерение ему не достаётся", async () => {
    const holder: { api?: ApiClient } = {};
    let checks = 0;
    const base = server();
    const view = await guestOnPost((call) => {
      if (call.url === `/api/posts/${POST}` && !checks++)
        holder.api?.applySession(memberSession("bob-token", BOB));
      return base(call);
    });
    holder.api = view.api;
    click("Сохранить");
    await login();
    await waitFor(() => expect(view.router.state.location.state).toBeNull());
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(puts(view.calls)).toEqual([]);
    expect(screen.queryByText("Мем сохранён.")).toBeNull();
  });

  it("лайк: PUT /me/like ровно один раз", async () => {
    const { calls } = await guestOnPost();
    click("Нравится");
    await login();
    await screen.findByText("Лайк поставлен.");
    expect(puts(calls)).toEqual([`/api/me/like/${POST}`]);
  });

  it("переход на регистрацию сохраняет намерение", async () => {
    const { calls, router } = await guestOnPost();
    click("Сохранить");
    await screen.findByRole("heading", { name: "Вход" });
    fireEvent.click(screen.getByRole("link", { name: "Зарегистрироваться" }));
    await screen.findByRole("heading", { name: "Регистрация" });
    type("Почта", "new@example.com");
    type("Пароль", "только строчные буквы");
    type("Ник", "kotofey");
    click("Зарегистрироваться");
    await screen.findByText("Мем сохранён.");
    expect(router.state.location.pathname).toBe(`/posts/${POST}`);
    expect(puts(calls)).toEqual([`/api/me/saved/${POST}`]);
  });

  it("A1: регистрация alice → «Назад» → вход bob: PUT только от alice", async () => {
    const ALICE = "00000000-0000-4000-8000-0000000000a2";
    let who: "guest" | "alice" | "bob" = "guest";
    const sessions = {
      guest: guestSession(),
      alice: memberSession("alice-token", ALICE),
      bob: memberSession("bob-token", BOB),
    };
    const putsBy: string[] = [];
    const { router } = await guestOnPost((call) => {
      const route = `${call.method} ${call.url}`;
      if (route === "GET /api/session") return json(200, sessions[who]);
      if (route === "POST /api/accounts") {
        who = "alice";
        return json(201, sessions.alice);
      }
      if (route === "POST /api/session") {
        who = "bob";
        return json(200, sessions.bob);
      }
      if (route === `GET /api/posts/${POST}`) return json(200, fixturePost);
      if (call.method === "PUT") {
        putsBy.push(`${who} ${call.url}`);
        return new Response(null, { status: 204 });
      }
      return notFound();
    });
    click("Сохранить");
    await screen.findByRole("heading", { name: "Вход" });
    fireEvent.click(screen.getByRole("link", { name: "Зарегистрироваться" }));
    await screen.findByRole("heading", { name: "Регистрация" });
    type("Почта", "alice@example.com");
    type("Пароль", "только строчные буквы");
    type("Ник", "alice");
    click("Зарегистрироваться");
    await screen.findByText("Мем сохранён.");

    await act(() => router.navigate(-1));
    if (router.state.location.pathname !== "/login")
      await act(() => router.navigate("/login"));
    await screen.findByRole("heading", { name: "Вход" });
    type("Почта", "bob@example.com");
    type("Пароль", "пароль");
    click("Войти");
    await waitFor(() => expect(who).toBe("bob"));
    await waitFor(() =>
      expect(router.state.location.pathname).not.toBe("/login"),
    );
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(putsBy).toEqual([`alice /api/me/saved/${POST}`]);
  });

  it("мем скрыт за время входа: PUT не уходит, показано состояние недоступности", async () => {
    let hidden = false;
    const { calls } = await guestOnPost(
      server({ post: () => (hidden ? notFound() : json(200, fixturePost)) }),
    );
    click("Сохранить");
    hidden = true;
    await login();
    await screen.findByText("Мем недоступен. Действие не выполнено.");
    expect(puts(calls)).toEqual([]);
  });

  it("жалоба: возврат к мему с формой, без отправки и без PUT", async () => {
    const { calls, router } = await guestOnPost();
    click("Пожаловаться");
    await login();
    await screen.findByText(`Форма жалобы на ${POST}`);
    expect(router.state.location.pathname).toBe(`/posts/${POST}`);
    expect(calls.filter((c) => c.url.includes("/reports"))).toEqual([]);
    expect(puts(calls)).toEqual([]);
  });

  it("до PUT вошёл другой пользователь: действие не выполняется", async () => {
    const post = deferred<Response>();
    const { calls, api } = await guestOnPost(
      server({ post: () => post.promise }),
    );
    click("Сохранить");
    await login();
    await waitFor(() =>
      expect(calls.some((c) => c.url === `/api/posts/${POST}`)).toBe(true),
    );
    act(() => {
      api.applySession(memberSession("bob-token", BOB));
    });
    post.resolve(json(200, fixturePost));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(puts(calls)).toEqual([]);
    expect(screen.queryByText("Мем сохранён.")).toBeNull();
  });

  it("вход отменён: намерение не применяется при следующем входе", async () => {
    const { calls, router } = await guestOnPost();
    click("Сохранить");
    await screen.findByRole("heading", { name: "Вход" });
    await act(() => router.navigate(-1));
    await screen.findByRole("heading", { name: `Мем ${POST}` });
    await act(() => router.navigate("/login"));
    await login();
    await screen.findByRole("heading", { name: "Лента" });
    expect(puts(calls)).toEqual([]);
  });

  it("участник: requireAccount разрешает действие без перехода", async () => {
    const { router, api } = renderAccounts(`/posts/${POST}`, (call) =>
      call.url === "/api/session"
        ? json(200, memberSession())
        : json(200, fixturePost),
    );
    await screen.findByRole("heading", { name: `Мем ${POST}` });
    await waitFor(() => expect(api.getSession().status).toBe("ready"));
    click("Сохранить");
    expect(router.state.location.pathname).toBe(`/posts/${POST}`);
  });
});
