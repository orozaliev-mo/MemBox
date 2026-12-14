import type { Transport } from "../transport";
import { fixtureErrorBodies, type FixtureErrorStatus } from "./errors";

/**
 * Ответ фикстуры:
 * - { status, body? } — ответ с данными по схеме OpenAPI или пустой (204);
 * - { error } — стабильная ошибка с телом из components.responses;
 * - { network: true } — обрыв соединения, как отказ fetch.
 */
export type FixtureReply =
  | { status: number; body?: unknown }
  | { error: FixtureErrorStatus }
  | { network: true };

export interface FixtureRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  headers: Headers;
  body: RequestInit["body"];
}

export type FixtureHandler =
  FixtureReply | ((request: FixtureRequest) => FixtureReply);

export interface FixtureOptions {
  /** Ключ — "МЕТОД /путь/:параметр" относительно /api. */
  handlers: Record<string, FixtureHandler>;
  /** Принудительные ответы поверх handlers: стабильные ошибки по маршрутам. */
  overrides?: Record<string, FixtureReply>;
  /** Задержка каждого ответа, мс. Отменяется через AbortSignal. */
  delayMs?: number;
  baseUrl?: string;
}

export const fixtureErrorStatuses = Object.keys(fixtureErrorBodies).map(
  Number,
) as FixtureErrorStatus[];

function abortError() {
  return new DOMException("The operation was aborted.", "AbortError");
}

function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function match(pattern: string, path: string): Record<string, string> | null {
  const expected = pattern.split("/").filter(Boolean);
  const actual = path.split("/").filter(Boolean);
  if (expected.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (const [index, segment] of expected.entries()) {
    if (segment.startsWith(":"))
      params[segment.slice(1)] = decodeURIComponent(actual[index] ?? "");
    else if (segment !== actual[index]) return null;
  }
  return params;
}

function toResponse(reply: FixtureReply): Response {
  const headers = { "Cache-Control": "no-store" };
  if ("network" in reply) throw new TypeError("Failed to fetch");
  if ("error" in reply)
    return Response.json(fixtureErrorBodies[reply.error], {
      status: reply.error,
      headers,
    });
  if (reply.body === undefined)
    return new Response(null, { status: reply.status, headers });
  return Response.json(reply.body, { status: reply.status, headers });
}

/** Транспорт с ответами из фикстур: тот же клиент, те же ключи Query. */
export function createFixtureTransport(options: FixtureOptions): Transport {
  const { handlers, overrides = {}, delayMs = 0, baseUrl = "/api" } = options;
  return async (url, init) => {
    const method = (init.method ?? "GET").toUpperCase();
    const parsed = new URL(url, "http://fixtures.invalid");
    const path = parsed.pathname.startsWith(baseUrl)
      ? parsed.pathname.slice(baseUrl.length)
      : parsed.pathname;
    if (delayMs > 0) await wait(delayMs, init.signal);
    if (init.signal?.aborted) throw abortError();

    for (const [key, reply] of Object.entries(overrides)) {
      const [routeMethod, pattern = ""] = key.split(" ");
      if (routeMethod === method && match(pattern, path))
        return toResponse(reply);
    }
    for (const [key, handler] of Object.entries(handlers)) {
      const [routeMethod, pattern = ""] = key.split(" ");
      const params = routeMethod === method ? match(pattern, path) : null;
      if (!params) continue;
      const reply =
        typeof handler === "function"
          ? handler({
              method,
              path,
              params,
              query: parsed.searchParams,
              headers: new Headers(init.headers),
              body: init.body,
            })
          : handler;
      return toResponse(reply);
    }
    return toResponse({ error: 404 });
  };
}
