type Fields = Record<string, unknown>;

/** Copies the named fields only, so that a new one never reaches the agent. */
export const pick = (from: unknown, ...names: string[]): Fields =>
  Object.fromEntries(
    names.flatMap((name) => {
      const value = (from as Fields | null | undefined)?.[name];
      return value === undefined || value === null ? [] : [[name, value]];
    }),
  );

/** The entries of a list that may be inside `key`. */
export const list = (body: unknown, key?: string): unknown[] => {
  const found = key ? (body as Fields | null)?.[key] : body;
  return Array.isArray(found) ? found : [];
};

/** A query without the parameters that were left out. */
export const query = (values: Record<string, string | undefined>): string =>
  new URLSearchParams(
    Object.entries(values).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  ).toString();
