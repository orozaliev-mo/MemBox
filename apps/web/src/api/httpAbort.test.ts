import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { apiPath } from "./apiPath";
import { createApiClient } from "./client";
import { isOutcomeUnknown } from "./errors";
import { fetchTransport } from "./transport";
import { memberSession } from "../test/mockTransport";

// TL-4 на настоящем HTTP-сервере Node: сервер получил тело изменения,
// после этого клиент отменил запрос. Исход для клиента неизвестен.

type Received = { method: string; url: string; type: string; body: string };
type Hold = "silent" | { status: number; partial: string };

let server: http.Server;
let baseUrl: string;
let hold: Hold;
let received: Promise<Received>;
let gotBody: (value: Received) => void;

beforeEach(async () => {
  hold = "silent";
  received = new Promise((resolve) => (gotBody = resolve));
  server = http.createServer((req, res) => {
    if (req.url === "/api/session") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(memberSession("csrf-1")));
      return;
    }
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      gotBody({
        method: req.method ?? "",
        url: req.url ?? "",
        type: req.headers["content-type"] ?? "",
        body,
      });
      // Ответ не завершается: клиент отменит запрос раньше.
      if (hold !== "silent") {
        res.writeHead(hold.status, { "Content-Type": "application/json" });
        res.write(hold.partial);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}/api`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

async function client() {
  const api = createApiClient({ transport: fetchTransport, baseUrl });
  await api.loadSession();
  return api;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it.each([
  ["JSON", () => ({ name: "Коты" }), "application/json", "Коты"],
  [
    "multipart",
    () => {
      const form = new FormData();
      form.append("caption", "Кот на клавиатуре");
      form.append("image", new Blob(["png"], { type: "image/png" }), "cat.png");
      return form;
    },
    "multipart/form-data",
    "Кот на клавиатуре",
  ],
] as const)(
  "%s POST: сервер получил тело, затем отмена — неизвестный исход, причина в cause",
  async (_name, body, type, marker) => {
    const api = await client();
    const controller = new AbortController();
    const posting = api
      .post(apiPath`/posts`, body(), { signal: controller.signal })
      .catch((e: unknown) => e);
    const seen = await received;
    expect(seen).toMatchObject({ method: "POST", url: "/api/posts" });
    expect(seen.type).toContain(type);
    expect(seen.body).toContain(marker);
    controller.abort();
    const error = await posting;

    expect(error).toMatchObject({
      name: "RequestAbortedError",
      outcome: "unknown",
    });
    expect(isOutcomeUnknown(error)).toBe(true);
    expect((error as Error).cause).toMatchObject({ name: "AbortError" });
  },
);

it("2xx получен, тело не дочитано из-за отмены — исход неизвестен", async () => {
  hold = { status: 201, partial: '{"id":' };
  const api = await client();
  const controller = new AbortController();
  const posting = api
    .post(
      apiPath`/me/collections`,
      { name: "Коты" },
      { signal: controller.signal },
    )
    .catch((e: unknown) => e);
  await received;
  await wait(50);
  controller.abort();
  const error = await posting;
  expect(error).toMatchObject({ name: "RequestAbortedError" });
  expect(isOutcomeUnknown(error)).toBe(true);
});

it("ответ 409 получен, тело не дочитано из-за отмены — известный отказ по статусу", async () => {
  hold = { status: 409, partial: '{"code":' };
  const api = await client();
  const controller = new AbortController();
  const posting = api
    .post(
      apiPath`/me/collections`,
      { name: "Коты" },
      { signal: controller.signal },
    )
    .catch((e: unknown) => e);
  await received;
  await wait(50);
  controller.abort();
  const error = await posting;
  expect(error).toMatchObject({
    name: "ApiError",
    status: 409,
    outcome: "rejected",
  });
  expect((error as Error).cause).toMatchObject({ name: "AbortError" });
});

it("контроль: отмена GET остаётся обычной отменой", async () => {
  const api = await client();
  const controller = new AbortController();
  const reading = api
    .get(apiPath`/me/saved`, { signal: controller.signal })
    .catch((e: unknown) => e);
  await received;
  controller.abort();
  const error = await reading;
  expect(error).toMatchObject({ name: "AbortError" });
  expect(isOutcomeUnknown(error)).toBe(false);
});
