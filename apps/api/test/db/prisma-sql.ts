// Выполнение SQL через Prisma CLI (`prisma db execute`) без Prisma Client.
// Prisma 7 берёт адрес из prisma.config.ts, а конфигурация читает
// DATABASE_URL. Уже заданная переменная окружения дочернего процесса
// имеет приоритет над значением из .env.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { redact } from "./redact.ts";

export const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const prismaCli = createRequire(import.meta.url).resolve(
  "prisma/build/index.js",
);

export interface PrismaSqlResult {
  ok: boolean;
  /** Код ошибки Prisma, например P1000, если он есть в выводе. */
  code: string | undefined;
  /** Объединённый вывод CLI с замаскированным паролем. */
  output: string;
}

/** Запуск дочернего процесса; в модульных тестах подменяется имитацией. */
export type SpawnPrisma = (
  command: string,
  args: readonly string[],
  options: {
    cwd: string;
    input: string;
    env: NodeJS.ProcessEnv;
    encoding: "utf8";
    timeout: number;
  },
) => {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

/** Выполняет SQL-скрипт через `prisma db execute --stdin`. */
export function runPrismaSql(
  url: string,
  sql: string,
  spawn: SpawnPrisma = spawnSync,
): PrismaSqlResult {
  return runPrisma(url, ["db", "execute", "--stdin"], sql, spawn);
}

/**
 * Запускает команду Prisma CLI из корня репозитория с указанным адресом в
 * DATABASE_URL дочернего процесса, например `migrate deploy`. `config` —
 * путь к конфигурации Prisma; по умолчанию корневой prisma.config.ts.
 */
export function runPrisma(
  url: string,
  args: readonly string[],
  input = "",
  spawn: SpawnPrisma = spawnSync,
  config = "prisma.config.ts",
): PrismaSqlResult {
  const result = spawn(
    process.execPath,
    [prismaCli, ...args, "--config", config],
    {
      cwd: repoRoot,
      input,
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: url },
      timeout: 120_000,
    },
  );
  if (result.error) {
    throw new Error(redact(result.error.message, url));
  }
  const output = redact(`${result.stdout}\n${result.stderr}`, url);
  return {
    ok: result.status === 0,
    code: /\bError: (P\d{4})\b/.exec(output)?.[1],
    output,
  };
}
