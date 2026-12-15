// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  guestSession,
  json,
  memberSession,
  type TransportCall,
} from "../../test/mockTransport";
import { field, renderAccounts, type } from "./renderAccounts";

afterEach(cleanup);

const isRegister = (c: TransportCall) =>
  c.method === "POST" && c.url === "/api/accounts";

function server(reply: () => Response) {
  return (call: TransportCall) =>
    call.method === "GET" && call.url === "/api/session"
      ? json(200, guestSession())
      : isRegister(call)
        ? reply()
        : json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
}
const created = () => json(201, memberSession());

// Эмодзи вне BMP: одна кодовая точка, две единицы UTF-16.
const emoji = (n: number) => "😺".repeat(n);

async function fill(values: { password?: string; nickname?: string }) {
  await screen.findByRole("heading", { name: "Регистрация" });
  type("Почта", "new@example.com");
  type("Пароль", values.password ?? "только строчные буквы");
  type("Ник", values.nickname ?? "kotofey");
  fireEvent.click(screen.getByRole("button", { name: "Зарегистрироваться" }));
}

describe("регистрация", () => {
  it("до отправки сказано, что писем и восстановления пароля нет", async () => {
    renderAccounts("/register", server(created));
    expect(
      await screen.findByText(
        /Подтверждения адреса, писем и восстановления пароля нет/,
      ),
    ).toBeTruthy();
    expect(field("Пароль").autocomplete).toBe("new-password");
    expect(field("Пароль").getAttribute("aria-describedby")).toBeTruthy();
  });

  it.each([
    [14, false],
    [15, true],
    [128, true],
    [129, false],
  ])("пароль из %i кодовых точек (эмодзи) — отправка %s", async (n, sent) => {
    const { calls } = renderAccounts("/register", server(created));
    await fill({ password: emoji(n) });
    if (sent) {
      await screen.findByRole("heading", { name: "Лента" });
      expect(JSON.parse(String(calls.find(isRegister)!.body)).password).toBe(
        emoji(n),
      );
    } else {
      await waitFor(() => expect(document.activeElement).toBe(field("Пароль")));
      expect(screen.getByText("Пароль — от 15 до 128 символов.")).toBeTruthy();
      expect(calls.filter(isRegister)).toHaveLength(0);
    }
  });

  it.each([
    ["", false],
    [emoji(1), true],
    [emoji(32), true],
    [`  ${emoji(32)}  `, true],
    [emoji(33), false],
    ["   ", false],
    ["кот\u0007", false],
  ])("ник %j — отправка %s", async (nickname, sent) => {
    const { calls } = renderAccounts("/register", server(created));
    await fill({ nickname });
    if (sent) {
      await screen.findByRole("heading", { name: "Лента" });
      expect(JSON.parse(String(calls.find(isRegister)!.body)).nickname).toBe(
        nickname,
      );
    } else {
      await waitFor(() => expect(document.activeElement).toBe(field("Ник")));
      expect(calls.filter(isRegister)).toHaveLength(0);
    }
  });

  it("409: общее сообщение без уточнения, ввод сохранён", async () => {
    renderAccounts(
      "/register",
      server(() =>
        json(409, {
          code: "CONFLICT",
          message: "Конфликт с текущим состоянием.",
        }),
      ),
    );
    await fill({});
    const alert = await screen.findByText("Почта или ник уже заняты.");
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(field("Ник").value).toBe("kotofey");
    expect(field("Пароль").value).toBe("только строчные буквы");
  });

  it("422 с field: подсвечено поле, ошибка связана, фокус на поле", async () => {
    renderAccounts(
      "/register",
      server(() =>
        json(422, {
          code: "INVALID_DATA",
          message: "Проверьте данные формы.",
          field: "nickname",
        }),
      ),
    );
    await fill({});
    await waitFor(() => expect(document.activeElement).toBe(field("Ник")));
    expect(field("Ник").getAttribute("aria-invalid")).toBe("true");
    const ids = field("Ник").getAttribute("aria-describedby")!.split(" ");
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toContain(
      "Ник — от 1 до 32 символов, без управляющих символов.",
    );
    expect(field("Почта").getAttribute("aria-invalid")).toBeNull();
  });

  it("422 без field: общий текст", async () => {
    renderAccounts(
      "/register",
      server(() => json(422, { code: "INVALID_DATA", message: "" })),
    );
    await fill({});
    await screen.findByText("Проверьте данные формы.");
  });
});
