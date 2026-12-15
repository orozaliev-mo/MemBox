// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  guestSession,
  json,
  memberSession,
  networkFailure,
  type TransportCall,
} from "../../test/mockTransport";
import { renderApp } from "../../ui/testing/renderApp";
import { deferred, field, renderAccounts, type } from "./renderAccounts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const isGet = (c: TransportCall, url: string) =>
  c.method === "GET" && c.url === url;
const isLogin = (c: TransportCall) =>
  c.method === "POST" && c.url === "/api/session";
const invalidLogin = () =>
  json(401, { code: "AUTH_REQUIRED", message: "Требуется вход." });

function server(
  login: (call: TransportCall) => Response | Error | Promise<Response>,
) {
  return (call: TransportCall) =>
    isGet(call, "/api/session")
      ? json(200, guestSession())
      : isLogin(call)
        ? login(call)
        : json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
}

const submit = () =>
  fireEvent.click(screen.getByRole("button", { name: "Войти" }));

async function fillAndSubmit(password = " пароль с пробелами ") {
  await screen.findByRole("heading", { name: "Вход" });
  type("Почта", "member@example.com");
  type("Пароль", password);
  submit();
}

describe("вход", () => {
  it("страница /login в приложении: поля по API", async () => {
    renderApp("/login");
    await screen.findByRole("heading", { name: "Вход" });
    expect(field("Почта").type).toBe("email");
    expect(field("Почта").maxLength).toBe(254);
    expect(field("Почта").autocomplete).toBe("username");
    expect(field("Пароль").type).toBe("password");
    expect(field("Пароль").autocomplete).toBe("current-password");
  });

  it("успех без контекста: applySession, пароль как введён, переход в ленту", async () => {
    const { calls, api } = renderAccounts(
      "/login",
      server(() => json(200, memberSession())),
    );
    await fillAndSubmit();
    await screen.findByRole("heading", { name: "Лента" });
    const post = calls.find(isLogin)!;
    expect(JSON.parse(String(post.body))).toEqual({
      email: "member@example.com",
      password: " пароль с пробелами ",
    });
    expect(post.headers.get("X-CSRF-Token")).toBe("guest-token");
    const state = api.getSession();
    expect(state.status === "ready" && state.session.authenticated).toBe(true);
  });

  it("успех с адресом возврата: переход к from", async () => {
    const { router } = renderAccounts(
      { pathname: "/login", state: { from: "/search?q=%23кот" } },
      server(() => json(200, memberSession())),
    );
    await fillAndSubmit();
    await screen.findByRole("heading", { name: "Поиск" });
    expect(router.state.location.pathname + router.state.location.search).toBe(
      "/search?q=%23кот",
    );
  });

  it("from на другой сайт не принимается — лента", async () => {
    renderAccounts(
      { pathname: "/login", state: { from: "//evil.example/" } },
      server(() => json(200, memberSession())),
    );
    await fillAndSubmit();
    await screen.findByRole("heading", { name: "Лента" });
  });

  it("401: одно общее сообщение, почта сохранена, пароль очищен, остаётся гостем", async () => {
    const { api, calls } = renderAccounts("/login", server(invalidLogin));
    await fillAndSubmit();
    const alert = await screen.findByText("Неверная почта или пароль.");
    expect(alert.getAttribute("role")).toBe("alert");
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(field("Почта").value).toBe("member@example.com");
    expect(field("Пароль").value).toBe("");
    const state = api.getSession();
    expect(state.status === "ready" && state.session.authenticated).toBe(false);
    // Гостевая сессия перечитана: повтор уйдёт с действующей cookie.
    await waitFor(() =>
      expect(calls.filter((c) => isGet(c, "/api/session"))).toHaveLength(2),
    );
    type("Пароль", "другой пароль");
    submit();
    await waitFor(() => expect(calls.filter(isLogin)).toHaveLength(2));
  });

  it("429: время ожидания из Retry-After, кнопка недоступна", async () => {
    renderAccounts(
      "/login",
      server(
        () =>
          new Response(JSON.stringify({ code: "RATE_LIMITED", message: "" }), {
            status: 429,
            headers: { "Retry-After": "90" },
          }),
      ),
    );
    await fillAndSubmit();
    await screen.findByText(
      "Слишком много попыток. Повторите через 1 мин 30 с.",
    );
    const button = screen.getByRole("button", {
      name: "Войти",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(field("Пароль").value).toBe(" пароль с пробелами ");
  });

  it("429: по истечении Retry-After отправка снова доступна", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { calls } = renderAccounts(
        "/login",
        server(
          () =>
            new Response(
              JSON.stringify({
                code: "RATE_LIMITED",
                message: "Повторите позже.",
              }),
              { status: 429, headers: { "Retry-After": "2" } },
            ),
        ),
      );
      await fillAndSubmit();
      await screen.findByText("Слишком много попыток. Повторите через 2 с.");
      submit();
      expect(calls.filter(isLogin)).toHaveLength(1);
      await act(() => vi.advanceTimersByTimeAsync(2000));
      const button = screen.getByRole("button", {
        name: "Войти",
      }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      submit();
      await waitFor(() => expect(calls.filter(isLogin)).toHaveLength(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it("двойной клик: один POST", async () => {
    const reply = deferred<Response>();
    const { calls } = renderAccounts(
      "/login",
      server(() => reply.promise),
    );
    await screen.findByRole("heading", { name: "Вход" });
    type("Почта", "member@example.com");
    type("Пароль", "пароль");
    const button = screen.getByRole("button", { name: "Войти" });
    fireEvent.click(button);
    fireEvent.click(button);
    // Отправка формы в обход недоступной кнопки (Enter в поле).
    fireEvent.submit(field("Почта").form!);
    await waitFor(() => expect(calls.filter(isLogin)).toHaveLength(1));
    reply.resolve(json(200, memberSession()));
    await screen.findByRole("heading", { name: "Лента" });
    expect(calls.filter(isLogin)).toHaveLength(1);
  });

  it("пустые поля: ошибки у полей, фокус на первом, без запроса", async () => {
    const { calls } = renderAccounts("/login", server(invalidLogin));
    await screen.findByRole("heading", { name: "Вход" });
    submit();
    await waitFor(() => expect(document.activeElement).toBe(field("Почта")));
    expect(field("Почта").getAttribute("aria-invalid")).toBe("true");
    const describedBy = field("Почта").getAttribute("aria-describedby")!;
    expect(document.getElementById(describedBy)?.textContent).toBe(
      "Введите почту.",
    );
    expect(screen.getByText("Введите пароль.")).toBeTruthy();
    expect(calls.filter(isLogin)).toHaveLength(0);
  });

  it("сессию не удалось получить: «Повторите действие», ввод сохранён", async () => {
    const { calls } = renderAccounts("/login", (call) =>
      isGet(call, "/api/session")
        ? networkFailure()
        : json(200, memberSession()),
    );
    await fillAndSubmit();
    await screen.findByText("Запрос не отправлен. Повторите действие.");
    expect(calls.filter(isLogin)).toHaveLength(0);
    expect(field("Почта").value).toBe("member@example.com");
    expect(field("Пароль").value).toBe(" пароль с пробелами ");
  });

  it("исход неизвестен: без автоповтора, ввод сохранён", async () => {
    const { calls } = renderAccounts(
      "/login",
      server(() => networkFailure()),
    );
    await fillAndSubmit();
    await screen.findByText(
      "Ответ сервера не получен. Проверьте подключение и повторите действие.",
    );
    expect(calls.filter(isLogin)).toHaveLength(1);
    expect(field("Пароль").value).toBe(" пароль с пробелами ");
  });

  it("A2: исход неизвестен — один GET /session, состояние обновлено, POST не повторяется", async () => {
    let loggedIn = false;
    const { calls, api } = renderAccounts("/login", (call) => {
      if (isGet(call, "/api/session"))
        return json(200, loggedIn ? memberSession() : guestSession());
      if (isLogin(call)) {
        // Сервер выполнил вход, ответ потерян.
        loggedIn = true;
        return networkFailure();
      }
      return json(404, { code: "NOT_FOUND", message: "" });
    });
    await screen.findByRole("heading", { name: "Вход" });
    await waitFor(() => expect(api.getSession().status).toBe("ready"));
    const before = calls.filter((c) => isGet(c, "/api/session")).length;
    type("Почта", "member@example.com");
    type("Пароль", "пароль");
    submit();
    await waitFor(() => {
      const state = api.getSession();
      expect(state.status === "ready" && state.session.authenticated).toBe(
        true,
      );
    });
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(calls.filter((c) => isGet(c, "/api/session")).length - before).toBe(
      1,
    );
    expect(calls.filter(isLogin)).toHaveLength(1);
  });

  it.each([400, 403, 415, 500])(
    "%i: общий текст без сообщения сервера",
    async (status) => {
      renderAccounts(
        "/login",
        server(() => json(status, { code: "", message: "" })),
      );
      await fillAndSubmit();
      await screen.findByText(
        "Не удалось выполнить действие. Повторите позже.",
      );
    },
  );
});
