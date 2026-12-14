// Общий Prisma Client API. Prisma 7 подключается к PostgreSQL только через
// драйверный адаптер: https://www.prisma.io/docs/orm/overview/databases/postgresql
// Клиент генерируется в ./generated (`npm run db:generate`, выполняется
// автоматически после npm ci) и не хранится в Git.
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "./generated/client.ts";

export { PrismaClient };

/** Клиент внутри `prisma.$transaction(async (tx) => ...)`. */
export type DbTransaction = Prisma.TransactionClient;

/** Клиент или транзакция: функции, которым нужен только доступ к БД. */
export type Db = PrismaClient | DbTransaction;

export interface PoolOptions {
  /** Наибольшее число соединений пула; 1 — все запросы на одном соединении. */
  max?: number;
}

/** Создаёт отдельный клиент со своим пулом соединений. */
export function createPrismaClient(
  connectionString: string,
  pool: PoolOptions = {},
): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString, ...pool }),
  });
}

let shared: PrismaClient | undefined;
let closing: Promise<void> | undefined;

/**
 * Возвращает общий клиент процесса по DATABASE_URL. Модули сервера
 * получают клиент здесь, а не создают собственные пулы. Пока идёт
 * disconnectPrisma(), новый пул не создаётся: вызов бросает ошибку.
 */
export function getPrisma(): PrismaClient {
  if (closing) {
    throw new Error(
      "Общий Prisma Client закрывается: дождитесь завершения disconnectPrisma()",
    );
  }
  if (!shared) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("Не задана переменная DATABASE_URL");
    shared = createPrismaClient(url);
  }
  return shared;
}

/**
 * Закрывает соединения общего клиента при остановке процесса. Повторный
 * вызов во время закрытия возвращает то же обещание. После успешного
 * закрытия следующий getPrisma() создаст новый клиент; после ошибки клиент
 * сохраняется, и закрытие можно повторить.
 */
export function disconnectPrisma(): Promise<void> {
  if (closing) return closing;
  const client = shared;
  if (!client) return Promise.resolve();
  closing = (async () => {
    try {
      await client.$disconnect();
      if (shared === client) shared = undefined;
    } finally {
      closing = undefined;
    }
  })();
  return closing;
}
