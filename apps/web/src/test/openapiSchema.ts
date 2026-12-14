import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Минимальная проверка значения по схеме из docs/openapi.json.
// Поддерживает только конструкции, которые есть в Session, Profile и Error:
// $ref, type (object, string, boolean), properties, required,
// additionalProperties: false и enum. Это не полный JSON Schema.

type Schema = {
  $ref?: string;
  type?: "object" | "string" | "boolean";
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  enum?: unknown[];
};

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
  if (schema.enum && !schema.enum.includes(value))
    return [`${path}: значение ${String(value)} вне enum`];
  if (schema.type === "string" || schema.type === "boolean")
    return typeof value === schema.type
      ? []
      : [`${path}: ожидался ${schema.type}`];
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
