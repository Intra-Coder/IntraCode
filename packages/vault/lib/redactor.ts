const MASK = "[oculto]";
const NAMED: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

const escapePattern = (value: string) =>
  value.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** A character as itself or as a URL, HTML or JSON text would write it. */
function written(character: string): string {
  const code = character.codePointAt(0)!;
  const percent = [...Buffer.from(character)]
    .map((byte) => `%${byte.toString(16).padStart(2, "0")}`)
    .join("");
  const short = JSON.stringify(character).slice(1, -1);
  const forms = [
    character,
    percent,
    `&#${code};`,
    `&#x${code.toString(16)};`,
    NAMED[character],
    character === " " ? "+" : undefined,
    character === "/" ? "\\/" : short,
    `\\u${code.toString(16).padStart(4, "0")}`,
  ].filter((form): form is string => form !== undefined);
  return `(?:${[...new Set(forms)]
    .sort((left, right) => right.length - left.length)
    .map(escapePattern)
    .join("|")})`;
}

/**
 * The base64 of a longer text that contains the value, as in a Basic header.
 * The value starts at one of three positions, and the characters at its edges
 * also depend on the neighbours, so only the middle identifies it.
 */
function insideBase64(value: string): string[] {
  const bytes = Buffer.from(value);
  return [0, 1, 2]
    .map((offset) =>
      Buffer.concat([Buffer.alloc(offset), bytes])
        .toString("base64")
        .slice(
          Math.ceil((offset * 8) / 6),
          Math.floor(((offset + bytes.length) * 8) / 6),
        ),
    )
    .filter((form) => form.length >= 6)
    .flatMap((form) => [
      form,
      form.replaceAll("+", "-").replaceAll("/", "_"),
    ]);
}

/** Removes the values from a text, also when they were encoded. */
export function createSecretRedactor(
  values: readonly string[],
): (text: string) => string {
  const known = [...new Set(values.filter(Boolean))].sort(
    (left, right) => right.length - left.length,
  );
  if (known.length === 0) return (text) => text;
  const pattern = new RegExp(
    known
      .flatMap((value) => [
        [...value].map(written).join(""),
        Buffer.from(value).toString("hex"),
        ...insideBase64(value).map(escapePattern),
      ])
      .join("|"),
    "gi",
  );
  return (text) => text.replace(pattern, MASK);
}
