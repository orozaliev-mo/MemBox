import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "../../src/db/client.ts";
import { createMigratedDatabase } from "./migrated-database.ts";
import { repoRoot } from "./prisma-sql.ts";
import { migrateTestDatabase } from "./test-database.ts";

// История миграций: следующие миграции накатываются поверх базы с данными,
// повторный deploy ничего не меняет, принятые миграции не переписаны.
// insert добавляет по одной строке в каждую таблицу своей миграции.
const HISTORY = [
  {
    name: "20261214153437_accounts_catalog",
    checksum:
      "a11b56e2b482c88cc4830dd5d190fbd96eba02fb8bbfb3996afcfe66fba4d93a",
    tables: [
      "account",
      "session",
      "post",
      "category",
      "post_category",
      "post_tag",
      "interest",
    ],
    insert: `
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
      SELECT decode(repeat('ab', 32), 'hex'), id, '\\x01', now() + interval '1 hour' FROM a`,
  },
  {
    name: "20261214190933_library",
    checksum:
      "ad0c604feafcea5cb8483701589b597ae4005328a449bcf79b877e83afd27051",
    tables: ["post_like", "saved_post", "collection", "collection_item"],
    insert: `
      WITH a AS (SELECT id FROM account), p AS (SELECT id FROM post),
           l AS (INSERT INTO post_like (user_id, post_id) SELECT a.id, p.id FROM a, p),
           s AS (INSERT INTO saved_post (user_id, post_id) SELECT a.id, p.id FROM a, p RETURNING user_id, post_id),
           c AS (INSERT INTO collection (owner_id, name) SELECT id, 'После обновления' FROM a RETURNING owner_id, id)
      INSERT INTO collection_item (owner_id, collection_id, post_id)
      SELECT c.owner_id, c.id, s.post_id FROM c JOIN s ON s.user_id = c.owner_id`,
  },
  {
    name: "20261215144545_feed_reports",
    checksum:
      "7bb48758551c0cd2201db6df58ea9301eb060094dfe3070665ddb781229f9432",
    tables: ["viewed", "feed_run", "feed_page", "feed_item", "report"],
    insert: `
      WITH a AS (SELECT id FROM account), p AS (SELECT id FROM post),
           v AS (INSERT INTO viewed (user_id, post_id) SELECT a.id, p.id FROM a, p),
           r AS (INSERT INTO feed_run (id, session_hash, expires_at, continuation)
                 SELECT gen_random_uuid(), token_hash, now() + interval '1 hour', '{}' FROM session RETURNING id),
           g AS (INSERT INTO feed_page (run_id, page_no) SELECT id, 0 FROM r RETURNING run_id, page_no),
           i AS (INSERT INTO feed_item (run_id, page_no, position, post_id)
                 SELECT g.run_id, g.page_no, 0, p.id FROM g, p)
      INSERT INTO report (reporter_id, post_id, request_key, reason, decision, reviewer_id, decided_at, removed_tag_key)
      SELECT a.id, p.id, gen_random_uuid(), 'irrelevant_tag', 'remove_tag', a.id, now(), 'тег' FROM a, p`,
  },
  {
    name: expect.stringMatching(/^\d{14}_guest_viewed$/) as string,
    tables: ["guest_viewed"],
    insert: `
      INSERT INTO guest_viewed (run_id, post_id)
      SELECT r.id, p.id FROM feed_run r, post p`,
  },
];

const tablesOf = (history: typeof HISTORY) => history.flatMap((m) => m.tables);

async function tables(prisma: PrismaClient): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ name: string }[]>`
    SELECT tablename::text AS name FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  return rows.map((row) => row.name).sort();
}

/** Отпечаток данных таблиц: число строк и хеш содержимого. */
async function fingerprint(
  prisma: PrismaClient,
  names: readonly string[],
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

async function migrations(
  prisma: PrismaClient,
): Promise<{ name: string; checksum: string }[]> {
  const rows = await prisma.$queryRaw<{ name: string; checksum: string }[]>`
    SELECT migration_name AS name, checksum FROM _prisma_migrations
     WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
  return rows.sort((a, b) => (a.name < b.name ? -1 : 1));
}

describe("история миграций", () => {
  it.each([1, 2, 3])(
    "deploy поверх базы с данными после %i миграций сохраняет строки, повтор ничего не делает",
    async (applied) => {
      const before = HISTORY.slice(0, applied);
      const database = createMigratedDatabase("upgrade", {
        migrations: before.map((m) => m.name),
      });
      try {
        const prisma = await database.client();
        expect(await tables(prisma)).toEqual(tablesOf(before).sort());
        for (const m of before) await prisma.$executeRawUnsafe(m.insert);
        const old = await fingerprint(prisma, tablesOf(before));
        for (const value of Object.values(old)) expect(value).toMatch(/^1:/);

        migrateTestDatabase(database.urls);
        expect(await tables(prisma)).toEqual(tablesOf(HISTORY).sort());
        expect(await fingerprint(prisma, tablesOf(before))).toEqual(old);
        const deployed = await migrations(prisma);
        expect(deployed.map((m) => m.name)).toEqual(HISTORY.map((m) => m.name));

        // Новые таблицы сразу работают с прежними данными.
        for (const m of HISTORY.slice(applied)) {
          await prisma.$executeRawUnsafe(m.insert);
        }
        const all = await fingerprint(prisma, tablesOf(HISTORY));
        for (const value of Object.values(all)) expect(value).toMatch(/^1:/);

        // Повторный deploy не применяет миграции и не меняет ни одной строки.
        migrateTestDatabase(database.urls);
        expect(await migrations(prisma)).toEqual(deployed);
        expect(await fingerprint(prisma, tablesOf(HISTORY))).toEqual(all);
      } finally {
        await database.drop();
      }
    },
  );

  it.each(HISTORY.filter((m) => m.checksum))(
    "принятая миграция $name не переписана",
    ({ name, checksum }) => {
      // В Git файл хранится с LF; копия Windows может получить CRLF.
      const sql = readFileSync(
        join(repoRoot, "apps/api/prisma/migrations", name, "migration.sql"),
        "utf8",
      ).replace(/\r\n/g, "\n");
      expect(createHash("sha256").update(sql).digest("hex")).toBe(checksum);
    },
  );
});
