import { afterAll, describe, expect, it } from "vitest";
import {
  createMigratedDatabase,
  expectSqlState,
  sqlState,
} from "./migrated-database.ts";

// Ограничения проверяются прямым SQL, минуя валидацию ORM, на отдельной
// временной базе с применёнными миграциями.
const database = createMigratedDatabase("constraints");
const prisma = await database.client();
afterAll(() => database.drop());

const UNIQUE = "23505";
const FOREIGN_KEY = "23503";
const CHECK = "23514";
const BAD_ENUM = "22P02";

function lit(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function run(sql: string): Promise<unknown> {
  return prisma.$executeRawUnsafe(sql);
}

async function rows<T>(sql: string): Promise<T[]> {
  return prisma.$queryRawUnsafe<T[]>(sql);
}

let counter = 0;
function next(): number {
  counter += 1;
  return counter;
}

async function account(
  email = `user${next()}@example.invalid`,
  nickname = `user${next()}`,
): Promise<string> {
  const [row] = await rows<{ id: string }>(
    `INSERT INTO account (email, nickname, password_hash)
     VALUES (${lit(email)}, ${lit(nickname)}, 'hash') RETURNING id::text`,
  );
  return row!.id;
}

function postSql(authorId: string, overrides: Record<string, string> = {}) {
  const values: Record<string, string> = {
    author_id: lit(authorId),
    own_work: "true",
    object_key: lit(`object-${next()}`),
    mime: "'image/png'",
    byte_size: "1",
    width: "1",
    height: "1",
    ...overrides,
  };
  return `INSERT INTO post (${Object.keys(values).join(", ")})
          VALUES (${Object.values(values).join(", ")}) RETURNING id::text`;
}

async function post(authorId: string): Promise<string> {
  const [row] = await rows<{ id: string }>(postSql(authorId));
  return row!.id;
}

async function category(name = `category-${next()}`): Promise<string> {
  const [row] = await rows<{ id: string }>(
    `INSERT INTO category (name) VALUES (${lit(name)}) RETURNING id::text`,
  );
  return row!.id;
}

function token(bytes = 32): string {
  return `decode(lpad(to_hex(${next()}), ${bytes * 2}, '0'), 'hex')`;
}

const missing = "00000000-0000-4000-8000-00000000dead";

describe("канонический ключ", () => {
  it("срезает ровно те пробельные символы, что String.prototype.trim()", async () => {
    const js: number[] = [];
    for (let cp = 1; cp <= 0x10ffff; cp += 1) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const char = String.fromCodePoint(cp);
      if (`${char}x${char}`.trim() === "x") js.push(cp);
    }
    const [row] = await rows<{ cps: number[] }>(
      `SELECT array_agg(cp ORDER BY cp) AS cps
         FROM generate_series(1, 1114111) AS cp
        WHERE (cp < 55296 OR cp > 57343)
          AND canonical_key(chr(cp) || 'x' || chr(cp)) = 'x'`,
    );
    expect(js).toHaveLength(25);
    expect(row?.cps).toEqual(js);
  });

  it("приводит латиницу, кириллицу и канонически эквивалентные строки к одному ключу", async () => {
    const cases: [string, string][] = [
      [
        " \t\n Ivan.Petrov+memes@Example.COM　",
        "ivan.petrov+memes@example.com",
      ],
      ["КотоФей", "котофей"],
      ["Ёлка", "ёлка"],
      ["ÉCOLE", "école"],
    ];
    for (const [input, key] of cases) {
      const [row] = await rows<{ key: string }>(
        `SELECT canonical_key(${lit(input)}) AS key`,
      );
      expect(row?.key).toBe(key);
    }
  });
});

describe("account", () => {
  it("почта и ник уникальны без учёта регистра, пробелов и формы Unicode", async () => {
    const id = await account("Ivan.Petrov+memes@Example.com", "Котофей");
    await expectSqlState(
      account(" ivan.petrov+MEMES@example.COM ", "other-1"),
      UNIQUE,
    );
    await expectSqlState(account("other-1@example.invalid", "КОТОФЕЙ"), UNIQUE);
    await expectSqlState(
      account("other-2@example.invalid", "\tкотофей\n"),
      UNIQUE,
    );
    // Точки и суффикс с плюсом сохраняются: это другой адрес.
    await account("ivanpetrov@example.com", "other-3");

    const [stored] = await rows<{ nickname: string }>(
      `SELECT nickname FROM account WHERE id = ${lit(id)}::uuid`,
    );
    expect(stored?.nickname).toBe("Котофей");
  });

  it("канонически эквивалентная кириллица в нике конфликтует", async () => {
    await account(`nfc-${next()}@example.invalid`, "Ёжик");
    await expectSqlState(
      account(`nfc-${next()}@example.invalid`, "Ёжик"),
      UNIQUE,
    );
  });

  it("обновление, создающее коллизию, отклоняется", async () => {
    await account("collision@example.invalid", "collision");
    const id = await account();
    await expectSqlState(
      run(
        `UPDATE account SET email = 'COLLISION@example.invalid' WHERE id = ${lit(id)}::uuid`,
      ),
      UNIQUE,
    );
    await expectSqlState(
      run(
        `UPDATE account SET nickname = ' Collision ' WHERE id = ${lit(id)}::uuid`,
      ),
      UNIQUE,
    );
  });

  it("пустые почта и ник после обрезки пробелов отклоняются", async () => {
    await expectSqlState(account(" \t ", "blank-email"), CHECK);
    await expectSqlState(account("blank@example.invalid", "　\n"), CHECK);
  });

  it("параметризованный поиск по ключу использует индекс", async () => {
    const id = await account("Lookup@Example.com", "lookup");
    const input = " LOOKUP@example.com ";
    const found = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM account WHERE canonical_key(email) = canonical_key(${input})`;
    expect(found).toEqual([{ id }]);

    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
      return tx.$queryRaw<{ "QUERY PLAN": string }[]>`
        EXPLAIN SELECT id FROM account WHERE canonical_key(email) = canonical_key(${input})`;
    });
    expect(plan.map((line) => line["QUERY PLAN"]).join("\n")).toMatch(
      /Index (Only )?Scan using account_email_key/,
    );
  });

  it("роль и отметка интересов по умолчанию — member и false", async () => {
    const [row] = await rows<{ id: string; role: string; done: boolean }>(
      `INSERT INTO account (email, nickname, password_hash)
       VALUES ('defaults@example.invalid', 'defaults', 'hash')
       RETURNING id::text, role::text, interests_done AS done`,
    );
    expect(row).toMatchObject({ role: "member", done: false });
    expect(row?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("недопустимое значение роли отклоняется", async () => {
    await expectSqlState(
      run(`INSERT INTO account (email, nickname, password_hash, role)
           VALUES ('admin@example.invalid', 'admin', 'hash', 'admin')`),
      BAD_ENUM,
    );
  });
});

describe("конкурентная регистрация", () => {
  async function waitForLockWait(): Promise<void> {
    const observer = await database.client();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [row] = await observer.$queryRawUnsafe<{ waiting: number }[]>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if ((row?.waiting ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(
      "Вторая транзакция не ждала блокировку уникального индекса",
    );
  }

  async function race(first: [string, string], second: [string, string]) {
    const one = await database.client();
    const two = await database.client();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let inserted!: () => void;
    const insertedFirst = new Promise<void>((resolve) => (inserted = resolve));

    const firstTx = one.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(
          `INSERT INTO account (email, nickname, password_hash)
           VALUES (${lit(first[0])}, ${lit(first[1])}, 'hash')`,
        );
        inserted();
        await gate;
      },
      { timeout: 30_000, maxWait: 30_000 },
    );
    await insertedFirst;
    const secondInsert = two
      .$executeRawUnsafe(
        `INSERT INTO account (email, nickname, password_hash)
         VALUES (${lit(second[0])}, ${lit(second[1])}, 'hash')`,
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await waitForLockWait();
    release();
    await firstTx;
    return sqlState(await secondInsert);
  }

  it("две транзакции с одной почтой в разном регистре фиксируют один аккаунт", async () => {
    const state = await race(
      ["Race@Example.com", "race-one"],
      [" race@EXAMPLE.com", "race-two"],
    );
    expect(state).toBe(UNIQUE);
    const [row] = await rows<{ n: number }>(
      `SELECT count(*)::int AS n FROM account
        WHERE canonical_key(email) = canonical_key('race@example.com')`,
    );
    expect(row?.n).toBe(1);
  });

  it("две транзакции с одним кириллическим ником в разном регистре фиксируют один аккаунт", async () => {
    const state = await race(
      ["race-a@example.invalid", "Гонщик"],
      ["race-b@example.invalid", "ГОНЩИК"],
    );
    expect(state).toBe(UNIQUE);
    const [row] = await rows<{ n: number }>(
      `SELECT count(*)::int AS n FROM account
        WHERE canonical_key(nickname) = canonical_key('гонщик')`,
    );
    expect(row?.n).toBe(1);
  });
});

describe("session", () => {
  const issued = "'2026-12-14 12:00:00+00'::timestamptz";
  function sessionSql(expires: string, bytes = 32, user = "NULL") {
    return `INSERT INTO session (token_hash, user_id, csrf_secret, issued_at, expires_at)
            VALUES (${token(bytes)}, ${user}, '\\x01', ${issued}, ${expires})`;
  }

  it("срок сессии ограничен 168 часами от входа", async () => {
    await run(sessionSql(`${issued} + interval '168 hours'`));
    await run(sessionSql(`${issued} + interval '1 millisecond'`));
    await expectSqlState(
      run(sessionSql(`${issued} + interval '168 hours 1 millisecond'`)),
      CHECK,
    );
    await expectSqlState(run(sessionSql(issued)), CHECK);
    await expectSqlState(
      run(sessionSql(`${issued} - interval '1 hour'`)),
      CHECK,
    );
  });

  it("ключ сессии — ровно 32 байта SHA-256", async () => {
    const expires = `${issued} + interval '1 hour'`;
    await expectSqlState(run(sessionSql(expires, 31)), CHECK);
    await expectSqlState(run(sessionSql(expires, 33)), CHECK);
  });

  it("гостевая сессия допустима, ссылка на несуществующий аккаунт отклоняется", async () => {
    const expires = `${issued} + interval '1 hour'`;
    await run(sessionSql(expires));
    await expectSqlState(
      run(sessionSql(expires, 32, `${lit(missing)}::uuid`)),
      FOREIGN_KEY,
    );
  });
});

describe("post", () => {
  it("размеры и число байтов положительны", async () => {
    const author = await account();
    for (const [column, value] of [
      ["byte_size", "0"],
      ["width", "0"],
      ["height", "0"],
      ["byte_size", "-1"],
      ["width", "-5"],
      ["height", "-5"],
    ]) {
      await expectSqlState(run(postSql(author, { [column!]: value! })), CHECK);
    }
  });

  it("чужая работа требует непустых источника и основания", async () => {
    const author = await account();
    const cases: Record<string, string>[] = [
      { source: "NULL", usage_basis: "'Разрешение'" },
      { source: "'Архив'", usage_basis: "NULL" },
      { source: "NULL", usage_basis: "NULL" },
      { source: "'  '", usage_basis: "'Разрешение'" },
      { source: "'Архив'", usage_basis: "'\t'" },
    ];
    for (const fields of cases) {
      await expectSqlState(
        run(postSql(author, { own_work: "false", ...fields })),
        CHECK,
      );
    }
    await run(
      postSql(author, {
        own_work: "false",
        source: "'Архив'",
        usage_basis: "'Разрешение'",
      }),
    );
    await run(
      postSql(author, {
        own_work: "true",
        source: "NULL",
        usage_basis: "NULL",
      }),
    );
  });

  it("ревизия не меньше 1, смена состояния не раньше публикации", async () => {
    const author = await account();
    await expectSqlState(run(postSql(author, { revision: "0" })), CHECK);
    await expectSqlState(
      run(
        postSql(author, {
          published_at: "'2026-12-14 12:00:00+00'",
          state_changed_at: "'2026-12-14 11:59:59.999+00'",
        }),
      ),
      CHECK,
    );
  });

  it("ключ изображения уникален, автор и состояние проверяются", async () => {
    const author = await account();
    await run(postSql(author, { object_key: "'same-object'" }));
    await expectSqlState(
      run(postSql(author, { object_key: "'same-object'" })),
      UNIQUE,
    );
    await expectSqlState(run(postSql(missing)), FOREIGN_KEY);
    await expectSqlState(
      run(postSql(author, { state: "'archived'" })),
      BAD_ENUM,
    );
  });

  it("при создании ревизия 1, состояние visible, время задают часы БД", async () => {
    const author = await account();
    const [row] = await rows<{
      revision: number;
      state: string;
      same: boolean;
      equal: boolean;
    }>(
      `WITH created AS (${postSql(author).replace("RETURNING id::text", "RETURNING *")})
       SELECT revision, state::text, published_at = now()::timestamptz(3) AS same,
              state_changed_at = published_at AS equal FROM created`,
    );
    expect(row).toEqual({
      revision: 1,
      state: "visible",
      same: true,
      equal: true,
    });
  });

  it("Prisma Client не подставляет время приложения вместо часов БД", async () => {
    const author = await account();
    const check = await prisma.$transaction(async (tx) => {
      // Пауза внутри транзакции: now() в БД остаётся временем её начала, а
      // часы приложения уходят вперёд, поэтому подмена времени будет видна.
      await tx.$queryRawUnsafe("SELECT pg_sleep(0.3)::text");
      const created = await tx.post.create({
        data: {
          authorId: author,
          ownWork: true,
          objectKey: `object-client-${next()}`,
          mime: "image/png",
          byteSize: 1n,
          width: 1,
          height: 1,
        },
      });
      const session = await tx.session.create({
        data: {
          tokenHash: new Uint8Array(32).fill(7),
          csrfSecret: new Uint8Array([1]),
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      });
      const [result] = await tx.$queryRawUnsafe<
        { post: boolean; session: boolean }[]
      >(
        `SELECT (SELECT published_at = now()::timestamptz(3) AND state_changed_at = published_at
                   FROM post WHERE id = $1::uuid) AS post,
                (SELECT issued_at = now()::timestamptz(3)
                   FROM session WHERE token_hash = $2) AS session`,
        created.id,
        session.tokenHash,
      );
      return { result, created };
    });
    expect(check.result).toEqual({ post: true, session: true });
    expect(check.created).toMatchObject({ revision: 1, state: "visible" });
  });

  it("удаление автора с публикацией отклоняется RESTRICT", async () => {
    const author = await account();
    await post(author);
    await expectSqlState(
      run(`DELETE FROM account WHERE id = ${lit(author)}::uuid`),
      FOREIGN_KEY,
    );
  });
});

describe("category и таблицы связей", () => {
  it("пустое имя категории отклоняется, имя уникально", async () => {
    await expectSqlState(category(" "), CHECK);
    await category("Уникальная");
    await expectSqlState(category("Уникальная"), UNIQUE);
  });

  it("сироты в post_category, post_tag и interest отклоняются", async () => {
    const author = await account();
    const postId = await post(author);
    const categoryId = await category();
    const orphans = [
      `INSERT INTO post_category VALUES (${lit(missing)}, ${lit(categoryId)})`,
      `INSERT INTO post_category VALUES (${lit(postId)}, ${lit(missing)})`,
      `INSERT INTO post_tag (post_id, tag_key, label) VALUES (${lit(missing)}, 'кот', 'Кот')`,
      `INSERT INTO interest VALUES (${lit(missing)}, ${lit(categoryId)})`,
      `INSERT INTO interest VALUES (${lit(author)}, ${lit(missing)})`,
    ];
    for (const sql of orphans) await expectSqlState(run(sql), FOREIGN_KEY);
  });

  it("повторные пары отклоняются составными ключами", async () => {
    const author = await account();
    const postId = await post(author);
    const categoryId = await category();
    await run(
      `INSERT INTO post_category VALUES (${lit(postId)}, ${lit(categoryId)})`,
    );
    await expectSqlState(
      run(
        `INSERT INTO post_category VALUES (${lit(postId)}, ${lit(categoryId)})`,
      ),
      UNIQUE,
    );
    await run(
      `INSERT INTO interest VALUES (${lit(author)}, ${lit(categoryId)})`,
    );
    await expectSqlState(
      run(`INSERT INTO interest VALUES (${lit(author)}, ${lit(categoryId)})`),
      UNIQUE,
    );
    await expectSqlState(
      run(`DELETE FROM category WHERE id = ${lit(categoryId)}::uuid`),
      FOREIGN_KEY,
    );
  });

  it("ключ тега равен каноническому значению названия без ведущей решётки", async () => {
    const author = await account();
    const postId = await post(author);
    const tag = (key: string, label: string) =>
      run(
        `INSERT INTO post_tag (post_id, tag_key, label) VALUES (${lit(postId)}, ${lit(key)}, ${lit(label)})`,
      );

    await tag("котнасозвоне", "КотНаСозвоне");
    await expectSqlState(tag("котнасозвоне", "котНАсозвоне"), UNIQUE);
    await expectSqlState(tag("пёс", "Кот"), CHECK);
    await expectSqlState(tag("Пёс", "Пёс"), CHECK);
    await expectSqlState(tag("#кот", "#кот"), CHECK);
    await expectSqlState(tag("", ""), CHECK);
    await expectSqlState(tag("", "  "), CHECK);

    const [row] = await rows<{ blocked: boolean; label: string }>(
      `SELECT blocked, label FROM post_tag WHERE post_id = ${lit(postId)}::uuid`,
    );
    expect(row).toEqual({ blocked: false, label: "КотНаСозвоне" });
  });
});
