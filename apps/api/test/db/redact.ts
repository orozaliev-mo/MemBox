// Маскировка пароля из URL подключения в выводе Prisma CLI.

const ESCAPE_RUN = /(?:%[0-9A-Fa-f]{2})+/g;

/**
 * Декодирует каждую непрерывную серию корректных %XX отдельно. Серия,
 * которая не образует валидный UTF-8, и одиночный «%» остаются как есть.
 * Так A%40b%zz даёт A@b%zz без собственного декодера.
 */
function decodeLenient(raw: string): string {
  return raw.replace(ESCAPE_RUN, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/**
 * Возвращает формы пароля из URL: сырое значение и его декодированный
 * вариант. Более длинные формы идут первыми, чтобы замена не оставляла
 * хвостов.
 */
export function passwordForms(url: string): string[] {
  let raw: string;
  try {
    raw = new URL(url).password;
  } catch {
    return [];
  }
  if (!raw) return [];
  const forms = new Set([raw, decodeLenient(raw)]);
  return [...forms].sort((a, b) => b.length - a.length);
}

export function redact(text: string, url: string): string {
  return passwordForms(url).reduce(
    (result, form) => result.replaceAll(form, "***"),
    text,
  );
}
