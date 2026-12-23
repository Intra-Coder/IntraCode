import { execFileSync } from "node:child_process";

/** Diffs of generated files and lockfiles easily exceed Node's 1 MiB default. */
export const GIT_MAX_BUFFER = 256 * 1024 * 1024;

/**
 * The worktree holds what the agent wrote. A project that keeps its hooks in
 * the repository would otherwise execute them here, with the Runner's
 * credentials; verification commands are the place for project checks.
 */
const UNTRUSTED_WORKTREE = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
];

export function runGit(args: string[], cwd: string): string {
  return execFileSync("git", [...UNTRUSTED_WORKTREE, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: GIT_MAX_BUFFER,
  });
}
