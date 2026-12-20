import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import type { PrismaClient } from "../../src/db/client.ts";
import { csrfToken, issueSession } from "../../src/modules/accounts/session.ts";
import { createMigratedDatabase } from "../db/migrated-database.ts";

// Поиск читает только PostgreSQL: хранилище в этих сценариях не вызывается.
const database = createMigratedDatabase("search");
let db: PrismaClient;
let server: Server;
let base: string;
const work = "aaaaaaaa-0000-4000-8000-000000000001";
const study = "bbbbbbbb-0000-4000-8000-000000000002";
const noStorage = () => {
  throw new Error("Хранилище не должно вызываться");
};
let author: string;
let viewer: { id: string; headers: Record<string, string> };
const ids: Record<string, string> = {};

async function account(nickname: string) {
  const { id } = await db.account.create({
    data: {
      email: nickname + "@example.invalid",
      nickname,
      passwordHash: "unused",
    },
  });
  return id;
}
async function post(
  name: string,
  at: string,
  data: {
    caption?: string;
    categories: string[];
    tags?: [string, string, boolean?][];
    state?: "visible" | "hidden" | "deleted";
    id?: string;
  },
) {
  const time = new Date(at);
  const created = await db.post.create({
    data: {
      id: data.id,
      authorId: author,
      publishedAt: time,
      stateChangedAt: time,
      caption: data.caption,
      state: data.state,
      ownWork: true,
      objectKey: randomUUID(),
      mime: "image/png",
      byteSize: 1,
      width: 1,
      height: 1,
      categories: {
        create: data.categories.map((categoryId) => ({ categoryId })),
      },
      tags: {
        create: (data.tags ?? []).map(([label, tagKey, blocked]) => ({
          label,
          tagKey,
          blocked,
        })),
      },
    },
  });
  ids[name] = created.id;
}

beforeAll(async () => {
  db = await database.client();
  await db.category.createMany({
    data: [
      { id: work, name: "Работа" },
      { id: study, name: "Учёба" },
    ],
  });
  author = await account("Автор");
  const viewerId = await account("Зритель");
  const { token, row } = await issueSession(db, viewerId);
  viewer = {
    id: viewerId,
    headers: { cookie: "mb_session=" + token, "X-CSRF-Token": csrfToken(row) },
  };
  await post("call", "2026-12-10T10:00:00Z", {
    caption: "Кот на созвоне по работе",
    categories: [work, study],
    tags: [["КотНаСозвоне", "котнасозвоне"]],
  });
  await post("longer", "2026-12-11T10:00:00Z", {
    caption: "Другой мем",
    categories: [study],
    tags: [["котнасозвоне2", "котнасозвоне2"]],
  });
  await post("blocked", "2026-12-12T10:00:00Z", {
    caption: "Без подписи о котах",
    categories: [study],
    tags: [["Пятница", "пятница", true]],
  });
  await post("hidden", "2026-12-13T10:00:00Z", {
    caption: "Скрытый кот",
    categories: [work],
    tags: [["КотНаСозвоне", "котнасозвоне"]],
    state: "hidden",
  });
  await post("deleted", "2026-12-13T11:00:00Z", {
    caption: "Удалённый кот",
    categories: [work],
    state: "deleted",
  });
  // Три мема с одинаковым временем: порядок задаёт ID по убыванию.
  for (const n of [1, 2, 3])
    await post("same" + n, "2026-12-14T10:00:00Z", {
      id: `00000000-0000-4000-8000-00000000000${n}`,
      caption: "Одинаковое время",
      categories: [work],
    });
  server = createApp([], () => db, noStorage).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Нет порта");
  base = "http://127.0.0.1:" + address.port + "/api";
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.drop();
});

async function search(query: Record<string, string>, headers = {}) {
  const response = await fetch(base + "/search?" + new URLSearchParams(query), {
    headers,
  });
  return { status: response.status, body: await response.json() };
}
async function found(query: Record<string, string>) {
  const { status, body } = await search(query);
  expect(status).toBe(200);
  return body.items.map((item: { id: string }) =>
    Object.keys(ids).find((name) => ids[name] === item.id),
  );
}

it("finds a substring in caption, category and active tag without duplicates", async () => {
  expect(await found({ q: "  СОЗВОН " })).toEqual(["longer", "call"]);
  expect(await found({ q: "работ" })).toEqual([
    "same3",
    "same2",
    "same1",
    "call",
  ]);
  expect(await found({ q: "пятниц" })).toEqual([]);
  expect(await found({ q: "кот" })).toEqual(["blocked", "longer", "call"]);
});

it("matches an exact #tag case-insensitively and ignores longer or blocked tags", async () => {
  expect(await found({ q: "#котНаСозвоне" })).toEqual(["call"]);
  expect(await found({ q: "#КОТНАСОЗВОНЕ" })).toEqual(["call"]);
  expect(await found({ q: "#пятница" })).toEqual([]);
  expect(await found({ q: "#" })).toEqual([]);
});

it("filters by category and validates the query", async () => {
  expect(await found({ categoryId: study })).toEqual([
    "blocked",
    "longer",
    "call",
  ]);
  expect(await found({ categoryId: randomUUID() })).toEqual([]);
  const empties: Record<string, string>[] = [{}, { q: "" }, { q: "   " }];
  for (const empty of empties)
    expect(await search(empty)).toEqual({
      status: 200,
      body: { items: [], nextCursor: null },
    });
  const bads: Record<string, string>[] = [
    { q: "кот", categoryId: work },
    { categoryId: "work" },
    { q: "кот", limit: "0" },
    { q: "кот", limit: "51" },
    { q: "кот", limit: "2.5" },
    { q: "кот", cursor: "garbage" },
  ];
  for (const bad of bads) expect((await search(bad)).status).toBe(400);
});

it("pages with a stable cursor tied to the query", async () => {
  const first = await search({ categoryId: work, limit: "2" });
  expect(first.body.items.map((i: { id: string }) => i.id)).toEqual([
    ids.same3,
    ids.same2,
  ]);
  const cursor = first.body.nextCursor;
  const second = await search({ categoryId: work, limit: "2", cursor });
  const again = await search({ categoryId: work, limit: "2", cursor });
  expect(second).toEqual(again);
  expect(second.body.items.map((i: { id: string }) => i.id)).toEqual([
    ids.same1,
    ids.call,
  ]);
  expect(second.body.nextCursor).toBeNull();
  expect((await search({ categoryId: study, cursor })).status).toBe(400);
  expect((await search({ q: "работ", cursor })).status).toBe(400);
});

it("returns public cards with the viewer's marks and no private fields", async () => {
  await db.postLike.create({ data: { userId: viewer.id, postId: ids.call! } });
  const { body } = await search({ q: "#котнасозвоне" }, viewer.headers);
  expect(body.items).toHaveLength(1);
  const [card] = body.items;
  expect(card).toMatchObject({ liked: true, saved: false });
  expect(card.owner).toBeUndefined();
  expect(Object.keys(card.author).sort()).toEqual(["id", "nickname"]);
  expect(card.tags).toEqual(["КотНаСозвоне"]);
});

it("matches %, _ and \\ literally, not as LIKE wildcards", async () => {
  // Пары «буквальное совпадение — шаблон LIKE»: двойное экранирование
  // теряет первую, отсутствие экранирования находит вторую.
  const other = "cccccccc-0000-4000-8000-000000000003";
  await db.category.create({ data: { id: other, name: "Прочее" } });
  const captions = {
    percent: "скидка 100%",
    percentWord: "100 процентов",
    underscore: "a_b",
    anyChar: "axb",
    backslash: "c:\\path",
    noBackslash: "cXpath",
  };
  for (const [name, caption] of Object.entries(captions))
    await post(name, "2026-12-01T10:00:00Z", { caption, categories: [other] });
  expect(await found({ q: "100%" })).toEqual(["percent"]);
  expect(await found({ q: "%" })).toEqual(["percent"]);
  expect(await found({ q: "a_b" })).toEqual(["underscore"]);
  expect(await found({ q: "_" })).toEqual(["underscore"]);
  expect(await found({ q: "c:\\path" })).toEqual(["backslash"]);
  expect(await found({ q: "\\" })).toEqual(["backslash"]);
});
