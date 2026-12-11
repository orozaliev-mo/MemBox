import { once } from "node:events";
import { expect, it } from "vitest";
import { app } from "../src/app.ts";

it("отвечает на проверку процесса через HTTP", async () => {
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Нет TCP-порта");
    const response = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok" });
    const missing = await fetch(`http://127.0.0.1:${addr.port}/api/missing`, {
      headers: { Accept: "text/html" },
    });
    expect(missing.status).toBe(404);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});
