import { defineConfig } from "@playwright/test";
export default defineConfig({
  use: {
    baseURL: "http://127.0.0.1:4180",
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  },
  webServer: {
    command: "npm start",
    url: "http://127.0.0.1:4180/api/health",
    env: { PORT: "4180" },
    reuseExistingServer: false,
  },
  testDir: "./e2e",
});
