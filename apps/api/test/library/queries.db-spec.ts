import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { schemaErrors } from "../../../web/src/test/openapiSchema.ts";
import { createApp } from "../../src/app.ts";
import type { PrismaClient } from "../../src/db/client.ts";
import { csrfToken, issueSession } from "../../src/modules/accounts/session.ts";
import { createMigratedDatabase } from "../db/migrated-database.ts";

// Три маршрута чтения MB-407 через HTTP и PostgreSQL.
const database = createMigratedDatabase("queries");
let db: PrismaClient;
let server: Server | undefined;
let base: string;
/** Число обращений сервера к Prisma — для проверки отсутствия N+1. */
let operations = 0;
/**
 * Выполняется один раз перед загрузкой карточек по ID: так тест вставляет
 * скрытие мема между выбором ID и сборкой карточек (R1).
 */
let beforeCards: (() => Promise<unknown>) | undefined;

beforeAll(async () => {
  db = await database.client();
  const counted = (await database.client()).$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        operations++;
        const where = (args as { where?: { id?: { in?: unknown } } }).where;
        if (model === "Post" && operation === "findMany" && where?.id?.in) {
          const hook = beforeCards;
          beforeCards = undefined;
          await hook?.();
        }
        return query(args);
      },
    },
  }) as unknown as PrismaClient;
  server = createApp([], () => counted).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Нет порта");
  base = "http://127.0.0.1:" + address.port + "/api";
});
afterAll(async () => {
  try {
    if (server)
      await new Promise<void>((resolve) => server!.close(() => resolve()));
  } finally {
    await database.drop();
  }
});

type Member = { id: string; cookie: string; csrf: string };
type State = "visible" | "hidden" | "deleted";
type Item = { id: string } & Record<string, unknown>;
type Page = { items: Item[]; nextCursor: string | null };

const day = (n: number) => new Date(Date.UTC(2026, 0, n));
const byIdDesc = (ids: string[]) => [...ids].sort().reverse();

async function member(): Promise<Member> {
  const nickname = "u" + randomUUID().slice(0, 12);
  const { id } = await db.account.create({
    data: { email: nickname + "@example.invalid", nickname, passwordHash: "x" },
  });
  const { token, row } = await issueSession(db, id);
  return { id, cookie: "mb_session=" + token, csrf: csrfToken(row) };
}
async function post(authorId: string, at = day(1), state: State = "visible") {
  const { id } = await db.post.create({
    data: {
      authorId,
      state,
      publishedAt: at,
      caption: "Подпись",
      ownWork: true,
      objectKey: randomUUID(),
      mime: "image/png",
      byteSize: 1,
      width: 30,
      height: 40,
      categories: {
        create: ["Б", "А"].map((name) => ({
          category: { create: { name: name + randomUUID() } },
        })),
      },
      tags: {
        create: [
          { tagKey: "кот", label: "Кот" },
          { tagKey: "снят", label: "Снят", blocked: true },
        ],
      },
    },
  });
  return id;
}
const save = (userId: string, postId: string, createdAt = day(1)) =>
  db.savedPost.create({ data: { userId, postId, createdAt } });

/** Коллекция с мемами; несохранённые мемы сначала сохраняются. */
async function collection(ownerId: string, name: string, posts: string[] = []) {
  await db.savedPost.createMany({
    data: posts.map((postId) => ({ userId: ownerId, postId })),
    skipDuplicates: true,
  });
  const { id } = await db.collection.create({
    data: {
      ownerId,
      name,
      items: { create: posts.map((postId) => ({ postId })) },
    },
  });
  return id;
}

async function request(path: string, cookie?: string) {
  const response = await fetch(base + path, {
    headers: cookie ? { cookie } : {},
  });
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, text: await response.text() };
}
async function read(path: string, who: Member): Promise<Page> {
  const { status, text } = await request(path, who.cookie);
  expect(status, text).toBe(200);
  return JSON.parse(text);
}
const status = async (path: string, who: Member) =>
  (await request(path, who.cookie)).status;
const ids = (page: Page) => page.items.map((item) => item.id);
const withQuery = (path: string, query: string) =>
  path + (path.includes("?") ? "&" : "?") + query;

/** Обходит список по nextCursor и возвращает ID каждой страницы. */
async function pages(path: string, who: Member, limit: number) {
  const result: string[][] = [];
  let cursor: string | null = null;
  do {
    const page: Page = await read(
      withQuery(path, `limit=${limit}`) + (cursor ? `&cursor=${cursor}` : ""),
      who,
    );
    result.push(ids(page));
    cursor = page.nextCursor;
  } while (cursor && result.length < 20);
  return result;
}
const cursorOf = async (path: string, who: Member) => {
  const { nextCursor } = await read(withQuery(path, "limit=1"), who);
  expect(nextCursor).toEqual(expect.any(String));
  return nextCursor!;
};

describe("общие правила трёх списков", () => {
  it("без сессии и гостю — 401, владельцу хватает cookie без CSRF", async () => {
    const owner = await member();
    const own = await collection(owner.id, "Своя");
    const guest = "mb_session=" + (await issueSession(db, null)).token;
    for (const path of [
      "/me/saved",
      "/me/collections",
      `/me/collections/${own}/posts`,
    ]) {
      expect((await request(path)).status).toBe(401);
      expect((await request(path, guest)).status).toBe(401);
      expect(await status(path, owner)).toBe(200);
    }
  });

  it("limit по умолчанию 20, допустимо 1–50, иначе 400", async () => {
    const owner = await member();
    const posts = await Promise.all(
      Array.from({ length: 51 }, () => post(owner.id)),
    );
    const own = await collection(owner.id, "Большая", posts);
    await db.collection.createMany({
      data: posts.slice(1).map(() => ({ ownerId: owner.id, name: "Ещё" })),
    });
    for (const path of [
      "/me/saved",
      "/me/collections",
      `/me/collections/${own}/posts`,
    ]) {
      const size = async (query: string) => {
        const page = await read(path + query, owner);
        expect(page.nextCursor).not.toBeNull();
        return page.items.length;
      };
      expect(await size("")).toBe(20);
      expect(await size("?limit=1")).toBe(1);
      expect(await size("?limit=50")).toBe(50);
      for (const query of [
        "limit=0",
        "limit=51",
        "limit=-1",
        "limit=1.5",
        "limit=x",
        "limit=",
        "limit=1&limit=2",
      ])
        expect(await status(`${path}?${query}`, owner), query).toBe(400);
    }
  });

  it("курсор действует только для своего владельца, списка, коллекции и фильтра", async () => {
    const [a, b] = [await member(), await member()];
    const posts = [await post(a.id), await post(a.id)];
    const first = await collection(a.id, "Первая", posts);
    const second = await collection(a.id, "Вторая", posts);
    const foreign = await collection(b.id, "Чужая", posts);
    await collection(b.id, "Чужая 2", posts);
    const lists = [
      "/me/saved",
      "/me/collections",
      `/me/collections?postId=${posts[0]}`,
      `/me/collections?postId=${posts[1]}`,
      `/me/collections/${first}/posts`,
      `/me/collections/${second}/posts`,
    ];
    for (const source of lists) {
      const cursor = await cursorOf(source, a);
      for (const target of lists)
        expect(
          await status(withQuery(target, `cursor=${cursor}`), a),
          `${source} → ${target}`,
        ).toBe(source === target ? 200 : 400);
      for (const target of [
        ...lists.slice(0, 4),
        `/me/collections/${foreign}/posts`,
      ])
        expect(await status(withQuery(target, `cursor=${cursor}`), b)).toBe(
          400,
        );
    }
  });

  it("повреждённый курсор — 400, а не 500", async () => {
    const owner = await member();
    const posts = [await post(owner.id), await post(owner.id)];
    const own = await collection(owner.id, "Своя", posts);
    await collection(owner.id, "Ещё");
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    for (const path of [
      "/me/saved",
      "/me/collections",
      `/me/collections/${own}/posts`,
    ]) {
      const good = await cursorOf(path, owner);
      const [scope, id] = JSON.parse(
        Buffer.from(good, "base64url").toString(),
      ) as string[];
      for (const bad of [
        "",
        "x",
        encode(null),
        encode({}),
        encode([scope]),
        encode([scope, "x", day(1)]),
        encode([null, id, day(1)]),
        encode([scope, [id], day(1)]),
        encode([scope, id, day(1), "x"]),
        `${good}&cursor=${good}`,
        `${good}&cursor=`,
        `${good}!`,
        `${good}%20`,
        `${good}=`,
        `${good.slice(0, 4)}.${good.slice(4)}`,
      ])
        expect(await status(`${path}?cursor=${bad}`, owner), bad).toBe(400);
      if (path !== "/me/collections")
        for (const at of [
          undefined,
          "x",
          "0000-01-01T00:00:00.000Z",
          "-271821-04-20T00:00:00.000Z",
          ["2026-01-01T00:00:00.000Z"],
          Date.parse("2026-01-01T00:00:00.000Z"),
        ])
          expect(
            await status(`${path}?cursor=${encode([scope, id, at])}`, owner),
            String(at),
          ).toBe(400);
    }
  });

  it("число запросов к БД не зависит от числа элементов", async () => {
    const small = await member();
    const large = await member();
    const reader = async (who: Member, size: number) => {
      // Свои публикации: для них читается и число лайков.
      const posts = await Promise.all(
        Array.from({ length: size }, () => post(who.id)),
      );
      const own = await collection(who.id, "Своя", posts);
      for (let n = 1; n < size; n++) await collection(who.id, "Ещё", posts);
      const counts: number[] = [];
      for (const path of [
        "/me/saved",
        `/me/collections?postId=${posts[0]}`,
        `/me/collections/${own}/posts`,
      ]) {
        operations = 0;
        expect((await read(path, who)).items).toHaveLength(size);
        counts.push(operations);
      }
      return counts;
    };
    expect(await reader(large, 8)).toEqual(await reader(small, 1));
  });
});

describe("R1: мем скрыт после выбора ID", () => {
  it("исчезает из сохранённого и состава коллекции, страница продолжается", async () => {
    const owner = await member();
    const posts: string[] = [];
    for (let n = 1; n <= 3; n++) {
      posts.unshift(await post(owner.id, day(n)));
      await save(owner.id, posts[0]!, day(n));
    }
    const id = await collection(owner.id, "Своя", posts);
    for (const [path, state] of [
      ["/me/saved?limit=2", "hidden"],
      [`/me/collections/${id}/posts?limit=2`, "deleted"],
    ] as const) {
      beforeCards = () =>
        db.post.update({ where: { id: posts[0] }, data: { state } });
      const page = await read(path, owner);
      expect(beforeCards).toBeUndefined();
      expect(ids(page)).toEqual([posts[1]]);
      const next = await read(`${path}&cursor=${page.nextCursor}`, owner);
      expect(ids(next)).toEqual([posts[2]]);
      await db.post.update({
        where: { id: posts[0] },
        data: { state: "visible" },
      });
    }
  });

  it("GET /posts/{id} отвечает 404, правка автором своего скрытого мема — 200", async () => {
    const author = await member();
    const id = await post(author.id);
    for (const state of ["hidden", "deleted"] as const) {
      beforeCards = () => db.post.update({ where: { id }, data: { state } });
      const { status, text } = await request(`/posts/${id}`, author.cookie);
      expect(beforeCards).toBeUndefined();
      expect([status, text]).toEqual([
        404,
        expect.stringContaining("NOT_FOUND"),
      ]);
      await db.post.update({ where: { id }, data: { state: "visible" } });
    }

    await db.post.update({ where: { id }, data: { state: "hidden" } });
    const card = await db.post.findUniqueOrThrow({
      where: { id },
      select: { categories: { select: { categoryId: true } } },
    });
    const response = await fetch(`${base}/posts/${id}/metadata`, {
      method: "PUT",
      headers: {
        cookie: author.cookie,
        "X-CSRF-Token": author.csrf,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        revision: 1,
        metadata: {
          caption: "Правка",
          categoryIds: card.categories.map((item) => item.categoryId),
          ownWork: true,
        },
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id,
      caption: "Правка",
      owner: { revision: 2 },
    });
  });
});

describe("GET /me/saved", () => {
  it("сначала новые сохранения, при равном времени — ID по убыванию; обход без дублей", async () => {
    const [owner, other] = [await member(), await member()];
    const same = [];
    for (let n = 0; n < 4; n++) {
      const id = await post(other.id, day(20 - n));
      await save(owner.id, id, day(5));
      same.push(id);
    }
    // Порядок задаёт дата сохранения, а не публикации.
    const newest = await post(other.id, day(1));
    await save(owner.id, newest, day(6));
    const oldest = await post(other.id, day(28));
    await save(owner.id, oldest, day(4));
    const order = [newest, ...byIdDesc(same), oldest];

    expect(ids(await read("/me/saved", owner))).toEqual(order);
    expect(await pages("/me/saved", owner, 4)).toEqual([
      order.slice(0, 4),
      order.slice(4),
    ]);
    // Размер кратен странице: лишней пустой страницы нет.
    expect(await pages("/me/saved", owner, 3)).toEqual([
      order.slice(0, 3),
      order.slice(3),
    ]);
    expect(await pages("/me/saved", owner, 1)).toEqual(order.map((id) => [id]));
  });

  it("новое сохранение и скрытие мема на границе не сбивают следующую страницу", async () => {
    const owner = await member();
    const posts: string[] = [];
    for (let n = 1; n <= 4; n++) {
      posts.unshift(await post(owner.id));
      await save(owner.id, posts[0]!, day(n));
    }
    const first = await read("/me/saved?limit=2", owner);
    expect(ids(first)).toEqual(posts.slice(0, 2));
    await save(owner.id, await post(owner.id), day(9));
    await db.post.update({
      where: { id: posts[1] },
      data: { state: "hidden" },
    });
    const next = await read(
      `/me/saved?limit=2&cursor=${first.nextCursor}`,
      owner,
    );
    expect(ids(next)).toEqual(posts.slice(2));
    expect(next.nextCursor).toBeNull();
  });

  it("каждый видит только свои сохранения; владелец берётся из сессии", async () => {
    const [a, b] = [await member(), await member()];
    const [onlyA, onlyB, both] = [
      await post(a.id),
      await post(a.id),
      await post(a.id),
    ];
    await save(a.id, onlyA);
    await save(b.id, onlyB);
    for (const { id } of [a, b]) await save(id, both, day(2));
    expect(ids(await read("/me/saved", a))).toEqual([both, onlyA]);
    expect(
      ids(await read(`/me/saved?userId=${a.id}&ownerId=${a.id}`, b)),
    ).toEqual([both, onlyB]);
    expect(await read("/me/saved", await member())).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("карточки совпадают с GET /posts/{id} и схемой Posts; owner — только у своих", async () => {
    const [owner, author] = [await member(), await member()];
    const own = await post(owner.id);
    const foreign = await post(author.id);
    const id = await collection(owner.id, "Своя", [own, foreign]);
    await db.postLike.createMany({
      data: [
        { userId: owner.id, postId: foreign },
        { userId: author.id, postId: own },
        { userId: author.id, postId: foreign },
      ],
    });
    for (const path of ["/me/saved", `/me/collections/${id}/posts`]) {
      const page = await read(path, owner);
      expect(schemaErrors("Posts", page)).toEqual([]);
      const card = (postId: string) =>
        page.items.find((item) => item.id === postId);
      for (const postId of [own, foreign])
        expect(card(postId)).toEqual(
          JSON.parse((await request(`/posts/${postId}`, owner.cookie)).text),
        );
      expect(card(own)).toMatchObject({
        liked: false,
        saved: true,
        tags: ["Кот"],
        owner: { likeCount: 1 },
      });
      expect(card(foreign)).toMatchObject({ liked: true, saved: true });
      expect(card(foreign)).not.toHaveProperty("owner");
    }
  });
});

describe("коллекции", () => {
  it("G3: скрытые и удалённые мемы исчезают из списков, счётчика и обложек, отметки остаются в БД", async () => {
    const [owner, author] = [await member(), await member()];
    const shown = await post(author.id, day(1));
    // Скрытые новее видимого: без фильтра они заняли бы обложки.
    const hidden = await post(author.id, day(2));
    const deleted = await post(author.id, day(3));
    // Автор тоже не видит свой скрытый мем в библиотеке.
    const ownHidden = await post(owner.id, day(4));
    const all = [shown, hidden, deleted, ownHidden];
    const mixed = await collection(owner.id, "Смешанная", all);
    const gone = await collection(owner.id, "Скрытая", [hidden, deleted]);
    const marks = () =>
      Promise.all([
        db.savedPost.findMany({
          where: { userId: owner.id },
          orderBy: { postId: "asc" },
        }),
        db.collectionItem.count({ where: { ownerId: owner.id } }),
      ]);
    const lists = async () => ({
      saved: ids(await read("/me/saved", owner)).sort(),
      mixed: ids(await read(`/me/collections/${mixed}/posts`, owner)),
      gone: ids(await read(`/me/collections/${gone}/posts`, owner)),
      counts: Object.fromEntries(
        (await read("/me/collections", owner)).items.map((item) => [
          item.id,
          [
            item.visibleCount,
            (item.covers as { url: string }[]).map((c) => c.url),
          ],
        ]),
      ),
    });
    const url = (id: string) => `/api/posts/${id}/image`;
    const before = await marks();
    expect((await lists()).counts[mixed]).toEqual([
      4,
      [ownHidden, deleted, hidden].map(url),
    ]);

    const state = (id: string, value: State) =>
      db.post.update({ where: { id }, data: { state: value } });
    await state(hidden, "hidden");
    await state(deleted, "deleted");
    await state(ownHidden, "hidden");
    expect(await lists()).toEqual({
      saved: [shown],
      mixed: [shown],
      gone: [],
      counts: { [mixed]: [1, [url(shown)]], [gone]: [0, []] },
    });
    expect(await marks()).toEqual(before);
  });

  it("список: ID по возрастанию, пустая коллекция, до трёх свежих обложек, без containsPost", async () => {
    const owner = await member();
    const posts = [];
    for (const n of [2, 4, 1, 3]) posts.push(await post(owner.id, day(n)));
    const [second, newest, , third] = posts;
    const full = await collection(owner.id, "Полная", posts);
    const empty = await collection(owner.id, "Пустая");
    const image = (id?: string) => ({
      url: `/api/posts/${id}/image`,
      width: 30,
      height: 40,
    });
    expect(await read("/me/collections", owner)).toEqual({
      items: [
        {
          id: full,
          name: "Полная",
          visibleCount: 4,
          covers: [newest, third, second].map(image),
        },
        { id: empty, name: "Пустая", visibleCount: 0, covers: [] },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
      nextCursor: null,
    });

    for (let n = 0; n < 3; n++) await collection(owner.id, "Ещё");
    const order = ids(await read("/me/collections", owner));
    expect(order).toEqual([...order].sort());
    expect(await pages("/me/collections", owner, 2)).toEqual([
      order.slice(0, 2),
      order.slice(2, 4),
      order.slice(4),
    ]);
  });

  it("каждый видит только свои коллекции; без коллекций — пустой список", async () => {
    const [a, b] = [await member(), await member()];
    const shared = await post(a.id);
    const ofA = await collection(a.id, "Секрет", [shared]);
    const ofB = await collection(b.id, "Другая");
    expect(ids(await read("/me/collections", a))).toEqual([ofA]);
    expect(ids(await read(`/me/collections?ownerId=${a.id}`, b))).toEqual([
      ofB,
    ]);
    expect(await read("/me/collections", await member())).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("postId добавляет containsPost в каждый элемент, в том числе на следующей странице", async () => {
    const [a, b] = [await member(), await member()];
    const [target, other] = [await post(a.id), await post(a.id)];
    const expected = {
      [await collection(a.id, "С мемом", [target, other])]: true,
      [await collection(a.id, "Тоже с мемом", [target])]: true,
      [await collection(a.id, "С другим", [other])]: false,
      [await collection(a.id, "Пустая")]: false,
    };
    // Чужое членство на ответ не влияет.
    const ofB = await collection(b.id, "Чужая", [other]);

    const contains = async (postId: string, who = a) => {
      const seen: Record<string, unknown> = {};
      let cursor = "";
      do {
        const page = await read(
          `/me/collections?limit=3&postId=${postId}${cursor}`,
          who,
        );
        for (const item of page.items) seen[item.id] = item.containsPost;
        cursor = page.nextCursor ? "&cursor=" + page.nextCursor : "";
      } while (cursor);
      return seen;
    };
    expect(await contains(target)).toEqual(expected);
    expect(await contains(target.toUpperCase())).toEqual(expected);
    expect(await contains(target, b)).toEqual({ [ofB]: false });

    const none = Object.fromEntries(
      Object.keys(expected).map((id) => [id, false]),
    );
    expect(await contains(randomUUID())).toEqual(none);
    // Недоступный мем неотличим от неизвестного.
    await db.post.update({ where: { id: target }, data: { state: "hidden" } });
    expect(await contains(target)).toEqual(none);

    for (const query of [
      "postId=",
      "postId=x",
      `postId=${target}&postId=${other}`,
    ])
      expect(await status(`/me/collections?${query}`, a)).toBe(400);
  });

  it("состав: свежие мемы первыми, при равном времени — ID по убыванию; обход без дублей", async () => {
    const owner = await member();
    const same = [];
    for (let n = 0; n < 4; n++) same.push(await post(owner.id, day(5)));
    const newest = await post(owner.id, day(6));
    const order = [newest, ...byIdDesc(same)];
    const id = await collection(owner.id, "Своя", [...same, newest]);
    // Те же мемы в другой коллекции и мем вне коллекции выдачу не меняют.
    await collection(owner.id, "Другая", [...order, await post(owner.id)]);
    const path = `/me/collections/${id}/posts`;
    expect(ids(await read(path, owner))).toEqual(order);
    expect(await pages(path, owner, 2)).toEqual([
      order.slice(0, 2),
      order.slice(2, 4),
      order.slice(4),
    ]);
    const empty = await collection(owner.id, "Пустая");
    expect(await read(`/me/collections/${empty}/posts`, owner)).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("чужая и неизвестная коллекция — одинаковый 404, неверный ID — 400", async () => {
    const [a, b] = [await member(), await member()];
    const posts = [await post(a.id), await post(a.id)];
    const own = await collection(a.id, "Секрет", posts);
    const cursor = await cursorOf(`/me/collections/${own}/posts`, a);
    const seen = new Set<string>();
    for (const id of [own, own.toUpperCase(), randomUUID()])
      for (const query of ["", `?cursor=${cursor}`]) {
        const { status, text } = await request(
          `/me/collections/${id}/posts${query}`,
          b.cookie,
        );
        expect(status).toBe(404);
        seen.add(text);
      }
    expect(seen.size).toBe(1);
    expect(await status("/me/collections/not-a-uuid/posts", a)).toBe(400);
  });
});
