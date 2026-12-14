// Общий Prisma Client API. Prisma 7 подключается к PostgreSQL только через
// драйверный адаптер: https://www.prisma.io/docs/orm/overview/databases/postgresql
// Клиент генерируется в ./generated (`npm run db:generate`, выполняется
// автоматически после npm ci) и не хранится в Git.
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "./generated/client.ts";

export { PrismaClient };

/** Клиент внутри `prisma.$transaction(async (tx) => ...)`. */
export type DbTransaction = Prisma.TransactionClient;

/** Создаёт отдельный клиент со своим пулом соединений. */
export function createPrismaClient(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

let shared: PrismaClient | undefined;

/**
 * Возвращает общий клиент процесса по DATABASE_URL. Модули сервера
 * получают клиент здесь, а не создают собственные пулы.
 */
export function getPrisma(): PrismaClient {
  if (!shared) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("Не задана переменная DATABASE_URL");
    shared = createPrismaClient(url);
  }
  return shared;
}

/**
 * Закрывает соединения общего клиента. Вызывается при остановке процесса;
 * следующий getPrisma() создаст новый клиент.
 */
export async function disconnectPrisma(): Promise<void> {
  const client = shared;
  shared = undefined;
  await client?.$disconnect();
}
