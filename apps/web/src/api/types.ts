// Типы по docs/openapi.json (components.schemas), написаны вручную:
// генератор потребовал бы новую зависимость. Соответствие фикстур
// схемам проверяет контрактный тест fixtures/fixtureTransport.test.ts.

/** Profile: публичные данные автора. */
export interface Profile {
  id: string;
  nickname: string;
}

/**
 * Session. Для гостя authenticated=false, user, role и interestsDone
 * отсутствуют. Для участника все три поля обязательны.
 */
export interface Session {
  authenticated: boolean;
  csrfToken: string;
  expiresAt: string;
  user?: Profile;
  role?: "member" | "moderator";
  interestsDone?: boolean;
}

/** Сессия для экранов: CSRF-токен остаётся внутри клиента. */
export type SessionView = Omit<Session, "csrfToken">;

/** Error: тело любого ответа с ошибкой. */
export interface ApiErrorBody {
  code: string;
  message: string;
  field?: string;
}
