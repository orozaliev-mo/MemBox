export function checkMigrationUrl(value: string | undefined) {
  const url = URL.parse(value ?? "");
  if (
    !url ||
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !url.hostname.endsWith(".neon.tech") ||
    url.hostname.includes("-pooler.") ||
    url.searchParams.has("host") ||
    url.searchParams.getAll("sslmode").join() !== "require" ||
    url.searchParams.getAll("sslaccept").join() !== "strict"
  )
    throw new Error("Некорректный MIGRATION_DATABASE_URL");
}

if (import.meta.main) checkMigrationUrl(process.env.DATABASE_URL);
