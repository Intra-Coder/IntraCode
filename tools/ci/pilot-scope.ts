/**
 * Prints `pilot=false` when a pull request only changes files that the pilot
 * can never read, and `pilot=true` for everything else.
 *
 *   bun tools/ci/pilot-scope.ts >> "$GITHUB_OUTPUT"
 */
import { execFileSync } from "node:child_process";

/** AGENTS.md and the skills stay out: a Run reads them from its worktree. */
const PROSE = /^(docs\/.+\.(md|txt)|(README|PRD|GLOSSARY)\.md)$/;

export const needsPilot = (files: string[]) =>
  files.length === 0 || files.some((file) => !PROSE.test(file));

if (import.meta.main) {
  // GitHub checks out the merge of the pull request: its first parent is the
  // base. Without renames, a file moved into docs/ still shows its old path.
  const changed = () =>
    execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD"],
      { encoding: "utf8" },
    )
      .split("\0")
      .filter(Boolean);
  const pullRequest = process.env.GITHUB_EVENT_NAME === "pull_request";
  console.log(`pilot=${!pullRequest || needsPilot(changed())}`);
}
