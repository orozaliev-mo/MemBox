import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

// Страницы работают с сессией и аккаунтами: нужна отдельная мигрированная
// тестовая база (ADR-007, имя на _test). Без неё GET /session отвечает 500.
function e2eDatabaseUrl(): string {
  const url = process.env.DATABASE_URL ?? "";
  let name = "";
  try {
    name = new URL(url).pathname.slice(1);
  } catch {
    // ниже понятная ошибка
  }
  if (!/^[a-z0-9_]+_test$/.test(name))
    throw new Error(
      "Для E2E задайте DATABASE_URL на мигрированную тестовую базу с именем на _test, " +
        "например membox_e2e_test (docs/DEVELOPMENT.md, раздел «E2E»).",
    );
  return url;
}
const DATABASE_URL = e2eDatabaseUrl();
if (existsSync(".env")) process.loadEnvFile(".env");
// Один временный бакет для сервера и воркера Playwright.
if (!process.env.TEST_WORKER_INDEX)
  process.env.S3_BUCKET = "membox-test-" + randomUUID();

export default defineConfig({
  globalSetup: "./e2e/support/storage.ts",
  use: {
    baseURL: "http://127.0.0.1:4180",
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  },
  webServer: [
    {
      command: "npm start",
      url: "http://127.0.0.1:4180/api/health",
      env: { PORT: "4180", DATABASE_URL },
      reuseExistingServer: false,
    },
    {
      name: "API dev",
      command: "npm run dev --workspace @membox/api",
      url: "http://127.0.0.1:4181/api/health",
      env: { PORT: "4181", DATABASE_URL },
      reuseExistingServer: false,
      timeout: 20_000,
    },
  ],
  testDir: "./e2e",
  // Публикация для защиты не должна менять набор из 12 мемов во время regression.
  projects: [
    { name: "regression", testIgnore: "defense.spec.ts" },
    {
      name: "defense",
      testMatch: "defense.spec.ts",
      dependencies: ["regression"],
    },
  ],
});
