import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DbTransaction } from "../../src/db/client.ts";
import { createMigratedDatabase } from "./migrated-database.ts";

// Каждый дополнительный индекс из перечня DATABASE.md выбирается планировщиком
// на своём запросе и дешевле плана без него. Время только печатается: оно
// зависит от машины, проверяются план и оценка стоимости.
const database = createMigratedDatabase("plans");
const prisma = await database.client();
afterAll(() => database.drop());

const uuid = (prefix: string, n: string) => `md5('${prefix}' || (${n}))::uuid`;

const POST = uuid("p", "139");
const ACCOUNT = uuid("a", "1");

// Строки зависят только от номера, поэтому данные одинаковы в каждом прогоне.
const DATA = [
  `INSERT INTO account (id, email, nickname, password_hash)
   SELECT ${uuid("a", "n")}, n || '@example.invalid', 'user' || n, 'hash'
     FROM generate_series(1, 1000) n`,
  `INSERT INTO category (id, name)
   SELECT ${uuid("c", "n")}, 'Категория ' || n FROM generate_series(1, 20) n`,
  `INSERT INTO post (id, author_id, published_at, state_changed_at, state, own_work,
                     object_key, mime, byte_size, width, height)
   SELECT ${uuid("p", "n")}, ${uuid("a", "n % 200 + 1")}, t, t,
          (CASE WHEN n % 20 = 0 THEN 'hidden' ELSE 'visible' END)::post_state,
          true, 'object-' || n, 'image/png', 1, 1, 1
     FROM generate_series(1, 10000) n, LATERAL (SELECT now() - n * interval '5 minutes' AS t) d`,
  `INSERT INTO post_category (post_id, category_id)
   SELECT ${uuid("p", "n")}, ${uuid("c", "(n + k * 7) % 20 + 1")}
     FROM generate_series(1, 10000) n, generate_series(0, 1) k`,
  `INSERT INTO post_tag (post_id, tag_key, label, blocked)
   SELECT ${uuid("p", "n")}, tag, tag, n % 10 = 0
     FROM generate_series(1, 10000) n, generate_series(0, 2) k,
          LATERAL (SELECT 'тег' || (n * 3 + k) % 300 AS tag) t`,
  ...["post_like", "saved_post"].map(
    (table) => `INSERT INTO ${table} (user_id, post_id, created_at)
   SELECT ${uuid("a", "u")}, ${uuid("p", "(u * 37 + k * 101) % 10000 + 1")},
          now() - k * interval '8 hours'
     FROM generate_series(1, 1000) u, generate_series(1, 60) k`,
  ),
  // Большая библиотека первого аккаунта: 3000 сохранений.
  `INSERT INTO saved_post (user_id, post_id)
   SELECT ${ACCOUNT}, ${uuid("p", "n")} FROM generate_series(1, 3000) n
   ON CONFLICT DO NOTHING`,
  `INSERT INTO collection (owner_id, id, name)
   SELECT ${uuid("a", "u")}, ${uuid("b", "k")}, 'Подборка ' || k
     FROM generate_series(1, 1000) u, generate_series(1, 10) k`,
  `INSERT INTO collection_item (owner_id, collection_id, post_id)
   SELECT s.user_id, ${uuid("b", "k")}, s.post_id
     FROM saved_post s, generate_series(1, 2) k`,
  `INSERT INTO session (token_hash, csrf_secret, issued_at, expires_at)
   SELECT sha256(n::text::bytea), '\\x01', t, t + interval '168 hours'
     FROM generate_series(1, 5000) n,
          LATERAL (SELECT now() - n * interval '2 minutes 2 seconds' AS t) d`,
  `INSERT INTO feed_run (id, session_hash, last_active_at, expires_at, continuation)
   SELECT ${uuid("r", "n")}, sha256(((n % 5000) + 1)::text::bytea), t, t + interval '24 hours',
          '{"mode": "personal", "slot": 0, "queue": []}'
     FROM generate_series(1, 10000) n,
          LATERAL (SELECT now() - n * interval '9 seconds' AS t) d`,
  `INSERT INTO report (reporter_id, post_id, request_key, reason, created_at,
                       decision, reviewer_id, decided_at)
   SELECT ${uuid("a", "n % 1000 + 1")}, ${uuid("p", "n % 10000 + 1")}, ${uuid("q", "n")}, 'other',
          now() - n * interval '1 minute',
          CASE WHEN open THEN NULL ELSE 'keep'::report_decision END,
          CASE WHEN open THEN NULL ELSE ${uuid("a", "1")} END,
          CASE WHEN open THEN NULL ELSE now() END
     FROM generate_series(1, 20000) n, LATERAL (SELECT n % 20 = 0 AS open) o`,
];

// [индекс, назначение, запрос]. Очередь жалоб сортируется с decision впереди:
// PostgreSQL не считает IS NULL равенством и без него добавил бы Sort.
const CASES: [string, string, string][] = [
  [
    "post_state_published_at_id_idx",
    "каталог по свежести",
    "SELECT id FROM post WHERE state = 'visible' ORDER BY published_at DESC, id DESC LIMIT 10",
  ],
  [
    "post_author_id_state_published_at_id_idx",
    "публичный профиль",
    `SELECT id FROM post WHERE author_id = ${ACCOUNT} AND state = 'visible'
      ORDER BY published_at DESC, id DESC LIMIT 20`,
  ],
  [
    "post_category_category_id_post_id_idx",
    "мемы категории",
    `SELECT post_id FROM post_category WHERE category_id = ${uuid("c", "1")}`,
  ],
  [
    "post_tag_tag_key_blocked_post_id_idx",
    "подборка точного тега",
    "SELECT post_id FROM post_tag WHERE tag_key = 'тег7' AND NOT blocked",
  ],
  ...["post_like", "saved_post"].map((table): [string, string, string] => [
    `${table}_post_id_created_at_user_id_idx`,
    "зрители за семь суток",
    `SELECT count(DISTINCT user_id) FROM ${table}
      WHERE post_id = ${POST} AND created_at >= now() - interval '7 days'`,
  ]),
  [
    "collection_item_owner_id_post_id_idx",
    "каскад снятого сохранения",
    `SELECT collection_id FROM collection_item WHERE owner_id = ${ACCOUNT} AND post_id = ${POST}`,
  ],
  [
    "session_expires_at_idx",
    "очистка истёкших сессий",
    "SELECT token_hash FROM session WHERE expires_at <= now()",
  ],
  [
    "feed_run_expires_at_idx",
    "очистка истёкших лент",
    "SELECT id FROM feed_run WHERE expires_at <= now()",
  ],
  [
    "feed_run_session_hash_idx",
    "ленты одной сессии",
    "SELECT id FROM feed_run WHERE session_hash = sha256('1')",
  ],
  [
    "report_decision_created_at_id_idx",
    "открытая очередь модератора",
    `SELECT id, post_id, reason, note, created_at FROM report
      WHERE decision IS NULL ORDER BY decision, created_at, id LIMIT 20`,
  ],
];

interface PlanNode {
  "Node Type": string;
  "Index Name"?: string;
  "Total Cost": number;
  Plans?: PlanNode[];
}

async function explain(
  db: Pick<DbTransaction, "$queryRawUnsafe">,
  sql: string,
) {
  const [row] = await db.$queryRawUnsafe<
    { "QUERY PLAN": [{ Plan: PlanNode; "Execution Time": number }] }[]
  >(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`);
  const { Plan: root, "Execution Time": ms } = row!["QUERY PLAN"][0];
  const nodes: PlanNode[] = [root];
  for (const node of nodes) nodes.push(...(node.Plans ?? []));
  return {
    cost: root["Total Cost"],
    ms,
    plan: nodes.map((n) => n["Node Type"]).join(" < "),
    indexes: nodes.flatMap((n) => n["Index Name"] ?? []),
  };
}

beforeAll(async () => {
  for (const sql of DATA) await prisma.$executeRawUnsafe(sql);
  await prisma.$executeRawUnsafe("VACUUM ANALYZE");
}, 120_000);

describe("планы запросов на наполненной базе", () => {
  it.each(CASES)("%s: %s", async (index, purpose, sql) => {
    const rollback = new Error("rollback");
    const used = await explain(prisma, sql);
    let without = used;
    await prisma
      .$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`DROP INDEX "${index}"`);
        without = await explain(tx, sql);
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    console.info(
      `${index} (${purpose})\n  с индексом:  ${used.plan}; cost ${used.cost}; ${used.ms} мс` +
        `\n  без индекса: ${without.plan}; cost ${without.cost}; ${without.ms} мс`,
    );
    expect(used.indexes).toContain(index);
    if (sql.includes("ORDER BY")) expect(used.plan).not.toContain("Sort");
    expect(used.cost).toBeLessThan(without.cost);
  });
});
