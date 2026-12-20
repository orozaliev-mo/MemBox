import { app } from "./app.ts";

const render = process.env.RENDER === "true";
const host = render ? "0.0.0.0" : "127.0.0.1";
const port = Number(process.env.PORT || (render ? undefined : 3000));
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("Некорректный PORT");
if (render) {
  if (process.env.NODE_ENV !== "production")
    throw new Error("Для Render требуется NODE_ENV=production");
  for (const key of [
    "DATABASE_URL",
    "S3_ENDPOINT",
    "S3_BUCKET",
    "S3_REGION",
    "S3_ACCESS_KEY",
    "S3_SECRET_KEY",
  ])
    if (!process.env[key]?.trim())
      throw new Error("Не задана переменная " + key);
  const db = URL.parse(process.env.DATABASE_URL!);
  const storage = URL.parse(process.env.S3_ENDPOINT!);
  if (
    storage?.protocol !== "https:" ||
    !storage.hostname ||
    !db?.hostname ||
    !["postgres:", "postgresql:"].includes(db.protocol) ||
    db.searchParams.getAll("sslmode").join() !== "verify-full"
  )
    throw new Error(
      "Для Render нужны HTTPS S3 и PostgreSQL sslmode=verify-full",
    );
}
app.listen(port, host, () => console.log(`MemBox: ${host}:${port}`));
