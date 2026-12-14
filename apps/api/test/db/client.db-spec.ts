import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { disconnectPrisma, getPrisma } from "../../src/db/client.ts";
import { repoRoot } from "./prisma-sql.ts";
import { redact } from "./redact.ts";
import { createTestClient } from "./test-client.ts";
import { assertTestDatabase, loadDatabaseUrls } from "./test-database.ts";

// Общая тестовая база мигрирована в globalSetup; здесь только чтение и
// откатываемые транзакции.
const urls = loadDatabaseUrls();
assertTestDatabase(urls);

const previousUrl = process.env.DATABASE_URL;
afterEach(async () => {
  vi.restoreAllMocks();
  await disconnectPrisma();
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
});

describe("Prisma Client", () => {
  it("запускается обычным Node через type stripping, без сборщика", () => {
    const result = spawnSync(
      process.execPath,
      [join(repoRoot, "apps/api/test/db/client-smoke.ts")],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: urls.testUrl },
        timeout: 60_000,
      },
    );
    const output = redact(`${result.stdout}\n${result.stderr}`, urls.testUrl);
    expect(result.status, output).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ one: 1 });
  });

  it("общий клиент один на процесс и пересоздаётся после закрытия", async () => {
    process.env.DATABASE_URL = urls.testUrl;
    const first = getPrisma();
    expect(getPrisma()).toBe(first);
    const [row] = await first.$queryRaw<
      { db: string }[]
    >`SELECT current_database()::text AS db`;
    expect(row?.db).toBe(urls.testDatabase);

    await disconnectPrisma();
    const second = getPrisma();
    expect(second).not.toBe(first);
    await expect(second.category.count()).resolves.toBeGreaterThanOrEqual(0);
  });

  it("после отказа закрытия сохраняет клиент и повторяет закрытие", async () => {
    process.env.DATABASE_URL = urls.testUrl;
    const client = getPrisma();
    await client.$queryRaw`SELECT 1`;
    const disconnect = vi
      .spyOn(client, "$disconnect")
      .mockRejectedValueOnce(new Error("имитация отказа $disconnect"));

    await expect(disconnectPrisma()).rejects.toThrow(/имитация отказа/);
    expect(getPrisma()).toBe(client);

    await disconnectPrisma();
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(getPrisma()).not.toBe(client);
  });

  it("во время закрытия не создаёт второй пул", async () => {
    process.env.DATABASE_URL = urls.testUrl;
    const client = getPrisma();
    await client.$queryRaw`SELECT 1`;
    const realDisconnect = client.$disconnect.bind(client);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const disconnect = vi
      .spyOn(client, "$disconnect")
      .mockImplementationOnce(async () => {
        await gate;
        await realDisconnect();
      });

    const closing = disconnectPrisma();
    expect(() => getPrisma()).toThrow(/закрывается/);
    expect(disconnectPrisma()).toBe(closing);
    release();
    await closing;

    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(getPrisma()).not.toBe(client);
  });

  it("без DATABASE_URL общий клиент не создаётся", () => {
    delete process.env.DATABASE_URL;
    expect(() => getPrisma()).toThrow(/DATABASE_URL/);
  });

  it("транзакция откатывает все изменения при ошибке", async () => {
    const prisma = await createTestClient(urls.testUrl, urls.testDatabase);
    const name = `mb402-rollback-${randomBytes(4).toString("hex")}`;
    try {
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.category.create({ data: { name } });
          throw new Error("откат примера");
        }),
      ).rejects.toThrow("откат примера");
      expect(await prisma.category.count({ where: { name } })).toBe(0);
    } finally {
      await prisma.$disconnect();
    }
  });
});
