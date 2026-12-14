import { afterEach, describe, expect, it, vi } from "vitest";
import { isFixtureMode, selectTransport } from "./selectTransport";
import { fetchTransport } from "./transport";

afterEach(() => vi.unstubAllGlobals());

describe("выбор транспорта", () => {
  it("по умолчанию — настоящий API, и в разработке, и в сборке", async () => {
    expect(await selectTransport({ DEV: false, MODE: "production" })).toBe(
      fetchTransport,
    );
    expect(await selectTransport({ DEV: true, MODE: "development" })).toBe(
      fetchTransport,
    );
    // Сборка с --mode fixtures тоже использует настоящий API: DEV там ложно.
    expect(await selectTransport({ DEV: false, MODE: "fixtures" })).toBe(
      fetchTransport,
    );
  });

  it("фикстуры только при явном режиме разработки fixtures", async () => {
    expect(isFixtureMode({ DEV: true, MODE: "fixtures" })).toBe(true);
    const transport = await selectTransport({ DEV: true, MODE: "fixtures" });
    expect(transport).not.toBe(fetchTransport);
  });

  it("настоящий транспорт отправляет cookie своего origin и не меняет запрос", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const headers = { Accept: "application/json" };
    await fetchTransport("/api/session", { method: "GET", headers });
    expect(fetchMock).toHaveBeenCalledWith("/api/session", {
      method: "GET",
      headers,
      credentials: "same-origin",
    });
  });

  it("настоящий транспорт сохраняет credentials, заданные клиентом (omit — без cookie)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    await fetchTransport("/api/posts", { method: "GET", credentials: "omit" });
    expect(fetchMock).toHaveBeenCalledWith("/api/posts", {
      method: "GET",
      credentials: "omit",
    });
  });
});
