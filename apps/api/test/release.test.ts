import { afterEach, expect, it, vi } from "vitest";
import { checkMigrationUrl } from "../scripts/check-migration.ts";
import { deploy } from "../scripts/render.ts";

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

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
});

const live = { id: "dep-test", commit: { id: "sha" }, status: "live" };
const url = "https://api.render.com/v1/services/srv-test/deploys";

it("выпускает указанный SHA и ждёт live именно для полученного ID", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ id: live.id }))
    .mockResolvedValueOnce(
      Response.json({ ...live, status: "build_in_progress" }),
    )
    .mockResolvedValueOnce(Response.json(live));
  vi.stubGlobal("fetch", request);
  await deploy("srv-test", "test", "sha");
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenNthCalledWith(
    1,
    url,
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ commitId: "sha" }),
      redirect: "error",
    }),
  );
  for (const n of [2, 3])
    expect(request).toHaveBeenNthCalledWith(
      n,
      url + "/dep-test",
      expect.anything(),
    );
});

it.each([
  [Response.json({ ...live, id: "dep-other" }), "Другой выпуск"],
  [Response.json({ ...live, commit: { id: "other" } }), "Другой выпуск"],
  [Response.json({ ...live, status: "build_failed" }), "статус выпуска"],
  [Response.json({ ...live, status: "unknown" }), "статус выпуска"],
  [new Response(null, { status: 401 }), "HTTP 401"],
] as const)("останавливает выпуск при ошибке #%#", async (response, error) => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ id: live.id }))
      .mockResolvedValueOnce(response),
  );
  await expect(deploy("srv-test", "test", "sha")).rejects.toThrow(error);
});
