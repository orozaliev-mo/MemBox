import { describe, expect, it } from "vitest";
import { passwordForms, redact } from "./redact.ts";

const url = (encoded: string) =>
  `postgresql://membox:${encoded}@127.0.0.1:5432/membox_test`;
const encoded = (password: string) => encodeURIComponent(password);

describe("маскировка пароля", () => {
  it("маскирует сырое и декодированное значение пароля", () => {
    const text = "pw=p%40ss raw, pw=p@ss decoded";
    expect(redact(text, url("p%40ss"))).toBe("pw=*** raw, pw=*** decoded");
  });

  it("не падает на одиночном % и маскирует сырое значение", () => {
    const text = "Authentication failed for a%zz";
    expect(() => redact(text, url("a%zz"))).not.toThrow();
    expect(redact(text, url("a%zz"))).toBe("Authentication failed for ***");
  });

  it("возвращает текст без изменений без пароля или при неверном URL", () => {
    expect(redact("text", "postgresql://membox@127.0.0.1/db")).toBe("text");
    expect(redact("text", "not-a-url")).toBe("text");
  });

  it("перечисляет формы пароля без исключения при ошибке декодирования", () => {
    expect(passwordForms(url("p%40ss"))).toEqual(["p%40ss", "p@ss"]);
    expect(passwordForms(url("a%zz"))).toEqual(["a%zz"]);
    expect(passwordForms(url("plain"))).toEqual(["plain"]);
    expect(passwordForms("not-a-url")).toEqual([]);
  });

  it("маскирует частично декодируемую форму смешанного кодирования", () => {
    // A%40b%zz: %40 декодируется, %zz — нет. Обе формы должны исчезнуть.
    expect(passwordForms(url("A%40b%zz"))).toEqual(["A%40b%zz", "A@b%zz"]);
    const text = "raw=A%40b%zz partial=A@b%zz";
    expect(redact(text, url("A%40b%zz"))).toBe("raw=*** partial=***");
  });

  it("маскирует искусственные пароли с $$, кавычками, Unicode и %", () => {
    const secrets = [
      "pa$$word",
      'it\'s"quoted"',
      "пароль-Ω-é",
      "100%zz-%41",
      "$$;'\"\\%E2%82%AC",
    ];
    for (const secret of secrets) {
      const target = url(encoded(secret));
      const text = `before ${secret} middle ${encoded(secret)} after`;
      const masked = redact(text, target);
      expect(masked).toBe("before *** middle *** after");
      expect(masked).not.toContain(secret);
    }
  });
});
