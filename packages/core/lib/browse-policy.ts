import { isPlainObject } from "./context";

/** What a project lets an agent do in a browser. */
export interface BrowsePolicy {
  /** Every request the pages make must go to one of these origins. */
  origins: string[];
  /**
   * Starts the project's application from the worktree. `{port}` in both
   * fields becomes a free port, so Runs of one machine do not collide.
   */
  serve: { command: string; url: string } | null;
  /** Where a write Task may save what it found as Playwright tests. */
  testDir: string | null;
}

export type BrowsePolicyResult =
  { ok: true; browse: BrowsePolicy | null } | { ok: false; errors: string[] };

function originOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.replaceAll("{port}", "1"));
    return ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

/** Reads `policy.browse`. A project without it gives agents no browser. */
export function parseBrowsePolicy(
  policy: Record<string, unknown>,
): BrowsePolicyResult {
  const raw = policy.browse;
  if (raw === undefined || raw === null) return { ok: true, browse: null };
  if (!isPlainObject(raw))
    return { ok: false, errors: ["browse must be an object"] };
  const errors: string[] = [];
  const unknown = Object.keys(raw).filter(
    (key) => !["origins", "serve", "testDir"].includes(key),
  );
  if (unknown.length > 0)
    errors.push(`browse has unknown fields: ${unknown.join(", ")}`);

  const origins: string[] = [];
  if (raw.origins !== undefined && !Array.isArray(raw.origins))
    errors.push("browse.origins must be an array");
  for (const entry of Array.isArray(raw.origins) ? raw.origins : []) {
    const origin = originOf(entry);
    if (origin && origin === String(entry).replace(/\/$/, ""))
      origins.push(origin);
    else
      errors.push(
        "browse.origins must list origins such as https://staging.example.com",
      );
  }

  let serve: BrowsePolicy["serve"] = null;
  if (raw.serve !== undefined && raw.serve !== null) {
    const { command, url } = isPlainObject(raw.serve) ? raw.serve : {};
    const host = originOf(url) && new URL(originOf(url)!).hostname;
    if (typeof command !== "string" || !command.trim())
      errors.push("browse.serve.command must be a command");
    else if (!["localhost", "127.0.0.1"].includes(host ?? ""))
      errors.push("browse.serve.url must be a localhost address");
    else serve = { command: command.trim(), url: String(url) };
  }
  if (origins.length === 0 && !serve)
    errors.push("browse needs serve or at least one origin");

  const { testDir = null } = raw;
  if (
    testDir !== null &&
    (typeof testDir !== "string" ||
      !/^[\w.-]+(\/[\w.-]+)*$/.test(testDir) ||
      testDir.split("/").some((part) => part === ".." || part === ".git"))
  )
    errors.push("browse.testDir must be a directory inside the repository");

  return errors.length > 0
    ? { ok: false, errors: [...new Set(errors)] }
    : {
        ok: true,
        browse: { origins, serve, testDir: testDir as string | null },
      };
}
