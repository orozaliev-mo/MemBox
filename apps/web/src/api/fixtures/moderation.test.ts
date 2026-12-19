import { describe, expect, it } from "vitest";
import { openapi, schemaErrors } from "../../test/openapiSchema";
import { createApiClient } from "../client";
import { apiPath } from "../apiPath";
import { ApiError } from "../errors";
import { createFixtureTransport } from "./fixtureTransport";
import { fixturePost } from "./catalog";
import { fixtureMemberSession } from "./session";
import {
  createModerationFixtures,
  fixtureHiddenPostId,
  fixtureReports,
} from "./moderation";

interface Queue {
  items: { id: string }[];
  nextCursor: string | null;
}

function client(role?: "member" | "moderator") {
  const fixtures = createModerationFixtures({ role });
  const api = createApiClient({
    transport: createFixtureTransport({
      handlers: {
        "GET /session": { status: 200, body: fixtureMemberSession },
        ...fixtures.handlers,
      },
    }),
  });
  return { api, fixtures };
}

const status = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: unknown) => (error instanceof ApiError ? error.status : error),
  );

/** Decision — oneOf: тело подходит ровно под один вариант (проверяльщик oneOf не знает). */
function decisionMatches(body: Record<string, unknown>) {
  const variants = (
    openapi.components.schemas.Decision as unknown as {
      oneOf: {
        required: string[];
        properties: Record<string, { enum?: string[] }>;
      }[];
    }
  ).oneOf;
  return variants.filter(
    ({ required, properties }) =>
      required.every((key) => key in body) &&
      Object.keys(body).every((key) => key in properties) &&
      Object.entries(body).every(
        ([key, value]) =>
          typeof value === "string" &&
          (!properties[key]!.enum || properties[key]!.enum!.includes(value)),
      ),
  ).length;
}

const reportPath = apiPath`/posts/${fixturePost.id}/reports`;
const decisionPath = (id: string) =>
  apiPath`/moderation/reports/${id}/decision`;
const input = (reason: string, note?: string) => ({
  requestKey: "00000000-0000-4000-8000-000000000002",
  reason,
  ...(note === undefined ? {} : { note }),
});

describe("MB-207: фикстуры жалоб и модерации", () => {
  it("обращения, очередь, тела жалобы и решений соответствуют схемам", () => {
    for (const report of fixtureReports)
      expect(schemaErrors("Report", report)).toEqual([]);
    expect(
      schemaErrors("Queue", { items: fixtureReports, nextCursor: null }),
    ).toEqual([]);
    expect(schemaErrors("ReportInput", input("irrelevant_tag"))).toEqual([]);
    expect(schemaErrors("ReportInput", input("other", "Текст"))).toEqual([]);
    for (const body of [
      { action: "keep" },
      { action: "hide" },
      { action: "remove_tag", tag: "созвон" },
    ])
      expect(decisionMatches(body)).toBe(1);
    expect(decisionMatches({ action: "remove_tag" })).toBe(0);
    expect(decisionMatches({ action: "keep", tag: "x" })).toBe(0);
  });

  it("жалоба: 201 с Receipt, повтор ключа и данных — тот же receipt, с изменениями — 409, скрытый мем — 404", async () => {
    const { api } = client();
    const first = await api.post<{ id: string }>(
      reportPath,
      input("irrelevant_tag"),
    );
    expect(schemaErrors("Receipt", first)).toEqual([]);
    expect(await api.post(reportPath, input("irrelevant_tag"))).toEqual(first);
    expect(await status(api.post(reportPath, input("other")))).toBe(409);
    expect(
      await status(
        api.post(apiPath`/posts/${fixtureHiddenPostId}/reports`, {
          ...input("other"),
          requestKey: "00000000-0000-4000-8000-000000000003",
        }),
      ),
    ).toBe(404);
  });

  it("очередь: страницы по курсору до nextCursor=null, пустая, участник — 403", async () => {
    const { api } = client();
    const first = await api.get<Queue>(apiPath`/moderation/reports`);
    expect(schemaErrors("Queue", first)).toEqual([]);
    expect(first.items).toHaveLength(2);
    const second = await api.get<Queue>(apiPath`/moderation/reports`, {
      query: { cursor: first.nextCursor! },
    });
    expect(second.nextCursor).toBeNull();
    expect([...first.items, ...second.items].map((r) => r.id)).toEqual(
      fixtureReports.map((r) => r.id),
    );

    const none = createModerationFixtures({ reports: [] }).handlers;
    const emptyApi = createApiClient({
      transport: createFixtureTransport({
        handlers: {
          "GET /session": { status: 200, body: fixtureMemberSession },
          ...none,
        },
      }),
    });
    expect(await emptyApi.get(apiPath`/moderation/reports`)).toEqual({
      items: [],
      nextCursor: null,
    });

    const member = client("member").api;
    expect(await status(member.get(apiPath`/moderation/reports`))).toBe(403);
    expect(
      await status(
        member.put(decisionPath(fixtureReports[0]!.id), { action: "keep" }),
      ),
    ).toBe(403);
  });

  it("изображение: открытое обращение — 200, удалённый мем и участник — 404/403", async () => {
    // Файл читает <img>, не клиент JSON: проверяем статус транспорта.
    const image = async (role: "member" | "moderator", id: string) => {
      const transport = createFixtureTransport({
        handlers: createModerationFixtures({ role }).handlers,
      });
      const response = await transport(`/api/moderation/reports/${id}/image`, {
        method: "GET",
      });
      return response.status;
    };
    const [visible, , deleted] = fixtureReports;
    expect(await image("moderator", visible!.id)).toBe(200);
    expect(await image("moderator", deleted!.id)).toBe(404);
    expect(await image("member", visible!.id)).toBe(403);
  });

  it("решение: 204, повтор того же — 204, другое — 409, конкурирующее и исчезнувший тег — 409", async () => {
    const { api, fixtures } = client();
    const [tagged, rights, deleted] = fixtureReports;
    const path = decisionPath(tagged!.id);
    const removeTag = { action: "remove_tag", tag: "кот" };
    expect(await status(api.put(path, removeTag))).toBe("ok");
    expect(await status(api.put(path, removeTag))).toBe("ok");
    expect(await status(api.put(path, { action: "keep" }))).toBe(409);

    fixtures.decideElsewhere(rights!.id, { action: "hide" });
    expect(
      await status(api.put(decisionPath(rights!.id), { action: "keep" })),
    ).toBe(409);
    expect(
      await status(
        api.put(decisionPath(deleted!.id), {
          action: "remove_tag",
          tag: "нет",
        }),
      ),
    ).toBe(409);
    expect(
      await status(api.put(decisionPath(deleted!.id), { action: "hide" })),
    ).toBe(409);
    expect(
      await status(api.put(decisionPath(deleted!.id), { action: "keep" })),
    ).toBe("ok");
    const queue = await api.get<Queue>(apiPath`/moderation/reports`);
    expect(queue.items).toEqual([]);
  });
});
