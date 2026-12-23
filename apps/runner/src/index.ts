import { createAccessClient } from "@software-factory/access";
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CAPACITY_AUTHORITY_LOST_FAILURE_MESSAGE,
  CAPACITY_STAGES,
  createDecompositionArtifact,
  evaluateCapacity,
  evaluateRatchetSmallPr,
  eligibleModels,
  extractChoices,
  extractDecompositionPlan,
  findJsonObject,
  fallbackAuditFields,
  isGitCommitSha,
  isBlockingVisualReviewFinding,
  isPlainObject,
  modelSpec,
  normalizeHarnessTokens,
  parseRunnerRegistration,
  redactSensitiveText,
  type RunCheckpoint,
  taskChangeNature,
  validateVisualCaptureContract,
  visualFindingsToReviewFindings,
  RESOURCE_AUTHORITY_LOST_FAILURE_MESSAGE,
  unavailableSignals,
  TASK_KINDS,
  type AttemptUsageReport,
  type CapacityEstimate,
  type CapacityReservation,
  type CapacityStage,
  type CleanBaseProof,
  type QaAssignment,
  type QaReport,
  type ModelCandidate,
  type RunRequirements,
  type SharedResourceReservation,
  type TaskKind,
  type ReviewIdentity,
  type VisualCaptureContract,
  type RunnerSnapshot,
} from "@software-factory/core";
import { evaluateRunAdmission } from "./admission";
import {
  createAuthorityWatchdog,
  earliestAuthorityExpiry,
  earliestDeadline,
  type AuthorityWatchdog,
} from "./authority";
import { createClient, RunnerClientError } from "./client";
import { startConsumptionSampler } from "./consumption";
import {
  commitApprovedChanges,
  finalizeCodeDeliveryArtifact,
} from "./code-delivery";
import {
  RunContextFailure,
  persistAuthorizedContextCopy,
  type RunContextFailureReason,
} from "./context";
import {
  createDatabaseAdapterFromEnv,
  provisionRunDatabase,
} from "./database";
import { failContextManifest, finish, stage } from "./delivery";
import {
  classifyAttemptFailure,
  extractHarnessDiagnosticSignals,
  extractOpenCodeOutput,
  legacyFailureReason,
  renderDeliverable,
} from "./evidence";
import { isRunningFrom } from "./installation";
import { createInventoryTracker } from "./inventory";
import { collectMetrics } from "./metrics";
import { assertCleanBaseWorktree, attestCleanBase } from "./clean-base";
import { confirmPermitSharedResources } from "./permit";
import { cleanupIntervalMsFromEnv, cleanupPolicyFromEnv } from "./policy";
import {
  collectQaReport,
  prepareQaDirectory,
  qaBrowserSettings,
  runQaAudit,
} from "./qa";
import { openRunGateway } from "./run-gateway";
import { browseServer,
  integrationsServer,
  buildHarnessRequest, checkHarnessVersion } from "./harness";
import {
  ensureCommitAvailable,
  ensureReviewCommitAvailable,
  finalizeReviewArtifact,
  parseReviewBinding,
  parseReviewOutput,
  type ReviewBinding,
} from "./review";
import {
  observeRunProcessGroup,
  recordHarnessProcess,
} from "./process-observe";
import { parseReworkBinding, type ReworkBinding } from "./rework";
import {
  ensureValidationCommitsAvailable,
  finalizeIntegrationValidationArtifact,
  parseValidationBinding,
  type ValidationBinding,
} from "./validation";
import {
  classifyHarnessProgressLine,
  createProgressReporter,
} from "./progress";
import {
  createReconcileState,
  failRun,
  reconcileRunner,
} from "./reconcile";
import { loadSkills } from "./skills";
import { reconcileHostLoss } from "./recovery";
import {
  retentionPendingPath,
  sweepRecoveryRetention,
} from "./retention";
import {
  manifestReportsSignature,
  reportRunnerManifests,
} from "./reconciliation";
import {
  createWorktree,
  ensureDirectory,
  pathResource,
  runProcessGroup,
  runRootFor,
  worktreeChanges,
  writeManifest,
  type RunManifest,
} from "./runtime";
import {
  sandboxFromEnv,
  type SandboxEvidence,
  type SandboxRun,
} from "./sandbox";
import {
  collectVisualEvidence,
  deliverVisualCaptures,
  prepareVisualCaptureArea,
  renderVisualCapturePrompt,
  type VisualCapturePaths,
} from "./visual-capture";
import {
  finalizeVisualReviewArtifact,
  materializeVisualReviewContext,
  parseVisualReviewContext,
  parseVisualReviewOutput,
  readMaterializedVisualReviewFiles,
  renderVisualReviewPrompt,
  type FinalizedVisualReview,
  type MaterializedVisualReview,
  type VisualReviewContext,
} from "./visual-review";

interface Run {
  id: string;
  projectId: string;
  task: string;
  ticketRef: string;
  prompt: string;
  status: string;
  modelTier?: "economy" | "standard" | "premium";
  requirements: RunRequirements;
  progressSeq?: number;
  fencingToken?: number;
  attempts?: string[];
  selection?: { estimate?: CapacityEstimate } | null;
  issueRepository?: string | null;
  issueNumber?: number | null;
  issueId?: string | null;
  sliceId?: string | null;
  slice?: {
    id: string;
    key: string;
    title: string;
    description: string;
    dependencies: string[];
    readinessCriteria: string[];
  } | null;
  ratchet?: {
    id?: string;
    debtItemKey?: string | null;
    scope?: {
      area?: string;
      paths?: string[];
      maxFiles?: number;
      maxChangedLines?: number;
    } | null;
  } | null;
  visualCaptureContract?: VisualCaptureContract | null;
}
interface ProjectView {
  id: string;
  name: string;
  repoPath: string;
  baseBranch: string;
  policy: Record<string, unknown>;
}
interface PermitBase {
  project: {
    repoPath: string;
    name: string;
    baseBranch: string;
    gitRemote?: string;
    policy?: Record<string, unknown>;
  };
  reservations?: SharedResourceReservation[];
  capacityReservation?: CapacityReservation | null;
  progressSeq?: number;
  fencingToken?: number;
  /** The Run needs a clean base proof before any model is granted. */
  cleanBaseRequired?: boolean;
}
interface Permit extends PermitBase {
  candidate: ModelCandidate;
  attempt?: number;
}
interface PermitBlocked {
  blocked: true;
  reason?: string;
  error?: string;
  budget?: unknown;
  quota?: unknown;
  fallback?: unknown;
  selection?: unknown;
}
interface PermitTransferred {
  transferred: true;
  fromRunnerId?: string;
  toRunnerId?: string;
  reason?: string;
  fallback?: unknown;
  selection?: unknown;
}
function isPermitBlocked(value: unknown): value is PermitBlocked {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { blocked?: unknown }).blocked === true
  );
}
function isPermitTransferred(value: unknown): value is PermitTransferred {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { transferred?: unknown }).transferred === true
  );
}
interface OfferView {
  id: string;
  runId: string;
  runnerId: string;
  expiresAt: string;
  leaseMs?: number;
  fencingToken?: number;
}
interface ClaimResult {
  run: Run;
  offer: OfferView;
}
interface ConfirmResult {
  run: Run;
  offer: OfferView;
  capacityReservation?: CapacityReservation | null;
}
const env = process.env;
const access = createAccessClient({
  baseUrl: env.FACTORY_ORCHESTRATOR_URL ?? "http://127.0.0.1:4310",
  env,
});
const client = createClient(access);
const location =
  env.FACTORY_WORKSPACE_ROOT ??
  path.join(os.homedir(), ".software-factory", "runtime");
ensureDirectory(location);
const root = realpathSync(location);
const runnerId =
  env.FACTORY_RUNNER_ID ??
  `${os
    .hostname()
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")}-local`;
const poll = Number(env.FACTORY_POLL_MS ?? 2000);
const envList = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
let marginsConfig: unknown = {};
if (env.FACTORY_RUNNER_MARGINS?.trim()) {
  try {
    marginsConfig = JSON.parse(env.FACTORY_RUNNER_MARGINS);
  } catch {
    console.error("[runner] FACTORY_RUNNER_MARGINS must be valid JSON");
    process.exit(1);
  }
}
const configuredTasks = envList(env.FACTORY_RUNNER_TASKS);
const sandbox = sandboxFromEnv(env, runnerId);
const registrationResult = parseRunnerRegistration({
  id: runnerId,
  name: env.FACTORY_RUNNER_NAME ?? `${os.hostname()} local`,
  kind: env.FACTORY_RUNNER_KIND ?? "personal",
  profile: env.FACTORY_RUNNER_PROFILE ?? "local",
  host: env.FACTORY_RUNNER_HOST ?? os.hostname(),
  workspaceRoot: root,
  capabilities: {
    tasks: configuredTasks.length ? configuredTasks : [...TASK_KINDS],
    sandbox: sandbox.kind,
  },
  measurementLimits: envList(env.FACTORY_RUNNER_UNMEASURED_SIGNALS),
  margins: marginsConfig,
});
if (!registrationResult.ok) {
  console.error(
    `[runner] invalid registration: ${registrationResult.errors.join("; ")}`,
  );
  process.exit(1);
}
const registration = registrationResult.value;
const sandboxProblem = sandbox.check();
if (sandboxProblem) {
  console.error(`[runner] ${sandboxProblem}`);
  process.exit(1);
}
/** Asks the Harness about itself, in the place where Runs will use it. */
async function askHarness(args: string[]): Promise<string | null> {
  const prepared = await sandbox.prepare({
    purpose: "catalog",
    command: "opencode",
    args,
    env: process.env,
    timeoutMs: 10_000,
  });
  try {
    return await new Promise((resolve) => {
      execFile(
        prepared.command,
        prepared.args,
        {
          env: prepared.env,
          encoding: "utf8",
          timeout: 10_000,
          maxBuffer: 16 * 1024 * 1024,
        },
        (error, stdout) => resolve(error ? null : stdout),
      );
    });
  } finally {
    await prepared.release();
  }
}
const harnessVersion = checkHarnessVersion(
  (await askHarness(["--version"])) ?? "",
);
if (!harnessVersion.ok) {
  console.error(`[runner] ${harnessVersion.reason}`);
  process.exit(1);
}
const { version: installedHarness } = harnessVersion;
const contextBudgetTokens = Number(env.FACTORY_CONTEXT_BUDGET_TOKENS) || null;
const progressIntervalRaw = Number(env.FACTORY_PROGRESS_INTERVAL_MS ?? 1000);
const progressInterval =
  Number.isFinite(progressIntervalRaw) && progressIntervalRaw >= 0
    ? progressIntervalRaw
    : 1000;
const stop = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => stop.abort());
// One local pilot per host. Kernel releases the socket even after a crash.
const lock = Bun.listen({
  hostname: "127.0.0.1",
  port: Number(env.FACTORY_LOCK_PORT ?? 4311),
  socket: {
    open(s) {
      s.end();
    },
    data() {},
  },
});
let active = false;
let pending = 0;
let localStage: CapacityStage = "normal";
const databaseAdapter = createDatabaseAdapterFromEnv(env);
const cleanupPolicy = cleanupPolicyFromEnv(env);
const cleanupIntervalMs = cleanupIntervalMsFromEnv(env);
const retentionIntervalRaw = Number(
  env.FACTORY_RETENTION_INTERVAL_MS ?? cleanupIntervalMs,
);
const retentionIntervalMs =
  Number.isFinite(retentionIntervalRaw) && retentionIntervalRaw > 0
    ? Math.floor(retentionIntervalRaw)
    : cleanupIntervalMs;
const reconcileState = createReconcileState();
let lastRetentionSweepAt = Date.now();
let lastReportedSignature: string | null = null;
let reportedManifests = false;
const inventoryTracker = createInventoryTracker(
  root,
  databaseAdapter,
  cleanupPolicy,
  { catalogCacheMs: Math.max(1_000, poll) },
);
/**
 * What the Orchestrator last heard about this machine. The timer also sends
 * heartbeats, so the loop reads this one instead of keeping its own copy.
 */
let latestSnapshot!: RunnerSnapshot & { stage: CapacityStage };
async function heartbeat(reconciled = false) {
  const snapshot = collectMetrics({
    id: registration.id,
    name: registration.name,
    kind: registration.kind,
    host: registration.host,
    workspaceRoot: root,
    activeRuns: Number(active),
  }, { sandbox });
  const unmeasured = unavailableSignals(
    snapshot,
    registration.measurementLimits,
  );
  const measured = { ...snapshot, unmeasuredSignals: unmeasured };
  const assessment = evaluateCapacity(
    measured,
    registration.margins,
    {
      diskMb: 1,
      memoryMb: 1,
      cpuCores: 0.001,
    },
    { previousStage: localStage },
  );
  const inventory = inventoryTracker.refreshIfChanged();
  const current = {
    ...measured,
    stage: assessment.stage,
    pending,
    pendingResources: inventory.summary,
  };
  const response = await client.post<{
    reconciliationRequired?: boolean;
    stage?: string;
  }>("/api/runners/heartbeat", {
    ...current,
    ...(reconciled ? { reconciled: true } : {}),
  });
  const stage =
    typeof response?.stage === "string" &&
    CAPACITY_STAGES.includes(response.stage as CapacityStage)
      ? (response.stage as CapacityStage)
      : assessment.stage;
  localStage = stage;
  latestSnapshot = { ...current, stage };
  return {
    reconciliationRequired: response?.reconciliationRequired === true,
  };
}
async function execute(
  run: Run,
  snapshot: typeof latestSnapshot,
  fencingToken?: number,
) {
  const url = `/api/runs/${run.id}`;
  const token = fencingToken ?? run.fencingToken;
  const fenced = (body: Record<string, unknown>) => ({
    ...body,
    ...(token !== undefined ? { fencingToken: token } : {}),
  });
  const end = (status: string, error: string, result = {}) =>
    client.post(`${url}/status`, fenced({ runnerId, status, error, result }));
  const runRoot = runRootFor(root, run.id);
  if (run.status !== "running" || existsSync(runRoot))
    return end(
      "failed",
      "recovery: interrupted assignment; inspect preserved runtime",
      { reason: "recovery" },
    );
  const { assessment: capacity } = evaluateRunAdmission(
    snapshot,
    registration.margins,
    run,
  );
  if (!capacity.allowed)
    return end("blocked", capacity.reasons.join("; "), {
      reason: "capacity",
      capacity,
    });
  // Phase 1: confirm assignment and reservations before spawning any process.
  let confirmation: PermitBase | null;
  const confirmationSentAt = Date.now();
  try {
    const confirmationResponse = await client.post<
      PermitBase | PermitBlocked | null
    >(`${url}/permit`, fenced({ runnerId, confirm: true }));
    if (isPermitBlocked(confirmationResponse)) {
      console.error(
        `[runner] budget blocked ${run.id}: ${confirmationResponse.error ?? confirmationResponse.reason ?? "blocked"}; no runtime created`,
      );
      return;
    }
    confirmation = confirmationResponse;
  } catch (error) {
    if (
      error instanceof RunnerClientError &&
      [403, 404, 409].includes(error.status)
    ) {
      console.error(
        `[runner] permit confirmation rejected for ${run.id}; no runtime created`,
      );
      return;
    }
    throw error;
  }
  if (!confirmation) return end("blocked", "no authorized model");
  const initialConfirmation = confirmPermitSharedResources({
    runId: run.id,
    sharedResources: run.requirements.sharedResources,
    reservations: confirmation.reservations,
  });
  if (!initialConfirmation.confirmed) {
    try {
      await end(
        "blocked",
        `permit missing confirmed shared resources: ${initialConfirmation.missing.join(", ")}`,
        {
          reason: "shared-resources-unconfirmed",
          missing: initialConfirmation.missing,
        },
      );
    } catch {
      // The Orchestrator already reconciled the Run.
    }
    return;
  }
  const attempted: string[] = [...(run.attempts ?? [])];
  let available: string[] = [];
  const permit = () =>
    client.post<Permit | PermitBlocked | PermitTransferred | null>(
      `${url}/permit`,
      fenced({ runnerId, available, attempted }),
    );
  const runAbort = new AbortController();
  const onStop = () => runAbort.abort();
  stop.signal.addEventListener("abort", onStop, { once: true });
  let authorityLost = false;
  let choice: Permit | null = null;
  const declaredKeys = run.requirements.sharedResources ?? [];
  const hasSharedResources = declaredKeys.length > 0;
  let watchdog: AuthorityWatchdog | null = null;
  const progress = createProgressReporter({
    intervalMs: progressInterval,
    initialSeq: confirmation.progressSeq ?? run.progressSeq ?? 0,
    send: async (signal) => {
      const observedAt = Date.now();
      const result = await client.post<{
        expiresAt?: string | null;
        expiresInMs?: number | null;
        renewed?: SharedResourceReservation[];
        capacityReservation?: CapacityReservation | null;
      }>(`${url}/progress`, fenced({ runnerId, progress: signal }));
      return { ...result, observedAt };
    },
    onConfirmed: (result) => {
      if (!result) return;
      const sharedEarliest = hasSharedResources
        ? earliestAuthorityExpiry(
            result.renewed,
            declaredKeys,
            result.observedAt,
          )
        : null;
      const capacityExpiry = result.capacityReservation?.expiresAt ?? null;
      const earliest = earliestDeadline(sharedEarliest, capacityExpiry);
      if (earliest !== null) watchdog?.update(earliest);
      else if (
        typeof result.expiresInMs === "number" &&
        typeof result.observedAt === "number"
      )
        watchdog?.update(result.observedAt + result.expiresInMs);
      else if (typeof result.expiresAt === "string")
        watchdog?.update(result.expiresAt);
    },
    onAuthorityLost: () => {
      authorityLost = true;
      progress.stop();
      runAbort.abort();
    },
    onTransientError: () => {
      console.error(`[runner] transient progress failure for ${run.id}`);
    },
  });
  // Verification commands may take longer than a reservation TTL; each one
  // keeps confirming progress until it ends or reaches its own time limit.
  const verificationLiveness = {
    onProgress: () => progress.record("run-event", "verification"),
    progressIntervalMs: progressInterval,
    abortSignal: runAbort.signal,
  };
  const loseAuthority = () => {
    authorityLost = true;
    progress.stop();
    runAbort.abort();
  };
  const initialExpiry = earliestDeadline(
    earliestAuthorityExpiry(
      confirmation.reservations ?? [],
      declaredKeys,
      confirmationSentAt,
    ),
    confirmation.capacityReservation?.expiresAt ?? null,
  );
  if (initialExpiry !== null) {
    watchdog = createAuthorityWatchdog({
      expiresAt: initialExpiry,
      onExpired: () => {
        if (authorityLost) return;
        authorityLost = true;
        progress.stop();
        runAbort.abort();
      },
    });
  }
  /**
   * Keeps the reservations while local work runs before the Harness. No other
   * request may run meanwhile: the Orchestrator refuses a repeated sequence.
   */
  const whilePreparing = async <T>(work: () => Promise<T>): Promise<T> => {
    const timer = setInterval(
      () => progress.record("run-event", "preparing"),
      Math.max(progressInterval, 50),
    );
    try {
      return await work();
    } finally {
      clearInterval(timer);
      await progress.flush();
      progress.record("run-event", "preparing", true);
      await progress.flush();
    }
  };
  // Only after the Orchestrator confirmed reservations may any process run.
  available =
    (await whilePreparing(() => askHarness(["models"])))
      ?.trim()
      .split(/\s+/) ?? [];
  const project = confirmation.project;
  let reviewBinding: ReviewBinding | null = null;
  let visualReviewContext: VisualReviewContext | null = null;
  let reworkBinding: ReworkBinding | null = null;
  let validationBinding: ValidationBinding | null = null;
  if (run.task === "automated-review") {
    const reviewPayload = await client.get<Record<string, unknown>>(
      `${url}/review`,
    );
    reviewBinding = parseReviewBinding(reviewPayload);
    if (
      reviewPayload.visualReviewContext !== undefined &&
      reviewPayload.visualReviewContext !== null
    ) {
      visualReviewContext = parseVisualReviewContext(
        reviewPayload.visualReviewContext,
      );
    }
    ensureReviewCommitAvailable({
      repoPath: project.repoPath,
      gitRemote: project.gitRemote ?? "",
      binding: reviewBinding,
    });
  } else if (run.task === "rework") {
    reworkBinding = parseReworkBinding(
      await client.get<unknown>(`${url}/rework`),
    );
    ensureCommitAvailable({
      repoPath: project.repoPath,
      gitRemote: project.gitRemote ?? "",
      commitSha: reworkBinding.evaluatedCommit,
      branches: [
        `factory/run/${reworkBinding.branchOwnerRunId}`,
        `factory/run/${reworkBinding.sourceRunId}`,
      ],
    });
  } else if (run.task === "integration-validation") {
    validationBinding = parseValidationBinding(
      await client.get<unknown>(`${url}/validation`),
    );
    ensureValidationCommitsAvailable({
      repoPath: project.repoPath,
      gitRemote: project.gitRemote ?? "",
      baseBranch: project.baseBranch,
      binding: validationBinding,
    });
  }
  let qaAssignment: QaAssignment | null = null;
  if (run.task === "qa") {
    qaAssignment = await client.get<QaAssignment>(`${url}/qa`);
    if (qaAssignment.commit)
      ensureCommitAvailable({
        repoPath: project.repoPath,
        gitRemote: project.gitRemote ?? "",
        commitSha: qaAssignment.commit,
        branches: qaAssignment.branches,
      });
  }
  let cleanBaseProof: CleanBaseProof | null = null;
  if (confirmation.cleanBaseRequired) {
    const attested = await attestCleanBase({
      client,
      url,
      identity: fenced({ runnerId }),
      repoPath: project.repoPath,
      gitRemote: project.gitRemote ?? "",
      baseBranch: project.baseBranch,
      runRoot,
      onProgress: () => progress.record("run-event", "clean-base"),
      progressIntervalMs: progressInterval,
    }).catch((error: unknown) => {
      if (
        error instanceof RunnerClientError &&
        [403, 404, 409].includes(error.status)
      )
        return null;
      throw error;
    });
    if (!attested?.ok) {
      console.error(
        `[runner] clean base not proven for ${run.id}: ${attested?.reason ?? "assignment lost"}; no runtime created`,
      );
      progress.stop();
      watchdog?.stop();
      stop.signal.removeEventListener("abort", onStop);
      if (attested)
        await end("blocked", `clean base not proven: ${attested.reason}`, {
          reason: "clean-base",
        }).catch(() => undefined);
      return;
    }
    cleanBaseProof = attested.proof;
  }
  // Enforce the first selection/permit (including dedicated maintenance
  // admission and budget/capacity reservation) before creating any runtime,
  // worktree or running status. If the Orchestrator blocks here, the Run ends
  // without runtime artifacts.
  let initialSelection:
    | Permit
    | PermitBlocked
    | PermitTransferred
    | null = null;
  const initialSelectionSentAt = Date.now();
  if (run.task !== "integration-validation") {
    try {
      initialSelection = await permit();
    } catch (error) {
      if (
        error instanceof RunnerClientError &&
        [403, 404, 409].includes(error.status)
      ) {
        console.error(
          `[runner] model permit rejected for ${run.id}; no runtime created`,
        );
        progress.stop();
        watchdog?.stop();
        stop.signal.removeEventListener("abort", onStop);
        return;
      }
      throw error;
    }
    if (isPermitTransferred(initialSelection)) {
      console.error(
        `[runner] run ${run.id} transferred to ${initialSelection.toRunnerId ?? "another runner"}; no runtime created`,
      );
      progress.stop();
      watchdog?.stop();
      stop.signal.removeEventListener("abort", onStop);
      return;
    }
    if (isPermitBlocked(initialSelection)) {
      console.error(
        `[runner] selection blocked ${run.id}: ${initialSelection.error ?? initialSelection.reason ?? "blocked"}; no runtime created`,
      );
      progress.stop();
      watchdog?.stop();
      stop.signal.removeEventListener("abort", onStop);
      return;
    }
    if (!initialSelection?.candidate) {
      try {
        await end("failed", "no authorized model");
      } catch {
        // The assignment may already be inactive.
      }
      progress.stop();
      watchdog?.stop();
      stop.signal.removeEventListener("abort", onStop);
      return;
    }
    // The watchdog takes these before the preparation confirms later ones.
    if (typeof initialSelection.progressSeq === "number")
      progress.syncSequence(initialSelection.progressSeq);
    const latestExpiry = earliestDeadline(
      earliestAuthorityExpiry(
        initialSelection.reservations,
        declaredKeys,
        initialSelectionSentAt,
      ),
      initialSelection.capacityReservation?.expiresAt ?? null,
    );
    if (latestExpiry !== null) watchdog?.update(latestExpiry);
  }
  const worktreePath = path.join(runRoot, "worktree");
  const tmp = path.join(runRoot, "tmp");
  const cacheDir = path.join(runRoot, "cache");
  // The Harness TMPDIR lives inside the regenerable cache resource: the
  // OpenCode/Bun runtime leaves native-module extractions there on every
  // invocation, and those must not be mistaken for unpersisted work in `tmp`.
  const harnessTmp = path.join(cacheDir, "tmp");
  ensureDirectory(path.dirname(runRoot));
  if (realpathSync(path.dirname(runRoot)) !== path.dirname(runRoot))
    throw new Error("unsafe runtime");
  mkdirSync(runRoot, { mode: 0o700 });
  const createdAt = new Date().toISOString();
  const baseRef = `refs/remotes/origin/${project.baseBranch}`;
  const contextBaseRef =
    validationBinding?.baseRef ??
    reviewBinding?.baseRef ??
    reworkBinding?.baseRef ??
    baseRef;
  const m: RunManifest = writeManifest({
    version: 1,
    runnerId,
    fencingToken: token,
    runId: run.id,
    projectId: run.projectId,
    owner: "factory",
    runRoot,
    worktreePath,
    repoPath: project.repoPath,
    baseCommit: null,
    process: null,
    artifacts: [],
    deliveryProof: null,
    resources: [
      pathResource("worktree", run.id, runRoot, "worktree", createdAt),
      pathResource("temp-dir", run.id, runRoot, "tmp", createdAt),
      pathResource("cache", run.id, runRoot, "cache", createdAt),
    ],
    phase: "allocated",
    contextFacts: {
      baseRef: contextBaseRef,
      task: run.task,
      ticketRef: run.ticketRef,
      prompt: run.prompt,
    },
    createdAt,
    updatedAt: "",
  });
  const diskLimit = new AbortController();
  const consumptionSampler = startConsumptionSampler({
    runRoot,
    // On the host, the reservation is an estimate and the disk is shared.
    ...(sandbox.kind === "native"
      ? {}
      : {
          diskLimitMb: run.requirements.diskMb,
          onDiskLimit: () => diskLimit.abort(),
        }),
  });
  let failureError: string | undefined;
  let contextFailure: RunContextFailureReason | null = null;
  let permitBlock: PermitBlocked | null = null;
  let transferred: PermitTransferred | null = null;
  try {
    ensureDirectory(tmp);
    ensureDirectory(cacheDir);
    ensureDirectory(harnessTmp);
    ensureDirectory(path.join(runRoot, "evidence"));
    const captureContract = run.visualCaptureContract ?? null;
    let capturePaths: VisualCapturePaths | null = null;
    if (captureContract) {
      capturePaths = prepareVisualCaptureArea(runRoot, captureContract);
    }
    let visualReviewMaterialized: MaterializedVisualReview | null = null;
    if (visualReviewContext) {
      visualReviewMaterialized = await materializeVisualReviewContext({
        runRoot,
        context: visualReviewContext,
        fetchBytes: async (pathname) => {
          const response = await access.fetch(pathname, {
            signal: AbortSignal.timeout(15000),
          });
          if (!response.ok)
            throw new Error(
              `visual review artifact fetch failed (${response.status})`,
            );
          return new Uint8Array(await response.arrayBuffer());
        },
      });
    }
    let runDatabase: string | undefined;
    if (
      ["1", "true"].includes(
        (env.FACTORY_PROVISION_RUN_DATABASE ?? "").toLowerCase(),
      )
    ) {
      const provisioned = provisionRunDatabase(m, databaseAdapter);
      if (!provisioned.ok) {
        throw new Error(
          `database provisioning failed: ${provisioned.reason}`,
        );
      }
      runDatabase = provisioned.database;
      writeManifest(m);
    }
    const { baseCommit: checkoutCommit } = await whilePreparing(() => createWorktree(
      project.repoPath,
      validationBinding
        ? validationBinding.baseCommit
        : reviewBinding
          ? reviewBinding.evaluatedCommit
          : reworkBinding
            ? reworkBinding.evaluatedCommit
            : (qaAssignment?.commit ??
              cleanBaseProof?.baseCommit ??
              baseRef),
      worktreePath,
    ));
    if (cleanBaseProof) assertCleanBaseWorktree(worktreePath, cleanBaseProof);
    const deliveryBaseCommit = reworkBinding
      ? reworkBinding.baseCommit
      : validationBinding
        ? validationBinding.baseCommit
        : checkoutCommit;
    m.baseCommit = deliveryBaseCommit;
    m.phase = "running";
    writeManifest(m);
    await client.post(
      `${url}/status`,
      fenced({
        runnerId,
        status: "running",
        result: reviewBinding
          ? {
              baseCommit: checkoutCommit,
              baseRef: reviewBinding.baseRef,
              commitSha: reviewBinding.evaluatedCommit,
              reviewBinding: {
                sourceRunId: reviewBinding.sourceRunId,
                ...(reviewBinding.branchOwnerRunId
                  ? { branchOwnerRunId: reviewBinding.branchOwnerRunId }
                  : {}),
                evaluatedCommit: reviewBinding.evaluatedCommit,
                baseRef: reviewBinding.baseRef,
                baseCommit: reviewBinding.baseCommit,
                diffChecksum: reviewBinding.diffChecksum,
                sourceContextChecksum: reviewBinding.sourceContextChecksum,
                sourceDeliveryChecksum: reviewBinding.sourceDeliveryChecksum,
              },
            }
          : reworkBinding
            ? {
                baseCommit: deliveryBaseCommit,
                baseRef: reworkBinding.baseRef,
                commitSha: reworkBinding.evaluatedCommit,
                reworkBinding: {
                  reviewRunId: reworkBinding.reviewRunId,
                  sourceRunId: reworkBinding.sourceRunId,
                  reworkRunId: reworkBinding.reworkRunId,
                  baseRef: reworkBinding.baseRef,
                  baseCommit: reworkBinding.baseCommit,
                  evaluatedCommit: reworkBinding.evaluatedCommit,
                  attempt: reworkBinding.attempt,
                  maxAttempts: reworkBinding.maxAttempts,
                  branchOwnerRunId: reworkBinding.branchOwnerRunId,
                },
              }
            : validationBinding
              ? {
                  baseCommit: deliveryBaseCommit,
                  baseRef: validationBinding.baseRef,
                  commitSha: validationBinding.evaluatedCommit,
                  validationBinding: {
                    validationRunId: validationBinding.validationRunId,
                    sourceRunId: validationBinding.sourceRunId,
                    reviewRunId: validationBinding.reviewRunId,
                    branchOwnerRunId: validationBinding.branchOwnerRunId,
                    baseRef: validationBinding.baseRef,
                    baseCommit: validationBinding.baseCommit,
                    evaluatedCommit: validationBinding.evaluatedCommit,
                    sourceBaseRef: validationBinding.sourceBaseRef,
                    sourceBaseCommit: validationBinding.sourceBaseCommit,
                    trigger: validationBinding.trigger,
                  },
                }
              : { baseCommit: checkoutCommit, baseRef },
      }),
    );
    const verifiedContext = await persistAuthorizedContextCopy(m, client, {
      runId: run.id,
      projectId: run.projectId,
      baseCommit: deliveryBaseCommit,
      baseRef: contextBaseRef,
      task: run.task,
      ticketRef: run.ticketRef,
      prompt: run.prompt,
    });
    const context = verifiedContext.context;
    progress.record("run-event", "running");
    if (validationBinding) {
      const knownSecrets = [env.FACTORY_GITHUB_TOKEN];
      try {
        const finalized = finalizeIntegrationValidationArtifact({
          runId: run.id,
          binding: validationBinding,
          worktreePath,
          knownSecrets,
          buildContent: (facts) => ({
            reportContent: `# Validação de integração\n\n- Run: ${run.id}\n- Task: integration-validation\n- Origem: ${facts.binding.sourceRunId}\n- Revisão: ${facts.binding.reviewRunId ?? "—"}\n- Base: ${facts.binding.baseRef}@${facts.binding.baseCommit}\n- Base da revisão: ${facts.binding.sourceBaseRef ?? "—"}@${facts.binding.sourceBaseCommit ?? "—"}\n- Commit aprovado: ${facts.binding.evaluatedCommit}\n- Gatilho: ${facts.binding.trigger}\n- Veredito: ${facts.verdict}\n- Arquivos em conflito: ${facts.conflictFiles.length ? facts.conflictFiles.join(", ") : "nenhum"}\n- Já integrado: ${facts.alreadyIntegrated ? "sim" : "não"}\n- Árvore composta: ${facts.composedTree ?? "—"}\n`,
            summary: {
              runId: run.id,
              task: "integration-validation",
              ticketRef: run.ticketRef,
              validationRunId: run.id,
              sourceRunId: facts.binding.sourceRunId,
              reviewRunId: facts.binding.reviewRunId,
              baseRef: facts.binding.baseRef,
              baseCommit: facts.binding.baseCommit,
              evaluatedCommit: facts.binding.evaluatedCommit,
              sourceBaseRef: facts.binding.sourceBaseRef,
              sourceBaseCommit: facts.binding.sourceBaseCommit,
              trigger: facts.binding.trigger,
              verdict: facts.verdict,
              conflictFiles: facts.conflictFiles,
              composedTree: facts.composedTree,
              alreadyIntegrated: facts.alreadyIntegrated,
            },
          }),
        });
        const extras = [
          {
            kind: "integration-validation",
            name: "integration-validation.json",
            content: finalized.artifactContent,
          },
        ];
        stage(
          m,
          finalized.reportContent,
          finalized.summaryPayload ?? JSON.parse(finalized.summaryContent),
          extras,
          { knownSecrets },
        );
      } catch (error) {
        failureError = `integration validation failed: ${redactSensitiveText(
          error instanceof Error ? error.message : String(error),
          knownSecrets,
        )}`;
      }
    } else {
    const writeTask =
      taskChangeNature(context.run.task as TaskKind) === "write";
    const blockBeforeHarness = async (
      error: string,
      result: Record<string, unknown>,
    ) => {
      try {
        await end("blocked", error, result);
      } catch {
        // The Orchestrator already reconciled the Run.
      }
      await failRun(m, root, databaseAdapter, "failed", { error });
      await finish(m, root, client, databaseAdapter);
    };
    const { checkpoint } = await client.get<{
      checkpoint: RunCheckpoint | null;
    }>(`${url}/checkpoint?runnerId=${encodeURIComponent(runnerId)}`);
    await using gateway = await openRunGateway({
      client,
      runId: run.id,
      runnerId,
      fenced,
    });
    const onHost = sandbox.kind === "native";
    const qaDirectory = qaAssignment && prepareQaDirectory(cacheDir);
    // The Dispatcher answers from its snapshot, and nothing else reaches it.
    const alone = run.task === "dispatch";
    const browse = alone
      ? null
      : browseServer({
          qa: qaAssignment && qaBrowserSettings(qaAssignment, qaDirectory!),
          gateway,
          policy: project.policy ?? {},
          task: context.run.task as TaskKind,
          worktree: worktreePath,
          capture: capturePaths,
          env,
          onHost,
        });
    const integrations = alone
      ? null
      : integrationsServer({ gateway, env, onHost });
    if (qaAssignment && !browse) {
      await blockBeforeHarness(
        "this Runner has no browser for the project's application",
        { reason: "browser-unavailable" },
      );
      return;
    }
    if (isRunningFrom(project.repoPath)) {
      await blockBeforeHarness(
        "this Runner runs from the checkout the Run would change",
        { reason: "self-maintenance-checkout-in-use" },
      );
      return;
    }
    const loaded = loadSkills({
      policy: alone ? {} : (project.policy ?? {}),
      task: context.run.task as TaskKind,
      worktree: worktreePath,
      baseCommit: reviewBinding?.baseCommit ?? deliveryBaseCommit,
    });
    if (!loaded.ok) {
      await blockBeforeHarness(loaded.error, { reason: "skill-invalid" });
      return;
    }
    const prepared = buildHarnessRequest({
      runRoot,
      run: {
        task: context.run.task as TaskKind,
        ticketRef: context.run.ticketRef,
        prompt: context.run.prompt,
        slice: run.slice,
      },
      project: {
        id: run.projectId,
        baseBranch: project.baseBranch,
        baseCommit: deliveryBaseCommit,
      },
      checkpoint,
      visual: {
        instructions: [
          ...(captureContract && capturePaths
            ? [
                renderVisualCapturePrompt(captureContract, capturePaths, {
                  browse: browse !== null,
                }),
              ]
            : []),
          ...(visualReviewContext && visualReviewMaterialized
            ? [
                renderVisualReviewPrompt(
                  visualReviewContext,
                  visualReviewMaterialized,
                ),
              ]
            : []),
        ],
        directories: [
          ...(capturePaths ? [path.dirname(capturePaths.contractPath)] : []),
          ...(capturePaths ? [capturePaths.directory] : []),
          ...(visualReviewMaterialized
            ? [visualReviewMaterialized.directory]
            : []),
        ].filter((entry, index, all) => all.indexOf(entry) === index),
        review: Boolean(visualReviewMaterialized),
      },
      browse,
      journey: Boolean(qaAssignment?.intention),
      integrations,
      browserSecrets: Boolean(browse && gateway?.secrets.length),
      variables: gateway?.project?.names,
      skills: loaded.skills.map(({ id }) => id),
      ...(contextBudgetTokens ? { budgetTokens: contextBudgetTokens } : {}),
    });
    if (!prepared.ok) {
      await blockBeforeHarness(prepared.error, {
        reason: "context-over-budget",
        context: prepared.report,
      });
      return;
    }
    const harness = prepared.request;
    const sandboxRun: SandboxRun = {
      id: run.id,
      cwd: worktreePath,
      repoPath: project.repoPath,
      writable: [
        worktreePath,
        tmp,
        cacheDir,
        ...(capturePaths ? [capturePaths.directory] : []),
      ],
      readable: [
        ...(gateway ? [gateway.directory] : []),
        ...(capturePaths ? [capturePaths.contractPath] : []),
        ...(visualReviewMaterialized
          ? [visualReviewMaterialized.directory]
          : []),
      ],
      cacheDir,
      limits: run.requirements,
    };
    let qaAudit: QaReport["audit"] = null;
    const reportQa = (text: string) =>
      client.post(
        `${url}/qa`,
        fenced({
          runnerId,
          ...collectQaReport({
            assignment: qaAssignment!,
            directory: qaDirectory!,
            audit: qaAudit,
            text,
          }),
        }),
      );
    if (qaAssignment?.audit) {
      // No agent takes part in it, and none can replace it.
      qaAudit = await runQaAudit({
        assignment: qaAssignment,
        directory: qaDirectory!,
        policy: project.policy ?? {},
        server: browse!,
        sandbox,
        run: sandboxRun,
        env: {
          PATH: env.PATH,
          HOME: env.HOME,
          LANG: env.LANG,
          TMPDIR: harnessTmp,
          XDG_CACHE_HOME: cacheDir,
        },
        abortSignal: runAbort.signal,
        onProgress: () => progress.record("run-event", "verification"),
      });
      if (!authorityLost) await reportQa("");
    }
    let choice: Permit | null = initialSelection as Permit;
    const phase2Confirmation = confirmPermitSharedResources({
      runId: run.id,
      sharedResources: run.requirements.sharedResources,
      reservations: choice.reservations,
    });
    if (!phase2Confirmation.confirmed) {
      try {
        await end(
          "blocked",
          `permit missing confirmed shared resources: ${phase2Confirmation.missing.join(", ")}`,
          {
            reason: "shared-resources-unconfirmed",
            missing: phase2Confirmation.missing,
          },
        );
      } catch {
        // The Orchestrator already reconciled the Run.
      }
      await failRun(m, root, databaseAdapter, "failed", {
        error: "permit missing confirmed shared resources",
      });
      await finish(m, root, client, databaseAdapter);
      return;
    }
    while (choice && !stop.signal.aborted && !authorityLost) {
      if (
        choice.project.repoPath !== project.repoPath ||
        choice.project.baseBranch !== project.baseBranch ||
        worktreeChanges(worktreePath, checkoutCommit).changesPresent
      )
        break;
      const model = modelSpec(choice.candidate);
      attempted.push(model);
      progress.record("run-event", "model-attempt");
      await client.post(
        `${url}/events`,
        fenced({
          runnerId,
          type: "harness.prepared",
          data: {
            model,
            harness: "opencode",
            harnessVersion: installedHarness,
            profile: harness.profileId,
            context: harness.report,
            skills: loaded.skills,
            changedSkills: loaded.changed,
          },
        }),
      ).catch((error) => {
        // Evidence only: losing it must not stop the attempt.
        console.error(
          `[runner] harness event failed for ${run.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
      const stdoutPath = path.join(tmp, `${attempted.length}.jsonl`);
      const stderrPath = path.join(tmp, `${attempted.length}.stderr`);
      let stdoutBuffer = "";
      const group: {
        identity: Awaited<ReturnType<typeof runProcessGroup>>["processIdentity"];
      } = { identity: null };
      const timeoutMs = Number(env.FACTORY_OPENCODE_TIMEOUT_MS ?? 600000);
      const command = await sandbox.prepare({
        purpose: "harness",
        run: sandboxRun,
        timeoutMs,
        command: "opencode",
        args: [
          "run",
          "--standalone",
          "--model",
          model,
          "--format",
          "json",
          "--agent",
          harness.agent,
          "--title",
          `sf-${context.run.id}`,
          harness.prompt,
        ],
        env: {
          PATH: env.PATH,
          HOME: env.HOME,
          LANG: env.LANG,
          TMPDIR: harnessTmp,
          XDG_CACHE_HOME: cacheDir,
          FACTORY_RUN_ROOT: runRoot,
          FACTORY_RUN_ID: run.id,
          FACTORY_RUN_TMP_DIR: tmp,
          FACTORY_RUN_CACHE_DIR: cacheDir,
          ...(capturePaths
            ? {
                FACTORY_VISUAL_CAPTURE_CONTRACT: capturePaths.contractPath,
                FACTORY_VISUAL_EVIDENCE_DIR: capturePaths.directory,
              }
            : {}),
          ...(runDatabase
            ? { FACTORY_RUN_DATABASE: runDatabase }
            : {}),
          OPENCODE_CONFIG_CONTENT: harness.config,
        },
      });
      let sandboxEvidence: SandboxEvidence | null = null;
      const result = await runProcessGroup({
        command: command.command,
        args: command.args,
        env: command.env,
        cwd: worktreePath,
        stdoutPath,
        stderrPath,
        timeoutMs,
        abortSignal: AbortSignal.any([runAbort.signal, diskLimit.signal]),
        onSpawn(identity) {
          group.identity = identity;
          if (recordHarnessProcess(m, identity)) writeManifest(m);
          // Elsewhere, this group is only the client of the Sandbox, and its
          // usage would teach IntraCode that Runs cost nothing.
          if (sandbox.kind === "native")
            consumptionSampler.watchProcessGroup(identity.pgid);
        },
        onOutput(chunk) {
          stdoutBuffer += chunk;
          let newline = stdoutBuffer.indexOf("\n");
          while (newline >= 0) {
            const line = stdoutBuffer.slice(0, newline);
            stdoutBuffer = stdoutBuffer.slice(newline + 1);
            const signal = classifyHarnessProgressLine(line);
            if (signal)
              progress.record(
                signal,
                signal === "harness-step" ? "step" : undefined,
              );
            newline = stdoutBuffer.indexOf("\n");
          }
        },
      }).finally(async () => {
        sandboxEvidence = await command.release();
      });
      if (sandboxEvidence)
        await client
          .post(
            `${url}/events`,
            fenced({
              runnerId,
              type: "sandbox.finished",
              data: {
                ...(sandboxEvidence as SandboxEvidence),
                attempt: attempted.length,
              },
            }),
          )
          .catch(() => {
            // Evidence only: losing it must not stop the attempt.
            console.error(`[runner] sandbox event failed for ${run.id}`);
          });
      if (group.identity) {
        const observed = observeRunProcessGroup(m, group.identity.pgid, {
          leaderPid: group.identity.pid,
        });
        if (observed.length > 0) writeManifest(m);
      }
      if (stdoutBuffer.trim()) {
        const signal = classifyHarnessProgressLine(stdoutBuffer);
        if (signal) progress.record(signal);
        stdoutBuffer = "";
      }
      consumptionSampler.clearProcessGroup();
      await progress.flush();
      group.identity = null;
      m.process = null;
      writeManifest(m);
      if (authorityLost) break;
      // The project's code is the agent's too, so it may have read a value.
      const said = (file: string) => {
        const text = readFileSync(file, "utf8");
        return gateway?.project?.redact(text) ?? text;
      };
      const raw = said(stdoutPath);
      const errors = said(stderrPath);
      const output = extractOpenCodeOutput(raw);
      unlinkSync(stdoutPath);
      unlinkSync(stderrPath);
      if (stop.signal.aborted || authorityLost) break;
      if (diskLimit.signal.aborted) {
        failureError = `Sandbox disk limit reached: ${run.requirements.diskMb} MB`;
        break;
      }
      // Another model would meet the same limit: the Run asked for too little.
      if (
        result.code !== 0 &&
        (sandboxEvidence as SandboxEvidence | null)?.memoryLimitReached
      ) {
        failureError = `Sandbox memory limit reached: ${run.requirements.memoryMb} MB`;
        break;
      }
      const harnessClassification = classifyAttemptFailure({
        harness: {
          exitCode: result.code,
          timedOut: result.timedOut,
          signal: result.signal ?? null,
          finishReason: output.finishReason,
          errorEvents: [
            ...output.errors,
            ...extractHarnessDiagnosticSignals(errors),
          ],
        },
        environment: {
          stage: snapshot.stage ?? null,
          runnerSaturated:
            snapshot.stage === "critical" ||
            snapshot.stage === "emergency",
          capacityDenied: snapshot.stage === "emergency",
        },
      });
      const denied =
        harnessClassification.cause === "invalid-authorization";
      const succeededAttempt =
        !denied &&
        result.code === 0 &&
        !result.timedOut &&
        Boolean(output.text) &&
        !output.failed &&
        output.finishReason === "stop";
      {
        const usageFailureCause = succeededAttempt
          ? null
          : harnessClassification.cause;
        const costUsd =
          typeof output.cost === "number" &&
          Number.isFinite(output.cost) &&
          output.cost >= 0
            ? output.cost
            : null;
        const durationMs =
          Number.isFinite(result.durationMs) && result.durationMs >= 0
            ? result.durationMs
            : 0;
        const usage: AttemptUsageReport = {
          version: 1,
          attempt: choice.attempt ?? attempted.length,
          spec: model,
          harness: "opencode",
          provider: choice.candidate.provider,
          model: choice.candidate.model,
          effort: choice.candidate.effort,
          tokens: normalizeHarnessTokens(output.tokens),
          costUsd,
          durationMs,
          outcome: succeededAttempt ? "succeeded" : "failed",
          failureCause: usageFailureCause,
          reportedAt: new Date().toISOString(),
        };
        try {
          await client.post(`/api/runs/${run.id}/usage`, fenced({ runnerId, usage }));
        } catch (error) {
          if (
            error instanceof RunnerClientError &&
            [403, 404, 409].includes(error.status)
          ) {
            authorityLost = true;
            progress.stop();
            runAbort.abort();
            break;
          }
          console.error(
            `[runner] usage report failed for ${run.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (succeededAttempt) {
        // Confirmed execution progress after the attempt keeps capacity and
        // shared-resource reservations renewed while artifacts/status upload.
        progress.record("run-event", "attempt-reported", true);
        await progress.flush();
      }
      if (succeededAttempt) {
        const { text, ...metadata } = output;
        const extras: Array<{ kind: string; name: string; content: string }> =
          [];
        let sliceKeys: string[] | undefined;
        if (run.task === "decompose") {
          const extracted = extractDecompositionPlan(text);
          if (!extracted.ok) {
            failureError = `invalid decomposition: ${extracted.error}`;
            await client.post(
              `${url}/events`,
              fenced({
                runnerId,
                type: "decomposition.invalid",
                data: { model, reason: extracted.error },
              }),
            );
            break;
          }
          const artifact = createDecompositionArtifact({
            ...(run.issueRepository &&
            typeof run.issueNumber === "number" &&
            run.issueNumber > 0
              ? {
                  issue: {
                    repository: run.issueRepository,
                    number: run.issueNumber,
                    ...(run.issueId ? { id: run.issueId } : {}),
                  },
                }
              : {}),
            plan: extracted.plan,
          });
          sliceKeys = artifact.slices.map((slice) => slice.key);
          extras.push({
            kind: "decomposition",
            name: "decomposition.json",
            content: `${JSON.stringify(artifact, null, 2)}\n`,
          });
        }
        if (qaAssignment)
          try {
            await reportQa(text);
          } catch (error) {
            failureError = `qa report failed: ${error instanceof Error ? error.message : String(error)}`;
            break;
          }
        const knownSecrets = [
          env.FACTORY_GITHUB_TOKEN,
          ...(gateway?.project?.hidden() ?? []),
        ];
        const summary = {
          ...metadata,
          runId: context.run.id,
          projectId: context.project.id,
          task: context.run.task,
          ticketRef: context.run.ticketRef,
          model,
          effort: choice.candidate.effort,
          baseCommit: deliveryBaseCommit,
          ...(reworkBinding && reworkBinding.evaluatedCommit !== checkoutCommit
            ? { startCommit: checkoutCommit }
            : {}),
          durationMs: result.durationMs,
          attempted,
          ...(sliceKeys ? { sliceKeys } : {}),
          ...(run.task === "dispatch"
            ? { answer: findJsonObject(text, "reply") }
            : {}),
        };
        if (writeTask) {
          try {
            const committed = commitApprovedChanges({
              worktreePath,
              baseCommit: deliveryBaseCommit,
              startCommit: checkoutCommit,
              runId: context.run.id,
              task: run.task as TaskKind,
            });
            // Asked before the check below, which has to know every value.
            const variables = await gateway?.project?.open();
            if (gateway?.project?.isIn(committed.diff))
              throw new Error(
                "the change contains the value of a secret of the project",
              );
            knownSecrets.push(...(gateway?.project?.hidden() ?? []));
            const declared = extractChoices(text);
            const summaryWithCommit = {
              ...summary,
              commitSha: committed.commitSha,
              ...(declared.raw === null ? {} : { choices: declared.raw }),
            };
            const reportContent = redactSensitiveText(
              renderDeliverable({
                ...summaryWithCommit,
                project: context.project.name,
                text: declared.text,
              }),
              knownSecrets,
            );
            const summaryContent = redactSensitiveText(
              JSON.stringify(summaryWithCommit, null, 2) + "\n",
              knownSecrets,
            );
            const delivery = await finalizeCodeDeliveryArtifact({
              runId: context.run.id,
              task: run.task as TaskKind,
              worktreePath,
              baseCommit: deliveryBaseCommit,
              commitSha: committed.commitSha,
              diff: committed.diff,
              policy: project.policy ?? {},
              reportContent,
              summaryContent,
              knownSecrets,
              timeoutMs: Number(
                env.FACTORY_VERIFICATION_TIMEOUT_MS ?? 60000,
              ),
              sandbox: { adapter: sandbox, run: sandboxRun },
              variables,
              ...verificationLiveness,
            });
            if (run.task === "ratchet") {
              const ratchetScope = run.ratchet?.scope;
              if (!ratchetScope) {
                throw new Error("ratchet scope violation: missing-scope");
              }
              const evaluation = evaluateRatchetSmallPr({
                diff: delivery.contract.diff,
                maxFiles: Number(ratchetScope.maxFiles ?? 0),
                maxChangedLines: Number(ratchetScope.maxChangedLines ?? 0),
                allowedPaths: Array.isArray(ratchetScope.paths)
                  ? ratchetScope.paths
                  : [],
              });
              if (!evaluation.ok) {
                throw new Error(
                  `ratchet scope violation: ${evaluation.reasons.join(", ")}`,
                );
              }
            }
            extras.push({
              kind: "code-delivery",
              name: "code-delivery.json",
              content: delivery.artifactContent,
            });
            stage(m, reportContent, summaryWithCommit, extras, {
              knownSecrets,
            });
          } catch (error) {
            const message = redactSensitiveText(
              error instanceof Error ? error.message : String(error),
              knownSecrets,
            );
            failureError = `code delivery failed: ${message}`;
            const verificationClassification = classifyAttemptFailure({
              harness: {},
              environment: {
                stage: snapshot.stage ?? null,
              },
              verification: {
                checksPassed: /deterministic checks/i.test(message)
                  ? false
                  : null,
                artifactsVerified: false,
                deliveryVerified: false,
              },
            });
            try {
              const response = await client.post<{
                progressSeq?: number | null;
              }>(
                `${url}/events`,
                fenced({
                  runnerId,
                  type: "model.failed",
                  data: {
                    model,
                    reason: legacyFailureReason(
                      verificationClassification,
                      result.timedOut,
                    ),
                    ...fallbackAuditFields(verificationClassification),
                  },
                }),
              );
              if (typeof response?.progressSeq === "number")
                progress.syncSequence(response.progressSeq);
              progress.record("run-event", "model-failed");
            } catch (eventError) {
              if (
                eventError instanceof RunnerClientError &&
                [403, 404, 409].includes(eventError.status)
              ) {
                authorityLost = true;
                progress.stop();
                runAbort.abort();
              } else {
                throw eventError;
              }
            }
            break;
          }
          break;
        }
        if (run.task === "automated-review") {
          try {
            if (!reviewBinding)
              throw new Error("missing review binding");
            const reviewer: ReviewIdentity = {
              runId: context.run.id,
              runnerId,
              role: "reviewer",
              harness: choice.candidate.harness,
              agent: model,
            };
            const parsedOutput = parseVisualReviewOutput(text);
            let decision = parsedOutput.decision;
            let visualFinalized: FinalizedVisualReview | null = null;
            if (visualReviewContext) {
              if (!visualReviewMaterialized)
                throw new Error("missing visual review materialization");
              if (!parsedOutput.visual)
                throw new Error("invalid visual review decision: missing");
              const visualFiles = readMaterializedVisualReviewFiles(
                visualReviewMaterialized,
              );
              visualFinalized = finalizeVisualReviewArtifact({
                runId: context.run.id,
                reviewer,
                binding: {
                  sourceRunId: reviewBinding.sourceRunId,
                  baseRef: reviewBinding.baseRef,
                  baseCommit: reviewBinding.baseCommit,
                  evaluatedCommit: reviewBinding.evaluatedCommit,
                },
                context: visualReviewContext,
                evidenceBytes: visualFiles.evidenceBytes,
                referenceBytes: visualFiles.referenceBytes,
                decision: parsedOutput.visual,
                knownSecrets,
              });
              const blockingVisualFindings = parsedOutput.visual.findings.filter(
                (finding) => isBlockingVisualReviewFinding(finding),
              );
              const mappedFindings = visualFindingsToReviewFindings(
                blockingVisualFindings,
              );
              if (blockingVisualFindings.length > 0) {
                decision = {
                  verdict: "findings",
                  findings: [
                    ...(decision.verdict === "findings" ? decision.findings : []),
                    ...mappedFindings,
                  ],
                };
              }
            }
            const reviewSummaryForArtifact = visualFinalized
              ? { ...summary, visualReview: visualFinalized.summary }
              : summary;
            const reportContent = redactSensitiveText(
              renderDeliverable({
                ...reviewSummaryForArtifact,
                project: context.project.name,
                text,
              }),
              knownSecrets,
            );
            const summaryContent = redactSensitiveText(
              JSON.stringify(reviewSummaryForArtifact, null, 2) + "\n",
              knownSecrets,
            );
            const variables = await gateway?.project?.open();
            knownSecrets.push(...(gateway?.project?.hidden() ?? []));
            const finalized = await finalizeReviewArtifact({
              runId: context.run.id,
              reviewer,
              binding: reviewBinding,
              worktreePath,
              policy: project.policy ?? {},
              decision,
              reportContent,
              summaryContent,
              knownSecrets,
              variables,
              timeoutMs: Number(
                env.FACTORY_VERIFICATION_TIMEOUT_MS ?? 60000,
              ),
              ...verificationLiveness,
            });
            extras.push({
              kind: "review",
              name: "review.json",
              content: finalized.artifactContent,
            });
            if (visualFinalized) {
              extras.push({
                kind: "visual-review",
                name: "visual-review.json",
                content: visualFinalized.artifactContent,
              });
            }
            stage(m, reportContent, reviewSummaryForArtifact, extras, {
              knownSecrets,
            });
          } catch (error) {
            failureError = `review failed: ${redactSensitiveText(
              error instanceof Error ? error.message : String(error),
              knownSecrets,
            )}`;
            break;
          }
          break;
        }
        stage(
          m,
          renderDeliverable({
            ...summary,
            project: context.project.name,
            text,
          }),
          summary,
          extras,
          { knownSecrets },
        );
        break;
      }
      const failureClassification = harnessClassification;
      const reason = legacyFailureReason(
        failureClassification,
        result.timedOut,
      );
      let eventResponse: { progressSeq?: number | null } | null = null;
      try {
        eventResponse = await client.post<{
          progressSeq?: number | null;
        }>(`${url}/events`, fenced({
          runnerId,
          type: "model.failed",
          data: {
            model,
            reason,
            ...fallbackAuditFields(failureClassification),
          },
        }));
      } catch (error) {
        if (
          error instanceof RunnerClientError &&
          [403, 404, 409].includes(error.status)
        ) {
          loseAuthority();
          break;
        }
        throw error;
      }
      if (typeof eventResponse?.progressSeq === "number")
        progress.syncSequence(eventResponse.progressSeq);
      progress.record("run-event", "model-failed");
      if (denied || !failureClassification.fallbackAllowed) break;
      if (worktreeChanges(worktreePath, checkoutCommit).changesPresent) break;
      if (authorityLost) break;
      let nextChoice: Permit | PermitBlocked | PermitTransferred | null;
      try {
        nextChoice = await permit();
      } catch (error) {
        if (
          error instanceof RunnerClientError &&
          [403, 404, 409].includes(error.status)
        ) {
          authorityLost = true;
          progress.stop();
          runAbort.abort();
          break;
        }
        throw error;
      }
      if (isPermitTransferred(nextChoice)) {
        transferred = nextChoice;
        progress.stop();
        watchdog?.stop();
        console.error(
          `[runner] run ${run.id} transferred to ${nextChoice.toRunnerId ?? "another runner"}; stopping without spawning a new process`,
        );
        break;
      }
      if (isPermitBlocked(nextChoice)) {
        permitBlock = nextChoice;
        break;
      }
      if (nextChoice && typeof nextChoice.progressSeq === "number")
        progress.syncSequence(nextChoice.progressSeq);
      choice = nextChoice;
    }
    }
    // Files the Harness wrote to FACTORY_RUN_TMP_DIR stay for cleanup, which
    // preserves them for recovery instead of aborting the Run here.
    if (readdirSync(tmp).length === 0) rmdirSync(tmp);
  } catch (error) {
    if (error instanceof RunContextFailure) {
      contextFailure = error.reason;
      console.error(
        `[runner] context ${error.reason} for ${run.id}; preserving workspace`,
      );
    } else {
      const cause = redactSensitiveText(
        error instanceof Error ? error.message : String(error),
        [env.FACTORY_GITHUB_TOKEN],
      ).slice(0, 500);
      failureError ??= `interrupted: ${cause}`;
      console.error(
        `[runner] interrupted ${run.id}; preserving workspace: ${cause}`,
      );
    }
  }
  await progress.flush();
  watchdog?.stop();
  stop.signal.removeEventListener("abort", onStop);
  progress.stop();
  const consumption = consumptionSampler.stop();
  if (consumption) {
    m.consumption = consumption;
    writeManifest(m);
  }
  if (!transferred && permitBlock && m.phase !== "delivered" && !m.outcome) {
    m.phase = "failed";
    m.outcome = {
      status: "blocked",
      error: permitBlock.error ?? permitBlock.reason ?? "budget blocked",
      result: {
        reason: permitBlock.reason ?? "budget-blocked",
        ...(permitBlock.budget !== undefined
          ? { budget: permitBlock.budget }
          : {}),
        ...(permitBlock.quota !== undefined
          ? { quota: permitBlock.quota }
          : {}),
        ...(permitBlock.fallback !== undefined
          ? { fallback: permitBlock.fallback }
          : {}),
        ...(permitBlock.selection !== undefined
          ? { selection: permitBlock.selection }
          : {}),
      },
    };
    writeManifest(m);
  }
  if (transferred) {
    m.contextFailure = {
      reason: "reassigned",
      recordedAt: new Date().toISOString(),
    };
    writeManifest(m);
  }
  if (!transferred && m.phase !== "delivered" && !m.outcome) {
    const status = stop.signal.aborted ? "cancelled" : "failed";
    if (authorityLost) {
      await failRun(m, root, databaseAdapter, "failed", {
        error: hasSharedResources
          ? RESOURCE_AUTHORITY_LOST_FAILURE_MESSAGE
          : CAPACITY_AUTHORITY_LOST_FAILURE_MESSAGE,
      });
    } else if (contextFailure) {
      await failContextManifest(
        m,
        root,
        contextFailure,
        status,
        databaseAdapter,
      );
    } else {
      await failRun(m, root, databaseAdapter, status, {
        error: failureError
          ? `${failureError}; inspect preserved runtime`
          : undefined,
      });
    }
  }
  await finish(m, root, client, databaseAdapter, {
    progressIntervalMs: Math.max(progressInterval, 50),
  });
}

let sending = false;
let registered = false;
const timer = setInterval(async () => {
  if (sending) return;
  sending = true;
  try {
    await heartbeat();
  } catch {
    console.error("[runner] missed heartbeat");
  } finally {
    sending = false;
  }
}, poll);
// This Runner executes one Run at a time, so between Runs every Sandbox with
// its name is a leftover. Runs are only inspected after this.
const collectSandboxes = () => {
  const removed = sandbox.collect();
  if (removed.length > 0)
    console.error(`[runner] removed ${removed.length} abandoned sandbox(es)`);
};
collectSandboxes();
while (!stop.signal.aborted) {
  try {
    if (await access.rotateIfDue())
      console.log("[runner] access token rotated");
    if (!registered) {
      await client.post("/api/runners", registration);
      registered = true;
    }
    const beat = await heartbeat();
    const reconciled = await reconcileRunner(
      {
        runtimeRoot: root,
        runnerId,
        client,
        database: databaseAdapter,
        policy: cleanupPolicy,
        cleanupIntervalMs,
      },
      reconcileState,
      { snapshot: latestSnapshot },
    );
    pending = reconciled.pending;
    // Force a fresh inventory summary on reconciliation; heartbeat polls keep
    // using the cached summary until the filesystem signature changes.
    inventoryTracker.refresh();
    await reconcileHostLoss({
      runtimeRoot: root,
      runnerId,
      client,
    });
    const retentionNow = Date.now();
    if (
      retentionNow - lastRetentionSweepAt >= retentionIntervalMs &&
      (existsSync(path.join(root, "recovery")) ||
        existsSync(retentionPendingPath(root)))
    ) {
      lastRetentionSweepAt = retentionNow;
      try {
        await sweepRecoveryRetention({
          runtimeRoot: root,
          runnerId,
          client,
          now: new Date(retentionNow),
        });
      } catch {
        console.error("[runner] retention cleanup failed");
      }
    }
    // Report local manifest facts and finish orphan reconciliation before the
    // Runner is allowed to claim new work.
    const manifestReports = reconciled.reports;
    const reportSignature = manifestReportsSignature(manifestReports);
    if (
      !reportedManifests ||
      reportSignature !== lastReportedSignature ||
      beat.reconciliationRequired
    ) {
      await reportRunnerManifests(client, runnerId, manifestReports);
      reportedManifests = true;
      lastReportedSignature = reportSignature;
    }
    let canClaim = reconciled.complete;
    if (canClaim && beat.reconciliationRequired) {
      const cleared = await heartbeat(true);
      canClaim = !cleared.reconciliationRequired;
    }
    if (canClaim) {
      const claimed = await client.post<ClaimResult | null>(
        "/api/runs/claim",
        { runnerId },
      );
      if (claimed) {
        const run = claimed.run;
        const fencingToken =
          claimed.offer.fencingToken ??
          claimed.run.fencingToken ??
          run.fencingToken;
        const snapshot = latestSnapshot;
        const { assessment: capacity } = evaluateRunAdmission(
          snapshot,
          registration.margins,
          run,
        );
        if (!capacity.allowed) {
          await client.post(`/api/runs/${run.id}/status`, {
            runnerId,
            status: "blocked",
            error: capacity.reasons.join("; "),
            result: { reason: "capacity", capacity },
            ...(fencingToken !== undefined ? { fencingToken } : {}),
          });
        } else {
          let confirmed: ConfirmResult | null = null;
          try {
            confirmed = await client.post<ConfirmResult>(
              `/api/offers/${claimed.offer.id}/confirm`,
              { runnerId },
            );
          } catch (error) {
            if (
              error instanceof RunnerClientError &&
              [403, 404, 409].includes(error.status)
            ) {
              console.error(
                `[runner] offer ${claimed.offer.id} not confirmed for ${run.id}; no runtime created`,
              );
            } else {
              throw error;
            }
          }
          if (confirmed) {
            active = true;
            try {
              await execute(
                confirmed.run,
                snapshot,
                confirmed.run.fencingToken ??
                  confirmed.offer.fencingToken ??
                  fencingToken,
              );
            } finally {
              collectSandboxes();
              active = false;
            }
          }
        }
      }
    }
  } catch (error) {
    console.error(
      "[runner]",
      error instanceof Error ? error.message : "loop error",
    );
  }
  await Bun.sleep(poll);
}
clearInterval(timer);
lock.stop();
