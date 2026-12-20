import { afterEach, expect, it, vi } from "vitest";

const listen = vi.hoisted(() => vi.fn());
vi.mock("../../src/app.ts", () => ({ app: { listen } }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  listen.mockClear();
});

it.each([undefined, ""])(
  "локально PORT=%s оставляет loopback:3000",
  async (port) => {
    vi.stubEnv("RENDER", undefined).stubEnv("PORT", port);
    await import("../../src/main.ts");
    expect(listen).toHaveBeenCalledWith(
      3000,
      "127.0.0.1",
      expect.any(Function),
    );
  },
);

const render = {
  RENDER: "true",
  PORT: "10000",
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://db.invalid/app?sslmode=verify-full",
  S3_ENDPOINT: "https://storage.invalid",
  S3_REGION: "region",
  S3_BUCKET: "bucket",
  S3_ACCESS_KEY: "test",
  S3_SECRET_KEY: "test",
};

it("на Render использует порт платформы", async () => {
  for (const [key, value] of Object.entries(render)) vi.stubEnv(key, value);
  await import("../../src/main.ts");
  expect(listen).toHaveBeenCalledWith(10000, "0.0.0.0", expect.any(Function));
});

it.each([
  ["NODE_ENV", "development"],
  ["PORT", undefined],
  ["PORT", ""],
  ["PORT", "65536"],
  ["S3_SECRET_KEY", ""],
  ["S3_ENDPOINT", "http://storage.invalid"],
  ["DATABASE_URL", "postgresql://db.invalid/app?sslmode=disable"],
  ["DATABASE_URL", "postgresql://db.invalid/app"],
  ["DATABASE_URL", render.DATABASE_URL + "&sslmode=verify-full"],
  ["DATABASE_URL", "mysql://db.invalid/app?sslmode=verify-full"],
])("отказывается стартовать с неверным %s", async (key, value) => {
  for (const [name, v] of Object.entries(render)) vi.stubEnv(name, v);
  vi.stubEnv(key, value);
  await expect(import("../../src/main.ts")).rejects.toThrow();
  expect(listen).not.toHaveBeenCalled();
});
