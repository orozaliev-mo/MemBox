import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, expectSqlState } from "./migrated-database.ts";
import { race } from "./race.ts";

// История просмотров, лента и жалобы MB-404. Клиент не проверяет ограничения
// сам: отказ с SQLSTATE приходит от PostgreSQL, в том числе на прямой SQL.
const database = createMigratedDatabase("feed");
const prisma = await database.client();
afterAll(() => database.drop());

const UNIQUE = "23505";
const FOREIGN_KEY = "23503";
const CHECK = "23514";
const MISSING = "00000000-0000-4000-8000-00000000dead";

const exec = (sql: string) => prisma.$executeRawUnsafe(sql);

async function account(): Promise<string> {
  const name = randomUUID();
  const { id } = await prisma.account.create({
    data: {
      email: `${name}@example.invalid`,
      nickname: name,
      passwordHash: "hash",
    },
  });
  return id;
}

async function post(authorId: string): Promise<string> {
  const { id } = await prisma.post.create({
    data: {
      authorId,
      ownWork: true,
      objectKey: randomUUID(),
      mime: "image/png",
      byteSize: 1n,
      width: 1,
      height: 1,
      tags: { create: { tagKey: "тег", label: "Тег" } },
    },
  });
  return id;
}

async function session(): Promise<string> {
  const hash = randomBytes(32).toString("hex");
  await exec(`INSERT INTO session (token_hash, csrf_secret, expires_at)
              VALUES ('\\x${hash}', '\\x01', now() + interval '168 hours')`);
  return hash;
}

async function feedRun(sessionHash: string): Promise<string> {
  const id = randomUUID();
  await exec(`INSERT INTO feed_run (id, session_hash, expires_at, continuation)
              VALUES ('${id}', '\\x${sessionHash}', now() + interval '24 hours', '{}')`);
  return id;
}

const page = (runId: string, pageNo: number) =>
  `INSERT INTO feed_page (run_id, page_no) VALUES ('${runId}', ${pageNo})`;
const item = (
  runId: string,
  pageNo: number,
  position: number,
  postId: string,
) =>
  `INSERT INTO feed_item (run_id, page_no, position, post_id)
   VALUES ('${runId}', ${pageNo}, ${position}, '${postId}')`;
const report = (reporter: string, postId: string, key: string = randomUUID()) =>
  `INSERT INTO report (reporter_id, post_id, request_key, reason)
   VALUES ('${reporter}', '${postId}', '${key}', 'other')`;
const view = (user: string, postId: string) =>
  `INSERT INTO viewed (user_id, post_id) VALUES ('${user}', '${postId}')`;

describe("viewed", () => {
  it("хранит одну отметку на пару, повторное объединение не создаёт дублей", async () => {
    const author = await account();
    const viewer = await account();
    const [first, second] = [await post(author), await post(author)];
    await exec(view(viewer, first));
    await expectSqlState(exec(view(viewer, first)), UNIQUE);

    const merged = await prisma.viewed.createMany({
      data: [first, second].map((postId) => ({ userId: viewer, postId })),
      skipDuplicates: true,
    });
    expect(merged.count).toBe(1);
    expect(await prisma.viewed.count({ where: { userId: viewer } })).toBe(2);
  });

  it("удаляется вместе с аккаунтом, публикация защищена RESTRICT", async () => {
    const postId = await post(await account());
    const viewer = await account();
    await exec(view(viewer, postId));
    // Тег снят, поэтому удаление публикации блокирует только viewed.
    await exec(`DELETE FROM post_tag WHERE post_id = '${postId}'`);
    await expectSqlState(
      exec(`DELETE FROM post WHERE id = '${postId}'`),
      FOREIGN_KEY,
    );
    await exec(`DELETE FROM account WHERE id = '${viewer}'`);
    expect(await prisma.viewed.count({ where: { postId } })).toBe(0);
    expect(await prisma.post.count({ where: { id: postId } })).toBe(1);
  });

  it("отклоняет несуществующие аккаунт и публикацию", async () => {
    const author = await account();
    await expectSqlState(exec(view(MISSING, await post(author))), FOREIGN_KEY);
    await expectSqlState(exec(view(author, MISSING)), FOREIGN_KEY);
  });
});

describe("feed_run", () => {
  it("новая лента начинается с нулевой порции и часов БД", async () => {
    const sessionHash = Buffer.from(await session(), "hex");
    const ok = await prisma.$transaction(async (tx) => {
      // now() — начало транзакции: время приложения после паузы отличалось бы.
      await tx.$queryRaw`SELECT pg_sleep(0.3)::text`;
      const run = await tx.feedRun.create({
        data: {
          id: randomUUID(),
          sessionHash,
          expiresAt: new Date(Date.now() + 3_600_000),
          continuation: {},
        },
      });
      const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT last_active_at = now()::timestamptz(3) AND next_page = 0 AS ok
          FROM feed_run WHERE id = ${run.id}::uuid`;
      return row?.ok;
    });
    expect(ok).toBe(true);
  });

  it("срок не длиннее 24 часов от последней активности, номер неотрицателен", async () => {
    const id = await feedRun(await session());
    const set = (change: string) =>
      exec(`UPDATE feed_run SET ${change} WHERE id = '${id}'`);
    await set("expires_at = last_active_at + interval '24 hours'");
    await expectSqlState(
      set("expires_at = last_active_at + interval '24 hours 1 millisecond'"),
      CHECK,
    );
    await expectSqlState(set("next_page = -1"), CHECK);
  });

  it("требует существующую сессию", async () => {
    await expectSqlState(feedRun("00".repeat(32)), FOREIGN_KEY);
  });

  it("удаление сессии удаляет только её ленты, порции и позиции", async () => {
    const viewer = await account();
    const postId = await post(await account());
    await exec(view(viewer, postId));
    const [gone, kept] = [await session(), await session()];
    const runs = [await feedRun(gone), await feedRun(gone)];
    const other = await feedRun(kept);
    for (const runId of [...runs, other]) {
      await exec(page(runId, 0));
      await exec(item(runId, 0, 0, postId));
    }

    await exec(`DELETE FROM session WHERE token_hash = '\\x${gone}'`);
    const removed = { runId: { in: runs } };
    expect(await prisma.feedRun.count({ where: { id: { in: runs } } })).toBe(0);
    expect(await prisma.feedPage.count({ where: removed })).toBe(0);
    expect(await prisma.feedItem.count({ where: removed })).toBe(0);
    expect(await prisma.feedItem.count({ where: { runId: other } })).toBe(1);
    expect(await prisma.viewed.count({ where: { userId: viewer } })).toBe(1);
  });
});

describe("guest_viewed", () => {
  const guestView = (runId: string, postId: string) =>
    `INSERT INTO guest_viewed (run_id, post_id) VALUES ('${runId}', '${postId}')`;

  it("хранит одну отметку на пару, повтор пакета не создаёт дублей", async () => {
    const author = await account();
    const [first, second] = [await post(author), await post(author)];
    const runId = await feedRun(await session());
    await exec(guestView(runId, first));
    await expectSqlState(exec(guestView(runId, first)), UNIQUE);

    const merged = await prisma.guestViewed.createMany({
      data: [first, second].map((postId) => ({ runId, postId })),
      skipDuplicates: true,
    });
    expect(merged.count).toBe(1);
    expect(await prisma.guestViewed.count({ where: { runId } })).toBe(2);
  });

  it("требует существующие ленту и мем, мем защищён RESTRICT", async () => {
    const postId = await post(await account());
    const runId = await feedRun(await session());
    await expectSqlState(exec(guestView(MISSING, postId)), FOREIGN_KEY);
    await expectSqlState(exec(guestView(runId, MISSING)), FOREIGN_KEY);
    await exec(guestView(runId, postId));
    await exec(`DELETE FROM post_tag WHERE post_id = '${postId}'`);
    await expectSqlState(
      exec(`DELETE FROM post WHERE id = '${postId}'`),
      FOREIGN_KEY,
    );
  });

  it("контексты изолированы, удаление ленты или сессии снимает только свои отметки", async () => {
    const viewer = await account();
    const postId = await post(await account());
    const [gone, kept] = [await session(), await session()];
    const [closed, sameSession, other] = [
      await feedRun(gone),
      await feedRun(gone),
      await feedRun(kept),
    ];
    const runs = async () =>
      (await prisma.guestViewed.findMany({ where: { postId } })).map(
        (row) => row.runId,
      );

    // Отметка одной вкладки не появляется в другой ленте той же сессии.
    await exec(guestView(closed, postId));
    expect(await runs()).toEqual([closed]);
    await exec(guestView(sameSession, postId));
    await exec(guestView(other, postId));
    await exec(view(viewer, postId));

    await exec(`DELETE FROM feed_run WHERE id = '${closed}'`);
    expect((await runs()).sort()).toEqual([sameSession, other].sort());
    await exec(`DELETE FROM session WHERE token_hash = '\\x${gone}'`);
    expect(await runs()).toEqual([other]);
    expect(await prisma.viewed.count({ where: { postId } })).toBe(1);
  });
});

describe("feed_page и feed_item", () => {
  it("пустая порция допустима, номер порции уникален и неотрицателен", async () => {
    const runId = await feedRun(await session());
    await exec(page(runId, 0));
    await expectSqlState(exec(page(runId, 0)), UNIQUE);
    await expectSqlState(exec(page(runId, -1)), CHECK);
    await expectSqlState(exec(page(MISSING, 0)), FOREIGN_KEY);
  });

  it("параллельная выдача одного номера фиксирует одну порцию", async () => {
    const runId = await feedRun(await session());
    expect((await race(database, page(runId, 0))).state).toBe(UNIQUE);
    expect(await prisma.feedPage.count({ where: { runId } })).toBe(1);
  });

  it("мем встречается в ленте один раз, в другой ленте допустим снова", async () => {
    const postId = await post(await account());
    const sessionHash = await session();
    const [runId, other] = [
      await feedRun(sessionHash),
      await feedRun(sessionHash),
    ];
    for (const sql of [page(runId, 0), page(runId, 1), page(other, 0)]) {
      await exec(sql);
    }
    await exec(item(runId, 0, 0, postId));
    await expectSqlState(exec(item(runId, 0, 1, postId)), UNIQUE);
    await expectSqlState(exec(item(runId, 1, 0, postId)), UNIQUE);
    await exec(item(other, 0, 0, postId));
  });

  it("позиция от 0 до 9 и уникальна в порции", async () => {
    const author = await account();
    const [first, second, third] = [
      await post(author),
      await post(author),
      await post(author),
    ];
    const runId = await feedRun(await session());
    await exec(page(runId, 0));
    await exec(page(runId, 1));
    await exec(item(runId, 0, 0, first));
    await exec(item(runId, 0, 9, second));
    await expectSqlState(exec(item(runId, 0, 0, third)), UNIQUE);
    await expectSqlState(exec(item(runId, 0, -1, third)), CHECK);
    await expectSqlState(exec(item(runId, 0, 10, third)), CHECK);
    await exec(item(runId, 1, 0, third));
  });

  it("позиция требует выданную порцию своей ленты и существующий мем", async () => {
    const postId = await post(await account());
    const sessionHash = await session();
    const [runId, other] = [
      await feedRun(sessionHash),
      await feedRun(sessionHash),
    ];
    await exec(page(runId, 0));
    await exec(page(other, 1));
    await expectSqlState(exec(item(runId, 1, 0, postId)), FOREIGN_KEY);
    await expectSqlState(exec(item(runId, 0, 0, MISSING)), FOREIGN_KEY);
  });
});

describe("report", () => {
  it("ключ запроса уникален в пределах автора жалобы", async () => {
    const [author, reporter, another] = [
      await account(),
      await account(),
      await account(),
    ];
    const [postId, otherPost] = [await post(author), await post(author)];
    const key = randomUUID();
    await exec(report(reporter, postId, key));
    await expectSqlState(exec(report(reporter, postId, key)), UNIQUE);
    await expectSqlState(exec(report(reporter, otherPost, key)), UNIQUE);
    await exec(report(another, postId, key));
    await exec(report(reporter, postId));
    expect(await prisma.report.count({ where: { postId } })).toBe(3);
  });

  it("одновременная отправка с одним ключом оставляет одну жалобу", async () => {
    const reporter = await account();
    const sql = report(reporter, await post(await account()), randomUUID());
    expect((await race(database, sql)).state).toBe(UNIQUE);
    expect(await prisma.report.count({ where: { reporterId: reporter } })).toBe(
      1,
    );
  });

  it("новая жалоба открыта и получает ID и время от БД, причина непуста", async () => {
    const reporterId = await account();
    const postId = await post(await account());
    const ok = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_sleep(0.3)::text`;
      const created = await tx.report.create({
        data: { reporterId, postId, requestKey: randomUUID(), reason: "other" },
      });
      expect(created).toMatchObject({
        note: null,
        decision: null,
        reviewerId: null,
        decidedAt: null,
        removedTagKey: null,
      });
      const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT created_at = now()::timestamptz(3) AS ok
          FROM report WHERE id = ${created.id}::uuid`;
      return row?.ok;
    });
    expect(ok).toBe(true);
    for (const reason of ["", " \t"]) {
      await expectSqlState(
        exec(
          `UPDATE report SET reason = '${reason}' WHERE post_id = '${postId}'`,
        ),
        CHECK,
      );
    }
  });

  it("решение, модератор, время и снятый тег согласованы во всех 32 сочетаниях", async () => {
    const moderator = await account();
    const postId = await post(await account());
    await exec(report(await account(), postId));
    const accepted: string[] = [];
    for (const decision of [null, "keep", "remove_tag", "hide"]) {
      for (let bits = 0; bits < 8; bits += 1) {
        const [reviewer, decided, tag] = [bits & 4, bits & 2, bits & 1];
        const update = exec(`UPDATE report SET
            decision = ${decision ? `'${decision}'` : "NULL"},
            reviewer_id = ${reviewer ? `'${moderator}'` : "NULL"},
            decided_at = ${decided ? "now()" : "NULL"},
            removed_tag_key = ${tag ? "'тег'" : "NULL"}
          WHERE post_id = '${postId}'`);
        const name = [
          decision ?? "открыта",
          reviewer && "модератор",
          decided && "время",
          tag && "тег",
        ]
          .filter(Boolean)
          .join("+");
        if (
          [
            "открыта",
            "keep+модератор+время",
            "remove_tag+модератор+время+тег",
            "hide+модератор+время",
          ].includes(name)
        ) {
          await update;
          accepted.push(name);
        } else {
          await expectSqlState(update, CHECK);
        }
      }
    }
    expect(accepted).toHaveLength(4);
  });

  it("снятый тег принадлежит публикации жалобы и не удаляется", async () => {
    const author = await account();
    const [postId, otherPost] = [await post(author), await post(author)];
    await exec(`INSERT INTO post_tag (post_id, tag_key, label)
                VALUES ('${otherPost}', 'чужой', 'чужой')`);
    await exec(report(await account(), postId));
    const remove = (tag: string) =>
      exec(`UPDATE report SET decision = 'remove_tag', reviewer_id = '${author}',
              decided_at = now(), removed_tag_key = '${tag}'
             WHERE post_id = '${postId}'`);
    await expectSqlState(remove("чужой"), FOREIGN_KEY);
    await expectSqlState(remove("нет"), FOREIGN_KEY);
    await remove("тег");
    await expectSqlState(
      exec(`DELETE FROM post_tag WHERE post_id = '${postId}'`),
      FOREIGN_KEY,
    );
    const stored = await prisma.report.findFirstOrThrow({
      where: { postId },
      include: { removedTag: true },
    });
    expect(stored.removedTag?.label).toBe("Тег");
  });

  it("участники и публикация жалобы существуют и защищены RESTRICT", async () => {
    const [reporter, moderator] = [await account(), await account()];
    const postId = await post(await account());
    await expectSqlState(exec(report(MISSING, postId)), FOREIGN_KEY);
    await expectSqlState(exec(report(reporter, MISSING)), FOREIGN_KEY);
    await exec(report(reporter, postId));
    const close = (reviewer: string) =>
      exec(`UPDATE report SET decision = 'keep', reviewer_id = '${reviewer}', decided_at = now()
             WHERE post_id = '${postId}'`);
    await expectSqlState(close(MISSING), FOREIGN_KEY);
    await close(moderator);
    await exec(`DELETE FROM post_tag WHERE post_id = '${postId}'`);
    for (const [table, id] of [
      ["account", reporter],
      ["account", moderator],
      ["post", postId],
    ]) {
      await expectSqlState(
        exec(`DELETE FROM ${table} WHERE id = '${id}'`),
        FOREIGN_KEY,
      );
    }
  });
});

describe("помощник race()", () => {
  it("сообщает об ошибке первой вставки и об отсутствии ожидания без зависания", async () => {
    await expectSqlState(race(database, page(MISSING, 0)), FOREIGN_KEY);

    // Вторая команда не ждёт блокировку: первая транзакция всё равно завершена.
    const runId = await feedRun(await session());
    await expect(
      race(database, page(runId, 0), page(runId, 1)),
    ).rejects.toThrow("не ждала блокировку");
    expect(await prisma.feedPage.count({ where: { runId } })).toBe(2);
  });
});
