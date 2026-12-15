import { once } from "node:events";
import type { Server } from "node:http";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { TEST_CATEGORY, seedCatalog } from "../../src/db/catalog.ts";
import {
  checkCategories,
  parseTags,
  tagKeys,
} from "../../src/modules/catalog/catalog.ts";
import { createMigratedDatabase } from "../db/migrated-database.ts";

const database = createMigratedDatabase("catalog_api");
const db = await database.client();
let server: Server;
let base: string;

beforeAll(async () => {
  await seedCatalog(db);
  server = createApp([], () => db).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Нет порта");
  base = "http://127.0.0.1:" + address.port + "/api";
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await database.drop();
});

it("GET /categories returns the seeded test category without caching", async () => {
  const response = await fetch(base + "/categories");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ items: [TEST_CATEGORY] });
});

it("accepts existing categories and rejects unknown ones with 422", async () => {
  await expect(checkCategories(db, [TEST_CATEGORY.id])).resolves.toBe(
    undefined,
  );
  await expect(
    checkCategories(db, [
      TEST_CATEGORY.id,
      "00000000-0000-4000-8000-0000000000ff",
    ]),
  ).rejects.toMatchObject({ code: "INVALID_DATA", field: "categoryIds" });
});

it("computes tag keys in PostgreSQL and drops case and NFC duplicates", async () => {
  const decomposed = "ёлка";
  expect(
    await tagKeys(db, ["КотНаСозвоне", "котнасозвоне", "Ёлка", decomposed]),
  ).toEqual([
    { label: "КотНаСозвоне", tagKey: "котнасозвоне" },
    { label: "Ёлка", tagKey: "ёлка" },
  ]);
  await expect(tagKeys(db, [])).resolves.toEqual([]);
});

it("produces rows that satisfy the post_tag CHECK constraint", async () => {
  const [author] = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO account (email, nickname, password_hash)
    VALUES ('tags@example.invalid', 'Теги', 'x') RETURNING id::text`;
  const [post] = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO post (author_id, own_work, object_key, mime, byte_size, width, height)
    VALUES (${author!.id}::uuid, true, 'tags-key', 'image/png', 1, 1, 1)
    RETURNING id::text`;
  const tags = await tagKeys(db, parseTags([" #Мем ", "МЕМ2"]));
  for (const { label, tagKey } of tags)
    await db.$executeRaw`INSERT INTO post_tag (post_id, tag_key, label)
      VALUES (${post!.id}::uuid, ${tagKey}, ${label})`;
  expect(
    await db.$queryRaw`SELECT tag_key, label FROM post_tag ORDER BY tag_key`,
  ).toEqual([
    { tag_key: "мем", label: "Мем" },
    { tag_key: "мем2", label: "МЕМ2" },
  ]);
});
