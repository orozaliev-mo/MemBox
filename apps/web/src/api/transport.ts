/**
 * Транспорт клиента API. Сигнатура совпадает с fetch, поэтому
 * разбор ответов, CSRF и повторы одинаковы с настоящим API и с фикстурами.
 */
export type Transport = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Настоящий API того же origin: браузер прикладывает cookie mb_session.
 * Клиент задаёт credentials: "omit", пока сессия не подтверждена.
 */
export const fetchTransport: Transport = (url, init) =>
  fetch(url, { ...init, credentials: init.credentials ?? "same-origin" });
