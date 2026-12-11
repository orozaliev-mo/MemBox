import express from "express";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export const app = express();
app.disable("x-powered-by");
app.get("/api/health", (_request, response) => {
  response.set("Cache-Control", "no-store").json({ status: "ok" });
});
app.use("/api", (_request, response) => {
  response.status(404).end();
});
const webDist = fileURLToPath(new URL("../../web/dist/", import.meta.url));
app.use(express.static(webDist));
app.get("/{*path}", (request, response) => {
  if (request.accepts("html")) response.sendFile(join(webDist, "index.html"));
  else response.sendStatus(404);
});
