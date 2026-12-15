// Только для тестов: маршруты аккаунта внутри SessionLayout на подменённом транспорте.
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  RouterProvider,
  createMemoryRouter,
  useLocation,
  useParams,
} from "react-router";
import { ApiProvider } from "../../api/ApiProvider";
import { createTestApi } from "../../test/testApi";
import { InterestsPage } from "../interests/InterestsPage";
import { AccountPanel } from "./AccountPanel";
import { readAccountState, useRequireAccount } from "./intent";
import { LoginPage } from "./LoginPage";
import { RegisterPage } from "./RegisterPage";
import { SessionLayout } from "./SessionLayout";

/** Тестовая страница мема: кнопки действий гостя и намерение жалобы из state. */
function TestPost() {
  const { postId = "" } = useParams();
  const location = useLocation();
  const requireAccount = useRequireAccount();
  const { resume } = readAccountState(location.state);
  return (
    <>
      <h1>Мем {postId}</h1>
      <button onClick={() => requireAccount({ type: "save", postId })}>
        Сохранить
      </button>
      <button onClick={() => requireAccount({ type: "like", postId })}>
        Нравится
      </button>
      <button onClick={() => requireAccount({ type: "report", postId })}>
        Пожаловаться
      </button>
      {resume?.type === "report" && <p>Форма жалобы на {resume.postId}</p>}
    </>
  );
}

export function renderAccounts(
  initial: string | { pathname: string; state?: unknown },
  respond: Parameters<typeof createTestApi>[0],
  extra: { profile?: ReactNode } = {},
) {
  const router = createMemoryRouter(
    [
      {
        element: <SessionLayout />,
        children: [
          { index: true, element: <h1>Лента</h1> },
          { path: "search", element: <h1>Поиск</h1> },
          { path: "login", element: <LoginPage /> },
          { path: "register", element: <RegisterPage /> },
          { path: "interests", element: <InterestsPage /> },
          { path: "posts/:postId", element: <TestPost /> },
          {
            path: "profile",
            element: (
              <>
                <h1>Мой профиль</h1>
                <AccountPanel />
                {extra.profile}
              </>
            ),
          },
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

export const field = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;

export function type(label: string, value: string) {
  fireEvent.change(field(label), { target: { value } });
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
