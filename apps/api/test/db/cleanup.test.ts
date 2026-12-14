import { describe, expect, it } from "vitest";
import { createCleanup } from "./cleanup.ts";

const ok = { ok: true, code: undefined, output: "" };
const failed = (output: string) => ({ ok: false, code: undefined, output });

describe("очистка ресурсов тестов", () => {
  it("выполняет все шаги в обратном порядке и не падает при успехе", () => {
    const order: string[] = [];
    const cleanup = createCleanup();
    cleanup.add("первый", () => {
      order.push("первый");
      return ok;
    });
    cleanup.add("второй", () => {
      order.push("второй");
    });
    expect(() => cleanup.run()).not.toThrow();
    expect(order).toEqual(["второй", "первый"]);
  });

  it("продолжает после отказа и сообщает обо всех ошибках", () => {
    const order: string[] = [];
    const cleanup = createCleanup();
    cleanup.add("база A", () => {
      order.push("A");
      return failed("database is being accessed by other users");
    });
    cleanup.add("таблица B", () => {
      order.push("B");
      throw new Error("connection lost");
    });
    cleanup.add("база C", () => {
      order.push("C");
      return ok;
    });

    let message = "";
    try {
      cleanup.run();
    } catch (error) {
      message = (error as Error).message;
    }
    expect(order).toEqual(["C", "B", "A"]);
    expect(message).toMatch(/2 ошибк/);
    expect(message).toContain("база A");
    expect(message).toContain("being accessed by other users");
    expect(message).toContain("таблица B");
    expect(message).toContain("connection lost");
    expect(message).not.toContain("база C");
  });

  it("не выполняет шаги повторно", () => {
    let calls = 0;
    const cleanup = createCleanup();
    cleanup.add("шаг", () => {
      calls += 1;
      return ok;
    });
    cleanup.run();
    cleanup.run();
    expect(calls).toBe(1);
  });
});
