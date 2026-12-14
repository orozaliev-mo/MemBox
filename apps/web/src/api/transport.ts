/**
 * Транспорт клиента API. Сигнатура совпадает с fetch, поэтому
 * разбор ответов, CSRF и повторы одинаковы с настоящим API и с фикстурами.
 */
export type Transport = (url: string, init: RequestInit) => Promise<Response>;

/** Настоящий API того же origin: браузер прикладывает cookie mb_session. */
export const fetchTransport: Transport = (url, init) =>
  fetch(url, { ...init, credentials: "same-origin" });
