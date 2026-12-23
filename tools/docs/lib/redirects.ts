export interface RedirectsFile {
  pages: Record<string, string>;
  anchors: Record<string, string>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

export function parseRedirects(content: string): {
  value: RedirectsFile | null;
  errors: string[];
} {
  const errors: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    return {
      value: null,
      errors: [
        `invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  if (!isPlainObject(parsed)) {
    return {
      value: null,
      errors: ['shape must be { "pages": {...}, "anchors": {...} }'],
    };
  }
  for (const key of Object.keys(parsed)) {
    if (key !== "pages" && key !== "anchors") {
      errors.push(`unexpected top-level key "${key}"`);
    }
  }
  const result: RedirectsFile = { pages: {}, anchors: {} };
  for (const bucket of ["pages", "anchors"] as const) {
    const value = parsed[bucket];
    if (!isPlainObject(value)) {
      errors.push(`"${bucket}" must be an object of string -> string`);
      continue;
    }
    for (const [key, target] of Object.entries(value)) {
      if (typeof target !== "string" || target.length === 0) {
        errors.push(
          `"${bucket}" entry "${key}" must be a non-empty string target`,
        );
        continue;
      }
      result[bucket][key] = target;
    }
  }
  return { value: errors.length > 0 ? null : result, errors };
}

export function validateRedirectTargets(
  redirects: RedirectsFile,
  urlSet: Set<string>,
): string[] {
  const errors: string[] = [];
  const pageSet = new Set(
    [...urlSet].filter((url) => !url.includes("#")),
  );
  for (const [key, target] of Object.entries(redirects.pages)) {
    if (key.includes("#")) {
      errors.push(
        `page redirect key "${key}" must be a page path without "#"`,
      );
    }
    if (target.includes("#") || !pageSet.has(target)) {
      errors.push(
        `page redirect "${key}" target "${target}" is not an existing page URL`,
      );
    }
  }
  for (const [key, target] of Object.entries(redirects.anchors)) {
    if (!key.includes("#")) {
      errors.push(
        `anchor redirect key "${key}" must be a "path#anchor" URL`,
      );
    }
    if (!target.includes("#") || !urlSet.has(target)) {
      errors.push(
        `anchor redirect "${key}" target "${target}" is not an existing anchored URL`,
      );
    }
  }
  return errors;
}
