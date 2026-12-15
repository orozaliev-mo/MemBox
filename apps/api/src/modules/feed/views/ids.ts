import { HttpError } from "../../../http/errors.ts";

export const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function uniqueIds(values: unknown[], field: string) {
  const ids = new Set<string>();
  for (const id of values) {
    if (typeof id !== "string" || !uuid.test(id) || ids.has(id.toLowerCase()))
      throw new HttpError("INVALID_DATA", undefined, field);
    ids.add(id.toLowerCase());
  }
  return [...ids];
}
