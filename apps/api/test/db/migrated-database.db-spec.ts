import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createCleanup } from "./cleanup.ts";
import { createMigratedDatabase } from "./migrated-database.ts";
import { runPrismaSql, type SpawnPrisma } from "./prisma-sql.ts";
import { loadDatabaseUrls } from "./test-database.ts";

// Временные базы удаляются после любого отказа, случившегося после
// подтверждённого CREATE DATABASE (TL-4), и не удаляются, если их создал
// не этот вызов. Ошибки закрытия клиентов и удаления базы сообщаются
// вместе (TL-5.2).
const urls = loadDatabaseUrls();
const cleanup = createCleanup();
afterAll(() => cleanup.run());

function exists(name: string): boolean {
  const result = runPrismaSql(
    urls.workingUrl,
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_database WHERE datname::text = '${name}') THEN
         RAISE EXCEPTION 'MEMBOX_DB_MISSING';
       END IF;
     END $$;`,
  );
  if (result.ok) return true;
  if (result.output.includes("MEMBOX_DB_MISSING")) return false;
  throw new Error(`Не удалось проверить базу ${name}\n${result.output}`);
}

function uniqueName(label: string): string {
  return `mb402_${label}_${randomBytes(4).toString("hex")}_test`;
}

describe("временная мигрированная база", () => {
  it("удаляется, если тестовое подключение не прошло аутентификацию после CREATE", () => {
    const name = uniqueName("tl4auth");
    expect(() =>
      createMigratedDatabase("tl4auth", {
        name,
        testUrl: (url) => {
          url.password = `wrong-${randomBytes(6).toString("hex")}`;
        },
      }),
    ).toThrow(/ограждени|P1000|аутентифик/i);
    expect(exists(name)).toBe(false);
  });

  it("удаляется, если отметка не установилась после CREATE", () => {
    const name = uniqueName("tl4mark");
    const spawn: SpawnPrisma = (command, args, options) =>
      options.input.includes("COMMENT ON DATABASE")
        ? { status: 1, stdout: "", stderr: "имитация отказа COMMENT" }
        : spawnSync(command, args, options);
    expect(() => createMigratedDatabase("tl4mark", { name, spawn })).toThrow(
      /не отмечена|COMMENT/,
    );
    expect(exists(name)).toBe(false);
  });

  it("не удаляет одноимённую базу, созданную не этим вызовом", () => {
    const name = uniqueName("tl4foreign");
    const created = runPrismaSql(urls.workingUrl, `CREATE DATABASE "${name}";`);
    expect(created.ok, created.output).toBe(true);
    cleanup.add(`база ${name}`, () =>
      runPrismaSql(urls.workingUrl, `DROP DATABASE IF EXISTS "${name}";`),
    );

    expect(() => createMigratedDatabase("tl4foreign", { name })).toThrow(
      /без отметки/,
    );
    expect(exists(name)).toBe(true);
  });

  it("drop() сообщает и об отказе закрытия клиента, и об отказе удаления базы", async () => {
    const database = createMigratedDatabase("tl5drop");
    const name = database.urls.testDatabase;
    const client = await database.client();
    const disconnect = client.$disconnect.bind(client);
    vi.spyOn(client, "$disconnect").mockRejectedValueOnce(
      new Error("имитация отказа $disconnect"),
    );
    cleanup.add(`база ${name}`, () =>
      runPrismaSql(urls.workingUrl, `DROP DATABASE IF EXISTS "${name}";`),
    );
    cleanup.add(`клиент ${name}`, () => {
      void disconnect();
    });

    let failure: unknown;
    try {
      await database.drop();
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(AggregateError);
    const messages = (failure as AggregateError).errors.map((error: unknown) =>
      error instanceof Error ? error.message : String(error),
    );
    expect(messages).toHaveLength(2);
    expect(messages.join("\n")).toMatch(/имитация отказа \$disconnect/);
    expect(messages.join("\n")).toMatch(new RegExp(`база ${name}`));

    await disconnect();
    const dropped = runPrismaSql(
      urls.workingUrl,
      `DROP DATABASE IF EXISTS "${name}";`,
    );
    expect(dropped.ok, dropped.output).toBe(true);
  });
});
