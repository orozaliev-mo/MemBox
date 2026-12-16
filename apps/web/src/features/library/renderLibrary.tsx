// Только для тестов: сервер библиотеки на фикстурах MB-208 с записью вызовов.
import { createFixtureTransport } from "../../api/fixtures/fixtureTransport";
import { createLibraryFixtures } from "../../api/fixtures/library";
import { fixtureOwnPost, fixturePost } from "../../api/fixtures/catalog";
import {
  guestSession,
  json,
  memberSession,
  type TransportCall,
} from "../../test/mockTransport";

type Reply = Response | Error | Promise<Response>;
export type Routes = Record<string, (call: TransportCall) => Reply>;

export const A = fixturePost;
export const OWN = fixtureOwnPost;

/**
 * Ответы: GET /session (участник или гость), GET /posts/{id} с liked/saved
 * из состояния фикстур, /api/me/* — фикстуры библиотеки. routes — поверх.
 */
export function libraryServer(
  options: {
    fixtures?: ReturnType<typeof createLibraryFixtures>;
    session?: () => object;
    routes?: Routes;
  } = {},
) {
  const fixtures = options.fixtures ?? createLibraryFixtures();
  const transport = createFixtureTransport({ handlers: fixtures.handlers });
  const respond = (call: TransportCall): Reply => {
    const route = `${call.method} ${call.url}`;
    const own = options.routes?.[route];
    if (own) return own(call);
    if (route === "GET /api/session")
      return json(200, options.session?.() ?? memberSession());
    if (route === "GET /api/categories") return json(200, { items: [] });
    for (const post of [A, OWN])
      if (route === `GET /api/posts/${post.id}`)
        return json(200, fixtures.view(post));
    if (call.url.startsWith("/api/me/"))
      return transport(call.url, {
        method: call.method,
        headers: call.headers,
        body: call.body,
      });
    return json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
  };
  return { respond, fixtures };
}

export const guest = () => guestSession();
export const meCalls = (calls: TransportCall[]) =>
  calls.filter((c) => c.url.startsWith("/api/me/"));
export const callsOf = (calls: TransportCall[], route: string) =>
  calls.filter((c) => `${c.method} ${c.url}` === route);
