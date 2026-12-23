import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  evaluateRatchetSmallPr,
  isGitCommitSha,
  isLostReservationReason,
  isPlainObject,
  isRunOwnedBranch,
  isTerminalRunStatus,
  parseCodeDeliveryArtifact,
  redactSensitiveText,
  taskChangeNature,
  validateVisualCaptureContract,
  type DeliveryProof,
  type IntegrationValidationSummary,
  type RunRequirements,
  type TaskKind,
  type VisualCaptureContract,
} from "@software-factory/core";
import {
  createGitHubHttpAdapter,
  type GitHubPullRequestAdapter,
} from "@software-factory/github";
import { RunnerClientError, type RunnerClient } from "./client";
import { sanitizeCleanupRecord } from "./ownership";
import {
  cleanupRunResources,
  preserveRunForRecovery,
} from "./cleanup";
import {
  verifyManifestContext,
  type RunContextFailureReason,
} from "./context";
import { observeRunDatabases, type DatabaseAdapter } from "./database";
import { observeRunProcessGroup } from "./process-observe";
import {
  validateStagedCodeDelivery,
  type FinalizedCodeDelivery,
} from "./code-delivery";
import {
  publishRunDelivery,
  type PublicationSuccess,
} from "./publish";
import { validateStagedReview } from "./review";
import { validateStagedVisualReview } from "./visual-review";
import { parseReworkBinding, type ReworkBinding } from "./rework";
import { validateStagedValidation } from "./validation";
import { createProgressReporter, type ProgressReporter } from "./progress";
import { postRecoveryEvents } from "./recovery";
import { verifyRunRestoration } from "./restoration";
import {
  terminateProcessGroup,
  worktreeChanges,
  writeManifest,
  type CleanupRecord,
  type RunManifest,
} from "./runtime";
import {
  collectVisualEvidence,
  deliverVisualCaptures,
  resolveVisualCaptureEvaluatedCommit,
} from "./visual-capture";

const hash = (text: string | Uint8Array) =>
  createHash("sha256").update(text).digest("hex");
const files: Record<string, string> = {
  report: "deliverable.md",
  "run-summary": "run-summary.json",
  decomposition: "decomposition.json",
  "code-delivery": "code-delivery.json",
  review: "review.json",
  "integration-validation": "integration-validation.json",
  "visual-review": "visual-review.json",
};
const CONTEXT_FAILURE_REASONS = new Set<RunContextFailureReason>([
  "missing",
  "corrupt",
  "invalid",
  "forbidden-content",
  "unsupported-version",
  "too-large",
  "divergent",
  "symlink",
  "unsafe-path",
  "unauthorized",
  "unavailable",
  "write-failed",
]);

class DeliveryVerificationError extends Error {}

function cleanupSignature(cleanup: CleanupRecord): string {
  return hash(
    JSON.stringify({
      outcome: cleanup.outcome,
      reasons: cleanup.reasons,
      freedBytes: cleanup.freedBytes,
      resources: cleanup.resources.map((resource) => ({
        id: resource.id,
        kind: resource.kind,
        outcome: resource.outcome,
        reasons: resource.reasons,
        freedBytes: resource.freedBytes,
        recovery: resource.recovery
          ? {
              path: resource.recovery.path,
              checksum: resource.recovery.checksum,
              reason: resource.recovery.reason,
            }
          : null,
      })),
    }),
  );
}

export function cleanupEventIdempotencyKey(
  m: Pick<RunManifest, "runId" | "cleanup">,
): string | null {
  if (!m.cleanup) return null;
  return `cleanup:${m.runId}:${cleanupSignature(m.cleanup)}`;
}

function cleanupFencingRejection(
  error: RunnerClientError,
): string | null {
  const reason = error.fencingReason;
  if (
    reason === "stale-token" ||
    reason === "holder-mismatch" ||
    reason === "missing-token"
  )
    return reason;
  if (error.status !== 400 && error.status !== 409) return null;
  if (/stale fencing token/i.test(error.message)) return "stale-token";
  if (/fencing token does not belong to the current holder/i.test(error.message))
    return "holder-mismatch";
  if (/fencing token is required/i.test(error.message)) return "missing-token";
  return null;
}

export async function postCleanupEvent(
  m: RunManifest,
  client: RunnerClient,
): Promise<void> {
  if (!m.cleanup) return;
  m.cleanup = sanitizeCleanupRecord(m.cleanup);
  const signature = cleanupSignature(m.cleanup);
  if (m.cleanupEventSignature === signature) return;
  if (m.cleanupEventRejected?.signature === signature) return;
  const type =
    m.cleanup.outcome === "completed"
      ? "cleanup.completed"
      : m.cleanup.outcome === "blocked"
        ? "cleanup.blocked"
        : "cleanup.deferred";
  try {
    await client.post(`/api/runs/${m.runId}/events`, {
      type,
      idempotencyKey: `cleanup:${m.runId}:${signature}`,
      ...(m.runnerId ? { runnerId: m.runnerId } : {}),
      ...(m.fencingToken !== undefined ? { fencingToken: m.fencingToken } : {}),
      data: {
        cleanup: m.cleanup,
        outcome: m.cleanup.outcome,
        reasons: m.cleanup.reasons,
        resources: m.cleanup.resources,
        removed: m.cleanup.removed,
        preserved: m.cleanup.preserved,
        freedBytes: m.cleanup.freedBytes,
      },
    });
  } catch (error) {
    // Only a fenced holder (stale/holder mismatch/missing token) is terminal:
    // record an explicit rejected-delivery marker so sweeps keep moving without
    // conflating it with a delivered cleanup event. Other 403/404/409 errors
    // (transient gateway, missing Run, malformed request) must not be lost.
    if (!(error instanceof RunnerClientError)) throw error;
    const fencingReason = cleanupFencingRejection(error);
    if (!fencingReason) throw error;
    m.cleanupEventRejected = {
      signature,
      status: error.status,
      reason: fencingReason,
      recordedAt: new Date().toISOString(),
    };
    writeManifest(m);
    return;
  }
  m.cleanupEventSignature = signature;
  writeManifest(m);
}

async function branchOwnerInLineage(
  client: Pick<RunnerClient, "get">,
  runId: string,
  ownerRunId: string,
): Promise<boolean> {
  if (ownerRunId === runId) return true;
  const visited = new Set<string>();
  let currentId: string | null = runId;
  for (let depth = 0; depth < 50 && currentId; depth += 1) {
    if (visited.has(currentId)) return false;
    visited.add(currentId);
    if (currentId === ownerRunId) return true;
    try {
      const detail: {
        run?: { previousRunId?: unknown };
        previousRunId?: unknown;
      } = await client.get<{
        run?: { previousRunId?: unknown };
        previousRunId?: unknown;
      }>(`/api/runs/${currentId}`);
      const run: { previousRunId?: unknown } | null | undefined =
        detail && typeof detail.run === "object" && detail.run !== null
          ? detail.run
          : detail;
      const previousRunId: string | null =
        run && typeof run.previousRunId === "string"
          ? run.previousRunId
          : null;
      if (previousRunId === ownerRunId) return true;
      currentId = previousRunId;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Re-verifies persisted delivery evidence from disk instead of trusting a
 * manifest's `deliveryProof` flag. Used by periodic/disk-pressure sweeps so a
 * tampered manifest or missing/corrupted artifact cannot authorize cleanup.
 */
export async function verifyPersistedDelivery(
  m: RunManifest,
  options: { client?: Pick<RunnerClient, "get"> } = {},
): Promise<{
  ok: boolean;
  proof: DeliveryProof;
  reasons: string[];
}> {
  const reasons: string[] = [];
  let commitPersisted = false;
  const stored = m.deliveryProof;
  if (!stored) {
    reasons.push("delivery proof missing");
  } else {
    if (stored.artifactPersisted !== true)
      reasons.push("delivery proof has no persisted artifact");
    if (stored.changesPresent !== false)
      reasons.push("delivery proof reports unpersisted changes");
  }
  for (const kind of ["report", "run-summary"] as const) {
    const name = files[kind]!;
    const artifact = m.artifacts.find((item) => item.kind === kind);
    if (!artifact) {
      reasons.push(`required artifact ${kind} is missing from manifest`);
      continue;
    }
    const expectedPath = path.join(m.runRoot, "evidence", name);
    if (artifact.path !== expectedPath) {
      reasons.push(`required artifact ${kind} has unexpected path`);
      continue;
    }
    try {
      const stat = lstatSync(artifact.path);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        reasons.push(`required artifact ${kind} is not a regular file`);
        continue;
      }
      if (realpathSync(artifact.path) !== artifact.path) {
        reasons.push(`required artifact ${kind} is not canonical`);
        continue;
      }
      const content = readFileSync(artifact.path);
      if (content.length === 0 || hash(content) !== artifact.checksum) {
        reasons.push(`required artifact ${kind} checksum mismatch`);
      }
    } catch {
      reasons.push(`required artifact ${kind} is unreadable`);
    }
  }
  if (existsSync(m.worktreePath)) {
    if (!m.baseCommit) {
      reasons.push("worktree base commit unknown; cannot verify persistence");
    } else {
      try {
        const changes = worktreeChanges(m.worktreePath, m.baseCommit);
        if (changes.status.length > 0) {
          reasons.push("worktree contains local changes");
        } else if (changes.head !== m.baseCommit) {
          const deliveryArtifact = m.artifacts.find(
            (artifact) => artifact.kind === "code-delivery",
          );
          let contractVerified = false;
          if (!deliveryArtifact) {
            reasons.push("published commit has no code-delivery artifact");
          } else {
            const expectedPath = path.join(
              m.runRoot,
              "evidence",
              files["code-delivery"]!,
            );
            try {
              const stat = lstatSync(deliveryArtifact.path);
              const content = readFileSync(deliveryArtifact.path);
              const parsed = parseCodeDeliveryArtifact(content.toString("utf8"));
              if (
                deliveryArtifact.path !== expectedPath ||
                stat.isSymbolicLink() ||
                !stat.isFile() ||
                realpathSync(deliveryArtifact.path) !== deliveryArtifact.path ||
                hash(content) !== deliveryArtifact.checksum ||
                !parsed.ok ||
                parsed.contract.runId !== m.runId ||
                parsed.contract.commitSha !== changes.head ||
                parsed.contract.baseSha !== m.baseCommit
              ) {
                reasons.push(
                  "code-delivery artifact does not match published worktree commit",
                );
              } else {
                contractVerified = true;
              }
            } catch {
              reasons.push(
                "code-delivery artifact does not match published worktree commit",
              );
            }
          }
          if (contractVerified) {
            if (!options.client) {
              reasons.push("cannot verify orchestrator publication");
            } else {
              try {
                const publication = await options.client.get<{
                  status?: unknown;
                  branch?: unknown;
                  branchOwnerRunId?: unknown;
                  commitSha?: unknown;
                  remoteCommitSha?: unknown;
                  prNumber?: unknown;
                  prUrl?: unknown;
                }>(`/api/runs/${m.runId}/publication`);
                let branchOwned = false;
                if (typeof publication?.branch === "string") {
                  if (isRunOwnedBranch(publication.branch, m.runId)) {
                    branchOwned = true;
                  } else if (
                    typeof publication.branchOwnerRunId === "string" &&
                    isRunOwnedBranch(
                      publication.branch,
                      publication.branchOwnerRunId,
                    ) &&
                    options.client
                  ) {
                    branchOwned = await branchOwnerInLineage(
                      options.client,
                      m.runId,
                      publication.branchOwnerRunId,
                    );
                  }
                }
                if (
                  !publication ||
                  publication.status !== "published" ||
                  publication.commitSha !== changes.head ||
                  publication.remoteCommitSha !== changes.head ||
                  typeof publication.branch !== "string" ||
                  !branchOwned ||
                  typeof publication.prNumber !== "number" ||
                  typeof publication.prUrl !== "string" ||
                  !publication.prUrl
                ) {
                  reasons.push("orchestrator publication not verified");
                } else {
                  commitPersisted = true;
                }
              } catch {
                reasons.push("orchestrator publication not verified");
              }
            }
          }
        }
      } catch (error) {
        reasons.push(
          `cannot verify worktree changes: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }
  const ok = reasons.length === 0;
  if (ok) {
    return {
      ok,
      proof: {
        artifactPersisted: true,
        changesPresent: false,
        commitPersisted,
        bundlePersisted: stored?.bundlePersisted === true,
      },
      reasons,
    };
  }
  return {
    ok,
    proof: {
      artifactPersisted: false,
      changesPresent: true,
      commitPersisted: false,
      bundlePersisted: false,
      verificationNote: reasons.join("; "),
    },
    reasons,
  };
}

async function attachRestorationProof(
  m: RunManifest,
  root: string,
  client: RunnerClient,
  expectedBaseCommit: string | null,
): Promise<void> {
  if (!m.outcome || !m.runnerId) return;
  const proof = await verifyRunRestoration({
    manifest: m,
    runtimeRoot: root,
    client,
    runnerId: m.runnerId,
    expectedBaseCommit,
  });
  m.outcome.result = { ...m.outcome.result, restoration: proof };
  writeManifest(m);
}

async function recordBlockedOutcome(
  m: RunManifest,
  root: string,
  client: RunnerClient,
  url: string,
  input: {
    reason: string;
    proof: DeliveryProof;
    extraResult?: Record<string, unknown>;
  },
  expectedBaseCommit: string | null,
): Promise<void> {
  const cleanup = await preserveRunForRecovery(m, root, input.reason);
  m.phase = "cleanup-deferred";
  m.outcome = {
    status: "blocked",
    error: input.reason,
    result: {
      baseCommit: m.baseCommit,
      delivery: {
        state: "incomplete",
        proof: input.proof,
        artifacts: m.artifacts,
      },
      ...(input.extraResult ?? {}),
      cleanup,
      worktreePath: m.worktreePath,
    },
  };
  writeManifest(m);
  try {
    await attachRestorationProof(m, root, client, expectedBaseCommit);
    await postCleanupEvent(m, client);
    await client.post(`${url}/status`, {
      ...m.outcome,
      runnerId: m.runnerId,
      ...(m.fencingToken !== undefined ? { fencingToken: m.fencingToken } : {}),
      ...(m.consumption ? { consumption: m.consumption } : {}),
    });
    m.synced = true;
    writeManifest(m);
  } catch {
    // The manifest keeps the blocked outcome for reconciliation retry.
  }
}

export interface StageArtifact {
  kind: string;
  name: string;
  content: string;
}

export function stage(
  m: RunManifest,
  report: string,
  summary: object,
  extras: StageArtifact[] = [],
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
) {
  const knownSecrets = options.knownSecrets ?? [];
  const entries: Array<{ kind: string; name: string; content: string }> = [
    {
      kind: "report",
      name: files.report!,
      content: redactSensitiveText(report, knownSecrets),
    },
    {
      kind: "run-summary",
      name: files["run-summary"]!,
      content: redactSensitiveText(
        JSON.stringify(summary, null, 2) + "\n",
        knownSecrets,
      ),
    },
    ...extras.map((extra) => ({
      ...extra,
      content: redactSensitiveText(extra.content, knownSecrets),
    })),
  ];
  for (const entry of entries) {
    if (files[entry.kind] !== entry.name)
      throw new Error(`invalid artifact ${entry.kind}`);
    if (m.artifacts.some((artifact) => artifact.kind === entry.kind))
      throw new Error(`duplicate artifact ${entry.kind}`);
    const file = path.join(m.runRoot, "evidence", entry.name);
    writeFileSync(file, entry.content, { mode: 0o600, flag: "wx" });
    m.artifacts.push({ kind: entry.kind, path: file, checksum: hash(entry.content) });
  }
  m.phase = "delivered";
  writeManifest(m);
}

export async function failContextManifest(
  m: RunManifest,
  root: string,
  reason: RunContextFailureReason,
  status: "cancelled" | "failed" = "failed",
  database?: DatabaseAdapter,
) {
  await failManifest(m, root, status, {
    error: `context ${reason}; runtime preserved`,
    reason,
    database,
  });
}

/**
 * Records a failed or cancelled outcome without verified delivery. The Run
 * process group is observed and terminated, and unpersisted work is preserved
 * for recovery (worktree and runtime stay in place) before the outcome is
 * synced, so periodic sweeps never treat the Run as cleanable.
 */
export async function failManifest(
  m: RunManifest,
  root: string,
  status: "cancelled" | "failed",
  options: {
    error?: string;
    reason?: string;
    database?: DatabaseAdapter;
  } = {},
) {
  if (m.process) {
    observeRunProcessGroup(m, m.process.pgid, { leaderPid: m.process.pid });
    terminateProcessGroup(m.process);
  }
  if (options.database) {
    try {
      observeRunDatabases(m, options.database);
    } catch {
      // Cleanup retries observation when the adapter becomes available.
    }
  }
  let cleanup = m.cleanup;
  if (!cleanup) {
    cleanup = await preserveRunForRecovery(
      m,
      root,
      options.reason
        ? `context ${options.reason}; preserved for recovery`
        : "no verified delivery; preserved for recovery",
    );
  }
  m.phase = "failed";
  m.outcome = {
    status,
    error: options.error ?? "no verified delivery; inspect preserved runtime",
    result: {
      ...(m.baseCommit ? { baseCommit: m.baseCommit } : {}),
      worktreePath: m.worktreePath,
      worktreePreserved: existsSync(m.worktreePath),
      cleanup,
      ...(options.reason ? { contextReason: options.reason } : {}),
    },
  };
  writeManifest(m);
}

function preflightFailureReason(message: string): RunContextFailureReason {
  const match = message.match(/context packaging failed:\s*([a-z-]+)/i);
  const candidate = match?.[1] as RunContextFailureReason | undefined;
  return candidate && CONTEXT_FAILURE_REASONS.has(candidate)
    ? candidate
    : "unavailable";
}

// "unavailable" means the Orchestrator could not answer (network, 5xx), not
// that the context is bad: retry the reconciliation instead of rewriting a
// staged or already reached outcome as failed.
export function assertContextReachable(reason: RunContextFailureReason) {
  if (reason === "unavailable")
    throw new Error("run context unavailable; reconciliation will retry");
}

type ServerRun = {
  task?: string;
  status: string;
  assignedRunner: string | null;
  fencingToken?: number;
  progressSeq?: number;
  projectId?: string;
  ticketRef?: string;
  issueRepository?: string | null;
  issueNumber?: number | null;
  issueId?: string | null;
  requirements?: RunRequirements;
  visualCaptureContract?: VisualCaptureContract | null;
  result?: {
    baseCommit?: string;
    baseRef?: string;
    reason?: string;
    reconciled?: boolean;
    [key: string]: unknown;
  };
  error?: string | null;
};

type ServerProject = {
  id: string;
  name: string;
  repoPath: string;
  gitRemote: string;
  baseBranch: string;
  policy: Record<string, unknown>;
  github?: Record<string, unknown>;
};

export interface FinishOptions {
  env?: Record<string, string | undefined>;
  github?: GitHubPullRequestAdapter;
  progressIntervalMs?: number;
}

/** A finalization that takes longer is stuck and loses its reservation. */
const FINISH_RENEWAL_LIMIT_MS = 10 * 60_000;

type Renewal = ReturnType<typeof createRenewal>;

/** Confirms progress while a delivery uploads, publishes and cleans up. */
function createRenewal(m: RunManifest, client: RunnerClient, everyMs = 1000) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let reporter: ProgressReporter | undefined;
  return {
    start(initialSeq = 0) {
      const until = Date.now() + FINISH_RENEWAL_LIMIT_MS;
      const progress = createProgressReporter({
        intervalMs: 0,
        initialSeq,
        send: (signal) =>
          client.post(`/api/runs/${m.runId}/progress`, {
            runnerId: m.runnerId,
            ...(m.fencingToken !== undefined
              ? { fencingToken: m.fencingToken }
              : {}),
            progress: signal,
          }),
      });
      reporter = progress;
      timer = setInterval(() => {
        if (Date.now() < until) progress.record("run-event", "finishing");
      }, everyMs);
    },
    async stop() {
      clearInterval(timer);
      reporter?.stop();
      await reporter?.flush();
    },
  };
}

type WritePublicationOutcome =
  | { ok: true; published: PublicationSuccess }
  | {
      ok: false;
      reason: string;
      proof: DeliveryProof;
    };

async function attemptWritePublication(input: {
  m: RunManifest;
  run: ServerRun;
  project: ServerProject;
  codeDelivery: FinalizedCodeDelivery;
  report: string;
  runnerId: string;
  client: RunnerClient;
  env: Record<string, string | undefined>;
  github?: GitHubPullRequestAdapter;
  reworkBinding?: ReworkBinding | null;
}): Promise<WritePublicationOutcome> {
  const { m, run, project, codeDelivery, client, env } = input;
  const token = env.FACTORY_GITHUB_TOKEN;
  const github =
    input.github ??
    createGitHubHttpAdapter({
      baseUrl: env.FACTORY_GITHUB_API_URL ?? "https://api.github.com",
      token,
    });
  const repository =
    project.github && typeof project.github.repository === "string"
      ? project.github.repository
      : null;
  const published = await publishRunDelivery({
    runId: m.runId,
    projectId: project.id,
    task: run.task as TaskKind,
    repository,
    gitRemote: project.gitRemote,
    baseBranch: project.baseBranch,
    baseSha: m.baseCommit!,
    commitSha: codeDelivery.contract.commitSha,
    ...(input.reworkBinding
      ? {
          branchOwnerRunId: input.reworkBinding.branchOwnerRunId,
          rework: {
            reviewRunId: input.reworkBinding.reviewRunId,
            sourceRunId: input.reworkBinding.sourceRunId,
            attempt: input.reworkBinding.attempt,
            maxAttempts: input.reworkBinding.maxAttempts,
            findingsCount: input.reworkBinding.findings.length,
          },
        }
      : {}),
    worktreePath: m.worktreePath,
    runRoot: m.runRoot,
    policy: project.policy ?? {},
    issue: {
      repository: run.issueRepository ?? null,
      number: run.issueNumber ?? null,
      id: run.issueId ?? null,
    },
    ticketRef: run.ticketRef,
    delivery: codeDelivery.contract,
    report: input.report,
    orchestratorUrl: env.FACTORY_ORCHESTRATOR_URL ?? "http://127.0.0.1:4310",
    runnerId: input.runnerId,
    client,
    github,
    knownSecrets: [token],
    env,
  });
  if (!published.ok) {
    return {
      ok: false,
      reason: redactSensitiveText(
        `code publication failed: ${published.reason}: ${published.error}`,
        [token],
      ),
      proof: {
        artifactPersisted: true,
        changesPresent: true,
        commitPersisted: false,
        bundlePersisted: false,
      },
    };
  }
  return { ok: true, published };
}

type ManifestOutcomeStatus = NonNullable<RunManifest["outcome"]>["status"];

function adoptServerTerminalOutcome(
  m: RunManifest,
  run: ServerRun,
): boolean {
  if (!isTerminalRunStatus(run.status as Parameters<typeof isTerminalRunStatus>[0]))
    return false;
  if (!m.outcome) return false;
  const outcomeStatus: ManifestOutcomeStatus =
    run.status === "succeeded" ||
    run.status === "failed" ||
    run.status === "cancelled" ||
    run.status === "blocked"
      ? run.status
      : "failed";
  if (outcomeStatus === m.outcome.status) return false;
  m.outcome = {
    status: outcomeStatus,
    error:
      run.error ??
      `orchestrator terminated run as ${run.status}; inspect preserved runtime`,
    result: m.outcome.result ?? {},
  };
  m.phase = outcomeStatus === "succeeded" ? "cleaned" : "failed";
  m.contextFailure = {
    reason: `orchestrator-${run.status}`,
    recordedAt: new Date().toISOString(),
  };
  m.synced = true;
  writeManifest(m);
  return true;
}

/**
 * Retries the cleanup of a persisted delivery whose cleanup was deferred
 * (active consumers). Returns true when the manifest may be marked synced:
 * every resource reached a terminal outcome or the work is preserved for
 * recovery. Returns false while cleanup stays deferred, so the next pass
 * retries.
 */
async function retryDeferredCleanup(
  m: RunManifest,
  root: string,
  client: RunnerClient,
  database?: DatabaseAdapter,
): Promise<boolean> {
  if (!m.deliveryProof) return true;
  const cleanup = await cleanupRunResources(
    m,
    root,
    m.deliveryProof,
    database,
  );
  if (cleanup.outcome !== "deferred")
    m.phase = cleanup.outcome === "blocked" ? "cleanup-deferred" : "cleaned";
  writeManifest(m);
  await postCleanupEvent(m, client);
  return cleanup.outcome !== "deferred";
}

export async function finish(
  m: RunManifest,
  root: string,
  client: RunnerClient,
  database?: DatabaseAdapter,
  options: FinishOptions = {},
) {
  const renewal = createRenewal(m, client, options.progressIntervalMs);
  try {
    await finishReserved(m, root, client, database, options, renewal);
  } finally {
    await renewal.stop();
  }
}

async function finishReserved(
  m: RunManifest,
  root: string,
  client: RunnerClient,
  database: DatabaseAdapter | undefined,
  options: FinishOptions,
  renewal: Renewal,
) {
  const url = `/api/runs/${m.runId}`;
  const detailEnvelope = await client.get<{
    run: ServerRun;
    ratchet?: {
      scope?: {
        paths?: string[];
        maxFiles?: number;
        maxChangedLines?: number;
      } | null;
    } | null;
    visualReview?: unknown | null;
  }>(url);
  const { run } = detailEnvelope;
  const ratchet = detailEnvelope.ratchet ?? null;
  const hasVisualReview = Boolean(detailEnvelope.visualReview);
  if (!m.runnerId || run.assignedRunner !== m.runnerId) {
    if (!m.runnerId) throw new Error("assignment mismatch");
    // The Orchestrator reassigned the Run to another holder (or returned it to
    // the queue). The old holder is fenced: never post status, artifacts or
    // events; preserve local work for recovery and stop reconciling it.
    if (!m.outcome || m.outcome.status === "succeeded") {
      m.phase = "failed";
      m.outcome = {
        status: "failed",
        error:
          run.assignedRunner === null
            ? "assignment lost; local work preserved for recovery"
            : "assignment reassigned; local work preserved for recovery",
        result: {
          ...(m.baseCommit ? { baseCommit: m.baseCommit } : {}),
          worktreePath: m.worktreePath,
          worktreePreserved: existsSync(m.worktreePath),
          ...(run.assignedRunner ? { reassignedTo: run.assignedRunner } : {}),
        },
      };
      m.contextFailure = m.contextFailure ?? {
        reason: run.assignedRunner === null ? "assignment-lost" : "reassigned",
        recordedAt: new Date().toISOString(),
      };
    }
    m.synced = true;
    writeManifest(m);
    return;
  }
  if (
    m.fencingToken === undefined &&
    (run.status === "assigned" || run.status === "running") &&
    typeof run.fencingToken === "number" &&
    Number.isSafeInteger(run.fencingToken) &&
    run.fencingToken >= 1
  ) {
    // Legacy manifests created before fencing still adopt the server's
    // current epoch when this Runner is still the active holder.
    m.fencingToken = run.fencingToken;
    writeManifest(m);
  }
  const terminal = isTerminalRunStatus(
    run.status as Parameters<typeof isTerminalRunStatus>[0],
  );
  if (m.outcome && run.status === m.outcome.status) {
    const verifiedContext = await verifyManifestContext(m, client, {
      allowFinalized: terminal,
    });
    if (!verifiedContext.ok) {
      // Orchestrator is the persistent authority: keep the outcome it already
      // accepted and record the local divergence for inspection.
      m.contextFailure = {
        reason: verifiedContext.reason,
        recordedAt: new Date().toISOString(),
      };
      m.synced = true;
      writeManifest(m);
      console.error(
        `[runner] orchestrator outcome ${run.status} retained; local context ${verifiedContext.reason}`,
      );
      return;
    }
    m.synced = true;
    writeManifest(m);
    return;
  }
  if (!["assigned", "running"].includes(run.status)) {
    const hasSharedResources = !!run.requirements?.sharedResources?.length;
    const reconciliationLoss =
      isLostReservationReason(run.result?.reason) ||
      run.result?.reconciled === true ||
      (typeof run.result?.reason === "string" &&
        run.result.reason.startsWith("offer-"));
    const retryPersistedDeferredCleanup = async () => {
      if (
        m.outcome ||
        m.phase !== "cleanup-deferred" ||
        m.deliveryProof?.artifactPersisted !== true
      )
        return false;
      if (await retryDeferredCleanup(m, root, client, database)) return false;
      writeManifest(m);
      return true;
    };
    if (reconciliationLoss) {
      // The Orchestrator closed a Run after its shared-resource authority was
      // lost (for example reconciliation after a reservation expired). Keep
      // the local failure outcome while accepting that the server already
      // owns the terminal status. Work that was never persisted stays
      // preserved; a persisted delivery whose cleanup was deferred keeps
      // retrying cleanup under the delivery proof (ADR 0002).
      if (await retryPersistedDeferredCleanup()) return;
      m.synced = true;
      writeManifest(m);
      return;
    }
    // The Orchestrator is the persistent authority: a terminal outcome it
    // already recorded replaces a divergent local one.
    if (terminal && adoptServerTerminalOutcome(m, run)) return;
    if (hasSharedResources) {
      if (await retryPersistedDeferredCleanup()) return;
      m.synced = true;
      writeManifest(m);
    }
    return;
  }
  renewal.start(run.progressSeq);
  if (m.outcome) {
    const verifiedContext = await verifyManifestContext(m, client);
    if (!verifiedContext.ok) {
      assertContextReachable(verifiedContext.reason);
      await failContextManifest(
        m,
        root,
        verifiedContext.reason,
        "failed",
        database,
      );
    }
  } else {
    if (
      !["delivered", "cleanup-deferred"].includes(m.phase) ||
      !m.baseCommit ||
      run.result?.baseCommit !== m.baseCommit ||
      run.status !== "running"
    )
      throw new Error("invalid delivery");
    const verifiedContext = await verifyManifestContext(m, client);
    if (!verifiedContext.ok) {
      assertContextReachable(verifiedContext.reason);
      await failContextManifest(
        m,
        root,
        verifiedContext.reason,
        "failed",
        database,
      );
    } else {
      const writeTask =
        typeof run.task === "string" &&
        taskChangeNature(run.task as TaskKind) === "write";
      const expectedKinds = ["report", "run-summary"];
      if (run.task === "decompose") expectedKinds.push("decomposition");
      if (writeTask) expectedKinds.push("code-delivery");
      if (run.task === "automated-review") expectedKinds.push("review");
      if (run.task === "integration-validation")
        expectedKinds.push("integration-validation");
      if (run.task === "automated-review" && hasVisualReview)
        expectedKinds.push("visual-review");
      let codeDelivery: FinalizedCodeDelivery | null = null;
      let reviewSummary: import("@software-factory/core").ReviewSummary | null =
        null;
      let validationSummary: IntegrationValidationSummary | null = null;
      let visualReviewSummary:
        | import("@software-factory/core").VisualReviewSummary
        | null = null;
      const contents = new Map<string, string>();
      try {
        for (const kind of expectedKinds) {
          const name = files[kind]!;
          const a = m.artifacts.find((artifact) => artifact.kind === kind);
          if (
            !a ||
            a.path !== path.join(m.runRoot, "evidence", name) ||
            realpathSync(a.path) !== a.path
          )
            throw new DeliveryVerificationError(
              kind === "decomposition"
                ? "missing decomposition artifact"
                : "invalid evidence path",
            );
          const content = readFileSync(a.path, "utf8");
          if (!content || hash(content) !== a.checksum)
            throw new DeliveryVerificationError("evidence corrupted");
          contents.set(kind, content);
          await client.post(`${url}/artifacts`, {
            ...a,
            runnerId: m.runnerId,
            ...(m.fencingToken !== undefined
              ? { fencingToken: m.fencingToken }
              : {}),
            content,
          });
          const stored = await client.get<{ content: string; checksum: string }>(
            `${url}/artifacts/${kind}`,
          );
          if (stored.checksum !== a.checksum || hash(stored.content) !== a.checksum)
            throw new DeliveryVerificationError("storage mismatch");
        }
        if (writeTask) {
          const content = contents.get("code-delivery");
          if (!content)
            throw new DeliveryVerificationError(
              "missing code delivery artifact",
            );
          let head: string | null = null;
          if (existsSync(m.worktreePath))
            head = worktreeChanges(m.worktreePath, m.baseCommit).head;
          try {
            codeDelivery = validateStagedCodeDelivery({
              content,
              runId: m.runId,
              task: run.task as TaskKind,
              baseCommit: m.baseCommit,
              commitSha: head,
              artifactChecksums: Object.fromEntries(
                m.artifacts.map((artifact) => [
                  artifact.kind,
                  artifact.checksum,
                ]),
              ),
            });
          } catch (error) {
            throw new DeliveryVerificationError(
              error instanceof Error ? error.message : String(error),
            );
          }
        }
        if (run.task === "automated-review") {
          const content = contents.get("review");
          if (!content)
            throw new DeliveryVerificationError("missing review artifact");
          try {
            const staged = validateStagedReview({
              content,
              runId: m.runId,
              artifactChecksums: Object.fromEntries(
                m.artifacts.map((artifact) => [
                  artifact.kind,
                  artifact.checksum,
                ]),
              ),
            });
            if (
              existsSync(m.worktreePath) &&
              worktreeChanges(m.worktreePath, m.baseCommit).head !==
                staged.artifact.evaluatedCommit
            )
              throw new Error("review worktree commit mismatch");
            reviewSummary = staged.summary;
          } catch (error) {
            throw new DeliveryVerificationError(
              error instanceof Error ? error.message : String(error),
            );
          }
          if (hasVisualReview) {
            const visualContent = contents.get("visual-review");
            if (!visualContent)
              throw new DeliveryVerificationError(
                "missing visual review artifact",
              );
            try {
              const stagedVisual = validateStagedVisualReview({
                content: visualContent,
                runId: m.runId,
              });
              visualReviewSummary = stagedVisual.summary;
            } catch (error) {
              throw new DeliveryVerificationError(
                error instanceof Error ? error.message : String(error),
              );
            }
          }
        }
        if (run.task === "integration-validation") {
          const content = contents.get("integration-validation");
          if (!content)
            throw new DeliveryVerificationError(
              "missing integration validation artifact",
            );
          try {
            const staged = validateStagedValidation({
              content,
              runId: m.runId,
              artifactChecksums: Object.fromEntries(
                m.artifacts.map((artifact) => [
                  artifact.kind,
                  artifact.checksum,
                ]),
              ),
            });
            if (
              existsSync(m.worktreePath) &&
              worktreeChanges(m.worktreePath, m.baseCommit).head !==
                staged.artifact.baseCommit
            )
              throw new Error("validation worktree base mismatch");
            validationSummary = staged.summary;
          } catch (error) {
            throw new DeliveryVerificationError(
              error instanceof Error ? error.message : String(error),
            );
          }
        }
      } catch (error) {
        if (!(error instanceof DeliveryVerificationError)) throw error;
        const reason = `delivery verification failed: ${error.message}`;
        await recordBlockedOutcome(
          m,
          root,
          client,
          url,
          {
            reason,
            proof: {
              artifactPersisted: false,
              changesPresent: true,
              commitPersisted: false,
              bundlePersisted: false,
              verificationNote: error.message,
            },
          },
          run.result?.baseCommit ?? null,
        );
        throw error;
      }
      if (
        m.artifacts.some(
          (artifact) => !Object.prototype.hasOwnProperty.call(files, artifact.kind),
        )
      )
        throw new Error("unexpected evidence artifact");
      const runtimeEnv = options.env ?? process.env;
      const blockVisualCapture = async (input: {
        reasons: readonly string[];
        missingScenarios?: readonly string[];
      }) => {
        await recordBlockedOutcome(
          m,
          root,
          client,
          url,
          {
            reason: `visual capture rejected: ${input.reasons.join(", ")}`,
            proof: {
              artifactPersisted: true,
              changesPresent: false,
              commitPersisted: false,
              bundlePersisted: false,
            },
            extraResult: {
              visualCapture: {
                ok: false,
                reasons: [...input.reasons],
                ...(input.missingScenarios
                  ? { missingScenarios: [...input.missingScenarios] }
                  : {}),
              },
            },
          },
          run.result?.baseCommit ?? null,
        );
      };
      let captureContract: VisualCaptureContract | null = null;
      if (
        run.visualCaptureContract !== undefined &&
        run.visualCaptureContract !== null
      ) {
        const parsedContract = validateVisualCaptureContract(
          run.visualCaptureContract,
          { knownSecrets: [runtimeEnv.FACTORY_GITHUB_TOKEN] },
        );
        if (!parsedContract.ok) {
          await blockVisualCapture({ reasons: ["contract-mismatch"] });
          return;
        }
        captureContract = parsedContract.contract;
      }
      if (captureContract) {
        const runResult = isPlainObject(run.result) ? run.result : {};
        const baseRef =
          typeof runResult.baseRef === "string" && runResult.baseRef.length > 0
            ? runResult.baseRef
            : typeof m.contextFacts?.baseRef === "string" &&
                m.contextFacts.baseRef.length > 0
              ? m.contextFacts.baseRef
              : null;
        const baseCommit = m.baseCommit;
        const evaluatedCommit = resolveVisualCaptureEvaluatedCommit({
          task: run.task,
          baseCommit,
          codeDeliveryCommit: codeDelivery?.contract.commitSha ?? null,
          resultCommit: isGitCommitSha(runResult.commitSha)
            ? runResult.commitSha
            : null,
        });
        if (!baseRef || !baseCommit || !evaluatedCommit) {
          await blockVisualCapture({ reasons: ["binding-mismatch"] });
          return;
        }
        const collected = collectVisualEvidence({
          runRoot: m.runRoot,
          contract: captureContract,
          binding: {
            runId: m.runId,
            baseRef,
            baseCommit,
            evaluatedCommit,
          },
          knownSecrets: [runtimeEnv.FACTORY_GITHUB_TOKEN],
        });
        if (!collected.ok) {
          await blockVisualCapture({
            reasons: collected.reasons,
            missingScenarios: collected.missingScenarios,
          });
          return;
        }
        const delivered = await deliverVisualCaptures(client, {
          runId: m.runId,
          runnerId: m.runnerId,
          fencingToken: m.fencingToken,
          captures: collected.captures,
        });
        if (!delivered.ok) {
          await blockVisualCapture({ reasons: delivered.reasons });
          return;
        }
      }
      let publishedDelivery: PublicationSuccess | null = null;
      if (writeTask && codeDelivery) {
        const ratchetScope = ratchet?.scope ?? null;
        if (run.task === "ratchet") {
          const evaluation = ratchetScope
            ? evaluateRatchetSmallPr({
                diff: codeDelivery.contract.diff,
                maxFiles: Number(ratchetScope.maxFiles ?? 0),
                maxChangedLines: Number(ratchetScope.maxChangedLines ?? 0),
                allowedPaths: Array.isArray(ratchetScope.paths)
                  ? ratchetScope.paths
                  : [],
              })
            : {
                ok: false,
                reasons: ["missing-scope"],
              };
          if (!evaluation.ok) {
            await recordBlockedOutcome(
              m,
              root,
              client,
              url,
              {
                reason: `ratchet scope violation: ${evaluation.reasons.join(", ")}`,
                proof: {
                  artifactPersisted: true,
                  changesPresent: true,
                  commitPersisted: false,
                  bundlePersisted: false,
                },
                extraResult: { codeDelivery: codeDelivery.summary },
              },
              run.result?.baseCommit ?? null,
            );
            return;
          }
        }
        const env = options.env ?? process.env;
        let reworkBinding: ReworkBinding | null = null;
        if (run.task === "rework") {
          try {
            reworkBinding = parseReworkBinding(
              await client.get<unknown>(`${url}/rework`),
            );
          } catch {
            await recordBlockedOutcome(
              m,
              root,
              client,
              url,
              {
                reason: "rework lineage unavailable",
                proof: {
                  artifactPersisted: true,
                  changesPresent: true,
                  commitPersisted: false,
                  bundlePersisted: false,
                },
                extraResult: { codeDelivery: codeDelivery.summary },
              },
              run.result?.baseCommit ?? null,
            );
            return;
          }
        }
        const projects = await client.get<ServerProject[]>("/api/projects");
        const project = projects.find(
          (candidate) => candidate.id === (run.projectId ?? m.projectId),
        );
        if (!project) {
          await recordBlockedOutcome(
            m,
            root,
            client,
            url,
            {
              reason: "code publication failed: missing-project",
              proof: {
                artifactPersisted: true,
                changesPresent: true,
                commitPersisted: false,
                bundlePersisted: false,
              },
            },
            run.result?.baseCommit ?? null,
          );
          return;
        }
        const publication = await attemptWritePublication({
          m,
          run,
          project,
          codeDelivery,
          report: contents.get("report") ?? "",
          runnerId: m.runnerId,
          client,
          env,
          github: options.github,
          reworkBinding,
        });
        if (!publication.ok) {
          await recordBlockedOutcome(
            m,
            root,
            client,
            url,
            {
              reason: publication.reason,
              proof: publication.proof,
              extraResult: { codeDelivery: codeDelivery.summary },
            },
            run.result?.baseCommit ?? null,
          );
          return;
        }
        publishedDelivery = publication.published;
      }
      const present = existsSync(m.worktreePath);
      let dirty = false;
      if (present) {
        try {
          const changes = worktreeChanges(m.worktreePath, m.baseCommit);
          dirty = publishedDelivery
            ? changes.status.length > 0
            : changes.changesPresent;
        } catch (error) {
          const reason = `cannot verify worktree changes: ${
            error instanceof Error ? error.message : String(error)
          }`;
          await recordBlockedOutcome(
            m,
            root,
            client,
            url,
            {
              reason,
              proof: {
                artifactPersisted: true,
                changesPresent: true,
                commitPersisted: false,
                bundlePersisted: false,
                verificationNote: reason,
              },
            },
            run.result?.baseCommit ?? null,
          );
          return;
        }
      }
      const proof = {
        artifactPersisted: true,
        changesPresent: dirty,
        commitPersisted: Boolean(publishedDelivery),
        bundlePersisted: false,
      };
      m.deliveryProof = proof;
      if (!dirty) {
        try {
          await client.post(`${url}/status?preflight=1`, {
            status: "succeeded",
            result: {
              baseCommit: m.baseCommit,
              delivery: {
                state: "persisted",
                proof,
                artifacts: m.artifacts,
              },
              ...(publishedDelivery
                ? { publication: publishedDelivery.publication }
                : {}),
              ...(reviewSummary
                ? {
                    review: reviewSummary,
                    commitSha: reviewSummary.evaluatedCommit,
                  }
                : {}),
              ...(validationSummary
                ? {
                    validation: validationSummary,
                    commitSha: validationSummary.evaluatedCommit,
                  }
                : {}),
              ...(visualReviewSummary
                ? { visualReview: visualReviewSummary }
                : {}),
              cleanup: {
                outcome: "completed",
                reasons: ["delivery persisted; owned resources cleared"],
                worktreeRemoved: true,
              },
              worktreePath: m.worktreePath,
            },
            runnerId: m.runnerId,
            ...(m.fencingToken !== undefined
              ? { fencingToken: m.fencingToken }
              : {}),
          });
        } catch (error) {
          if (error instanceof RunnerClientError && error.status === 422) {
            await failContextManifest(
              m,
              root,
              preflightFailureReason(error.message),
              "failed",
              database,
            );
          } else {
            throw error;
          }
        }
      }
      if (!m.outcome) {
        const cleanup = await cleanupRunResources(m, root, proof, database);
        if (cleanup.outcome === "deferred") {
          m.phase = "cleanup-deferred";
          writeManifest(m);
          await postCleanupEvent(m, client);
          return;
        }
        const blocked = cleanup.outcome === "blocked";
        m.phase = blocked ? "cleanup-deferred" : "cleaned";
        m.outcome = {
          status: blocked ? "blocked" : "succeeded",
          error: blocked
            ? "unpersisted work preserved for recovery"
            : undefined,
          result: {
            baseCommit: m.baseCommit,
            delivery: {
              state: blocked ? "incomplete" : "persisted",
              proof,
              artifacts: m.artifacts,
            },
            ...(codeDelivery
              ? { codeDelivery: codeDelivery.summary }
              : {}),
            ...(publishedDelivery
              ? { publication: publishedDelivery.publication }
              : {}),
            ...(reviewSummary
              ? {
                  review: reviewSummary,
                  commitSha: reviewSummary.evaluatedCommit,
                }
              : {}),
            ...(validationSummary
              ? {
                  validation: validationSummary,
                  commitSha: validationSummary.evaluatedCommit,
                }
              : {}),
            ...(visualReviewSummary
              ? { visualReview: visualReviewSummary }
              : {}),
            cleanup,
            worktreePath: m.worktreePath,
          },
        };
        writeManifest(m);
      }
    }
  }
  if (m.outcome) {
    await attachRestorationProof(
      m,
      root,
      client,
      run.result?.baseCommit ?? null,
    );
  }
  await postRecoveryEvents(m, client);
  await postCleanupEvent(m, client);
  if (!m.outcome) return;
  try {
    await client.post(`${url}/status`, {
      ...m.outcome,
      runnerId: m.runnerId,
      ...(m.fencingToken !== undefined ? { fencingToken: m.fencingToken } : {}),
      ...(m.consumption ? { consumption: m.consumption } : {}),
    });
  } catch (error) {
    if (error instanceof RunnerClientError && error.status === 422) {
      const { run: latest } = await client.get<{ run: ServerRun }>(url);
      if (!adoptServerTerminalOutcome(m, latest)) throw error;
      return;
    }
    throw error;
  }
  m.synced = true;
  writeManifest(m);
}
