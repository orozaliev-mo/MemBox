import { expect, it } from "vitest";
import { checkMigrationUrl } from "../scripts/check-migration.ts";

const direct = "postgresql://ep-test.eu-central-1.aws.neon.tech/db?";
const tls = "sslmode=require&sslaccept=strict";

it("принимает прямое подключение Prisma с обязательным TLS и проверкой сертификата", () => {
  expect(() => checkMigrationUrl(direct + tls)).not.toThrow();
});

it.each([
  undefined,
  "invalid",
  direct + "sslmode=verify-full",
  direct + "sslmode=require",
  direct + "sslaccept=strict",
  direct + "sslmode=prefer&sslaccept=strict",
  direct + "sslmode=require&sslaccept=accept_invalid_certs",
  direct + tls + "&sslmode=require",
  direct + tls + "&sslaccept=strict",
  direct + tls + "&host=other.invalid",
  direct.replace("postgresql:", "mysql:") + tls,
  direct.replace("ep-test.", "ep-test-pooler.") + tls,
  direct.replace(".tech", ".tech.invalid") + tls,
])("отклоняет небезопасный URL мигратора #%#", (url) => {
  expect(() => checkMigrationUrl(url)).toThrow("MIGRATION_DATABASE_URL");
});
