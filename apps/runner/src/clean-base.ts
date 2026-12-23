import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import type { CleanBaseProof } from "@software-factory/core";
import { RunnerClientError, type RunnerClient } from "./client";
import { runGit } from "./git";

const ATTEMPTS = 3;
const FETCH_TIMEOUT_MS = 60_000;

export type CleanBaseOutcome =
  | { ok: true; proof: CleanBaseProof }
  | { ok: false; reason: string };

/** Fetches without blocking the event loop, so leases keep being renewed. */
function fetchBase(
  repoPath: string,
  gitRemote: string,
  baseBranch: string,
  liveness: { onProgress: () => void; progressIntervalMs: number },
): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setInterval(liveness.onProgress, liveness.progressIntervalMs);
    execFile(
      "git",
      [
        "-C",
        repoPath,
        "fetch",
        "--quiet",
        "--no-tags",
        gitRemote,
        `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`,
      ],
      {
        timeout: FETCH_TIMEOUT_MS,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
      (error) => {
        clearInterval(timer);
        resolve(error === null);
      },
    );
  });
}

function revision(repoPath: string, spec: string): string {
  return runGit(["rev-parse", "--verify", spec], repoPath).trim();
}

/**
 * Brings the project's remote-tracking base up to date and asks the
 * Orchestrator for the proof a new write Run needs. Touches neither the
 * project checkout nor its branches and creates no runtime.
 */
export async function attestCleanBase(input: {
  client: RunnerClient;
  url: string;
  identity: Record<string, unknown>;
  repoPath: string;
  gitRemote: string;
  baseBranch: string;
  runRoot: string;
  onProgress: () => void;
  progressIntervalMs: number;
}): Promise<CleanBaseOutcome> {
  const remote = input.gitRemote.trim();
  const baseRef = `refs/remotes/origin/${input.baseBranch}`;
  let reason = "base unavailable";
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (
      remote &&
      remote !== "local" &&
      !(await fetchBase(input.repoPath, remote, input.baseBranch, input))
    ) {
      reason = "base fetch failed";
      continue;
    }
    let attestation: Record<string, unknown>;
    try {
      const baseCommit = revision(input.repoPath, `${baseRef}^{commit}`);
      attestation = {
        baseRef,
        baseCommit,
        tree: revision(input.repoPath, `${baseCommit}^{tree}`),
        clean: !existsSync(input.runRoot),
      };
    } catch {
      return { ok: false, reason: "base unavailable" };
    }
    try {
      const response = await input.client.post<{ proof: CleanBaseProof }>(
        `${input.url}/clean-base`,
        { ...input.identity, attestation },
      );
      return { ok: true, proof: response.proof };
    } catch (error) {
      if (!(error instanceof RunnerClientError) || error.status !== 422)
        throw error;
      reason = error.message;
      // The base may have advanced between the fetch and the check.
      if (!reason.includes("base-mismatch")) break;
    }
  }
  return { ok: false, reason };
}

/** Refuses a worktree that is not exactly the attested base. */
export function assertCleanBaseWorktree(
  worktreePath: string,
  proof: CleanBaseProof,
): void {
  if (
    revision(worktreePath, "HEAD^{commit}") !== proof.baseCommit ||
    revision(worktreePath, "HEAD^{tree}") !== proof.tree ||
    runGit(
      ["status", "--porcelain", "--untracked-files=all"],
      worktreePath,
    ).trim() !== ""
  )
    throw new Error("worktree differs from the clean base proof");
}
