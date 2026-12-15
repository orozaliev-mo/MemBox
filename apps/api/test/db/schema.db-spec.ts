import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { TEST_CATEGORY } from "../../src/db/catalog.ts";
import { createMigratedDatabase } from "./migrated-database.ts";
import { repoRoot } from "./prisma-sql.ts";
import { redact } from "./redact.ts";

// Чистая временная тестовая база: миграции применяются к пустой БД.
const database = createMigratedDatabase("schema");
const prisma = await database.client();
afterAll(() => database.drop());

function query<T>(sql: string): Promise<T[]> {
  return prisma.$queryRawUnsafe<T[]>(sql);
}

// Порядок строк из каталога сравнивается после сортировки в JavaScript:
// ORDER BY по text зависит от колляции базы (G3), а сортировка по кодовым
// единицам UTF-16 — нет.
function sorted(values: string[]): string[] {
  return [...values].sort();
}

// Все 17 таблиц модели: 7 из MB-402, 4 из MB-403 и 6 из MB-404.
const TABLES = [
  "account",
  "category",
  "collection",
  "collection_item",
  "feed_item",
  "feed_page",
  "feed_run",
  "guest_viewed",
  "interest",
  "post",
  "post_category",
  "post_like",
  "post_tag",
  "report",
  "saved_post",
  "session",
  "viewed",
];

const MIGRATIONS = [
  "20261214153437_accounts_catalog",
  "20261214190933_library",
  "20261215144545_feed_reports",
  expect.stringMatching(/^\d{14}_guest_viewed$/),
];

const NOW = "CURRENT_TIMESTAMP";
const TSTZ = "timestamp(3) with time zone";

// [столбец, тип, NOT NULL, выражение по умолчанию] в порядке словаря.
const COLUMNS: Record<string, [string, string, boolean, string | null][]> = {
  account: [
    ["id", "uuid", true, "gen_random_uuid()"],
    ["email", "text", true, null],
    ["nickname", "text", true, null],
    ["password_hash", "text", true, null],
    ["role", "account_role", true, "'member'::account_role"],
    ["interests_done", "boolean", true, "false"],
  ],
  session: [
    ["token_hash", "bytea", true, null],
    ["user_id", "uuid", false, null],
    ["csrf_secret", "bytea", true, null],
    ["issued_at", TSTZ, true, NOW],
    ["expires_at", TSTZ, true, null],
  ],
  post: [
    ["id", "uuid", true, "gen_random_uuid()"],
    ["author_id", "uuid", true, null],
    ["published_at", TSTZ, true, NOW],
    ["revision", "integer", true, "1"],
    ["state_changed_at", TSTZ, true, NOW],
    ["caption", "text", false, null],
    ["state", "post_state", true, "'visible'::post_state"],
    ["own_work", "boolean", true, null],
    ["source", "text", false, null],
    ["usage_basis", "text", false, null],
    ["object_key", "text", true, null],
    ["mime", "text", true, null],
    ["byte_size", "bigint", true, null],
    ["width", "integer", true, null],
    ["height", "integer", true, null],
  ],
  category: [
    ["id", "uuid", true, "gen_random_uuid()"],
    ["name", "text", true, null],
  ],
  post_category: [
    ["post_id", "uuid", true, null],
    ["category_id", "uuid", true, null],
  ],
  post_tag: [
    ["post_id", "uuid", true, null],
    ["tag_key", "text", true, null],
    ["label", "text", true, null],
    ["blocked", "boolean", true, "false"],
  ],
  interest: [
    ["user_id", "uuid", true, null],
    ["category_id", "uuid", true, null],
  ],
  post_like: [
    ["user_id", "uuid", true, null],
    ["post_id", "uuid", true, null],
    ["created_at", TSTZ, true, NOW],
  ],
  saved_post: [
    ["user_id", "uuid", true, null],
    ["post_id", "uuid", true, null],
    ["created_at", TSTZ, true, NOW],
  ],
  collection: [
    ["owner_id", "uuid", true, null],
    ["id", "uuid", true, "gen_random_uuid()"],
    ["name", "text", true, null],
  ],
  collection_item: [
    ["owner_id", "uuid", true, null],
    ["collection_id", "uuid", true, null],
    ["post_id", "uuid", true, null],
  ],
  viewed: [
    ["user_id", "uuid", true, null],
    ["post_id", "uuid", true, null],
  ],
  feed_run: [
    ["id", "uuid", true, null],
    ["session_hash", "bytea", true, null],
    ["last_active_at", TSTZ, true, NOW],
    ["expires_at", TSTZ, true, null],
    ["next_page", "integer", true, "0"],
    ["continuation", "jsonb", true, null],
  ],
  guest_viewed: [
    ["run_id", "uuid", true, null],
    ["post_id", "uuid", true, null],
  ],
  feed_page: [
    ["run_id", "uuid", true, null],
    ["page_no", "integer", true, null],
  ],
  feed_item: [
    ["run_id", "uuid", true, null],
    ["page_no", "integer", true, null],
    ["position", "smallint", true, null],
    ["post_id", "uuid", true, null],
  ],
  report: [
    ["id", "uuid", true, "gen_random_uuid()"],
    ["reporter_id", "uuid", true, null],
    ["post_id", "uuid", true, null],
    ["request_key", "uuid", true, null],
    ["reason", "text", true, null],
    ["note", "text", false, null],
    ["created_at", TSTZ, true, NOW],
    ["decision", "report_decision", false, null],
    ["reviewer_id", "uuid", false, null],
    ["decided_at", TSTZ, false, null],
    ["removed_tag_key", "text", false, null],
  ],
};

describe("миграции MB-402, MB-403 и MB-404 на пустой тестовой БД", () => {
  it("применены четыре миграции и созданы все 17 таблиц модели", async () => {
    const migrations = await query<{
      name: string;
      finished: boolean;
      rolled: boolean;
    }>(
      `SELECT migration_name AS name, finished_at IS NOT NULL AS finished,
              rolled_back_at IS NOT NULL AS rolled
         FROM _prisma_migrations`,
    );
    expect(sorted(migrations.map((m) => m.name))).toEqual(MIGRATIONS);
    expect(migrations.every((m) => m.finished && !m.rolled)).toBe(true);

    const tables = await query<{ name: string }>(
      `SELECT tablename::text AS name FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
        ORDER BY 1`,
    );
    expect(sorted(tables.map((t) => t.name))).toEqual(TABLES);
  });

  it("столбцы, типы, NULL и значения по умолчанию соответствуют словарю", async () => {
    const rows = await query<{
      tbl: string;
      col: string;
      type: string;
      notnull: boolean;
      def: string | null;
    }>(
      `SELECT c.relname::text AS tbl, a.attname::text AS col,
              format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
              pg_get_expr(d.adbin, d.adrelid) AS def
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
          AND c.relname <> '_prisma_migrations'
        ORDER BY c.relname, a.attnum`,
    );
    const actual: Record<string, unknown[]> = {};
    for (const row of rows) {
      (actual[row.tbl] ??= []).push([row.col, row.type, row.notnull, row.def]);
    }
    expect(actual).toEqual(COLUMNS);
  });

  it("первичные ключи сохраняют порядок составных столбцов", async () => {
    const rows = await query<{ tbl: string; cols: string }>(
      `SELECT c.conrelid::regclass::text AS tbl,
              string_agg(a.attname, ',' ORDER BY k.ord) AS cols
         FROM pg_constraint c
         CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
        WHERE c.contype = 'p' AND c.connamespace = 'public'::regnamespace
          AND c.conrelid <> '_prisma_migrations'::regclass
        GROUP BY 1 ORDER BY 1`,
    );
    expect(sorted(rows.map((r) => `${r.tbl}(${r.cols})`))).toEqual([
      "account(id)",
      "category(id)",
      "collection(owner_id,id)",
      "collection_item(owner_id,collection_id,post_id)",
      "feed_item(run_id,page_no,position)",
      "feed_page(run_id,page_no)",
      "feed_run(id)",
      "guest_viewed(run_id,post_id)",
      "interest(user_id,category_id)",
      "post(id)",
      "post_category(post_id,category_id)",
      "post_like(user_id,post_id)",
      "post_tag(post_id,tag_key)",
      "report(id)",
      "saved_post(user_id,post_id)",
      "session(token_hash)",
      "viewed(user_id,post_id)",
    ]);
  });

  it("внешние ключи ссылаются по модели; CASCADE только у перечисленных связей", async () => {
    // Столбцы составного ключа берутся в порядке conkey/confkey: для общего
    // owner_id важна пара owner_id -> user_id, а не только набор столбцов.
    const rows = await query<{ fk: string }>(
      `SELECT format('%s(%s)->%s(%s) %s/%s', c.conrelid::regclass,
                     (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
                        FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
                        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum),
                     c.confrelid::regclass,
                     (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
                        FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
                        JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum),
                     c.confdeltype, c.confupdtype) AS fk
         FROM pg_constraint c
        WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
        ORDER BY 1`,
    );
    expect(sorted(rows.map((r) => r.fk))).toEqual([
      "collection(owner_id)->account(id) r/r",
      "collection_item(owner_id,collection_id)->collection(owner_id,id) c/r",
      "collection_item(owner_id,post_id)->saved_post(user_id,post_id) c/r",
      "feed_item(post_id)->post(id) r/r",
      "feed_item(run_id,page_no)->feed_page(run_id,page_no) c/r",
      "feed_page(run_id)->feed_run(id) c/r",
      "feed_run(session_hash)->session(token_hash) c/r",
      "guest_viewed(post_id)->post(id) r/r",
      "guest_viewed(run_id)->feed_run(id) c/r",
      "interest(category_id)->category(id) r/r",
      "interest(user_id)->account(id) r/r",
      "post(author_id)->account(id) r/r",
      "post_category(category_id)->category(id) r/r",
      "post_category(post_id)->post(id) r/r",
      "post_like(post_id)->post(id) r/r",
      "post_like(user_id)->account(id) r/r",
      "post_tag(post_id)->post(id) r/r",
      "report(post_id)->post(id) r/r",
      "report(post_id,removed_tag_key)->post_tag(post_id,tag_key) r/r",
      "report(reporter_id)->account(id) r/r",
      "report(reviewer_id)->account(id) r/r",
      "saved_post(post_id)->post(id) r/r",
      "saved_post(user_id)->account(id) r/r",
      "session(user_id)->account(id) r/r",
      "viewed(post_id)->post(id) r/r",
      "viewed(user_id)->account(id) c/r",
    ]);
  });

  it("уникальные и дополнительные индексы соответствуют перечню модели", async () => {
    const rows = await query<{ def: string }>(
      `SELECT regexp_replace(
                replace(pg_get_indexdef(i.indexrelid), 'public.', ''),
                '^CREATE (UNIQUE )?INDEX \\S+ ON (\\S+) USING btree ', '\\1\\2 ') AS def
         FROM pg_index i
         JOIN pg_class t ON t.oid = i.indrelid
        WHERE t.relnamespace = 'public'::regnamespace AND NOT i.indisprimary
          AND t.relname <> '_prisma_migrations'
        ORDER BY 1`,
    );
    expect(sorted(rows.map((r) => r.def))).toEqual([
      "UNIQUE account (canonical_key(email))",
      "UNIQUE account (canonical_key(nickname))",
      "UNIQUE category (name)",
      "UNIQUE feed_item (run_id, post_id)",
      "UNIQUE post (object_key)",
      "UNIQUE report (reporter_id, request_key)",
      "collection_item (owner_id, post_id)",
      "feed_run (expires_at)",
      "feed_run (session_hash)",
      "post (author_id, state, published_at DESC, id DESC)",
      "post (state, published_at DESC, id DESC)",
      "post_category (category_id, post_id)",
      "post_like (post_id, created_at, user_id)",
      "post_tag (tag_key, blocked, post_id)",
      "report (decision, created_at, id)",
      "saved_post (post_id, created_at, user_id)",
      "session (expires_at)",
    ]);
  });

  it("CHECK-ограничения созданы для каждого правила модели", async () => {
    const rows = await query<{ name: string }>(
      `SELECT conname::text AS name FROM pg_constraint
        WHERE contype = 'c' AND connamespace = 'public'::regnamespace ORDER BY 1`,
    );
    expect(sorted(rows.map((r) => r.name))).toEqual([
      "account_email_check",
      "account_nickname_check",
      "category_name_check",
      "collection_name_check",
      "feed_item_position_check",
      "feed_page_page_no_check",
      "feed_run_expires_at_check",
      "feed_run_next_page_check",
      "post_byte_size_check",
      "post_height_check",
      "post_revision_check",
      "post_source_check",
      "post_state_changed_at_check",
      "post_tag_key_check",
      "post_width_check",
      "report_decision_check",
      "report_reason_check",
      "session_expires_at_check",
      "session_token_hash_check",
    ]);
  });

  it("перечисления совпадают со словарём", async () => {
    const rows = await query<{ type: string; labels: string }>(
      `SELECT t.typname::text AS type, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS labels
         FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        GROUP BY 1 ORDER BY 1`,
    );
    expect(
      [...rows].sort((a, b) =>
        a.type < b.type ? -1 : a.type > b.type ? 1 : 0,
      ),
    ).toEqual([
      { type: "account_role", labels: "member,moderator" },
      { type: "post_state", labels: "visible,hidden,deleted" },
      { type: "report_decision", labels: "keep,remove_tag,hide" },
    ]);
  });

  it("функция канонического ключа неизменяемая, строгая и безопасна для параллельности", async () => {
    const rows = await query<{
      sig: string;
      vol: string;
      strict: boolean;
      par: string;
    }>(
      `SELECT p.oid::regprocedure::text AS sig, p.provolatile::text AS vol,
              p.proisstrict AS strict, p.proparallel::text AS par
         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace`,
    );
    expect(rows).toEqual([
      { sig: "canonical_key(text)", vol: "i", strict: true, par: "s" },
    ]);
  });
});

describe("заполнение справочника", () => {
  function seedTestCatalog() {
    const result = spawnSync(
      process.execPath,
      [join(repoRoot, "apps/api/test/db/seed-test-catalog.ts")],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, TEST_DATABASE_URL: database.urls.testUrl },
        timeout: 120_000,
      },
    );
    return {
      status: result.status,
      output: redact(
        `${result.stdout}\n${result.stderr}`,
        database.urls.testUrl,
      ),
    };
  }

  it("повторный запуск сохраняет ID, не создаёт дубликатов и не трогает другие категории", async () => {
    await prisma.category.create({ data: { name: "Другая категория" } });

    for (let run = 0; run < 2; run += 1) {
      const result = seedTestCatalog();
      expect(result.status, result.output).toBe(0);
    }
    const rows = await prisma.category.findMany();
    expect(sorted(rows.map((row) => row.name))).toEqual([
      "Другая категория",
      "Работа",
    ]);
    expect(rows.find((row) => row.name === TEST_CATEGORY.name)?.id).toBe(
      TEST_CATEGORY.id,
    );
  });

  it("команда для тестовой БД отказывает без ограждения", () => {
    const result = spawnSync(
      process.execPath,
      [join(repoRoot, "apps/api/test/db/seed-test-catalog.ts")],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, TEST_DATABASE_URL: database.urls.workingUrl },
        timeout: 120_000,
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/TEST_DATABASE_URL/);
  });
});
