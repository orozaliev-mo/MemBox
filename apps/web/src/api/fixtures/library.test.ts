import { describe, expect, it } from "vitest";
import { schemaErrors } from "../../test/openapiSchema";
import { createApiClient } from "../client";
import { apiPath } from "../apiPath";
import { ApiError } from "../errors";
import { createFixtureTransport } from "./fixtureTransport";
import { fixtureOwnPost, fixturePost } from "./catalog";
import { createLibraryFixtures } from "./library";
import { fixtureMemberSession } from "./session";

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
interface Collection {
  id: string;
  name: string;
  covers: unknown[];
  containsPost?: boolean;
}
type Post = { id: string; saved: boolean; liked: boolean };

function client(options: Parameters<typeof createLibraryFixtures>[0] = {}) {
  const fixtures = createLibraryFixtures(options);
  const api = createApiClient({
    transport: createFixtureTransport({
      handlers: {
        "GET /session": { status: 200, body: fixtureMemberSession },
        "GET /posts/:postId": ({ params }) =>
          params.postId === fixturePost.id
            ? { status: 200, body: fixturePost }
            : { error: 404 },
        ...fixtures.handlers,
      },
    }),
  });
  return { api, fixtures };
}

/**
 * Проверяльщик не знает maxItems и отказывается проверять covers:
 * этот отказ отбрасываем и проверяем covers сами (Image, не больше 3).
 */
const noMaxItems = (error: string) =>
  !error.endsWith("covers: проверяльщик не поддерживает maxItems");
function collectionsErrors(
  name: "Collection" | "Collections",
  value: unknown,
): string[] {
  const items = (
    name === "Collection" ? [value] : (value as { items: unknown[] }).items
  ) as { covers: unknown[] }[];
  return [
    ...schemaErrors(name, value).filter(noMaxItems),
    ...items.flatMap((item) => [
      ...item.covers.flatMap((cover) => schemaErrors("Image", cover)),
      ...(item.covers.length > 3 ? ["covers: больше 3"] : []),
    ]),
  ];
}

const status = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: unknown) => (error instanceof ApiError ? error.status : error),
  );

const A = fixturePost.id;
const B = fixtureOwnPost.id;
const membership = (collectionId: string, postId: string) =>
  apiPath`/me/collections/${collectionId}/posts/${postId}`;

describe("MB-208: фикстуры библиотеки", () => {
  it("лайк и сохранение независимы, повтор — 204, Posts по схеме", async () => {
    const { api } = client();
    await api.put(apiPath`/me/like/${A}`);
    await api.put(apiPath`/me/like/${A}`);
    await api.put(apiPath`/me/saved/${A}`);
    await api.delete(apiPath`/me/like/${A}`);
    const saved = await api.get<Page<Post>>(apiPath`/me/saved`);
    expect(schemaErrors("Posts", saved)).toEqual([]);
    expect(saved.items).toMatchObject([{ id: A, saved: true, liked: false }]);
    expect(await status(api.put(apiPath`/me/like/unknown`))).toBe(404);
  });

  it("коллекции: Name → Collection, containsPost только с postId, курсор, 422", async () => {
    const { api } = client({
      collections: [
        { name: "В чат", posts: [] },
        { name: "Работа", posts: [] },
      ],
    });
    const created = await api.post<Collection>(apiPath`/me/collections`, {
      name: " Коты ",
    });
    expect(schemaErrors("Name", { name: "Коты" })).toEqual([]);
    expect(collectionsErrors("Collection", created)).toEqual([]);
    expect(created.name).toBe("Коты");
    expect(
      await status(api.post(apiPath`/me/collections`, { name: "  " })),
    ).toBe(422);
    const first = await api.get<Page<Collection>>(apiPath`/me/collections`);
    expect(collectionsErrors("Collections", first)).toEqual([]);
    expect(first.items[0]!.containsPost).toBeUndefined();
    const second = await api.get<Page<Collection>>(apiPath`/me/collections`, {
      query: { cursor: first.nextCursor! },
    });
    expect(second.nextCursor).toBeNull();
    expect([...first.items, ...second.items].map((c) => c.name)).toEqual([
      "В чат",
      "Работа",
      "Коты",
    ]);
    const withPost = await api.get<Page<Collection>>(apiPath`/me/collections`, {
      query: { postId: A },
    });
    expect(collectionsErrors("Collections", withPost)).toEqual([]);
    expect(withPost.items[0]!.containsPost).toBe(false);
  });

  it("членство: несохранённый мем — 409, мем в двух коллекциях, удаление первой оставляет его во второй и в «Сохранённом»", async () => {
    const { api, fixtures } = client({
      collections: [
        { name: "Первая", posts: [] },
        { name: "Вторая", posts: [] },
      ],
    });
    const [first, second] = fixtures.collections.map((c) => c.id);
    expect(await status(api.put(membership(first!, A)))).toBe(409);
    await api.put(apiPath`/me/saved/${A}`);
    await api.put(membership(first!, A));
    await api.put(membership(second!, A));
    const list = await api.get<Page<Collection>>(apiPath`/me/collections`, {
      query: { postId: A },
    });
    expect(collectionsErrors("Collections", list)).toEqual([]);
    expect(list.items.map((c) => c.containsPost)).toEqual([true, true]);
    await api.delete(apiPath`/me/collections/${first!}`);
    const posts = await api.get<Page<Post>>(
      apiPath`/me/collections/${second!}/posts`,
    );
    expect(schemaErrors("Posts", posts)).toEqual([]);
    expect(posts.items.map((p) => p.id)).toEqual([A]);
    const saved = await api.get<Page<Post>>(apiPath`/me/saved`);
    expect(saved.items.map((p) => p.id)).toEqual([A]);
  });

  it("«Убрать из сохранённого» убирает мем из всех коллекций, лайк остаётся", async () => {
    const { api, fixtures } = client({
      saved: [A, B],
      liked: [A],
      collections: [{ name: "В чат", posts: [A, B] }],
    });
    const [id] = fixtures.collections.map((c) => c.id);
    await api.delete(apiPath`/me/saved/${A}`);
    const posts = await api.get<Page<Post>>(
      apiPath`/me/collections/${id!}/posts`,
    );
    expect(posts.items.map((p) => p.id)).toEqual([B]);
    const saved = await api.get<Page<Post>>(apiPath`/me/saved`);
    expect(saved.items.map((p) => p.id)).toEqual([B]);
    await api.put(apiPath`/me/saved/${A}`);
    const again = await api.get<Page<Post>>(apiPath`/me/saved`);
    expect(again.items.find((p) => p.id === A)?.liked).toBe(true);
  });

  it("неизвестная или чужая коллекция — 404 для чтения, членства и удаления", async () => {
    const { api } = client({ saved: [A] });
    const other = "00000000-0000-4000-8000-00000000c999";
    expect(await status(api.get(apiPath`/me/collections/${other}/posts`))).toBe(
      404,
    );
    expect(await status(api.put(membership(other, A)))).toBe(404);
    expect(await status(api.delete(apiPath`/me/collections/${other}`))).toBe(
      404,
    );
  });
});
