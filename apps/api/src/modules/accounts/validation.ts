import { HttpError } from "../../http/errors.ts";

function invalid(field?: string): never {
  throw new HttpError("INVALID_DATA", undefined, field);
}
function printable(value: unknown, field: string) {
  if (typeof value !== "string" || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value))
    invalid(field);
  return value.trim();
}
function credentials(body: unknown, fields: string[]) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((k) => !fields.includes(k))
  )
    invalid();
  const data = body as Record<string, unknown>;
  const email = printable(data.email, "email");
  const [local, domain, ...extra] = email.split("@");
  if (
    !local ||
    !domain ||
    extra.length ||
    [...email].length > 254 ||
    !/^[a-zA-Z0-9.!#$%&'*+/=?^_{|}~`-]+$/.test(local) ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !domain
      .split(".")
      .every((label) =>
        /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label),
      )
  )
    invalid("email");
  const password = data.password;
  if (typeof password !== "string" || /\p{Cs}/u.test(password))
    invalid("password");
  return { email, password };
}
export function parseLogin(body: unknown) {
  return credentials(body, ["email", "password"]);
}
export function parseRegister(body: unknown) {
  const login = credentials(body, ["email", "password", "nickname"]);
  const length = [...login.password].length;
  if (length < 15 || length > 128) invalid("password");
  const nickname = printable(
    (body as Record<string, unknown>).nickname,
    "nickname",
  );
  // Требуем видимую основу, сохраняя соединители эмодзи и диакритику.
  const hasVisibleBase =
    /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{M}\p{C}\u2800]/u.test(
      nickname,
    );
  if (!hasVisibleBase || [...nickname].length > 32) invalid("nickname");
  return { ...login, nickname };
}
