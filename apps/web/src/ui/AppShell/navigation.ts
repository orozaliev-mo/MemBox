import type { IconName } from "../Icon/Icon";

/** Утверждённые адреса SPA (docs/DECISIONS.md, ADR о маршрутах MB-201). */
export const routes = {
  feed: "/",
  search: "/search",
  collections: "/collections",
  ownProfile: "/profile",
  publicProfile: (userId: string) => `/profiles/${encodeURIComponent(userId)}`,
  moderation: "/moderation",
  post: (postId: string) => `/posts/${encodeURIComponent(postId)}`,
} as const;

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
}

/** Пункты основной навигации и их порядок взяты из прототипа Grid. */
export const navItems: readonly NavItem[] = [
  { to: routes.feed, label: "Лента", icon: "feed" },
  { to: routes.search, label: "Поиск", icon: "search" },
  { to: routes.collections, label: "Коллекции", icon: "saved" },
  { to: routes.ownProfile, label: "Мой профиль", icon: "profile" },
];

/** Путь без завершающих слешей и без учёта регистра: «/search/» и «/Search» → «/search». */
function normalizePath(path: string): string {
  return (path.replace(/\/+$/, "") || "/").toLowerCase();
}

/**
 * Пункт меню соответствует текущей странице. React Router сопоставляет маршруты
 * без учёта регистра и завершающего слеша, активный пункт ведёт себя так же.
 * Параметры запроса и фрагмент в сравнение не входят и в адресе не меняются.
 */
export function isCurrentPath(pathname: string, to: string): boolean {
  return normalizePath(pathname) === normalizePath(to);
}
