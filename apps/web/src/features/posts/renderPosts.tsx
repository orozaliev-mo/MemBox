// Только для тестов: экраны публикаций внутри SessionLayout на подменённом транспорте.
import { fireEvent, render, screen } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router";
import { ApiProvider } from "../../api/ApiProvider";
import { fixtureCategories, fixtureOwnPost } from "../../api/fixtures/catalog";
import {
  guestSession,
  json,
  memberSession,
  type TransportCall,
} from "../../test/mockTransport";
import { createTestApi } from "../../test/testApi";
import { PageHeading } from "../../ui/PageHeading/PageHeading";
import { LoginPage } from "../accounts/LoginPage";
import { SessionLayout } from "../accounts/SessionLayout";
import { CreatePost } from "./CreatePost";
import { PostPage } from "./PostPage";

// В jsdom у <dialog> нет showModal и close. Событие close, как в браузере,
// приходит отдельной задачей — после эффектов, закрывших диалог.
const dialogProto = HTMLDialogElement.prototype as Partial<HTMLDialogElement>;
dialogProto.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
dialogProto.close ??= function (this: HTMLDialogElement) {
  if (!this.hasAttribute("open")) return;
  this.removeAttribute("open");
  setTimeout(() => this.dispatchEvent(new Event("close")));
};

export function renderPosts(
  initial: string | { pathname: string; state?: unknown },
  respond: Parameters<typeof createTestApi>[0],
) {
  const router = createMemoryRouter(
    [
      {
        element: <SessionLayout />,
        children: [
          {
            index: true,
            element: (
              <PageHeading title="Лента">
                <CreatePost />
              </PageHeading>
            ),
          },
          { path: "login", element: <LoginPage /> },
          { path: "posts/:postId", element: <PostPage /> },
          { path: "profile", element: <h1>Мой профиль</h1> },
          { path: "profiles/:userId", element: <h1>Профиль автора</h1> },
        ],
      },
    ],
    { initialEntries: [initial] },
  );
  const testApi = createTestApi(respond);
  render(
    <ApiProvider client={testApi.api}>
      <RouterProvider router={router} />
    </ApiProvider>,
  );
  return { router, ...testApi };
}

export const OWN = fixtureOwnPost;
export const [work, study, animals] = fixtureCategories.items;
export const isRoute = (c: TransportCall, route: string) =>
  `${c.method} ${c.url}` === route;
export const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

/** Сервер: участник или гость, категории и свой мем; остальное — переопределения. */
export function server(
  options: {
    member?: boolean;
    routes?: Record<
      string,
      (call: TransportCall) => Response | Error | Promise<Response>
    >;
  } = {},
) {
  return (call: TransportCall) => {
    const route = `${call.method} ${call.url}`;
    const own = options.routes?.[route];
    if (own) return own(call);
    if (route === "GET /api/session")
      return json(
        200,
        options.member === false ? guestSession() : memberSession(),
      );
    if (route === "GET /api/categories") return json(200, fixtureCategories);
    if (route === `GET /api/posts/${OWN.id}`) return json(200, OWN);
    return json(404, { code: "NOT_FOUND", message: "Ресурс недоступен." });
  };
}

export const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

export const openDialog = () =>
  document.querySelector("dialog[open]") as HTMLDialogElement | null;
