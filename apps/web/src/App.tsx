import { Link, Route, Routes } from "react-router";
import { AppShell, MAIN_ID } from "./ui/AppShell/AppShell";
import { routes } from "./ui/AppShell/navigation";
import { PlaceholderPage } from "./ui/PlaceholderPage/PlaceholderPage";
import { AccountPanel } from "./features/accounts/AccountPanel";
import { LoginPage } from "./features/accounts/LoginPage";
import { RegisterPage } from "./features/accounts/RegisterPage";
import { SessionLayout } from "./features/accounts/SessionLayout";
import { FeedPage } from "./features/feed/FeedPage";
import { GuestViewsImport } from "./features/feed/GuestViewsImport";
import { InterestsPage } from "./features/interests/InterestsPage";
import { CollectionPage } from "./features/library/CollectionPage";
import { LibraryPage } from "./features/library/LibraryPage";
import { CreatePost } from "./features/posts/CreatePost";
import { PostPage } from "./features/posts/PostPage";

/**
 * Каркас маршрутов SPA. Задачи экранов заменяют element своей страницей,
 * адреса и оболочку не меняют.
 */
export function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route element={<SessionLayout focusTargetId={MAIN_ID} />}>
          {/* Импорт гостевых просмотров после входа на любой странице (MB-205). */}
          <Route element={<GuestViewsImport />}>
            <Route index element={<FeedPage />} />
            <Route
              path="search"
              element={
                <PlaceholderPage
                  title="Поиск"
                  actions={<CreatePost />}
                  note="Здесь появится поиск по подписи, категории и хэштегу."
                />
              }
            />
            <Route path="collections" element={<LibraryPage />} />
            <Route
              path="collections/:collectionId"
              element={<CollectionPage />}
            />
            <Route
              path="profile"
              element={
                <PlaceholderPage
                  title="Мой профиль"
                  actions={<CreatePost />}
                  note="Здесь появится ваш профиль."
                >
                  <AccountPanel />
                </PlaceholderPage>
              }
            />
            <Route
              path="profiles/:userId"
              element={
                <PlaceholderPage
                  title="Профиль автора"
                  note="Здесь появятся публикации автора."
                />
              }
            />
            <Route
              path="moderation"
              element={
                <PlaceholderPage
                  title="Модерация"
                  note="Здесь появится очередь жалоб."
                />
              }
            />
            <Route path="posts/:postId" element={<PostPage />} />
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RegisterPage />} />
            <Route path="interests" element={<InterestsPage />} />
            <Route
              path="*"
              element={
                <PlaceholderPage
                  title="Страница не найдена"
                  note="Проверьте адрес страницы."
                >
                  <Link to={routes.feed}>Перейти в ленту</Link>
                </PlaceholderPage>
              }
            />
          </Route>
        </Route>
      </Route>
    </Routes>
  );
}
