import { isPlainObject } from "@software-factory/core";

const typeOf = (value: unknown) =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : Number.isInteger(value)
        ? "integer"
        : typeof value;

/**
 * Checks a value against the part of JSON Schema that a Spec may use, and
 * says the first difference in words. An unknown keyword is a difference:
 * ignoring it would approve what nobody checked.
 */
export function matchesSchema(
  value: unknown,
  schema: Record<string, unknown>,
  at = "resposta",
): string | null {
  const known = ["type", "required", "properties", "items", "enum"];
  const unknown = Object.keys(schema).find((key) => !known.includes(key));
  if (unknown) return `${at}: a Spec usa ${unknown}, que o QA não confere`;
  const type = typeOf(value);
  const wanted = schema.type === undefined ? [] : [schema.type].flat();
  if (
    wanted.length > 0 &&
    !wanted.includes(type) &&
    !(type === "integer" && wanted.includes("number"))
  )
    return `${at}: é ${type}, a Spec prevê ${wanted.join(" ou ")}`;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value))
    return `${at}: ${JSON.stringify(value)} não está entre os valores previstos`;
  if (isPlainObject(value)) {
    for (const key of (schema.required as string[] | undefined) ?? [])
      if (!Object.hasOwn(value, key)) return `${at}: falta ${key}`;
    for (const [key, child] of Object.entries(
      (schema.properties as Record<string, unknown> | undefined) ?? {},
    )) {
      if (!Object.hasOwn(value, key) || !isPlainObject(child)) continue;
      const problem = matchesSchema(value[key], child, `${at}.${key}`);
      if (problem) return problem;
    }
  }
  if (Array.isArray(value) && isPlainObject(schema.items))
    for (const [index, item] of value.entries()) {
      const problem = matchesSchema(item, schema.items, `${at}[${index}]`);
      if (problem) return problem;
    }
  return null;
}
