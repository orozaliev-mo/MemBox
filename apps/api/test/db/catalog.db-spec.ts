import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  CatalogConflictError,
  TEST_CATEGORY,
  seedCatalog,
} from "../../src/db/catalog.ts";
import { createPrismaClient, type PrismaClient } from "../../src/db/client.ts";
import { createCleanup } from "./cleanup.ts";
import { createMigratedDatabase } from "./migrated-database.ts";
import { repoRoot, runPrismaSql } from "./prisma-sql.ts";
import { redact } from "./redact.ts";
import { seedTestCatalog } from "./test-client.ts";
import { TestDatabaseGuardError } from "./test-database.ts";

// Заполнение справочника на отдельной временной базе: конфликты ID и имени
// (TL-2), одновременные запуски (TL-3) и проверка фактического подключения
// Prisma Client перед записью (TL-1).
const database = createMigratedDatabase("catalog");
const prisma = await database.client();
const cleanup = createCleanup();
const unmanaged: PrismaClient[] = [];

afterAll(async () => {
  const failures: unknown[] = [];
  for (const client of unmanaged.splice(0)) {
    await client.$disconnect().catch((error: unknown) => failures.push(error));
  }
  try {
    cleanup.run();
  } catch (error) {
    failures.push(error);
  }
  await database.drop().catch((error: unknown) => failures.push(error));
  if (failures.length > 0) {
    throw new AggregateError(failures, "Очистка catalog.db-spec не удалась");
  }
});

beforeEach(async () => {
  await prisma.$executeRaw`DELETE FROM category`;
});

async function categories(): Promise<{ id: string; name: string }[]> {
  const rows = await prisma.$queryRaw<{ id: string; name: string }[]>`
    SELECT id::text AS id, name FROM category`;
  return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const OTHER_ID = "00000000-0000-4000-8000-0000000000aa";

describe("seedCatalog", () => {
  it("создаёт пару ID и имени, повтор сообщает о существующей и не трогает другие категории", async () => {
    await prisma.$executeRaw`INSERT INTO category (id, name)
      VALUES (${OTHER_ID}::uuid, 'Другая категория')`;

    await expect(seedCatalog(prisma)).resolves.toBe("created");
    await expect(seedCatalog(prisma)).resolves.toBe("existing");

    expect(await categories()).toEqual([
      { id: TEST_CATEGORY.id, name: TEST_CATEGORY.name },
      { id: OTHER_ID, name: "Другая категория" },
    ]);
  });

  it("отказывает без изменений, если согласованный ID занят другим именем", async () => {
    await prisma.$executeRaw`INSERT INTO category (id, name)
      VALUES (${TEST_CATEGORY.id}::uuid, 'Original')`;

    await expect(seedCatalog(prisma)).rejects.toBeInstanceOf(
      CatalogConflictError,
    );
    expect(await categories()).toEqual([
      { id: TEST_CATEGORY.id, name: "Original" },
    ]);
  });

  it("отказывает без изменений, если имя занято категорией с другим ID", async () => {
    await prisma.$executeRaw`INSERT INTO category (id, name)
      VALUES (${OTHER_ID}::uuid, ${TEST_CATEGORY.name})`;

    await expect(seedCatalog(prisma)).rejects.toBeInstanceOf(
      CatalogConflictError,
    );
    expect(await categories()).toEqual([
      { id: OTHER_ID, name: TEST_CATEGORY.name },
    ]);
  });

  it("шесть одновременных запусков завершаются успешно и создают одну категорию", async () => {
    const clients = await Promise.all(
      Array.from({ length: 6 }, () => database.client()),
    );
    const blocker = await database.client();
    const observer = await database.client();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const tableLocked = new Promise<void>((resolve) => (locked = resolve));

    // SHARE не мешает чтению, но задерживает все вставки: запуски доходят
    // до записи одновременно, как при параллельном старте команд.
    const lock = blocker.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE category IN SHARE MODE`;
        locked();
        await gate;
      },
      { timeout: 60_000, maxWait: 30_000 },
    );
    await tableLocked;
    const runs = clients.map((client) =>
      seedCatalog(client).then(
        (outcome) => ({ outcome }),
        (error: unknown) => ({ error }),
      ),
    );

    let waiting = 0;
    for (let attempt = 0; attempt < 200 && waiting < 6; attempt += 1) {
      const [row] = await observer.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      waiting = row?.n ?? 0;
      if (waiting < 6) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    release();
    await lock;
    const results = await Promise.all(runs);

    expect(waiting).toBe(6);
    expect(results.filter((r) => "error" in r)).toEqual([]);
    expect(
      results.map((r) => ("outcome" in r ? r.outcome : "error")).sort(),
    ).toEqual([
      "created",
      "existing",
      "existing",
      "existing",
      "existing",
      "existing",
    ]);
    expect(await categories()).toEqual([
      { id: TEST_CATEGORY.id, name: TEST_CATEGORY.name },
    ]);
  });
});

describe("заполнение тестовой БД", () => {
  it("не пишет в базу, куда фактически подключён Prisma Client, если она не прошла ограждение", async () => {
    // Воспроизводит TL-1 на одном сервере: CLI проверяет отмеченную базу,
    // а клиент подключён к одноимённой по смыслу, но неотмеченной базе.
    const other = `mb402_unmarked_${randomBytes(4).toString("hex")}`;
    const created = runPrismaSql(
      database.urls.workingUrl,
      `CREATE DATABASE "${other}";`,
    );
    expect(created.ok, created.output).toBe(true);
    cleanup.add(`база ${other}`, () =>
      runPrismaSql(
        database.urls.workingUrl,
        `DROP DATABASE IF EXISTS "${other}";`,
      ),
    );
    const otherUrl = new URL(database.urls.testUrl);
    otherUrl.pathname = `/${other}`;
    const table = runPrismaSql(
      otherUrl.href,
      `CREATE TABLE category (id uuid PRIMARY KEY, name text NOT NULL UNIQUE);
       INSERT INTO category VALUES ('${OTHER_ID}', 'ControlOnly');`,
    );
    expect(table.ok, table.output).toBe(true);

    const stranger = createPrismaClient(otherUrl.href);
    unmanaged.push(stranger);
    await expect(
      seedTestCatalog(database.urls, stranger),
    ).rejects.toBeInstanceOf(TestDatabaseGuardError);

    const control = createPrismaClient(otherUrl.href);
    unmanaged.push(control);
    expect(
      await control.$queryRaw<{ name: string }[]>`SELECT name FROM category`,
    ).toEqual([{ name: "ControlOnly" }]);
    expect(await categories()).toEqual([]);
  });

  it("команда отказывает, если адрес содержит параметры подключения", () => {
    const url = `${database.urls.testUrl}?port=1`;
    const result = spawnSync(
      process.execPath,
      [join(repoRoot, "apps/api/test/db/seed-test-catalog.ts")],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, TEST_DATABASE_URL: url },
        timeout: 120_000,
      },
    );
    const output = redact(`${result.stdout}\n${result.stderr}`, url);
    expect(result.status, output).toBe(1);
    expect(output).toMatch(/параметр/);
  });

  it("команда сообщает о конфликте и не меняет данные", async () => {
    await prisma.$executeRaw`INSERT INTO category (id, name)
      VALUES (${TEST_CATEGORY.id}::uuid, 'Original')`;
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
    const output = redact(
      `${result.stdout}\n${result.stderr}`,
      database.urls.testUrl,
    );
    expect(result.status, output).toBe(1);
    expect(output).toMatch(/Original/);
    expect(await categories()).toEqual([
      { id: TEST_CATEGORY.id, name: "Original" },
    ]);
  });
});
