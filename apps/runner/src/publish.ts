import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import {
  REPOSITORY_NAME_PATTERN,
  evaluatePublicationPolicy,
  isRunOwnedBranch,
  redactSensitiveText,
  runPublicationBranch,
  type CodeDeliveryContract,
  type TaskKind,
} from "@software-factory/core";
import {
  renderDraftPullRequest,
  type GitHubPullRequest,
  type GitHubPullRequestAdapter,
} from "@software-factory/github";
import { RunnerClientError, type RunnerClient } from "./client";

const COMMIT_PATTERN = /^[a-f0-9]{40}$/;

export interface RunPublicationView {
  runId: string;
  projectId: string;
  repository: string | null;
  branch: string;
  branchOwnerRunId?: string | null;
  baseBranch: string;
  baseSha: string;
  commitSha: string;
  status: string;
  remoteCommitSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  forcePush: boolean;
  reason: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublishRunInput {
  runId: string;
  projectId: string;
  task: TaskKind;
  repository: string | null;
  gitRemote: string;
  baseBranch: string;
  baseSha: string;
  commitSha: string;
  branch?: string;
  branchOwnerRunId?: string;
  rework?: {
    reviewRunId: string;
    sourceRunId: string;
    attempt: number;
    maxAttempts: number;
    findingsCount: number;
  } | null;
  worktreePath: string;
  runRoot: string;
  policy: Record<string, unknown>;
  issue?: {
    repository?: string | null;
    number?: number | null;
    id?: string | null;
  } | null;
  ticketRef?: string;
  delivery: CodeDeliveryContract;
  report: string;
  orchestratorUrl: string;
  runnerId: string;
  client: RunnerClient;
  github: GitHubPullRequestAdapter;
  knownSecrets?: readonly (string | null | undefined)[];
  env?: NodeJS.ProcessEnv;
}

export interface PublicationSuccess {
  ok: true;
  publication: RunPublicationView;
  branch: string;
  commitSha: string;
  remoteCommitSha: string;
  prNumber: number;
  prUrl: string;
  created: boolean;
  updated: boolean;
}

export interface PublicationFailure {
  ok: false;
  reason: string;
  error: string;
  branch: string;
  refused: boolean;
  publication?: RunPublicationView | null;
}

export type PublishResult = PublicationSuccess | PublicationFailure;

function git(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): { status: number | null; stdout: string; stderr: string; error?: Error } {
  const result = spawnSync("git", args, {
    cwd,
    env: { ...env, GIT_TERMINAL_PROMPT: "0" },
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    ...(result.error ? { error: result.error } : {}),
  };
}

function gitOutput(args: string[], cwd: string, env: NodeJS.ProcessEnv): string | null {
  const result = git(args, cwd, env);
  if (result.status !== 0) return null;
  return result.stdout.trim();
}

function remoteBranchSha(
  remote: string,
  branch: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): { ok: true; sha: string | null } | { ok: false; error: string } {
  const result = git(
    ["ls-remote", remote, `refs/heads/${branch}`],
    cwd,
    env,
  );
  if (result.error) return { ok: false, error: result.error.message };
  if (result.status !== 0)
    return {
      ok: false,
      error: (result.stderr || result.stdout || "git ls-remote failed").trim(),
    };
  const line = result.stdout.split(/\r?\n/).find((entry) => entry.trim());
  if (!line) return { ok: true, sha: null };
  const sha = line.split(/\s+/)[0]?.trim().toLowerCase() ?? "";
  if (!COMMIT_PATTERN.test(sha))
    return { ok: false, error: "git ls-remote returned invalid commit" };
  return { ok: true, sha };
}

function worktreeIsClean(
  worktreePath: string,
  commitSha: string,
  env: NodeJS.ProcessEnv,
): boolean {
  const head = gitOutput(["rev-parse", "HEAD"], worktreePath, env);
  if (head !== commitSha) return false;
  const status = gitOutput(
    ["status", "--porcelain", "--untracked-files=all"],
    worktreePath,
    env,
  );
  return status === "";
}

function isRunWorktree(input: PublishRunInput): boolean {
  const expected = path.join(input.runRoot, "worktree");
  if (path.resolve(input.worktreePath) !== path.resolve(expected)) return false;
  try {
    if (realpathSync(input.worktreePath) !== realpathSync(expected)) return false;
    if (realpathSync(input.runRoot) !== path.resolve(input.runRoot)) return false;
  } catch {
    return false;
  }
  return existsSync(input.worktreePath);
}

export async function publishRunDelivery(
  input: PublishRunInput,
): Promise<PublishResult> {
  const knownSecrets = [
    ...(input.knownSecrets ?? []),
    input.env?.FACTORY_GITHUB_TOKEN,
  ];
  const env = input.env ?? process.env;
  const redact = (value: string) =>
    redactSensitiveText(value, knownSecrets);
  const publicationUrl = `/api/runs/${input.runId}/publication`;
  const repository =
    typeof input.repository === "string" &&
    REPOSITORY_NAME_PATTERN.test(input.repository.trim())
      ? input.repository.trim()
      : null;
  const branchOwnerRunId = input.branchOwnerRunId ?? input.runId;
  const decision = evaluatePublicationPolicy({
    runId: input.runId,
    branchOwnerRunId,
    baseBranch: input.baseBranch,
    branch: input.branch,
    baseSha: input.baseSha,
    commitSha: input.commitSha,
    policy: input.policy ?? {},
  });
  const branch =
    decision.branch ||
    (() => {
      try {
        return runPublicationBranch(branchOwnerRunId);
      } catch {
        return input.branch ?? "";
      }
    })();

  let branchAtCommit = false;
  let prEstablished = false;
  const cleanupOrphanRunBranch = async (): Promise<string | null> => {
    if (!branchAtCommit || prEstablished) return null;
    if (!isRunOwnedBranch(branch, input.runId)) return null;
    const remote = remoteBranchSha(
      input.gitRemote,
      branch,
      input.worktreePath,
      env,
    );
    if (!remote.ok || remote.sha !== input.commitSha) return null;
    const deleted = git(
      ["push", input.gitRemote, "--delete", `refs/heads/${branch}`],
      input.worktreePath,
      env,
    );
    if (deleted.status !== 0)
      return redact(
        (deleted.error?.message ||
          deleted.stderr ||
          deleted.stdout ||
          "git push --delete failed").trim(),
      );
    branchAtCommit = false;
    return null;
  };

  const recordFailure = async (
    reason: string,
    rawError: string,
    refused: boolean,
  ): Promise<PublicationFailure> => {
    const cleanupError = await cleanupOrphanRunBranch();
    const error = redact(
      cleanupError
        ? `${rawError}; remote branch cleanup failed: ${cleanupError}`
        : rawError,
    );
    try {
      await input.client.post(publicationUrl, {
        runnerId: input.runnerId,
        repository,
        branch,
        baseBranch: input.baseBranch,
        baseSha: input.baseSha,
        commitSha: input.commitSha,
        status: "failed",
        forcePush: false,
        reason,
        error,
      });
    } catch {
      // Failure event persistence is best effort; the Run remains blocked.
    }
    return {
      ok: false,
      reason,
      error,
      branch,
      refused,
      publication: null,
    };
  };

  if (!decision.allowed) {
    return recordFailure(
      decision.reasons.length
        ? decision.reasons.join(",")
        : "publication-refused",
      decision.error ?? "publication refused",
      true,
    );
  }
  if (!repository) {
    return recordFailure(
      "missing-repository",
      "project has no GitHub repository configured for publication",
      false,
    );
  }
  if (
    input.delivery.runId !== input.runId ||
    input.delivery.task !== input.task ||
    input.delivery.baseSha !== input.baseSha ||
    input.delivery.commitSha !== input.commitSha
  ) {
    return recordFailure(
      "delivery-mismatch",
      "code delivery contract does not match the persisted commit/base/Run",
      false,
    );
  }
  if (!isRunWorktree(input)) {
    return recordFailure(
      "unsafe-worktree",
      "publisher is restricted to the Run worktree",
      true,
    );
  }
  if (!worktreeIsClean(input.worktreePath, input.commitSha, env)) {
    return recordFailure(
      "worktree-not-clean",
      "worktree HEAD does not match the persisted commit or has uncommitted changes",
      false,
    );
  }

  const fetchExisting = async (): Promise<RunPublicationView | null> => {
    try {
      return await input.client.get<RunPublicationView>(publicationUrl);
    } catch (error) {
      if (error instanceof RunnerClientError && error.status === 404) return null;
      throw error;
    }
  };

  let existing: RunPublicationView | null;
  try {
    existing = await fetchExisting();
  } catch (error) {
    return recordFailure(
      "publication-lookup-failed",
      error instanceof Error ? error.message : "publication lookup failed",
      false,
    );
  }
  if (
    existing &&
    (existing.branch !== branch ||
      existing.commitSha !== input.commitSha ||
      existing.baseSha !== input.baseSha ||
      existing.baseBranch !== input.baseBranch ||
      (existing.repository !== null && existing.repository !== repository))
  ) {
    return recordFailure(
      "publication-conflict",
      "publication link diverged from persisted branch/commit",
      true,
    );
  }

  if (existing?.status === "published") {
    const remote = remoteBranchSha(
      input.gitRemote,
      branch,
      input.worktreePath,
      env,
    );
    if (!remote.ok)
      return recordFailure("remote-verification-failed", remote.error, false);
    if (remote.sha !== input.commitSha)
      return recordFailure(
        "remote-verification-mismatch",
        `remote branch ${branch} is at ${remote.sha ?? "absent"}, expected ${input.commitSha}`,
        false,
      );
    if (
      existing.prNumber === null ||
      !existing.prUrl ||
      existing.remoteCommitSha !== input.commitSha
    )
      return recordFailure(
        "published-link-incomplete",
        "published link is missing PR or verified remote commit",
        false,
      );
    return {
      ok: true,
      publication: existing,
      branch,
      commitSha: input.commitSha,
      remoteCommitSha: input.commitSha,
      prNumber: existing.prNumber,
      prUrl: existing.prUrl,
      created: false,
      updated: false,
    };
  }

  const persist = async (body: Record<string, unknown>) =>
    input.client.post<RunPublicationView>(publicationUrl, {
      runnerId: input.runnerId,
      repository,
      branch,
      baseBranch: input.baseBranch,
      baseSha: input.baseSha,
      commitSha: input.commitSha,
      ...body,
    });

  if (!existing || existing.status === "failed") {
    try {
      existing = await persist({
        status: "prepared",
        forcePush: false,
      });
    } catch (error) {
      const recovered = await fetchExisting().catch(() => null);
      if (!recovered || recovered.status !== "prepared")
        return recordFailure(
          "prepared-link-failed",
          error instanceof Error ? error.message : "could not persist link",
          false,
        );
      existing = recovered;
    }
  }

  const remoteBefore = remoteBranchSha(
    input.gitRemote,
    branch,
    input.worktreePath,
    env,
  );
  if (!remoteBefore.ok)
    return recordFailure("git-remote-failed", remoteBefore.error, false);
  if (remoteBefore.sha === input.commitSha) branchAtCommit = true;

  let forced = false;
  if (remoteBefore.sha !== input.commitSha) {
    if (remoteBefore.sha === null) {
      const push = git(
        ["push", input.gitRemote, `HEAD:refs/heads/${branch}`],
        input.worktreePath,
        env,
      );
      if (push.status !== 0)
        return recordFailure(
          "push-failed",
          (push.error?.message || push.stderr || push.stdout || "git push failed").trim(),
          false,
        );
    } else {
      const ancestor = git(
        ["merge-base", "--is-ancestor", remoteBefore.sha, input.commitSha],
        input.worktreePath,
        env,
      );
      if (ancestor.status === 0) {
        const push = git(
          ["push", input.gitRemote, `HEAD:refs/heads/${branch}`],
          input.worktreePath,
          env,
        );
        if (push.status !== 0)
          return recordFailure(
            "push-failed",
            (push.error?.message || push.stderr || push.stdout || "git push failed").trim(),
            false,
          );
      } else {
        if (!decision.forcePushAllowed)
          return recordFailure(
            "force-push-not-allowed",
            `remote branch ${branch} diverged and force push is not allowed by policy`,
            true,
          );
        const push = git(
          [
            "push",
            `--force-with-lease=refs/heads/${branch}:${remoteBefore.sha}`,
            input.gitRemote,
            `HEAD:refs/heads/${branch}`,
          ],
          input.worktreePath,
          env,
        );
        if (push.status !== 0)
          return recordFailure(
            "push-failed",
            (push.error?.message || push.stderr || push.stdout || "git push failed").trim(),
            false,
          );
        forced = true;
      }
    }
  }

  const verified = remoteBranchSha(
    input.gitRemote,
    branch,
    input.worktreePath,
    env,
  );
  if (!verified.ok)
    return recordFailure("remote-verification-failed", verified.error, false);
  if (verified.sha !== input.commitSha)
    return recordFailure(
      "remote-verification-mismatch",
      `remote branch ${branch} is at ${verified.sha ?? "absent"}, expected ${input.commitSha}`,
      false,
    );
  branchAtCommit = true;

  try {
    existing = await persist({
      status: "pushed",
      remoteCommitSha: verified.sha,
      forcePush: existing?.forcePush === true || forced,
    });
  } catch (error) {
    const recovered = await fetchExisting().catch(() => null);
    if (
      !recovered ||
      !["pushed", "published"].includes(recovered.status) ||
      recovered.commitSha !== input.commitSha ||
      recovered.remoteCommitSha !== input.commitSha
    )
      return recordFailure(
        "push-persist-failed",
        error instanceof Error ? error.message : "could not persist verified push",
        false,
      );
    existing = recovered;
  }

  const ticketRef =
    input.ticketRef ??
    (typeof input.issue?.number === "number"
      ? `${input.issue.repository ?? repository}#${input.issue.number}`
      : `${repository}#${input.runId.slice(0, 8)}`);
  const rendered = renderDraftPullRequest({
    runId: input.runId,
    task: input.task,
    ticketRef,
    repository,
    issue: input.issue ?? null,
    baseBranch: input.baseBranch,
    branch,
    baseSha: input.baseSha,
    commitSha: input.commitSha,
    delivery: input.delivery,
    report: input.report,
    orchestratorUrl: input.orchestratorUrl,
    rework: input.rework ?? null,
    knownSecrets,
  });

  let pr: GitHubPullRequest;
  let created = false;
  let updated = false;
  try {
    let found = await input.github.findPullRequestByHead({
      repository,
      head: branch,
      base: input.baseBranch,
    });
    if (found) {
      prEstablished = true;
      pr = await input.github.updatePullRequest({
        repository,
        number: found.number,
        title: rendered.title,
        body: rendered.body,
      });
      updated = true;
    } else {
      try {
        pr = await input.github.createPullRequest({
          repository,
          title: rendered.title,
          body: rendered.body,
          head: branch,
          base: input.baseBranch,
          draft: true,
        });
        prEstablished = true;
        created = true;
      } catch (createError) {
        found = await input.github.findPullRequestByHead({
          repository,
          head: branch,
          base: input.baseBranch,
        });
        if (!found)
          return recordFailure(
            "pr-create-failed",
            createError instanceof Error
              ? createError.message
              : "GitHub PR creation failed",
            false,
          );
        prEstablished = true;
        pr = await input.github.updatePullRequest({
          repository,
          number: found.number,
          title: rendered.title,
          body: rendered.body,
        });
        updated = true;
      }
    }
  } catch (error) {
    return recordFailure(
      "pr-create-failed",
      error instanceof Error ? error.message : "GitHub PR publication failed",
      false,
    );
  }
  if (pr.headBranch !== branch || pr.baseBranch !== input.baseBranch)
    return recordFailure(
      "pr-mismatch",
      "GitHub returned a pull request for a different branch/base",
      false,
    );

  let publication: RunPublicationView;
  try {
    publication = await persist({
      status: "published",
      remoteCommitSha: input.commitSha,
      prNumber: pr.number,
      prUrl: pr.url,
      forcePush: existing?.forcePush === true || forced,
    });
  } catch (error) {
    const recovered = await fetchExisting().catch(() => null);
    if (
      !recovered ||
      recovered.status !== "published" ||
      recovered.prNumber !== pr.number ||
      recovered.commitSha !== input.commitSha
    )
      return recordFailure(
        "published-link-failed",
        error instanceof Error ? error.message : "could not persist PR link",
        false,
      );
    publication = recovered;
  }

  return {
    ok: true,
    publication,
    branch,
    commitSha: input.commitSha,
    remoteCommitSha: input.commitSha,
    prNumber: pr.number,
    prUrl: pr.url,
    created,
    updated,
  };
}
