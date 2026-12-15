import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Минимальная проверка значения по схеме из docs/openapi.json.
// Поддерживает только конструкции, которые есть в Session, Profile, Error,
// Categories, Interests и Post: $ref, type (object, array, string, boolean,
// integer), properties, required, additionalProperties: false, enum,
// minLength, maxLength, minimum, items, minItems, uniqueItems, nullable и
// format uuid и date-time.
// Это не полный JSON Schema: незнакомое ключевое слово или формат — ошибка.

type Schema = {
  $ref?: string;
  type?: "object" | "array" | "string" | "boolean" | "integer";
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  enum?: unknown[];
  format?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  items?: Schema;
  minItems?: number;
  uniqueItems?: boolean;
  nullable?: boolean;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// RFC 3339: дата, время и обязательный часовой пояс.
const dateTime =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function formatError(format: string, value: string, path: string): string[] {
  if (format === "uuid")
    return uuid.test(value) ? [] : [`${path}: ожидался uuid`];
  if (format === "date-time")
    return dateTime.test(value) && !Number.isNaN(Date.parse(value))
      ? []
      : [`${path}: ожидался date-time`];
  return [`${path}: проверяльщик не поддерживает format ${format}`];
}

const here = dirname(fileURLToPath(import.meta.url));
export const openapi = JSON.parse(
  readFileSync(join(here, "../../../../docs/openapi.json"), "utf8"),
) as {
  components: {
    schemas: Record<string, Schema>;
    responses: Record<
      string,
      { content: { "application/json": { example: unknown } } }
    >;
  };
};

const supported = new Set([
  "$ref",
  "type",
  "properties",
  "required",
  "additionalProperties",
  "enum",
  "example",
  "format",
  "description",
  "minLength",
  "maxLength",
  "minimum",
  "items",
  "minItems",
  "uniqueItems",
  "nullable",
]);

function check(schema: Schema, value: unknown, path: string): string[] {
  const unknownKeys = Object.keys(schema).filter((key) => !supported.has(key));
  if (unknownKeys.length)
    return [`${path}: проверяльщик не поддерживает ${unknownKeys.join(", ")}`];
  if (schema.$ref) {
    const name = schema.$ref.replace("#/components/schemas/", "");
    const target = openapi.components.schemas[name];
    return target ? check(target, value, path) : [`${path}: нет схемы ${name}`];
  }
  if (value === null)
    return schema.nullable ? [] : [`${path}: null без nullable`];
  if (schema.enum && !schema.enum.includes(value))
    return [`${path}: значение ${String(value)} вне enum`];
  if (schema.type === "string" || schema.type === "boolean") {
    if (typeof value !== schema.type)
      return [`${path}: ожидался ${schema.type}`];
    // Длина в JSON Schema — в символах Unicode (кодовых точках).
    const length = typeof value === "string" ? [...value].length : 0;
    if (schema.minLength !== undefined && length < schema.minLength)
      return [`${path}: короче ${schema.minLength}`];
    if (schema.maxLength !== undefined && length > schema.maxLength)
      return [`${path}: длиннее ${schema.maxLength}`];
    return schema.format && typeof value === "string"
      ? formatError(schema.format, value, path)
      : [];
  }
  if (schema.type === "integer") {
    if (!Number.isInteger(value)) return [`${path}: ожидался integer`];
    return schema.minimum !== undefined && (value as number) < schema.minimum
      ? [`${path}: меньше ${schema.minimum}`]
      : [];
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return [`${path}: ожидался array`];
    const errors = value.flatMap((item, index) =>
      schema.items ? check(schema.items, item, `${path}[${index}]`) : [],
    );
    if (schema.minItems !== undefined && value.length < schema.minItems)
      errors.push(`${path}: меньше ${schema.minItems} элементов`);
    if (
      schema.uniqueItems &&
      new Set(value.map((item) => JSON.stringify(item))).size !== value.length
    )
      errors.push(`${path}: повторяющиеся элементы`);
    return errors;
  }
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return [`${path}: ожидался object`];
    const record = value as Record<string, unknown>;
    const errors: string[] = [];
    for (const key of schema.required ?? [])
      if (!(key in record)) errors.push(`${path}.${key}: обязательное поле`);
    for (const [key, item] of Object.entries(record)) {
      const property = schema.properties?.[key];
      if (property) errors.push(...check(property, item, `${path}.${key}`));
      else if (schema.additionalProperties === false)
        errors.push(`${path}.${key}: лишнее поле`);
    }
    return errors;
  }
  return [`${path}: схема без поддерживаемого type`];
}

/** Ошибки соответствия значения схеме components.schemas[name]; пустой массив — соответствует. */
export function schemaErrors(name: string, value: unknown): string[] {
  const schema = openapi.components.schemas[name];
  if (!schema) return [`схема ${name} не найдена`];
  return check(schema, value, name);
}

/** Пример тела ошибки из components.responses (E400, E401, …). */
export function errorExample(status: number): unknown {
  return openapi.components.responses[`E${status}`]?.content["application/json"]
    .example;
}
