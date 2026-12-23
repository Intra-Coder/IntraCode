import { spawnSync } from "node:child_process";
import { isGitCommitSha } from "@software-factory/core";
import type { PullRequestFile } from "@software-factory/github";

const MAX_DIFF_BYTES = 4 * 1024 * 1024;
const MAX_PATCH_LENGTH = 200_000;

/**
 * Reads what a delivery changed from the project's own objects. It returns null
 * when the commits are not there, and never fetches: this checkout belongs to
 * the consumer project.
 */
export function readCommitDiff(
  repoPath: string,
  baseCommit: unknown,
  commit: unknown,
): PullRequestFile[] | null {
  if (!isGitCommitSha(baseCommit) || !isGitCommitSha(commit)) return null;
  const result = spawnSync(
    "git",
    [
      "-C",
      repoPath,
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      `${baseCommit}..${commit}`,
      "--",
    ],
    {
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: MAX_DIFF_BYTES,
      env: { PATH: process.env.PATH, GIT_OPTIONAL_LOCKS: "0" },
    },
  );
  if (result.status !== 0) return null;
  return result.stdout
    .split(/^(?=diff --git )/m)
    .filter(Boolean)
    .map((section) => {
      const start = section.search(/^@@ /m);
      const patch = start < 0 ? null : section.slice(start);
      const count = (sign: string) =>
        patch?.split("\n").filter((line) => line.startsWith(sign)).length ?? 0;
      return {
        path:
          /^\+\+\+ b\/(.+)$/m.exec(section)?.[1] ??
          /^diff --git a\/.+ b\/(.+)$/m.exec(section)?.[1] ??
          "?",
        additions: count("+"),
        deletions: count("-"),
        patch:
          patch && patch.length <= MAX_PATCH_LENGTH ? patch.trimEnd() : null,
      };
    });
}
