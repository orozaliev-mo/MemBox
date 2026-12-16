import type { Post } from "../posts/post";

/** Run и FeedPage по docs/openapi.json. */
export interface Run {
  runId: string;
  nextPage: number;
  expiresAt: string;
}

export type Tail = "more" | "catalog_empty" | "all_viewed" | "check_new";

export interface FeedPage {
  pageNo: number;
  nextPage: number;
  items: Post[];
  tail: Tail;
}

/** Параметр порции: контекст ленты и номер (API.md, «Выдача ленты», п. 4–5). */
export interface PageParam {
  runId: string;
  pageNo: number;
}

/** Пакет POST /views — не больше 100 ID (схема Views). */
export const VIEWS_BATCH = 100;

export function chunks<T>(items: T[], size = VIEWS_BATCH): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size)
    result.push(items.slice(i, i + size));
  return result;
}

export interface Placement {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Раскладка в колонки по порядку выдачи: каждая следующая карточка — в самую
 * короткую колонку (при равенстве — левее). Высота — изображение по
 * width/height из ответа плюс строка автора. Новые карточки не сдвигают
 * уже размещённые: позиция зависит только от карточек перед ней.
 */
export function placeCards(
  images: { width: number; height: number }[],
  cols: number,
  width: number,
  gap: number,
  info: number,
): { cards: Placement[]; height: number } {
  const column = Math.max(0, (width - gap * (cols - 1)) / cols);
  const bottoms = new Array<number>(cols).fill(0);
  const cards = images.map((image) => {
    const col = bottoms.indexOf(Math.min(...bottoms));
    const height = (column * image.height) / image.width + info;
    const top = bottoms[col]!;
    bottoms[col] = top + height + gap;
    return { left: col * (column + gap), top, width: column, height };
  });
  return { cards, height: Math.max(0, Math.max(...bottoms) - gap) };
}

/**
 * Гостевая история в профиле браузера (localStorage): переживает визиты,
 * не уходит на сервер сама. guest — просмотры текущего гостя. members —
 * списки, закреплённые за аккаунтом при входе: импорт отправляет только
 * список вошедшего, поэтому список A не попадёт в аккаунт B (SPEC, сц. 14).
 */
interface Store {
  guest: string[];
  members: Record<string, string[]>;
}

const STORE_KEY = "membox.views";

function read(): Store {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORE_KEY) ?? "");
    const { guest, members } = value as Partial<Store>;
    if (
      Array.isArray(guest) &&
      guest.every((id) => typeof id === "string") &&
      members &&
      typeof members === "object" &&
      Object.values(members).every(
        (ids) =>
          Array.isArray(ids) && ids.every((id) => typeof id === "string"),
      )
    )
      return { guest, members };
  } catch {
    // Нет записи или повреждена — история начинается заново.
  }
  return { guest: [], members: {} };
}

function write(store: Store) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    // Хранилище недоступно (приватный режим, квота): история не сохраняется.
  }
}

export const guestViews = () => read().guest;

export function addGuestViews(ids: string[]) {
  const store = read();
  const known = new Set(store.guest);
  const fresh = ids.filter((id) => !known.has(id));
  if (!fresh.length) return;
  store.guest.push(...fresh);
  write(store);
}

/** Вход userId: гостевой список закрепляется за ним. Возвращает его список. */
export function claimGuestViews(userId: string): string[] {
  const store = read();
  const own = store.members[userId] ?? [];
  const merged = [...new Set([...own, ...store.guest])];
  store.guest = [];
  if (merged.length) store.members[userId] = merged;
  write(store);
  return merged;
}

/** Удалить только подтверждённые сервером (204) ID этого аккаунта. */
export function forgetViews(userId: string, ids: string[]) {
  const store = read();
  const done = new Set(ids);
  const rest = (store.members[userId] ?? []).filter((id) => !done.has(id));
  if (rest.length) store.members[userId] = rest;
  else delete store.members[userId];
  write(store);
}
