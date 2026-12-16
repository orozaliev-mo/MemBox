import { afterEach, describe, expect, it, vi } from "vitest";
import { apiPath } from "../apiPath";
import { createApiClient } from "../client";
import { ApiError, NetworkError, isOutcomeUnknown } from "../errors";
import {
  createFixtureTransport,
  fixtureErrorStatuses,
} from "./fixtureTransport";
import { fixtureErrorBodies } from "./errors";
import { fixtureGuestSession, fixtureMemberSession } from "./session";
import { createDevFixtureTransport } from "./devFixtures";
import {
  fixtureCategories,
  fixtureFeedPage,
  fixtureOwnPost,
  fixturePost,
} from "./catalog";
import { toMetadata } from "../../features/posts/post";
import { errorExample, schemaErrors } from "../../test/openapiSchema";

afterEach(() => vi.useRealTimers());

const sessionOnly = () =>
  createFixtureTransport({
    handlers: { "GET /session": { status: 200, body: fixtureGuestSession } },
  });

describe("соответствие OpenAPI", () => {
  it("сессии гостя и участника соответствуют схеме Session", () => {
    expect(schemaErrors("Session", fixtureGuestSession)).toEqual([]);
    expect(schemaErrors("Session", fixtureMemberSession)).toEqual([]);
  });

  it("MB-203: категории, публикация и тело интересов соответствуют схемам", () => {
    expect(schemaErrors("Categories", fixtureCategories)).toEqual([]);
    expect(schemaErrors("Post", fixturePost)).toEqual([]);
    expect(schemaErrors("Interests", { categoryIds: [] })).toEqual([]);
    expect(
      schemaErrors("Interests", {
        categoryIds: fixtureCategories.items.map((c) => c.id),
      }),
    ).toEqual([]);
  });

  it("MB-205: порции ленты всех вариантов соответствуют схемам FeedPage и Post", () => {
    // Проверяльщик не знает maxItems: элементы — по схеме Post, предел — отдельно.
    const pages = [0, 1, 10, 12].flatMap((total) =>
      [0, 1, 2].map((pageNo) => fixtureFeedPage(pageNo, total)),
    );
    for (const page of pages) {
      expect(
        schemaErrors("FeedPage", page).filter(
          (error) =>
            error !== "FeedPage.items: проверяльщик не поддерживает maxItems",
        ),
      ).toEqual([]);
      expect(page.items.flatMap((item) => schemaErrors("Post", item))).toEqual(
        [],
      );
      expect(page.items.length).toBeLessThanOrEqual(10);
    }
    expect(new Set(pages.map((page) => page.tail))).toEqual(
      new Set(["more", "catalog_empty", "all_viewed", "check_new"]),
    );
  });

  it("MB-204: своя публикация, Metadata и Edit из формы соответствуют схемам", () => {
    expect(schemaErrors("Post", fixtureOwnPost)).toEqual([]);
    const metadata = toMetadata({
      categoryIds: [fixtureCategories.items[0]!.id],
      caption: " ",
      tags: "Кот, #кот пятница",
      ownWork: false,
      source: "Архив",
      usageBasis: "Разрешение",
    });
    expect(schemaErrors("Metadata", metadata)).toEqual([]);
    expect(schemaErrors("Edit", { revision: 1, metadata })).toEqual([]);
  });

  it("MB-203: проверяльщик ловит нарушения массивов, integer и null", () => {
    const [first] = fixtureCategories.items;
    expect(
      schemaErrors("Interests", { categoryIds: [first!.id, first!.id] }),
    ).not.toEqual([]);
    expect(schemaErrors("Interests", { categoryIds: "x" })).not.toEqual([]);
    expect(
      schemaErrors("Post", { ...fixturePost, categories: [] }),
    ).not.toEqual([]);
    expect(
      schemaErrors("Post", {
        ...fixturePost,
        image: { ...fixturePost.image, width: 0 },
      }),
    ).not.toEqual([]);
    expect(schemaErrors("Post", { ...fixturePost, liked: null })).not.toEqual(
      [],
    );
    expect(schemaErrors("Post", { ...fixturePost, caption: null })).toEqual([]);
  });

  it("тела ошибок совпадают с примерами components.responses и схемой Error", () => {
    for (const status of fixtureErrorStatuses) {
      expect(fixtureErrorBodies[status]).toEqual(errorExample(status));
      expect(schemaErrors("Error", fixtureErrorBodies[status])).toEqual([]);
    }
  });

  it("проверяльщик схем ловит нарушения", () => {
    expect(schemaErrors("Session", { authenticated: "нет" })).not.toEqual([]);
    expect(
      schemaErrors("Error", { code: "X", message: "y", extra: 1 }),
    ).not.toEqual([]);
    expect(
      schemaErrors("Session", { ...fixtureMemberSession, role: "admin" }),
    ).not.toEqual([]);
  });

  it("R9: проверяет format uuid и date-time", () => {
    expect(
      schemaErrors("Session", {
        ...fixtureMemberSession,
        user: { id: "not-a-uuid", nickname: "n" },
      }),
    ).not.toEqual([]);
    expect(
      schemaErrors("Session", { ...fixtureGuestSession, expiresAt: "завтра" }),
    ).not.toEqual([]);
    expect(
      schemaErrors("Session", {
        ...fixtureGuestSession,
        expiresAt: "2026-12-31",
      }),
    ).not.toEqual([]);
    // Profile.nickname: 1–32 символа (MB-102).
    for (const nickname of ["", "я".repeat(33)])
      expect(
        schemaErrors("Session", {
          ...fixtureMemberSession,
          user: { ...fixtureMemberSession.user, nickname },
        }),
      ).not.toEqual([]);
    expect(
      schemaErrors("Session", {
        ...fixtureMemberSession,
        user: { ...fixtureMemberSession.user, nickname: "я".repeat(32) },
      }),
    ).toEqual([]);
  });
});

describe("транспорт фикстур", () => {
  it("отвечает данными и 204 через тот же клиент", async () => {
    const transport = createFixtureTransport({
      handlers: {
        "GET /session": { status: 200, body: fixtureMemberSession },
        "GET /profiles/:userId": ({ params }) => ({
          status: 200,
          body: { id: params.userId, nickname: "n" },
        }),
        "DELETE /session": { status: 204 },
      },
    });
    const api = createApiClient({ transport });
    expect(await api.loadSession()).toMatchObject({ authenticated: true });
    expect(await api.get(apiPath`/profiles/${"u1"}`)).toEqual({
      id: "u1",
      nickname: "n",
    });
    expect(await api.delete(apiPath`/session`)).toBeUndefined();
  });

  it("MB-203: вход, категории, интересы и действия с мемом", async () => {
    const api = createApiClient({
      transport: createDevFixtureTransport({ delayMs: 0 }),
    });
    await api.loadSession();
    const session = await api.post<unknown>(apiPath`/session`, {
      email: "member@example.invalid",
      password: "example-only-phrase",
    });
    expect(schemaErrors("Session", session)).toEqual([]);
    expect(await api.get(apiPath`/categories`)).toEqual(fixtureCategories);
    expect(await api.get(apiPath`/posts/${fixturePost.id}`)).toEqual(
      fixturePost,
    );
    expect(
      await api.put(apiPath`/me/interests`, { categoryIds: [] }),
    ).toBeUndefined();
    expect(await api.put(apiPath`/me/saved/${fixturePost.id}`)).toBeUndefined();
    expect(await api.put(apiPath`/me/like/${fixturePost.id}`)).toBeUndefined();
  });

  it("MB-204: публикация, правка и удаление в режиме фикстур", async () => {
    const api = createApiClient({
      transport: createDevFixtureTransport({ delayMs: 0 }),
    });
    await api.loadSession();
    const body = new FormData();
    body.append(
      "metadata",
      new Blob([JSON.stringify({ categoryIds: [], ownWork: true })], {
        type: "application/json",
      }),
    );
    expect(await api.post(apiPath`/posts`, body)).toEqual(fixtureOwnPost);
    expect(await api.get(apiPath`/posts/${fixtureOwnPost.id}`)).toEqual(
      fixtureOwnPost,
    );
    expect(
      await api.put(apiPath`/posts/${fixtureOwnPost.id}/metadata`, {
        revision: 1,
        metadata: fixtureOwnPost.owner.metadata,
      }),
    ).toEqual(fixtureOwnPost);
    expect(
      await api.delete(apiPath`/posts/${fixtureOwnPost.id}`),
    ).toBeUndefined();
    await expect(
      api.get(apiPath`/posts/${"00000000-0000-4000-8000-00000000dead"}`),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("MB-205: контекст, порции 10 + 2 + пусто и просмотры в режиме фикстур", async () => {
    const api = createApiClient({
      transport: createDevFixtureTransport({ delayMs: 0 }),
    });
    await api.loadSession();
    const runId = "00000000-0000-4000-8000-0000000000ee";
    const run = await api.put(apiPath`/feeds/${runId}`);
    expect(schemaErrors("Run", run)).toEqual([]);
    expect(run).toMatchObject({ runId, nextPage: 0 });
    const pages = [];
    for (const pageNo of [0, 1, 2])
      pages.push(
        await api.put<{ items: unknown[]; tail: string }>(
          apiPath`/feeds/${runId}/pages/${pageNo}`,
        ),
      );
    expect(pages.map((p) => [p.items.length, p.tail])).toEqual([
      [10, "more"],
      [2, "check_new"],
      [0, "all_viewed"],
    ]);
    expect(
      await api.post(apiPath`/views`, { postIds: [fixturePost.id], runId }),
    ).toBeUndefined();
  });

  it("неизвестный маршрут — 404 NOT_FOUND", async () => {
    const api = createApiClient({ transport: sessionOnly() });
    await expect(api.get(apiPath`/nowhere`)).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
  });

  it.each([401, 403, 409, 500] as const)(
    "стабильная ошибка %i по маршруту",
    async (status) => {
      const transport = createFixtureTransport({
        handlers: {
          "GET /session": { status: 200, body: fixtureGuestSession },
        },
        overrides: { "POST /me/collections": { error: status } },
      });
      const api = createApiClient({ transport });
      for (let i = 0; i < 2; i += 1) {
        const error = await api
          .post(apiPath`/me/collections`, { name: "x" })
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ApiError);
        expect(error).toMatchObject({
          status,
          ...fixtureErrorBodies[status],
          outcome: "rejected",
        });
      }
    },
  );

  it("403 CSRF: клиент перечитывает сессию и повторяет ровно один раз", async () => {
    const seen: string[] = [];
    const transport = createFixtureTransport({
      handlers: {
        "GET /session": () => {
          seen.push("session");
          // Каждая выдача сессии — новый токен, как после обновления CSRF.
          return {
            status: 200,
            body: {
              ...fixtureGuestSession,
              csrfToken: `fixture-${seen.length}`,
            },
          };
        },
        "PUT /me/like/:postId": () => {
          seen.push("put");
          return { error: 403 };
        },
      },
    });
    const api = createApiClient({ transport });
    await expect(api.put(apiPath`/me/like/1`)).rejects.toMatchObject({
      status: 403,
    });
    expect(seen).toEqual(["session", "put", "session", "put"]);
  });

  it("сетевой сбой — NetworkError с неизвестным исходом", async () => {
    const transport = createFixtureTransport({
      handlers: { "GET /session": { status: 200, body: fixtureGuestSession } },
      overrides: { "POST /posts": { network: true } },
    });
    const error = await createApiClient({ transport })
      .post(apiPath`/posts`, new FormData())
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NetworkError);
    expect(isOutcomeUnknown(error)).toBe(true);
  });

  it("задержка: ответ приходит не раньше delayMs", async () => {
    vi.useFakeTimers();
    const transport = createFixtureTransport({
      delayMs: 500,
      handlers: { "GET /session": { status: 200, body: fixtureGuestSession } },
    });
    let done = false;
    const pending = createApiClient({ transport })
      .loadSession()
      .then(() => {
        done = true;
      });
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(done).toBe(true);
  });

  it("отмена во время задержки завершает запрос AbortError", async () => {
    vi.useFakeTimers();
    const transport = createFixtureTransport({
      delayMs: 1000,
      handlers: { "GET /posts/:postId": { status: 200, body: {} } },
    });
    const controller = new AbortController();
    const pending = createApiClient({ transport })
      .get(apiPath`/posts/1`, { signal: controller.signal })
      .catch((e: unknown) => e);
    controller.abort();
    const error = await pending;
    expect((error as DOMException).name).toBe("AbortError");
  });

  it("принимает параметры запроса в адресе", async () => {
    const transport = createFixtureTransport({
      handlers: {
        "GET /search": ({ query }) => ({
          status: 200,
          body: { q: query.get("q") },
        }),
      },
    });
    const result = await createApiClient({ transport }).get(apiPath`/search`, {
      query: { q: "#созвон" },
    });
    expect(result).toEqual({ q: "#созвон" });
  });
});

describe("набор режима разработки", () => {
  it("гостевая сессия, выход и служебный /health", async () => {
    const api = createApiClient({
      transport: createDevFixtureTransport({ delayMs: 0 }),
    });
    expect(await api.loadSession()).toMatchObject({ authenticated: false });
    expect(await api.get(apiPath`/health`)).toEqual({ status: "ok" });
    expect(await api.delete(apiPath`/session`)).toBeUndefined();
  });
});
