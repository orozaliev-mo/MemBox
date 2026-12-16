import { createFixtureTransport } from "./fixtureTransport";
import { fixtureCategories, fixtureOwnPost, fixturePost } from "./catalog";
import { createLibraryFixtures } from "./library";
import { fixtureGuestSession, fixtureMemberSession } from "./session";

/**
 * Набор режима разработки (npm run dev:fixtures). Сюда задачи экранов
 * подключают свои фикстуры. В production-сборку модуль не попадает.
 */
export function createDevFixtureTransport(options: { delayMs?: number } = {}) {
  // MB-208: лайк, сохранение и коллекции живут в памяти вкладки.
  const library = createLibraryFixtures();
  return createFixtureTransport({
    delayMs: options.delayMs ?? 300,
    handlers: {
      "GET /session": { status: 200, body: fixtureGuestSession },
      "DELETE /session": { status: 204 },
      "POST /session": { status: 200, body: fixtureMemberSession },
      "POST /accounts": { status: 201, body: fixtureMemberSession },
      "GET /categories": { status: 200, body: fixtureCategories },
      "PUT /me/interests": { status: 204 },
      [`GET /posts/${fixturePost.id}`]: () => ({
        status: 200,
        body: library.view(fixturePost),
      }),
      // MB-204: публикация, правка и удаление. Байтов изображения в фикстурах нет.
      [`GET /posts/${fixtureOwnPost.id}`]: () => ({
        status: 200,
        body: library.view(fixtureOwnPost),
      }),
      "POST /posts": { status: 201, body: fixtureOwnPost },
      "PUT /posts/:postId/metadata": { status: 200, body: fixtureOwnPost },
      "DELETE /posts/:postId": { status: 204 },
      ...library.handlers,
      // Служебная проверка сервера: пути /health нет в OpenAPI (вопрос тимлиду).
      "GET /health": { status: 200, body: { status: "ok" } },
    },
  });
}
