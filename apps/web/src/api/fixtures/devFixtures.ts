import { createFixtureTransport } from "./fixtureTransport";
import { fixtureGuestSession } from "./session";

/**
 * Набор режима разработки (npm run dev:fixtures). Сюда задачи экранов
 * подключают свои фикстуры. В production-сборку модуль не попадает.
 */
export function createDevFixtureTransport(options: { delayMs?: number } = {}) {
  return createFixtureTransport({
    delayMs: options.delayMs ?? 300,
    handlers: {
      "GET /session": { status: 200, body: fixtureGuestSession },
      "DELETE /session": { status: 204 },
      // Служебная проверка сервера: пути /health нет в OpenAPI (вопрос тимлиду).
      "GET /health": { status: 200, body: { status: "ok" } },
    },
  });
}
