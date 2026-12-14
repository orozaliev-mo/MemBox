import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../../src/db/client.ts";
import {
  createMigratedDatabase,
  expectSqlState,
  sqlState,
} from "./migrated-database.ts";

// Библиотека MB-403: лайки, сохранения и личные коллекции. Ограничения
// проверяются прямым SQL, минуя ORM, на отдельной временной базе с
// применёнными миграциями MB-402 и MB-403. Клиенты создаются до drop():
// одновременное создание клиента и удаление базы не допускается (N1).
const database = createMigratedDatabase("library");
const prisma = await database.client();
afterAll(() => database.drop());

const UNIQUE = "23505";
const FOREIGN_KEY = "23503";
const CHECK = "23514";

function lit(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function run(sql: string, db: PrismaClient = prisma): Promise<number> {
  return db.$executeRawUnsafe(sql);
}

function rows<T>(sql: string): Promise<T[]> {
  return prisma.$queryRawUnsafe<T[]>(sql);
}

async function count(sql: string): Promise<number> {
  const [row] = await rows<{ n: number }>(`SELECT count(*)::int AS n ${sql}`);
  return row?.n ?? -1;
}

let counter = 0;
function next(): number {
  counter += 1;
  return counter;
}

async function account(): Promise<string> {
  const n = next();
  const [row] = await rows<{ id: string }>(
    `INSERT INTO account (email, nickname, password_hash)
     VALUES ('lib${n}@example.invalid', 'lib${n}', 'hash') RETURNING id::text`,
  );
  return row!.id;
}

async function post(authorId: string): Promise<string> {
  const [row] = await rows<{ id: string }>(
    `INSERT INTO post (author_id, own_work, object_key, mime, byte_size, width, height)
     VALUES (${lit(authorId)}, true, 'lib-object-${next()}', 'image/png', 1, 1, 1)
     RETURNING id::text`,
  );
  return row!.id;
}

const like = (user: string, postId: string) =>
  `INSERT INTO post_like (user_id, post_id) VALUES (${lit(user)}, ${lit(postId)})`;
const save = (user: string, postId: string) =>
  `INSERT INTO saved_post (user_id, post_id) VALUES (${lit(user)}, ${lit(postId)})`;
const include = (owner: string, collectionId: string, postId: string) =>
  `INSERT INTO collection_item (owner_id, collection_id, post_id)
   VALUES (${lit(owner)}, ${lit(collectionId)}, ${lit(postId)})`;

async function collection(
  owner: string,
  name = `Подборка ${next()}`,
  id?: string,
): Promise<string> {
  const [row] = await rows<{ id: string }>(
    id
      ? `INSERT INTO collection (owner_id, id, name)
         VALUES (${lit(owner)}, ${lit(id)}, ${lit(name)}) RETURNING id::text`
      : `INSERT INTO collection (owner_id, name)
         VALUES (${lit(owner)}, ${lit(name)}) RETURNING id::text`,
  );
  return row!.id;
}

/** Автор, мем и зритель: зритель — отдельный аккаунт. */
async function scene(): Promise<{
  author: string;
  viewer: string;
  postId: string;
}> {
  const author = await account();
  return { author, viewer: await account(), postId: await post(author) };
}

const missing = "00000000-0000-4000-8000-00000000dead";

describe("уникальность лайков и сохранений", () => {
  it("повторный лайк не создаёт вторую строку", async () => {
    const { viewer, postId } = await scene();
    await run(like(viewer, postId));
    await expectSqlState(run(like(viewer, postId)), UNIQUE);
    expect(
      await count(
        `FROM post_like WHERE user_id = ${lit(viewer)} AND post_id = ${lit(postId)}`,
      ),
    ).toBe(1);
  });

  it("повторное сохранение не создаёт вторую строку", async () => {
    const { viewer, postId } = await scene();
    await run(save(viewer, postId));
    await expectSqlState(run(save(viewer, postId)), UNIQUE);
    expect(
      await count(
        `FROM saved_post WHERE user_id = ${lit(viewer)} AND post_id = ${lit(postId)}`,
      ),
    ).toBe(1);
  });

  it("повторная установка через ON CONFLICT DO NOTHING сохраняет исходную дату", async () => {
    const { viewer, postId } = await scene();
    for (const table of ["post_like", "saved_post"]) {
      const [first] = await rows<{ at: string }>(
        `INSERT INTO ${table} (user_id, post_id) VALUES (${lit(viewer)}, ${lit(postId)})
         RETURNING created_at::text AS at`,
      );
      await rows(`SELECT pg_sleep(0.02)::text`);
      const repeated = await run(
        `INSERT INTO ${table} (user_id, post_id) VALUES (${lit(viewer)}, ${lit(postId)})
         ON CONFLICT (user_id, post_id) DO NOTHING`,
      );
      const [after] = await rows<{ at: string }>(
        `SELECT created_at::text AS at FROM ${table}
          WHERE user_id = ${lit(viewer)} AND post_id = ${lit(postId)}`,
      );
      expect({ table, repeated, at: after?.at }).toEqual({
        table,
        repeated: 0,
        at: first?.at,
      });
    }
  });

  it("лайк и сохранение одной пары существуют одновременно и независимо", async () => {
    const { viewer, postId } = await scene();
    await run(like(viewer, postId));
    await run(save(viewer, postId));
    await run(
      `DELETE FROM post_like WHERE user_id = ${lit(viewer)} AND post_id = ${lit(postId)}`,
    );
    expect(await count(`FROM saved_post WHERE user_id = ${lit(viewer)}`)).toBe(
      1,
    );
    await run(like(viewer, postId));
    await run(
      `DELETE FROM saved_post WHERE user_id = ${lit(viewer)} AND post_id = ${lit(postId)}`,
    );
    expect(await count(`FROM post_like WHERE user_id = ${lit(viewer)}`)).toBe(
      1,
    );
  });

  it("время действия по умолчанию — часы БД, в том числе через Prisma Client", async () => {
    const { viewer, postId } = await scene();
    const check = await prisma.$transaction(async (tx) => {
      // Пауза: now() остаётся временем начала транзакции, а часы
      // приложения уходят вперёд, поэтому подмена времени будет видна.
      await tx.$queryRawUnsafe("SELECT pg_sleep(0.3)::text");
      await tx.postLike.create({ data: { userId: viewer, postId } });
      await tx.savedPost.create({ data: { userId: viewer, postId } });
      const [result] = await tx.$queryRawUnsafe<
        { like: boolean; save: boolean }[]
      >(
        `SELECT (SELECT created_at = now()::timestamptz(3) FROM post_like
                  WHERE user_id = $1::uuid AND post_id = $2::uuid) AS like,
                (SELECT created_at = now()::timestamptz(3) FROM saved_post
                  WHERE user_id = $1::uuid AND post_id = $2::uuid) AS save`,
        viewer,
        postId,
      );
      return result;
    });
    expect(check).toEqual({ like: true, save: true });
  });
});

describe("конкурентные вставки через независимые подключения", () => {
  async function waitForLockWait(observer: PrismaClient): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [row] = await observer.$queryRawUnsafe<{ waiting: number }[]>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if ((row?.waiting ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("Вторая вставка не ждала блокировку первичного ключа");
  }

  /**
   * Первая транзакция вставляет строку и держит её незафиксированной;
   * вторая на отдельном подключении ждёт блокировку ключа. Возвращает
   * SQLSTATE второй вставки и число затронутых ею строк.
   */
  async function race(
    sql: string,
    secondSql = sql,
  ): Promise<{ state: string | undefined; affected: number | undefined }> {
    const one = await database.client();
    const two = await database.client();
    const observer = await database.client();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let inserted!: () => void;
    const insertedFirst = new Promise<void>((resolve) => (inserted = resolve));

    const first = one.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(sql);
        inserted();
        await gate;
      },
      { timeout: 30_000, maxWait: 30_000 },
    );
    await insertedFirst;
    const second = two.$executeRawUnsafe(secondSql).then(
      (affected) => ({ state: undefined, affected }),
      (error: unknown) => ({ state: sqlState(error), affected: undefined }),
    );
    await waitForLockWait(observer);
    release();
    await first;
    return second;
  }

  it("одновременные лайки одной пары оставляют одну строку", async () => {
    const { viewer, postId } = await scene();
    const result = await race(like(viewer, postId));
    expect(result.state).toBe(UNIQUE);
    expect(await count(`FROM post_like WHERE user_id = ${lit(viewer)}`)).toBe(
      1,
    );
  });

  it("одновременные сохранения одной пары оставляют одну строку", async () => {
    const { viewer, postId } = await scene();
    const result = await race(save(viewer, postId));
    expect(result.state).toBe(UNIQUE);
    expect(await count(`FROM saved_post WHERE user_id = ${lit(viewer)}`)).toBe(
      1,
    );
  });

  it("идемпотентная вставка во время гонки завершается без ошибки и без дубля", async () => {
    const { viewer, postId } = await scene();
    const result = await race(
      save(viewer, postId),
      `${save(viewer, postId)} ON CONFLICT (user_id, post_id) DO NOTHING`,
    );
    expect(result).toEqual({ state: undefined, affected: 0 });
    expect(await count(`FROM saved_post WHERE user_id = ${lit(viewer)}`)).toBe(
      1,
    );
  });

  it("одновременное добавление мема в одну коллекцию даёт одно членство", async () => {
    const { viewer, postId } = await scene();
    await run(save(viewer, postId));
    const box = await collection(viewer);
    const result = await race(include(viewer, box, postId));
    expect(result.state).toBe(UNIQUE);
    expect(
      await count(`FROM collection_item WHERE collection_id = ${lit(box)}`),
    ).toBe(1);
  });
});

describe("составные внешние ключи collection_item", () => {
  it("владелец добавляет своё сохранение в свою коллекцию; повтор членства отклоняется", async () => {
    const { viewer, postId } = await scene();
    await run(save(viewer, postId));
    const box = await collection(viewer);
    await run(include(viewer, box, postId));
    await expectSqlState(run(include(viewer, box, postId)), UNIQUE);
    expect(
      await count(`FROM collection_item WHERE owner_id = ${lit(viewer)}`),
    ).toBe(1);
  });

  it("чужое сохранение нельзя включить в свою коллекцию", async () => {
    const { author, viewer, postId } = await scene();
    await run(save(author, postId));
    const box = await collection(viewer);
    await expectSqlState(run(include(viewer, box, postId)), FOREIGN_KEY);
  });

  it("своё сохранение нельзя включить в чужую коллекцию", async () => {
    const { author, viewer, postId } = await scene();
    await run(save(viewer, postId));
    const foreign = await collection(author);
    // Строка с owner_id автора не находит его сохранения, строка с owner_id
    // зрителя не находит его коллекции: оба составных FK отклоняют запись.
    await expectSqlState(run(include(author, foreign, postId)), FOREIGN_KEY);
    await expectSqlState(run(include(viewer, foreign, postId)), FOREIGN_KEY);
  });

  it("несохранённый мем нельзя добавить в коллекцию", async () => {
    const { viewer, postId } = await scene();
    const box = await collection(viewer);
    await expectSqlState(run(include(viewer, box, postId)), FOREIGN_KEY);
  });

  it("одинаковый ID коллекции у разных владельцев различается по owner_id", async () => {
    const { author, viewer, postId } = await scene();
    const sharedId = randomUUID();
    await collection(author, "Общий ID автора", sharedId);
    await collection(viewer, "Общий ID зрителя", sharedId);
    await run(save(author, postId));

    await run(include(author, sharedId, postId));
    // У зрителя коллекция с тем же ID есть, но сохранения нет.
    await expectSqlState(run(include(viewer, sharedId, postId)), FOREIGN_KEY);
    await run(save(viewer, postId));
    await run(include(viewer, sharedId, postId));

    await run(
      `DELETE FROM collection WHERE owner_id = ${lit(author)} AND id = ${lit(sharedId)}`,
    );
    expect(
      await count(
        `FROM collection_item WHERE collection_id = ${lit(sharedId)}`,
      ),
    ).toBe(1);
    expect(
      await count(
        `FROM collection_item WHERE owner_id = ${lit(viewer)} AND collection_id = ${lit(sharedId)}`,
      ),
    ).toBe(1);
  });

  it("несуществующие ссылки отклоняются во всех таблицах библиотеки", async () => {
    const { viewer, postId } = await scene();
    await expectSqlState(run(like(missing, postId)), FOREIGN_KEY);
    await expectSqlState(run(like(viewer, missing)), FOREIGN_KEY);
    await expectSqlState(run(save(missing, postId)), FOREIGN_KEY);
    await expectSqlState(run(save(viewer, missing)), FOREIGN_KEY);
    await expectSqlState(
      run(
        `INSERT INTO collection (owner_id, name) VALUES (${lit(missing)}, 'Нет владельца')`,
      ),
      FOREIGN_KEY,
    );
    await run(save(viewer, postId));
    await expectSqlState(run(include(viewer, missing, postId)), FOREIGN_KEY);
  });
});

describe("каскадное удаление и RESTRICT", () => {
  async function library() {
    const { author, viewer, postId } = await scene();
    await run(like(viewer, postId));
    await run(save(viewer, postId));
    const first = await collection(viewer, "Первая");
    const second = await collection(viewer, "Вторая");
    await run(include(viewer, first, postId));
    await run(include(viewer, second, postId));
    // Чужая библиотека с тем же мемом не должна затрагиваться.
    await run(save(author, postId));
    const authorBox = await collection(author, "Авторская");
    await run(include(author, authorBox, postId));
    return { author, viewer, postId, first, second, authorBox };
  }

  const where = (owner: string, postId: string) =>
    `owner_id = ${lit(owner)} AND post_id = ${lit(postId)}`;

  it("удаление коллекции снимает только её состав", async () => {
    const { author, viewer, postId, first, second } = await library();
    await run(
      `DELETE FROM collection WHERE owner_id = ${lit(viewer)} AND id = ${lit(first)}`,
    );

    expect(
      await count(`FROM collection_item WHERE collection_id = ${lit(first)}`),
    ).toBe(0);
    expect(
      await count(`FROM collection_item WHERE collection_id = ${lit(second)}`),
    ).toBe(1);
    expect(await count(`FROM saved_post WHERE user_id = ${lit(viewer)}`)).toBe(
      1,
    );
    expect(
      await count(`FROM collection_item WHERE ${where(author, postId)}`),
    ).toBe(1);
  });

  it("удаление одной связи сохраняет сохранение и другие связи", async () => {
    const { viewer, postId, first, second } = await library();
    await run(
      `DELETE FROM collection_item WHERE ${where(viewer, postId)} AND collection_id = ${lit(first)}`,
    );
    expect(await count(`FROM saved_post WHERE user_id = ${lit(viewer)}`)).toBe(
      1,
    );
    expect(
      await count(`FROM collection_item WHERE collection_id = ${lit(second)}`),
    ).toBe(1);
  });

  it("снятие сохранения очищает все его членства, лайк и чужая библиотека остаются", async () => {
    const { author, viewer, postId, first, second, authorBox } =
      await library();
    await run(
      `DELETE FROM saved_post WHERE user_id = ${lit(viewer)} AND post_id = ${lit(postId)}`,
    );

    expect(
      await count(`FROM collection_item WHERE ${where(viewer, postId)}`),
    ).toBe(0);
    expect(
      await count(
        `FROM collection WHERE id IN (${lit(first)}, ${lit(second)})`,
      ),
    ).toBe(2);
    expect(await count(`FROM post_like WHERE user_id = ${lit(viewer)}`)).toBe(
      1,
    );
    expect(await count(`FROM saved_post WHERE user_id = ${lit(author)}`)).toBe(
      1,
    );
    expect(
      await count(
        `FROM collection_item WHERE collection_id = ${lit(authorBox)}`,
      ),
    ).toBe(1);
  });

  it("RESTRICT защищает аккаунт и публикацию от физического удаления", async () => {
    const { author, viewer, postId } = await library();
    await expectSqlState(
      run(`DELETE FROM post WHERE id = ${lit(postId)}`),
      FOREIGN_KEY,
    );
    await expectSqlState(
      run(`DELETE FROM account WHERE id = ${lit(viewer)}`),
      FOREIGN_KEY,
    );
    await expectSqlState(
      run(`DELETE FROM account WHERE id = ${lit(author)}`),
      FOREIGN_KEY,
    );

    const lonely = await account();
    await collection(lonely, "Пустая");
    await expectSqlState(
      run(`DELETE FROM account WHERE id = ${lit(lonely)}`),
      FOREIGN_KEY,
    );
  });

  it("идентификаторы не меняются каскадно: ON UPDATE RESTRICT", async () => {
    const { author, viewer, postId, first } = await library();
    await expectSqlState(
      run(`UPDATE collection SET id = gen_random_uuid()
            WHERE owner_id = ${lit(viewer)} AND id = ${lit(first)}`),
      FOREIGN_KEY,
    );
    // Другая существующая публикация: собственные FK saved_post выполнены,
    // запись отклоняет только ON UPDATE RESTRICT связи с collection_item.
    const otherPost = await post(author);
    await expectSqlState(
      run(`UPDATE saved_post SET post_id = ${lit(otherPost)}
            WHERE user_id = ${lit(viewer)} AND post_id = ${lit(postId)}`),
      FOREIGN_KEY,
    );
  });
});

describe("коллекция", () => {
  it("имя обязательно непустое после обрезки пробелов", async () => {
    const owner = await account();
    for (const name of ["", "   ", "\t\n", "   "]) {
      await expectSqlState(
        run(
          `INSERT INTO collection (owner_id, name) VALUES (${lit(owner)}, ${lit(name)})`,
        ),
        CHECK,
      );
    }
  });

  it("одинаковые имена у одного владельца допустимы, ID создаёт БД", async () => {
    const owner = await account();
    const one = await collection(owner, "В чат");
    const two = await collection(owner, "В чат");
    expect(one).not.toBe(two);
    expect(one).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
