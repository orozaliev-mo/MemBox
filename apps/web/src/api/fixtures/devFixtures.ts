import { createFixtureTransport } from "./fixtureTransport";
import {
  fixtureCategories,
  fixtureFeedPage,
  fixtureFeedPosts,
  fixtureOwnPost,
  fixturePost,
} from "./catalog";
import {
  fixtureProfile,
  fixtureProfilePosts,
  fixtureSearch,
} from "./discovery";
import { createLibraryFixtures } from "./library";
import { createModerationFixtures } from "./moderation";
import { fixtureGuestSession, fixtureMemberSession } from "./session";

/**
 * Набор режима разработки (npm run dev:fixtures). Сюда задачи экранов
 * подключают свои фикстуры. В production-сборку модуль не попадает.
 */
export function createDevFixtureTransport(options: { delayMs?: number } = {}) {
  // MB-208: лайк, сохранение и коллекции живут в памяти вкладки.
  const library = createLibraryFixtures({
    posts: [fixturePost, fixtureOwnPost, ...fixtureFeedPosts],
  });
  const feedPage = (pageNo: number) => {
    const page = fixtureFeedPage(pageNo);
    return { ...page, items: page.items.map(library.view) };
  };
  return createFixtureTransport({
    delayMs: options.delayMs ?? 300,
    handlers: {
      "GET /session": { status: 200, body: fixtureGuestSession },
      "DELETE /session": { status: 204 },
      "POST /session": { status: 200, body: fixtureMemberSession },
      "POST /accounts": { status: 201, body: fixtureMemberSession },
      "GET /categories": { status: 200, body: fixtureCategories },
      // MB-206: поиск и публичный профиль до серверных маршрутов MB-304.
      "GET /search": fixtureSearch,
      "GET /profiles/:userId": fixtureProfile,
      "GET /profiles/:userId/posts": fixtureProfilePosts,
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
      // MB-205: лента до MB-105 — порции 10 и 2, затем пусто; просмотры 204.
      "PUT /feeds/:runId": ({ params }) => ({
        status: 200,
        body: {
          runId: params.runId,
          nextPage: 0,
          expiresAt: "2026-12-18T12:00:00Z",
        },
      }),
      "PUT /feeds/:runId/pages/:pageNo": ({ params }) => ({
        status: 200,
        body: feedPage(Number(params.pageNo)),
      }),
      "POST /views": { status: 204 },
      // MB-207: жалобы и очередь. Роль фикстур — модератор: /moderation
      // открывается напрямую, 403 участника проверяет moderation.test.ts.
      ...createModerationFixtures().handlers,
      // Служебная проверка сервера: пути /health нет в OpenAPI (вопрос тимлиду).
      "GET /health": { status: 200, body: { status: "ok" } },
    },
  });
}
