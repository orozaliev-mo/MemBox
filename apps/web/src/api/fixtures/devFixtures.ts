import { createFixtureTransport } from "./fixtureTransport";
import { fixtureCategories, fixturePost } from "./catalog";
import { fixtureGuestSession, fixtureMemberSession } from "./session";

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
      "POST /session": { status: 200, body: fixtureMemberSession },
      "POST /accounts": { status: 201, body: fixtureMemberSession },
      "GET /categories": { status: 200, body: fixtureCategories },
      "PUT /me/interests": { status: 204 },
      [`GET /posts/${fixturePost.id}`]: { status: 200, body: fixturePost },
      "PUT /me/like/:postId": { status: 204 },
      "PUT /me/saved/:postId": { status: 204 },
      // Служебная проверка сервера: пути /health нет в OpenAPI (вопрос тимлиду).
      "GET /health": { status: 200, body: { status: "ok" } },
    },
  });
}
