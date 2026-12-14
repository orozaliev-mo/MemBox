import { fetchTransport, type Transport } from "./transport";

export interface ApiEnv {
  DEV: boolean;
  MODE: string;
}

/** Фикстуры только по явному запуску: npm run dev:fixtures (vite --mode fixtures). */
export function isFixtureMode(env: ApiEnv): boolean {
  return env.DEV && env.MODE === "fixtures";
}

/**
 * Транспорт для приложения. В сборке Vite заменяет import.meta.env.DEV
 * на false, условие становится заведомо ложным, и ветка вместе
 * с динамическим импортом фикстур не попадает в dist.
 */
export async function selectTransport(
  env: ApiEnv = import.meta.env,
): Promise<Transport> {
  if (import.meta.env.DEV && isFixtureMode(env)) {
    const { createDevFixtureTransport } =
      await import("./fixtures/devFixtures");
    return createDevFixtureTransport();
  }
  return fetchTransport;
}
