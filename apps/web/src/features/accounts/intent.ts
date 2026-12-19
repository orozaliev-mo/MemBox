import { useLocation, useNavigate } from "react-router";
import { useSession } from "../../api/ApiContext";

/**
 * Действие гостя, которое повторяется после входа (API.md, SPEC аккаунтов).
 * report и create ничего не отправляют: после возврата страница сама
 * открывает форму жалобы (MB-207) или «Новая публикация» (MB-204, ADR-011).
 */
export type AccountIntent =
  { type: "like" | "save" | "report"; postId: string } | { type: "create" };

/**
 * location.state. На страницах входа и регистрации — intent и from.
 * После входа на адресе возврата — resume и epoch, эпоха сессии входа:
 * ResumeIntent выполняет resume только в ней, другому пользователю оно не
 * достаётся. Ключи разные: новая эпоха может отрисоваться ещё на /login, до
 * перехода (React Router обновляет адрес в startTransition).
 */
export interface AccountState {
  intent?: AccountIntent;
  from?: string;
  resume?: AccountIntent;
  epoch?: number;
}

export const accountPaths = {
  login: "/login",
  register: "/register",
  interests: "/interests",
} as const;

const intentTypes = new Set(["like", "save", "report"]);

/**
 * history.state переживает перезагрузку и доступен любому скрипту страницы:
 * берём только известные поля. from — путь внутри SPA ("//host" и "/\host"
 * браузер прочитал бы как другой сайт).
 */
export function readAccountState(state: unknown): AccountState {
  if (!state || typeof state !== "object") return {};
  const { intent, from } = state as Record<string, unknown>;
  const result: AccountState = {};
  if (typeof from === "string" && /^\/(?![/\\])/.test(from)) result.from = from;
  const parsedIntent = parseIntent(intent);
  if (parsedIntent) result.intent = parsedIntent;
  const { resume, epoch } = state as Record<string, unknown>;
  const parsedResume = parseIntent(resume);
  if (parsedResume && typeof epoch === "number") {
    result.resume = parsedResume;
    result.epoch = epoch;
  }
  return result;
}

function parseIntent(value: unknown): AccountIntent | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { type, postId } = value as Record<string, unknown>;
  if (type === "create") return { type };
  if (typeof type !== "string" || !intentTypes.has(type)) return undefined;
  if (typeof postId !== "string" || !postId) return undefined;
  return { type: type as "like" | "save" | "report", postId };
}

/**
 * Для экранов с действиями участника (карточка, страница мема, жалоба).
 * Участник — true, действие можно выполнять. Гость уходит на вход с
 * намерением и адресом возврата — false. Пока сессия не подтверждена
 * (загрузка, unavailable с баннером) — false без перехода.
 */
export function useRequireAccount() {
  const session = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  /** from — куда вернуться после входа; по умолчанию текущая страница. */
  return (
    intent: AccountIntent,
    from = location.pathname + location.search + location.hash,
  ): boolean => {
    if (session.status !== "ready") return false;
    if (session.session.authenticated) return true;
    navigate(accountPaths.login, {
      state: { intent, from } satisfies AccountState,
    });
    return false;
  };
}
