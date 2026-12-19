import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedCatalog } from "../../src/db/catalog.ts";
import { verifyPassword } from "../../src/modules/accounts/password.ts";
import {
  rankPage,
  type Continuation,
} from "../../src/modules/feed/ranking/rank.ts";
import { createMigratedDatabase } from "./migrated-database.ts";
import { repoRoot } from "./prisma-sql.ts";
import { redact } from "./redact.ts";
import { fingerprint, tables } from "./table-state.ts";
import { migrateTestDatabase } from "./test-database.ts";
import {
  ACCOUNT,
  CATEGORY,
  GUEST_RUN,
  POST,
  SEED_PASSWORD,
  seedTestData,
} from "./seed.ts";

// Полный набор MB-405 на чистой и ранее мигрированной базе и запросы модели
// на его данных. Сами ограничения проверяют constraints, library и
// feed-reports, планы запросов — query-plans.
const NOW = new Date("2026-12-15T12:00:00Z");
const database = createMigratedDatabase("seed");
const prisma = await database.client();
afterAll(() => database.drop());

let seeded: Record<string, string>;
beforeAll(async () => {
  await seedTestData(prisma, NOW);
  seeded = await fingerprint(prisma, await tables(prisma));
});

describe("заполнение", () => {
  it("на чистой базе заполняет все 17 таблиц", () => {
    expect(Object.keys(seeded)).toHaveLength(17);
    for (const [table, value] of Object.entries(seeded)) {
      expect(value, table).not.toMatch(/^0:/);
    }
  });

  it("повтор командой в другое время не меняет ни одной строки", async () => {
    const result = spawnSync(
      process.execPath,
      [join(repoRoot, "apps/api/test/db/seed-test-data.ts")],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, TEST_DATABASE_URL: database.urls.testUrl },
        timeout: 120_000,
      },
    );
    const output = redact(
      `${result.stdout}\n${result.stderr}`,
      database.urls.testUrl,
    );
    expect(result.status, output).toBe(0);
    expect(output).toMatch(/добавлено строк: 0/);
    expect(await fingerprint(prisma, Object.keys(seeded))).toEqual(seeded);
  });

  it("на базе MB-402 с данными даёт тот же набор и сохраняет прежние строки", async () => {
    const old = createMigratedDatabase("seed_upgrade", {
      migrations: ["20261214153437_accounts_catalog"],
    });
    try {
      const client = await old.client();
      await seedCatalog(client);
      const existing = await client.account.create({
        data: {
          email: "before@example.invalid",
          nickname: "before",
          passwordHash: "hash",
        },
      });
      migrateTestDatabase(old.urls);
      await seedTestData(client, NOW);

      const same = Object.keys(seeded).filter((table) => table !== "account");
      expect(await fingerprint(client, same)).toEqual(
        await fingerprint(prisma, same),
      );
      expect(
        await client.account.findUnique({ where: { id: existing.id } }),
      ).toEqual(existing);
      expect(await client.account.count()).toBe(
        (await prisma.account.count()) + 1,
      );
    } finally {
      await old.drop();
    }
  });

  it("искусственный пароль подходит ко всем аккаунтам", async () => {
    const hashes = await prisma.account.findMany({
      distinct: ["passwordHash"],
    });
    expect(hashes).toHaveLength(1);
    expect(await verifyPassword(SEED_PASSWORD, hashes[0]!.passwordHash)).toBe(
      true,
    );
  });
});

/** Каталог в том виде, в котором его принимает ранжирование MB-103. */
async function catalog() {
  const posts = await prisma.post.findMany({
    include: { categories: true, likes: true, saves: true },
  });
  return posts.map((post) => ({
    id: post.id,
    categories: post.categories.map((c) => c.categoryId),
    visible: post.state === "visible",
    authorId: post.authorId,
    publishedAt: post.publishedAt.getTime(),
    actions: [
      ...post.likes.map((row) => ({ ...row, kind: "like" as const })),
      ...post.saves.map((row) => ({ ...row, kind: "save" as const })),
    ].map(({ kind, userId, createdAt }) => ({
      kind,
      userId,
      createdAt: createdAt.getTime(),
    })),
  }));
}

describe("запросы модели", () => {
  it("лента 4+1: веса 2 и 1 дают 3 + 1, пятое место — популярному мему", async () => {
    const reader = await prisma.account.findUniqueOrThrow({
      where: { id: ACCOUNT.reader },
      include: { interests: true, views: true },
    });
    const { ids } = rankPage({
      posts: await catalog(),
      now: NOW.getTime(),
      viewer: {
        id: reader.id,
        interests: reader.interests.map((row) => row.categoryId),
      },
      viewed: reader.views.map((row) => row.postId),
      issued: [],
    });
    expect(ids).toEqual([
      POST.work1,
      POST.study1,
      POST.work2,
      POST.work3,
      POST.popular,
      // Следующий блок: персональные мемы кончились, дальше по свежести.
      POST.work4,
      POST.study2,
      POST.game,
      POST.rival,
    ]);
  });

  it("гостевая лента продолжается без выданных и просмотренных мемов", async () => {
    const run = await prisma.feedRun.findUniqueOrThrow({
      where: { id: GUEST_RUN },
      include: {
        guestViews: true,
        pages: { include: { items: { orderBy: { position: "asc" } } } },
      },
    });
    const issued = run.pages.flatMap((p) => p.items.map((i) => i.postId));
    expect(issued).toEqual([POST.hidden, POST.game, POST.work1]);
    expect(run.guestViews.map((row) => row.postId)).toEqual([POST.study1]);
    const { ids } = rankPage({
      posts: await catalog(),
      now: NOW.getTime(),
      viewer: null,
      viewed: run.guestViews.map((row) => row.postId),
      issued,
      continuation: run.continuation as unknown as Continuation,
    });
    // После «Работы» — самый свежий мем другой категории, но не study1.
    expect(ids[0]).toBe(POST.study2);
    for (const id of [...issued, POST.study1, POST.deleted]) {
      expect(ids).not.toContain(id);
    }
  });

  it("повтор порции не раскрывает скрытый после выдачи мем", async () => {
    const items = await prisma.feedItem.findMany({
      where: { runId: GUEST_RUN, pageNo: 0, post: { state: "visible" } },
      orderBy: { position: "asc" },
    });
    expect(items.map((row) => row.postId)).toEqual([POST.game, POST.work1]);
  });

  it("поиск и точный тег: без повторов, чужих префиксов и снятого тега", async () => {
    // «Работа» есть и в подписи work1, и в его категории.
    const found = await prisma.post.findMany({
      where: {
        state: "visible",
        OR: [
          { caption: { contains: "работа", mode: "insensitive" } },
          {
            categories: {
              some: {
                category: { name: { contains: "работа", mode: "insensitive" } },
              },
            },
          },
        ],
      },
      orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
      take: 2,
    });
    expect(found.map((row) => row.id)).toEqual([POST.work1, POST.work2]);

    const tagged = await prisma.$queryRaw<{ id: string }[]>`
      SELECT post_id::text AS id FROM post_tag
        JOIN post ON post.id = post_id AND state = 'visible'
       WHERE tag_key = canonical_key('СОЗВОН') AND NOT blocked`;
    expect(tagged.map((row) => row.id)).toEqual([POST.work1]);
  });

  it("библиотека показывает только свои видимые сохранения", async () => {
    const visible = { savedPost: { post: { state: "visible" as const } } };
    const boxes = await prisma.collection.findMany({
      where: { ownerId: ACCOUNT.reader },
      include: { items: { where: visible } },
      orderBy: { id: "asc" },
    });
    expect(boxes.map((box) => box.items.map((row) => row.postId))).toEqual([
      [POST.workMarked],
      [],
    ]);
    expect(
      await prisma.collectionItem.count({ where: { ownerId: ACCOUNT.reader } }),
    ).toBe(3);
  });

  it("очередь модератора содержит открытые жалобы от старых к новым", async () => {
    const queue = await prisma.report.findMany({
      where: { decision: null },
      orderBy: [{ decision: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
    expect(queue.map((row) => row.postId)).toEqual([POST.rival, POST.work2]);
  });

  it("полный справочник включает категорию MB-402", async () => {
    const names = await prisma.category.findMany({ orderBy: { id: "asc" } });
    expect(names.map((row) => row.id)).toEqual(Object.values(CATEGORY));
    expect(names[0]!.name).toBe("Работа");
  });
});
