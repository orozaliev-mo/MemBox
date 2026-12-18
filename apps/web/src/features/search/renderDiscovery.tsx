// Только для тестов: поиск, профиль и страница мема внутри SessionLayout.
import { act, render, waitFor } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router";
import { ApiProvider } from "../../api/ApiProvider";
import { fixtureCategories } from "../../api/fixtures/catalog";
import {
  fixtureDiscoveryPosts,
  fixturePostsPage,
  fixtureProfiles,
} from "../../api/fixtures/discovery";
import {
  guestSession,
  json,
  type TransportCall,
} from "../../test/mockTransport";
import { createTestApi } from "../../test/testApi";
import { SessionLayout } from "../accounts/SessionLayout";
import { PostPage } from "../posts/PostPage";
import "../posts/renderPosts";
import { ProfilePage } from "../profiles/ProfilePage";
import { SearchPage } from "./SearchPage";

export const POSTS = fixtureDiscoveryPosts;
export const PROFILES = fixtureProfiles;
export const CATEGORIES = fixtureCategories.items;

type Reply = Response | Error | Promise<Response>;

/** Параметры каждого запроса к пути (без /api), по порядку. */
export const queries = (calls: TransportCall[], path: string) =>
  calls
    .map((c) => new URL(c.url, "http://test.invalid"))
    .filter((u) => u.pathname === `/api${path}`)
    .map((u) => Object.fromEntries(u.searchParams));

export interface DiscoveryServer {
  search?: (query: URLSearchParams, attempt: number) => Reply;
  profile?: (userId: string) => Reply;
  profilePosts?: (query: URLSearchParams, attempt: number) => Reply;
  post?: () => Reply;
}

export function discoveryServer(options: DiscoveryServer = {}) {
  return (call: TransportCall, attempt: number): Reply => {
    const url = new URL(call.url, "http://test.invalid");
    const path = url.pathname;
    if (path === "/api/session") return json(200, guestSession());
    if (path === "/api/categories") return json(200, fixtureCategories);
    if (path === "/api/search")
      return options.search
        ? options.search(url.searchParams, attempt)
        : json(200, fixturePostsPage(POSTS, url.searchParams.get("cursor")));
    const profile = /^\/api\/profiles\/([^/]+)(\/posts)?$/.exec(path);
    if (profile?.[2])
      return options.profilePosts
        ? options.profilePosts(url.searchParams, attempt)
        : json(200, fixturePostsPage(POSTS, url.searchParams.get("cursor")));
    if (profile) {
      if (options.profile) return options.profile(profile[1]!);
      const found = PROFILES.find((p) => p.id === profile[1]);
      return found
        ? json(200, { ...found })
        : json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
    }
    if (path.startsWith("/api/posts/") && options.post) return options.post();
    return json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
  };
}

/**
 * Страница открывается после подтверждения сессии: иначе SessionScope
 * повторяет первые чтения с cookie (И9), и каждый запрос шёл бы дважды.
 */
export async function renderDiscovery(
  respond: Parameters<typeof createTestApi>[0],
  initial = "/search",
) {
  const router = createMemoryRouter(
    [
      {
        element: <SessionLayout />,
        children: [
          { index: true, element: null },
          { path: "search", element: <SearchPage /> },
          { path: "profiles/:userId", element: <ProfilePage /> },
          { path: "posts/:postId", element: <PostPage /> },
        ],
      },
    ],
    { initialEntries: ["/"] },
  );
  const testApi = createTestApi(respond);
  render(
    <ApiProvider client={testApi.api}>
      <RouterProvider router={router} />
    </ApiProvider>,
  );
  await waitFor(() => {
    if (testApi.api.getSession().status !== "ready")
      throw new Error("Сессия не подтверждена");
  });
  await act(() => router.navigate(initial));
  return { router, ...testApi };
}
