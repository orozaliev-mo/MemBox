import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Отдельная конфигурация интеграционных тестов БД (*.db-spec.ts).
// Корневой vitest.config.ts их не включает, поэтому `npm test` работает без Docker.
export default defineConfig({
  test: {
    root: fileURLToPath(new URL("../../../../", import.meta.url)),
    include: [
      "apps/api/test/db/**/*.db-spec.ts",
      "apps/api/test/accounts/**/*.db-spec.ts",
      "apps/api/test/feed/**/*.db-spec.ts",
      "apps/api/test/catalog/**/*.db-spec.ts",
      "apps/api/test/posts/**/*.db-spec.ts",
      "apps/api/test/media/**/*.db-spec.ts",
      "apps/api/test/library/**/*.db-spec.ts",
      "apps/api/test/moderation/**/*.db-spec.ts",
      "apps/api/test/discovery/**/*.db-spec.ts",
      "apps/api/test/profiles/**/*.db-spec.ts",
      "apps/api/test/integration/**/*.db-spec.ts",
    ],
    globalSetup: ["apps/api/test/db/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
