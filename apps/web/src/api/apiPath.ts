/**
 * Путь запроса к API с кодированием каждого подставленного значения.
 * apiPath`/posts/${postId}/metadata` → "/posts/<encodeURIComponent(postId)>/metadata".
 * Значение не может добавить сегмент, параметры запроса или фрагмент:
 * "/", "?" и "#" кодируются. Пустое значение, "." и ".." отклоняются,
 * потому что браузер нормализует их и путь сменился бы.
 */
export function apiPath(
  strings: TemplateStringsArray,
  ...values: ReadonlyArray<string | number>
): string {
  return strings.reduce(
    (path, part, index) => path + segment(values[index - 1]) + part,
  );
}

function segment(value: string | number | undefined): string {
  const text = String(value);
  if (value === undefined || text === "" || text === "." || text === "..")
    throw new TypeError(`Недопустимый сегмент пути: ${JSON.stringify(value)}`);
  return encodeURIComponent(text);
}
