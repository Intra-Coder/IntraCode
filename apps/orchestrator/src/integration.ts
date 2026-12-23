import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  isGitCommitSha,
  redactSensitiveText,
  type OperationCleanupAudit,
} from "@software-factory/core";
import type {
  FactoryStore,
  ProjectRecord,
  RunIntegrationIntentRecord,
} from "@software-factory/store";

export interface IntegrationExecutionInput {
  project: ProjectRecord;
  branch: string;
  baseCommit: string;
  evaluatedCommit: string;
  candidateRefs?: readonly string[];
  knownSecrets?: readonly (string | null | undefined)[];
  onWorkspaceCreated?: (workspacePath: string) => Promise<void> | void;
}

export interface IntegrationExecutionResult {
  integratedCommit: string;
  alreadyIntegrated: boolean;
  mergeCommit: string | null;
  cleanup: OperationCleanupAudit;
  workspacePath?: string | null;
}

export type IntegrationExecutor = (
  input: IntegrationExecutionInput,
) => Promise<IntegrationExecutionResult> | IntegrationExecutionResult;

export class IntegrationExecutionError extends Error {
  readonly reason: string;
  readonly cleanup: OperationCleanupAudit;
  workspacePath: string | null;

  constructor(
    reason: string,
    message: string,
    cleanup: OperationCleanupAudit = {
      required: true,
      status: "failed",
      actions: [],
    },
    workspacePath: string | null = null,
  ) {
    super(message);
    this.name = "IntegrationExecutionError";
    this.reason = reason;
    this.cleanup = cleanup;
    this.workspacePath = workspacePath;
  }
}

function gitResult(cwd: string, args: string[]) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function git(cwd: string, args: string[]): string {
  const result = gitResult(cwd, args);
  if (result.status !== 0)
    throw new Error(
      `git ${args[0] ?? ""} failed: ${(result.stderr ?? "").trim()}`,
    );
  return (result.stdout ?? "").trim();
}

function hasCommit(cwd: string, commit: string): boolean {
  return (
    gitResult(cwd, ["cat-file", "-e", `${commit}^{commit}`]).status === 0
  );
}

function resolveRemote(project: ProjectRecord): string {
  const configured =
    typeof project.gitRemote === "string" ? project.gitRemote.trim() : "";
  if (configured && configured !== "local") return configured;
  if (!project.repoPath) return "";
  const origin = gitResult(project.repoPath, [
    "remote",
    "get-url",
    "origin",
  ]);
  const url =
    origin.status === 0 && typeof origin.stdout === "string"
      ? origin.stdout.trim()
      : "";
  return url || project.repoPath;
}

function parseRemoteHead(output: string, branch: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [sha, ref] = trimmed.split(/\s+/);
    if (ref === `refs/heads/${branch}` && isGitCommitSha(sha)) return sha;
  }
  return null;
}

/**
 * Integrates the approved commit into the destination branch using an isolated
 * temporary clone outside the consumer checkout. The merge is only accepted on
 * the exact validated base commit, pushed to the configured remote, verified
 * there, and the temporary workspace is always removed.
 */
export async function executeIsolatedIntegration(
  input: IntegrationExecutionInput,
): Promise<IntegrationExecutionResult> {
  const secrets = input.knownSecrets ?? [];
  const cleanup: OperationCleanupAudit = {
    required: true,
    status: "pending",
    actions: [],
  };
  if (!input.project.repoPath)
    throw new IntegrationExecutionError(
      "repository-unavailable",
      "project repository path is not configured",
      cleanup,
    );
  if (!isGitCommitSha(input.baseCommit))
    throw new IntegrationExecutionError(
      "base-invalid",
      "validated base commit is required",
      cleanup,
    );
  if (!isGitCommitSha(input.evaluatedCommit))
    throw new IntegrationExecutionError(
      "evaluated-commit-invalid",
      "approved evaluated commit is required",
      cleanup,
    );
  const remote = resolveRemote(input.project);
  if (!remote)
    throw new IntegrationExecutionError(
      "remote-unavailable",
      "project git remote is not configured",
      cleanup,
    );
  const tempRoot = mkdtempSync(join(os.tmpdir(), "sf-integration-"));
  const workspace = join(tempRoot, "worktree");
  try {
    if (input.onWorkspaceCreated) await input.onWorkspaceCreated(tempRoot);
    const clone = gitResult(tempRoot, [
      "clone",
      "--quiet",
      "--shared",
      "--no-checkout",
      input.project.repoPath,
      workspace,
    ]);
    if (clone.status !== 0)
      throw new IntegrationExecutionError(
        "repository-unavailable",
        redactSensitiveText(
          `could not read project repository: ${(clone.stderr ?? "").trim() || clone.status}`,
          secrets,
        ),
        cleanup,
      );
    const fetch = gitResult(workspace, [
      "fetch",
      "--quiet",
      remote,
      `refs/heads/${input.branch}`,
    ]);
    if (fetch.status !== 0)
      throw new IntegrationExecutionError(
        "branch-unavailable",
        redactSensitiveText(
          `could not fetch destination branch ${input.branch}: ${(fetch.stderr ?? "").trim() || fetch.status}`,
          secrets,
        ),
        cleanup,
      );
    const branchHead = git(workspace, ["rev-parse", "FETCH_HEAD"]);
    if (!isGitCommitSha(branchHead))
      throw new IntegrationExecutionError(
        "branch-unavailable",
        `destination branch ${input.branch} has no commit`,
        cleanup,
      );
    if (branchHead !== input.baseCommit)
      throw new IntegrationExecutionError(
        "base-advanced",
        `destination branch ${input.branch} advanced beyond the validated base`,
        cleanup,
      );
    git(workspace, ["checkout", "--quiet", "-B", input.branch, branchHead]);
    if (!hasCommit(workspace, input.evaluatedCommit)) {
      for (const ref of input.candidateRefs ?? []) {
        const candidateFetch = gitResult(workspace, [
          "fetch",
          "--quiet",
          remote,
          ref,
        ]);
        if (candidateFetch.status === 0 && hasCommit(workspace, input.evaluatedCommit))
          break;
      }
    }
    if (!hasCommit(workspace, input.evaluatedCommit))
      throw new IntegrationExecutionError(
        "evaluated-commit-unavailable",
        "approved commit is not available in the project repository",
        cleanup,
      );
    const ancestor = gitResult(workspace, [
      "merge-base",
      "--is-ancestor",
      input.evaluatedCommit,
      branchHead,
    ]);
    if (ancestor.status !== 0 && ancestor.status !== 1)
      throw new IntegrationExecutionError(
        "history-unavailable",
        "could not compare approved commit with destination branch",
        cleanup,
      );
    let alreadyIntegrated = ancestor.status === 0;
    let integratedCommit = branchHead;
    let mergeCommit: string | null = null;
    if (!alreadyIntegrated) {
      const merge = gitResult(workspace, [
        "-c",
        "user.name=IntraCode",
        "-c",
        "user.email=factory@software-factory.invalid",
        "merge",
        "--quiet",
        "--no-ff",
        "--no-edit",
        "-m",
        `Merge ${input.evaluatedCommit.slice(0, 12)} into ${input.branch}`,
        input.evaluatedCommit,
      ]);
      if (merge.status !== 0) {
        gitResult(workspace, ["merge", "--abort"]);
        throw new IntegrationExecutionError(
          "merge-conflict",
          redactSensitiveText(
            `could not merge approved commit into ${input.branch}: ${(merge.stderr ?? "").trim() || merge.stdout?.trim() || merge.status}`,
            secrets,
          ),
          cleanup,
        );
      }
      integratedCommit = git(workspace, ["rev-parse", "HEAD"]);
      mergeCommit = integratedCommit;
    }
    const push = gitResult(workspace, [
      "push",
      "--quiet",
      remote,
      `HEAD:refs/heads/${input.branch}`,
    ]);
    if (push.status !== 0)
      throw new IntegrationExecutionError(
        "push-rejected",
        redactSensitiveText(
          `could not push integration to ${input.branch}: ${(push.stderr ?? "").trim() || push.status}`,
          secrets,
        ),
        cleanup,
      );
    const lsRemote = gitResult(workspace, [
      "ls-remote",
      remote,
      `refs/heads/${input.branch}`,
    ]);
    const remoteHead =
      lsRemote.status === 0 && typeof lsRemote.stdout === "string"
        ? parseRemoteHead(lsRemote.stdout, input.branch)
        : null;
    if (remoteHead !== integratedCommit)
      throw new IntegrationExecutionError(
        "push-verification-failed",
        `remote ${input.branch} does not match persisted integration commit`,
        cleanup,
      );
    return {
      integratedCommit,
      alreadyIntegrated,
      mergeCommit,
      cleanup,
      workspacePath: tempRoot,
    };
  } catch (error) {
    if (error instanceof IntegrationExecutionError) {
      error.workspacePath = tempRoot;
      throw error;
    }
    throw new IntegrationExecutionError(
      "integration-failed",
      redactSensitiveText(
        error instanceof Error ? error.message : String(error),
        secrets,
      ),
      cleanup,
      tempRoot,
    );
  } finally {
    try {
      rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // Cleanup best effort; status reflects actual removal below.
    }
    const removed = !existsSync(tempRoot);
    cleanup.status = removed ? "completed" : "failed";
    cleanup.actions = [
      removed
        ? "removed isolated integration workspace"
        : "remove isolated integration workspace failed",
    ];
  }
}

export async function defaultIntegrationExecutor(
  input: IntegrationExecutionInput,
): Promise<IntegrationExecutionResult> {
  return executeIsolatedIntegration(input);
}

function isOwnedIntegrationWorkspacePath(workspacePath: string): boolean {
  const resolved = resolve(workspacePath);
  const parent = resolve(os.tmpdir());
  if (resolve(dirname(resolved)) !== parent) return false;
  return basename(resolved).startsWith("sf-integration-");
}

export interface IntegrationWorkspaceReconciliationResult {
  checked: number;
  cleaned: number;
  pending: number;
  failed: number;
  intents: RunIntegrationIntentRecord[];
}

export async function reconcileIntegrationWorkspaces(
  store: FactoryStore,
): Promise<IntegrationWorkspaceReconciliationResult> {
  const candidate = store as FactoryStore & {
    listPendingIntegrationCleanups?: () => Promise<
      RunIntegrationIntentRecord[]
    >;
    listRunIntegrationIntents?: (options?: {
      pendingCleanup?: boolean;
    }) => Promise<RunIntegrationIntentRecord[]>;
  };
  const intents =
    typeof candidate.listPendingIntegrationCleanups === "function"
      ? await candidate.listPendingIntegrationCleanups()
      : typeof candidate.listRunIntegrationIntents === "function"
        ? await candidate.listRunIntegrationIntents({ pendingCleanup: true })
        : [];
  let cleaned = 0;
  let pending = 0;
  let failed = 0;
  for (const intent of intents) {
    if (!intent.workspacePath) {
      if (intent.status === "pending") {
        cleaned += 1;
        await candidate.finishRunIntegrationIntent?.(intent.operationId, {
          status: "failed",
          error: "interrupted before integration workspace creation",
          cleanup: {
            required: true,
            status: "completed",
            actions: ["no integration workspace registered"],
          },
        });
      } else {
        failed += 1;
      }
      continue;
    }
    if (!isOwnedIntegrationWorkspacePath(intent.workspacePath)) {
      failed += 1;
      continue;
    }
    try {
      rmSync(intent.workspacePath, { recursive: true, force: true });
    } catch {
      // Retried on the next reconciliation cycle.
    }
    if (!existsSync(intent.workspacePath)) {
      cleaned += 1;
      await candidate.markRunIntegrationIntentCleanupCompleted?.(
        intent.operationId,
        "reconciled pending isolated integration workspace removal",
      );
      if (intent.status === "pending") {
        await candidate.finishRunIntegrationIntent?.(intent.operationId, {
          status: "failed",
          error: "interrupted before durable integration record",
          cleanup: {
            required: true,
            status: "completed",
            actions: ["reconciled pending isolated integration workspace removal"],
          },
        });
      }
    } else {
      failed += 1;
      if (intent.status === "pending") {
        await candidate.finishRunIntegrationIntent?.(intent.operationId, {
          status: "failed",
          error: "integration interrupted before workspace cleanup completed",
          cleanup: {
            required: true,
            status: "failed",
            actions: ["remove isolated integration workspace failed; retry pending"],
          },
        });
      }
    }
  }
  return { checked: intents.length, cleaned, pending, failed, intents };
}

export function candidateRefsForRun(input: {
  runId: string;
  branchOwnerRunId?: string | null;
}): string[] {
  const refs = [`refs/heads/factory/run/${input.runId}`];
  if (
    input.branchOwnerRunId &&
    input.branchOwnerRunId !== input.runId
  )
    refs.push(`refs/heads/factory/run/${input.branchOwnerRunId}`);
  return refs;
}
