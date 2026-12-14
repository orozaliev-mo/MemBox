// Маскировка пароля из URL подключения в выводе Prisma CLI.

/**
 * Возвращает формы пароля из URL: сырое значение и, если его удаётся
 * декодировать, декодированное. Одиночный «%» (например, a%zz) не
 * декодируется, тогда остаётся только сырое значение.
 */
export function passwordForms(url: string): string[] {
  let raw: string;
  try {
    raw = new URL(url).password;
  } catch {
    return [];
  }
  if (!raw) return [];
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return [raw];
  }
  return decoded === raw ? [raw] : [raw, decoded];
}

export function redact(text: string, url: string): string {
  return passwordForms(url).reduce(
    (result, form) => result.replaceAll(form, "***"),
    text,
  );
}
