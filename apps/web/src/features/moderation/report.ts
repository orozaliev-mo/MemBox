import type { Metadata } from "../posts/post";

/** Справочник причин для UI (API.md «Жалоба и панель модератора»). */
export const reasons = {
  harassment: "Травля или угрозы",
  privacy: "Личные данные",
  rights: "Права на материал",
  irrelevant_tag: "Нерелевантный хэштег",
  other: "Иная причина",
} as const;

export type Reason = keyof typeof reasons;

/** Report из docs/openapi.json. */
export interface Report {
  id: string;
  postId: string;
  createdAt: string;
  reason: Reason;
  note: string | null;
  state: "visible" | "hidden" | "deleted";
  caption: string | null;
  tags: string[];
  metadata: Metadata;
  reviewImageUrl: string;
}

export interface Queue {
  items: Report[];
  nextCursor: string | null;
}

export type Decision =
  { action: "keep" | "hide" } | { action: "remove_tag"; tag: string };
