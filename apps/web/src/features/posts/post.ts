import { ApiError } from "../../api/errors";
import type { Profile } from "../../api/types";
import { formError, type FormError } from "../accounts/formError";

// Типы по docs/openapi.json (Metadata, Post, Image, Category).

export interface Metadata {
  categoryIds: string[];
  caption?: string | null;
  tags?: string[];
  ownWork: boolean;
  source?: string | null;
  usageBasis?: string | null;
}

export interface Post {
  id: string;
  author: Profile;
  publishedAt: string;
  caption: string | null;
  categories: { id: string; name: string }[];
  tags: string[];
  image: { url: string; width: number; height: number };
  sharePath: string;
  liked: boolean;
  saved: boolean;
  /** Только у своей публикации. */
  owner?: { revision: number; likeCount: number; metadata: Metadata };
}

/** Поля формы публикации и правки в том виде, как их вводит пользователь. */
export interface Draft {
  categoryIds: string[];
  caption: string;
  tags: string;
  /** null — пользователь ещё не выбрал. */
  ownWork: boolean | null;
  source: string;
  usageBasis: string;
}

export const emptyDraft: Draft = {
  categoryIds: [],
  caption: "",
  tags: "",
  ownWork: null,
  source: "",
  usageBasis: "",
};

export const MAX_IMAGE_BYTES = 8_388_608;

const tagKey = (tag: string) => tag.toLowerCase();

/**
 * Теги из одного поля (ADR-011): разделители — пробелы и запятые, ведущий #
 * и пустые убираются, повторы без учёта регистра отбрасываются с сохранением
 * первого варианта. Окончательная нормализация — на сервере.
 */
export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of text.split(/[\s,]+/)) {
    const tag = raw.replace(/^#+/, "");
    if (!tag || seen.has(tagKey(tag))) continue;
    seen.add(tagKey(tag));
    tags.push(tag);
  }
  return tags;
}

/** Полный набор полей (PUT заменяет всё: пропуск очищает). */
export function toMetadata(draft: Draft): Metadata {
  const foreign = draft.ownWork === false;
  return {
    categoryIds: draft.categoryIds,
    caption: draft.caption.trim() || null,
    tags: parseTags(draft.tags),
    ownWork: draft.ownWork === true,
    source: foreign ? draft.source.trim() : null,
    usageBasis: foreign ? draft.usageBasis.trim() : null,
  };
}

export function fromMetadata(metadata: Metadata): Draft {
  return {
    categoryIds: metadata.categoryIds,
    caption: metadata.caption ?? "",
    tags: (metadata.tags ?? []).join(" "),
    ownWork: metadata.ownWork,
    source: metadata.source ?? "",
    usageBasis: metadata.usageBasis ?? "",
  };
}

export const fieldTexts: Record<string, string> = {
  image: "Файл повреждён, анимирован или больше 20 млн пикселей.",
  categoryIds: "Выберите хотя бы одну категорию.",
  caption: "Проверьте подпись.",
  tags: "Проверьте хэштеги.",
  ownWork: "Укажите, чья это работа.",
  source: "Укажите источник.",
  usageBasis: "Укажите основание для использования.",
};

/** Ошибки ввода до отправки (без изображения). */
export function draftErrors(draft: Draft): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!draft.categoryIds.length) errors.categoryIds = fieldTexts.categoryIds!;
  if (draft.ownWork === null) errors.ownWork = fieldTexts.ownWork!;
  if (draft.ownWork === false) {
    if (!draft.source.trim()) errors.source = fieldTexts.source!;
    if (!draft.usageBasis.trim()) errors.usageBasis = fieldTexts.usageBasis!;
  }
  return errors;
}

/** Ошибка сервера для формы: 413/415 — у файла, 422 с field — у поля. */
export function postError(error: unknown): FormError {
  if (error instanceof ApiError) {
    if (error.status === 413)
      return { field: "image", message: "Файл больше 8 МиБ." };
    if (error.status === 415)
      return { field: "image", message: "Поддерживаются JPEG, PNG и WebP." };
    const field = error.field?.replace(/^metadata\./, "");
    if (error.status === 422 && field && fieldTexts[field])
      return { field, message: fieldTexts[field] };
  }
  return formError(error, {
    status: {
      401: "Сессия устарела. Повторите действие.",
      403: "Нет прав на это действие.",
    },
  });
}

/** Множество с изменениями пользователя: server ∪ добавленные − удалённые. */
function mergeSet<T>(base: T[], mine: T[], server: T[], key: (x: T) => string) {
  const keys = (list: T[]) => new Set(list.map(key));
  const [baseKeys, mineKeys] = [keys(base), keys(mine)];
  const added = mine.filter((x) => !baseKeys.has(key(x)));
  const removed = new Set(base.map(key).filter((k) => !mineKeys.has(k)));
  const serverKeys = new Set(server.map(key));
  const fresh = added.filter((x) => !serverKeys.has(key(x)));
  return [...server, ...fresh].filter((x) => !removed.has(key(x)));
}

/**
 * Слияние после 409 (ADR-011). base — данные на момент открытия формы,
 * mine — форма, server — актуальная публикация. Поле, которое пользователь
 * менял, остаётся его; нетронутое берётся с сервера. Категории и теги:
 * серверные плюс добавленные пользователем минус удалённые им. Тег, снятый
 * на сервере, возвращается, только если пользователь добавил его сам.
 */
export function mergeDraft(base: Draft, mine: Draft, server: Draft): Draft {
  const pick = <K extends "caption" | "ownWork" | "source" | "usageBasis">(
    key: K,
  ) => (mine[key] !== base[key] ? mine[key] : server[key]);
  return {
    categoryIds: mergeSet(
      base.categoryIds,
      mine.categoryIds,
      server.categoryIds,
      (id) => id,
    ),
    caption: pick("caption"),
    tags: mergeSet(
      parseTags(base.tags),
      parseTags(mine.tags),
      parseTags(server.tags),
      tagKey,
    ).join(" "),
    ownWork: pick("ownWork"),
    source: pick("source"),
    usageBasis: pick("usageBasis"),
  };
}
