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

export function runPrismaSql(url: string, sql: string): PrismaSqlResult {
  const result = spawnSync(
    process.execPath,
    [prismaCli, "db", "execute", "--stdin", "--config", "prisma.config.ts"],
    {
      cwd: repoRoot,
      input: sql,
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: url },
      timeout: 60_000,
    },
  );
  if (result.error) throw result.error;
  const output = redact(`${result.stdout}\n${result.stderr}`, url);
  return {
    ok: result.status === 0,
    code: /\bError: (P\d{4})\b/.exec(output)?.[1],
    output,
  };
}
