import type { Transport } from "../api/transport";

/** Один вызов транспорта, как его увидел бы fetch. */
export interface TransportCall {
  url: string;
  method: string;
  headers: Headers;
  body: RequestInit["body"];
  signal: AbortSignal | null | undefined;
  credentials: RequestCredentials | undefined;
}

type Reply = Response | Error | Promise<Response>;

/**
 * Транспорт для модульных тестов: отвечает по сценарию и записывает вызовы.
 * respond получает вызов и номер вызова с тем же методом и путём (с нуля).
 */
export function createMockTransport(
  respond: (call: TransportCall, attempt: number) => Reply,
) {
  const calls: TransportCall[] = [];
  const transport: Transport = async (url, init) => {
    const call: TransportCall = {
      url,
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: init.body,
      signal: init.signal,
      credentials: init.credentials,
    };
    const attempt = calls.filter(
      (c) => c.method === call.method && c.url === call.url,
    ).length;
    calls.push(call);
    const reply = await respond(call, attempt);
    if (reply instanceof Error) throw reply;
    return reply;
  };
  const callsTo = (method: string, url: string) =>
    calls.filter((c) => c.method === method && c.url === url);
  return { transport, calls, callsTo };
}

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export const text = (status: number, body: string, type = "text/html") =>
  new Response(body, { status, headers: { "Content-Type": type } });

export const empty = (status: number) => new Response(null, { status });

/** Как fetch при обрыве соединения. */
export const networkFailure = () => new TypeError("Failed to fetch");

export const guestSession = (csrfToken = "guest-token") => ({
  authenticated: false,
  csrfToken,
  expiresAt: "2026-12-18T12:00:00Z",
});

export const memberSession = (
  csrfToken = "member-token",
  id = "00000000-0000-4000-8000-000000000011",
) => ({
  authenticated: true,
  csrfToken,
  expiresAt: "2026-12-18T12:00:00Z",
  user: { id, nickname: "tester" },
  role: "member" as const,
  interestsDone: true,
});
