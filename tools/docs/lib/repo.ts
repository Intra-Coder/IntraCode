import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

export function listTrackedMarkdown(repoRoot = REPO_ROOT): string[] {
  const result = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.md"],
    { cwd: repoRoot, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(
      `git ls-files failed (${result.status}): ${result.stderr || result.stdout}`,
    );
  }
  return result.stdout
    .split("\0")
    .filter((file) => file.length > 0)
    .sort();
}

export function readRepoFile(relPath: string, repoRoot = REPO_ROOT): string {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf8");
}

export function formatError(
  file: string,
  line: number | null | undefined,
  message: string,
): string {
  return line == null ? `${file}: ${message}` : `${file}:${line}: ${message}`;
}
