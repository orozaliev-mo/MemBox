import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createMigratedDatabase } from "./migrated-database.ts";
import { repoRoot } from "./prisma-sql.ts";
import { migrateTestDatabase } from "./test-database.ts";

// История миграций: MB-403 накатывается поверх MB-402 с данными, повторный
// deploy ничего не меняет, применённая миграция MB-402 не переписана.
const MB402 = "20261214153437_accounts_catalog";
const MB402_CHECKSUM =
  "a11b56e2b482c88cc4830dd5d190fbd96eba02fb8bbfb3996afcfe66fba4d93a";

const migrationFile = (name: string) =>
  join(repoRoot, "apps/api/prisma/migrations", name, "migration.sql");

// Только миграция MB-402: состояние до MB-403.
const database = createMigratedDatabase("upgrade", { migrations: [MB402] });
const prisma = await database.client();
afterAll(() => database.drop());

async function tables(): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ name: string }[]>`
    SELECT tablename::text AS name FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  return rows.map((row) => row.name).sort();
}

const MB402_TABLES = [
  "account",
  "session",
  "post",
  "category",
  "post_category",
  "post_tag",
  "interest",
];
const LIBRARY_TABLES = [
  "post_like",
  "saved_post",
  "collection",
  "collection_item",
];

/** Отпечаток данных таблиц: число строк и хеш содержимого. */
async function fingerprint(
  names: readonly string[] = MB402_TABLES,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const table of names) {
    const [row] = await prisma.$queryRawUnsafe<{ value: string }[]>(
      `SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text COLLATE "C")), '-')
              AS value FROM ${table} t`,
    );
    result[table] = row?.value ?? "";
  }
  return result;
}

async function migrations(): Promise<{ name: string; checksum: string }[]> {
  const rows = await prisma.$queryRaw<{ name: string; checksum: string }[]>`
    SELECT migration_name AS name, checksum FROM _prisma_migrations
     WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  return rows.sort((a, b) => (a.name < b.name ? -1 : 1));
}

describe("миграция MB-403 поверх MB-402", () => {
  it("применяется к базе с данными MB-402, не меняя их, и повтор deploy ничего не делает", async () => {
    expect(await tables()).toEqual([
      "account",
      "category",
      "interest",
      "post",
      "post_category",
      "post_tag",
      "session",
    ]);

    // Данные во всех семи таблицах MB-402.
    await prisma.$executeRawUnsafe(`
      WITH a AS (
        INSERT INTO account (email, nickname, password_hash)
        VALUES ('upgrade@example.invalid', 'upgrade', 'hash') RETURNING id
      ), p AS (
        INSERT INTO post (author_id, own_work, object_key, mime, byte_size, width, height)
        SELECT id, true, 'upgrade-object', 'image/png', 1, 1, 1 FROM a RETURNING id
      ), c AS (
        INSERT INTO category (name) VALUES ('Обновление') RETURNING id
      ), pc AS (
        INSERT INTO post_category (post_id, category_id) SELECT p.id, c.id FROM p, c
      ), pt AS (
        INSERT INTO post_tag (post_id, tag_key, label) SELECT id, 'тег', 'Тег' FROM p
      ), i AS (
        INSERT INTO interest (user_id, category_id) SELECT a.id, c.id FROM a, c
      )
      INSERT INTO session (token_hash, user_id, csrf_secret, expires_at)
      SELECT decode(repeat('ab', 32), 'hex'), id, '\\x01', now() + interval '1 hour' FROM a`);
    const before = await fingerprint();
    expect(Object.values(before).every((value) => value.startsWith("1:"))).toBe(
      true,
    );

    migrateTestDatabase(database.urls);
    expect(await tables()).toHaveLength(11);
    expect(await fingerprint()).toEqual(before);
    const applied = await migrations();
    expect(applied.map((m) => m.name)).toEqual([
      MB402,
      expect.stringMatching(/^\d{14}_library$/),
    ]);

    // Новые таблицы сразу работают с существующими данными.
    await prisma.$executeRawUnsafe(`
      WITH a AS (SELECT id FROM account WHERE nickname = 'upgrade'),
           p AS (SELECT id FROM post WHERE object_key = 'upgrade-object'),
           l AS (INSERT INTO post_like (user_id, post_id) SELECT a.id, p.id FROM a, p),
           s AS (INSERT INTO saved_post (user_id, post_id) SELECT a.id, p.id FROM a, p RETURNING user_id, post_id),
           c AS (INSERT INTO collection (owner_id, name) SELECT id, 'После обновления' FROM a RETURNING owner_id, id)
      INSERT INTO collection_item (owner_id, collection_id, post_id)
      SELECT c.owner_id, c.id, s.post_id FROM c JOIN s ON s.user_id = c.owner_id`);
    const all = [...MB402_TABLES, ...LIBRARY_TABLES];
    const snapshot = await fingerprint(all);
    for (const table of LIBRARY_TABLES) {
      expect({ table, rows: snapshot[table]?.split(":")[0] }).toEqual({
        table,
        rows: "1",
      });
    }

    // Повторный deploy не применяет миграции и не меняет ни одной строки.
    migrateTestDatabase(database.urls);
    expect(await migrations()).toEqual(applied);
    expect(await fingerprint(all)).toEqual(snapshot);
  });

  it("применённая миграция MB-402 не переписана", async () => {
    const raw = readFileSync(migrationFile(MB402));
    // В Git файл хранится с LF; копия Windows может получить CRLF.
    const normalized = raw.toString("utf8").replace(/\r\n/g, "\n");
    expect(createHash("sha256").update(normalized).digest("hex")).toBe(
      MB402_CHECKSUM,
    );
    const [first] = await migrations();
    expect(first?.checksum).toBe(
      createHash("sha256").update(raw).digest("hex"),
    );
  });
});
