import { describe, expect, it } from "vitest";
import { runPrismaSql, type SpawnPrisma } from "./prisma-sql.ts";

// Искусственные значения: реальный пароль подключения в тест не передаётся.
const secret = "Fake$$p'w\"é%zz";
const encoded = encodeURIComponent(secret);
const url = `postgresql://membox:${encoded}@127.0.0.1:5432/membox_test`;

function fakeSpawn(stdout: string, stderr: string, status = 1) {
  const calls: { args: readonly string[]; input: string; env: string }[] = [];
  const spawn: SpawnPrisma = (_command, args, options) => {
    calls.push({
      args,
      input: options.input,
      env: options.env.DATABASE_URL ?? "",
    });
    return { status, stdout, stderr };
  };
  return { spawn, calls };
}

describe("runPrismaSql с имитацией дочернего процесса", () => {
  it("передаёт SQL через stdin и адрес через DATABASE_URL", () => {
    const { spawn, calls } = fakeSpawn("Script executed successfully.", "", 0);
    const result = runPrismaSql(url, "SELECT 1;", spawn);
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(
      expect.arrayContaining(["db", "execute", "--stdin"]),
    );
    expect(calls[0]?.input).toBe("SELECT 1;");
    expect(calls[0]?.env).toBe(url);
  });

  it("маскирует пароль во всех формах в выводе процесса", () => {
    const { spawn } = fakeSpawn(
      `stdout raw=${encoded}`,
      `Error: P1000\nurl=${url}\ndecoded=${secret}`,
    );
    const result = runPrismaSql(url, "SELECT 1;", spawn);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("P1000");
    expect(result.output).not.toContain(secret);
    expect(result.output).not.toContain(encoded);
    expect(result.output).toContain("raw=***");
    expect(result.output).toContain("decoded=***");
  });

  it("сообщает об ошибке запуска без вывода пароля", () => {
    const spawn: SpawnPrisma = () => ({
      status: null,
      stdout: "",
      stderr: "",
      error: new Error(`spawn failed for ${url}`),
    });
    expect(() => runPrismaSql(url, "SELECT 1;", spawn)).toThrow(/spawn failed/);
    try {
      runPrismaSql(url, "SELECT 1;", spawn);
    } catch (error) {
      expect((error as Error).message).not.toContain(encoded);
      expect((error as Error).message).not.toContain(secret);
    }
  });
});
