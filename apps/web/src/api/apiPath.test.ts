import { describe, expect, it } from "vitest";
import { apiPath } from "./apiPath";
import { createApiClient } from "./client";
import { apiKey } from "./queryKeys";
import { createMockTransport, json } from "../test/mockTransport";

describe("R5: apiPath", () => {
  it("кодирует каждый подставленный сегмент", () => {
    expect(apiPath`/posts/${"p 1"}/metadata`).toBe("/posts/p%201/metadata");
    expect(apiPath`/me/collections/${"c1"}/posts/${42}`).toBe(
      "/me/collections/c1/posts/42",
    );
    expect(apiPath`/health`).toBe("/health");
  });

  it.each([
    ["../me/saved", "/api/posts/..%2Fme%2Fsaved"],
    ["a/b?c#d", "/api/posts/a%2Fb%3Fc%23d"],
  ])("значение %s не меняет путь запроса", async (value, expected) => {
    const { transport, calls } = createMockTransport(() => json(200, {}));
    await createApiClient({ transport }).get(apiPath`/posts/${value}`);
    const url = new URL(calls[0]!.url, "http://membox.invalid");
    expect(calls[0]!.url).toBe(expected);
    expect(url.pathname).toBe(expected);
    expect(url.search).toBe("");
    expect(url.hash).toBe("");
    expect(apiKey(apiPath`/posts/${value}`)).toHaveLength(3);
  });

  it.each(["", ".", ".."])(
    "отклоняет сегмент %j, который сменил бы путь",
    (value) => {
      expect(() => apiPath`/posts/${value}`).toThrow(TypeError);
    },
  );
});

describe("N3: путь только через apiPath", () => {
  it("строка вместо ApiPath — ошибка компиляции (проверяет npm run typecheck)", () => {
    const api = createApiClient({
      transport: createMockTransport(() => json(200, {})).transport,
    });
    // Функции не вызываются: проверка только на уровне типов.
    // @ts-expect-error строка не является ApiPath
    const getByString = () => api.get("/posts/x");
    // @ts-expect-error строка не является ApiPath
    const putByString = () => api.put("/me/like/x");
    // @ts-expect-error строка не является ApiPath
    const keyByString = () => apiKey("/posts/x");
    const typed = () => api.get(apiPath`/posts/${"x"}`);
    expect([getByString, putByString, keyByString, typed]).toHaveLength(4);
  });
});
