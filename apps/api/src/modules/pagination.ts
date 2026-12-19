import type { Request } from "express";
import { HttpError } from "../http/errors.ts";
import { parseId, queryParam } from "./posts/posts.ts";
export type Position = { id: string; at?: Date };

/** Четырёхзначный год: другие даты JavaScript PostgreSQL не принимает. */
const isoDate = /^[12]\d{3}-\d\d-\d\dT[\d:.]+Z$/;

/** limit и позиция из курсора; курсор чужого владельца или списка — 400. */
export function readPage(req: Request, scope: string, dated: boolean) {
  const raw = queryParam(req, "limit") ?? "20";
  const limit = Number(raw);
  if (!/^\d+$/.test(raw) || limit < 1 || limit > 50)
    throw new HttpError("INVALID_INPUT");
  const cursor = queryParam(req, "cursor");
  let after: Position | undefined;
  if (cursor !== undefined)
    try {
      // Buffer пропускает посторонние символы: принимаем только каноническую запись.
      const bytes = Buffer.from(cursor, "base64url");
      if (bytes.toString("base64url") !== cursor) throw new Error();
      const value: unknown = JSON.parse(bytes.toString());
      if (!Array.isArray(value) || value.length !== (dated ? 3 : 2))
        throw new Error();
      const [from, id, at] = value as unknown[];
      if (from !== scope || typeof id !== "string") throw new Error();
      after = { id: parseId(id) };
      if (dated) {
        if (typeof at !== "string" || !isoDate.test(at)) throw new Error();
        after.at = new Date(at);
        if (isNaN(+after.at)) throw new Error();
      }
    } catch {
      throw new HttpError("INVALID_INPUT");
    }
  return { limit, after };
}

/** Запрашивается на строку больше limit: она показывает, есть ли продолжение. */
export function cut<T extends Position>(
  rows: T[],
  limit: number,
  scope: string,
) {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    page,
    nextCursor:
      rows.length > limit && last
        ? Buffer.from(
            JSON.stringify(
              last.at ? [scope, last.id, last.at] : [scope, last.id],
            ),
          ).toString("base64url")
        : null,
  };
}
