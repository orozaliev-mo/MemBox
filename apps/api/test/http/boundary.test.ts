import { once } from "node:events";
import { request, type Server } from "node:http";
import { text } from "node:stream/consumers";
import { Router } from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.ts";
import { HttpError } from "../../src/http/errors.ts";
import { readJson } from "../../src/http/read-json.ts";
import type { SessionContext } from "../../src/http/session-context.ts";

import {
  clearCookie,
  sendSession,
} from "../../src/modules/accounts/session.ts";

const session = {
  authenticated: true,
  userId: "test-user",
  role: "member",
  expiresAt: new Date("2026-12-19T00:00:00Z"),
} satisfies SessionContext;

const moduleRouter = Router();
moduleRouter.post(
  "/test-module",
  (request, response, next) => {
    response.locals.session = session;
    if (request.get("X-CSRF-Token") !== "test-csrf") {
      next(new HttpError("FORBIDDEN"));
      return;
    }
    next();
  },
  readJson,
  (request, response) => {
    const body: unknown = request.body;
    if (
      typeof body !== "object" ||
      body === null ||
      !("title" in body) ||
      typeof body.title !== "string"
    ) {
      throw new HttpError("INVALID_DATA", "Укажите название.", "title");
    }
    const context = response.locals.session;
    response.json({ userId: context?.authenticated ? context.userId : null });
  },
);

const failureRouter = Router();
failureRouter.get("/test-parameter/:id", (_request, response) => {
  response.sendStatus(204);
});
failureRouter.get("/test-failure", async () => {
  await Promise.reject(
    Object.assign(new Error("private-internal-details"), { status: 403 }),
  );
});

moduleRouter.get("/test-proxy", (req, res) => {
  res.set("X-Test-IP", req.ip ?? "");
  clearCookie(res);
  sendSession(
    res,
    {
      tokenHash: new Uint8Array(),
      csrfSecret: new Uint8Array(32),
      expiresAt: new Date(Date.now() + 60000),
      userId: null,
      nickname: null,
      role: null,
      interestsDone: null,
    },
    "test",
  );
});

it.each(["production", "development"])(
  "защищает cookie и игнорирует подмену IP в %s",
  async (mode) => {
    vi.stubEnv("NODE_ENV", mode);
    try {
      const response = await fetch(baseUrl + "/api/test-proxy", {
        headers: {
          "X-Forwarded-For": "192.0.2.1",
          "X-Forwarded-Proto": mode === "production" ? "http" : "https",
        },
      });
      expect(response.headers.get("X-Test-IP")).toBe("127.0.0.1");
      const cookies = response.headers.getSetCookie();
      expect(cookies).toHaveLength(2);
      for (const cookie of cookies) {
        expect(cookie.includes("; Secure")).toBe(mode === "production");
        expect(cookie).toContain("HttpOnly");
        expect(cookie).toContain("SameSite=Lax");
      }
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it("на Render разделяет IP клиентов и игнорирует подмену слева от последнего хопа", async () => {
  vi.stubEnv("RENDER", "true");
  const proxy = createApp([moduleRouter]).listen(0, "127.0.0.1");
  try {
    await once(proxy, "listening");
    const address = proxy.address();
    if (!address || typeof address === "string")
      throw new Error("Нет TCP-порта");
    for (const ip of ["198.51.100.1", "198.51.100.2"]) {
      for (const forwarded of [ip, "203.0.113.9, " + ip]) {
        const response = await fetch(
          `http://127.0.0.1:${address.port}/api/test-proxy`,
          {
            headers: { "X-Forwarded-For": forwarded },
          },
        );
        expect(response.headers.get("X-Test-IP")).toBe(ip);
      }
    }
  } finally {
    proxy.close();
    vi.unstubAllEnvs();
  }
});

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createApp([moduleRouter, failureRouter]).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Нет TCP-порта");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

function post(
  body: string,
  contentType = "application/json",
  csrf = "test-csrf",
) {
  return fetch(`${baseUrl}/api/test-module`, {
    method: "POST",
    headers: { "Content-Type": contentType, "X-CSRF-Token": csrf },
    body,
  });
}

async function expectError(
  response: Response,
  status: number,
  body: { code: string; message: string; field?: string },
) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-type")).toMatch(/^application\/json\b/);
  expect(await response.json()).toEqual(body);
}

describe("HTTP-граница API", () => {
  it("подключает независимый маршрутизатор и передаёт тестовый контекст", async () => {
    const response = await post(
      '{"title":"Проверка"}',
      "application/json; charset=utf-8",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ userId: "test-user" });
  });

  it("возвращает 400 для повреждённого JSON без исходных данных", async () => {
    await expectError(await post('{"title":"private-json-data"'), 400, {
      code: "INVALID_INPUT",
      message: "Некорректный запрос.",
    });
  });

  it.each([
    ["без заголовков длины или кодирования", {}],
    ["с Content-Length: 0", { "Content-Length": "0" }],
    ["с пустым chunked-телом", { "Transfer-Encoding": "chunked" }],
  ])("возвращает 400 для пустого JSON %s", async (_name, framing) => {
    const response = await new Promise<Response>((resolve, reject) => {
      const outgoing = request(
        `${baseUrl}/api/test-module`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": "test-csrf",
            ...framing,
          },
        },
        (incoming) => {
          text(incoming).then((body) => {
            resolve(
              new Response(body, {
                status: incoming.statusCode,
                headers: {
                  "Content-Type": incoming.headers["content-type"] ?? "",
                  "Cache-Control": incoming.headers["cache-control"] ?? "",
                },
              }),
            );
          }, reject);
        },
      );
      outgoing.on("error", reject);
      // Flush before end() so Node does not synthesize Content-Length: 0.
      outgoing.useChunkedEncodingByDefault = false;
      outgoing.flushHeaders();
      outgoing.end();
    });
    await expectError(response, 400, {
      code: "INVALID_INPUT",
      message: "Некорректный запрос.",
    });
  });

  it("передаёт явно отправленный пустой объект в проверку полей", async () => {
    await expectError(await post("{}"), 422, {
      code: "INVALID_DATA",
      message: "Укажите название.",
      field: "title",
    });
  });

  it("отклоняет неверный тип тела до проверки полей", async () => {
    await expectError(await post('{"title":"Проверка"}', "text/plain"), 415, {
      code: "UNSUPPORTED_MEDIA",
      message: "Формат не поддерживается.",
    });
  });

  it("отклоняет JSON с неподдерживаемой кодировкой", async () => {
    await expectError(
      await post("{}", "application/json; charset=iso-8859-1"),
      415,
      {
        code: "UNSUPPORTED_MEDIA",
        message: "Формат не поддерживается.",
      },
    );
  });

  it("ограничивает размер JSON тела без раскрытия сообщения парсера", async () => {
    await expectError(
      await post(JSON.stringify({ title: "a".repeat(103_000) })),
      400,
      {
        code: "INVALID_INPUT",
        message: "Некорректный запрос.",
      },
    );
  });

  it("возвращает указание на поле при ошибке данных", async () => {
    await expectError(await post('{"title":17}'), 422, {
      code: "INVALID_DATA",
      message: "Укажите название.",
      field: "title",
    });
  });

  it("обрабатывает отказ тестовой проверки CSRF до разбора тела", async () => {
    await expectError(await post("{", "application/json", "wrong"), 403, {
      code: "FORBIDDEN",
      message: "Недостаточно прав или неверный CSRF-токен.",
    });
  });

  it("возвращает JSON 404 до SPA даже при Accept: text/html", async () => {
    const response = await fetch(`${baseUrl}/api/unknown`, {
      headers: { Accept: "text/html" },
    });
    await expectError(response, 404, {
      code: "NOT_FOUND",
      message: "Ресурс недоступен.",
    });
  });

  it("нормализует неверное кодирование параметра пути", async () => {
    await expectError(await fetch(`${baseUrl}/api/test-parameter/%ZZ`), 400, {
      code: "INVALID_INPUT",
      message: "Некорректный запрос.",
    });
  });

  it("скрывает детали и произвольный статус неожиданного сбоя", async () => {
    await expectError(await fetch(`${baseUrl}/api/test-failure`), 500, {
      code: "INTERNAL_ERROR",
      message: "Внутренняя ошибка.",
    });
  });
});
