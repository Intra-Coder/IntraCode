import { isDeepStrictEqual } from "node:util";

/**
 * Equal as JSON values. PostgreSQL reorders the keys of a stored `jsonb`, so
 * comparing the serialized text would call an untouched value different.
 */
export function sameJson(left: unknown, right: unknown): boolean {
  const plain = (value: unknown) =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  return isDeepStrictEqual(plain(left), plain(right));
}
