import {
  type CapacityPolicy,
  type CapacityReservation,
  DEFAULT_HEARTBEAT_TTL_MS,
  effectiveCapacityForStage,
  evaluateHeartbeatHealth,
  failureClassificationFromResult,
  type HeartbeatHealth,
  isCapacityReservationExpired,
  isPlainObject,
  type OperationAudit,
  type TicketClassification,
} from "@software-factory/core";
import type {
  ApprovedReferenceRecord,
  FactoryStore,
  OperationRecord,
  ProjectRecord,
  RecordOperationInput,
  RunIntegrationRecord,
  RunnerRecord,
  RunRecord,
  RunReviewRecord,
  RunValidationRecord,
  VisualEvidenceRecord,
} from "@software-factory/store";
import type { PrepareActiveDecisionInput } from "./decision-observations";
import type { OrchestratorContext } from "./orchestrator-context";
import { resolveRunCaptureContract } from "./visual-evidence";

function projectBaseFacts(
  run: RunRecord,
  project: ProjectRecord | null,
): { baseRef: string | null; baseCommit: string | null } {
  const result = isPlainObject(run.result) ? run.result : {};
  const baseRef =
    run.baseSnapshot?.ref ??
    (typeof result.baseRef === "string" && result.baseRef.length > 0
      ? result.baseRef
      : null) ??
    (project ? `refs/remotes/origin/${project.baseBranch}` : null);
  const baseCommit =
    run.baseSnapshot?.commit ??
    (typeof result.baseCommit === "string" &&
    /^[a-f0-9]{40}$/.test(result.baseCommit)
      ? result.baseCommit
      : null);
  return { baseRef, baseCommit };
}

export function lineageDecisionRunFacts(
  run: RunRecord,
  project: ProjectRecord | null,
  id: string,
  prompt: string,
  classification: TicketClassification,
): PrepareActiveDecisionInput["run"] {
  const base = projectBaseFacts(run, project);
  return {
    id,
    ticketRef: run.ticketRef,
    prompt,
    task: run.task,
    status: "queued",
    priority: run.priority,
    modelTier: classification.recommendedModelTier,
    requirements: run.requirements,
    labels: [],
    baseRef: base.baseRef,
    baseCommit: base.baseCommit,
  };
}

export async function projectForRun(
  store: FactoryStore,
  run: RunRecord,
): Promise<ProjectRecord> {
  if (typeof store.getProject === "function") {
    try {
      const project = await store.getProject(run.projectId);
      if (project) return project;
    } catch {
      // Fall back to the run snapshot below.
    }
  }
  const snapshot = run.projectSnapshot;
  return {
    id: run.projectId,
    name: snapshot?.name || run.projectId,
    repoPath: "",
    gitRemote: "",
    baseBranch: snapshot?.baseBranch || "dev",
    policy: snapshot?.policy ?? {},
    github: {},
    createdAt: run.createdAt,
  };
}

export function withRunFailure<
  T extends { result: Record<string, unknown> | null | undefined },
>(run: T): T & { failure: ReturnType<typeof failureClassificationFromResult> } {
  return {
    ...run,
    failure: failureClassificationFromResult(run.result),
  };
}

export function groupVisualEvidenceByRun(
  records: VisualEvidenceRecord[] | null | undefined,
): Map<string, VisualEvidenceRecord[]> {
  const grouped = new Map<string, VisualEvidenceRecord[]>();
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || typeof record !== "object") continue;
    const entries = grouped.get(record.runId) ?? [];
    entries.push(record);
    grouped.set(record.runId, entries);
  }
  return grouped;
}

export async function storeGetRunPublication(
  store: FactoryStore,
  runId: string,
) {
  const candidate = store as FactoryStore & {
    getRunPublication?: (
      id: string,
    ) => Promise<Awaited<ReturnType<FactoryStore["getRunPublication"]>>>;
  };
  if (typeof candidate.getRunPublication === "function")
    return candidate.getRunPublication(runId);
  return null;
}

export async function storeListRunPublications(store: FactoryStore) {
  const candidate = store as FactoryStore & {
    listRunPublications?: () => Promise<
      Awaited<ReturnType<FactoryStore["listRunPublications"]>>
    >;
  };
  if (typeof candidate.listRunPublications === "function")
    return candidate.listRunPublications();
  return [];
}

interface RunnerView extends RunnerRecord {
  health: HeartbeatHealth;
  effectiveMaxConcurrentRuns: number;
  effectiveMargins: CapacityPolicy;
  capacityReservations: CapacityReservation[];
  pendingCapacityReservations: number;
}

export function outstandingCapacityReservations(
  reservations: readonly CapacityReservation[],
  options: { runnerId?: string; now?: Date } = {},
): CapacityReservation[] {
  const now = options.now ?? new Date();
  return reservations.filter(
    (reservation) =>
      (reservation.state === "pending" || reservation.state === "active") &&
      !isCapacityReservationExpired(reservation, now) &&
      (options.runnerId === undefined ||
        reservation.runnerId === options.runnerId),
  );
}

export function runnerView(
  runner: RunnerRecord,
  now: Date = new Date(),
  capacityReservations: CapacityReservation[] = [],
  heartbeatTtlMs: number = DEFAULT_HEARTBEAT_TTL_MS,
): RunnerView {
  const effective = effectiveCapacityForStage(runner.stage, runner.margins);
  const outstanding = outstandingCapacityReservations(capacityReservations, {
    runnerId: runner.id,
    now,
  });
  return {
    ...runner,
    metrics: { ...runner.metrics, stage: runner.stage },
    health: evaluateHeartbeatHealth(runner.lastSeen, now, heartbeatTtlMs),
    effectiveMaxConcurrentRuns: effective.effectiveMaxConcurrentRuns,
    effectiveMargins: effective.effectiveMargins,
    capacityReservations: outstanding,
    pendingCapacityReservations: outstanding.length,
  };
}

export async function listRunnerViews(
  store: FactoryStore,
  heartbeatTtlMs: number,
) {
  const now = new Date();
  const runners = await store.listRunners();
  const reservationsByRunner = await Promise.all(
    runners.map((runner) =>
      store.listOutstandingCapacityReservations({
        runnerId: runner.id,
        limit: 200,
      }),
    ),
  );
  return runners.map((runner, index) =>
    runnerView(runner, now, reservationsByRunner[index] ?? [], heartbeatTtlMs),
  );
}

export async function listRunProofs(ctx: OrchestratorContext, runId: string) {
  const { store } = ctx;
  return typeof store.listRunProofs === "function"
    ? store.listRunProofs(runId)
    : [];
}

export async function listProjectProofs(
  ctx: OrchestratorContext,
  projectId: string,
) {
  const { store } = ctx;
  return typeof store.listProofs === "function"
    ? store.listProofs({ projectId })
    : [];
}

export async function getLinkedReview(
  ctx: OrchestratorContext,
  runId: string,
): Promise<RunReviewRecord | null> {
  const { store } = ctx;
  if (typeof store.getRunReviewForRun === "function")
    return store.getRunReviewForRun(runId);
  if (typeof store.listRunReviews === "function") {
    const reviews = await store.listRunReviews();
    return (
      reviews.find(
        (review) =>
          review.reviewRunId === runId || review.sourceRunId === runId,
      ) ?? null
    );
  }
  return null;
}

export async function getLinkedValidation(
  ctx: OrchestratorContext,
  runId: string,
): Promise<RunValidationRecord | null> {
  const { store } = ctx;
  if (typeof store.getRunValidationForRun === "function")
    return store.getRunValidationForRun(runId);
  if (typeof store.listRunValidations === "function") {
    const validations = await store.listRunValidations();
    const matches = validations
      .filter(
        (validation) =>
          validation.validationRunId === runId ||
          validation.sourceRunId === runId,
      )
      .sort((left, right) => {
        const leftSelf = left.validationRunId === runId ? 0 : 1;
        const rightSelf = right.validationRunId === runId ? 0 : 1;
        if (leftSelf !== rightSelf) return leftSelf - rightSelf;
        return left.createdAt === right.createdAt
          ? right.id.localeCompare(left.id)
          : right.createdAt.localeCompare(left.createdAt);
      });
    return matches[0] ?? null;
  }
  return null;
}

export async function validationMaps(ctx: OrchestratorContext) {
  const { store } = ctx;
  const validations =
    typeof store.listRunValidations === "function"
      ? await store.listRunValidations()
      : [];
  const sorted = [...validations].sort((left, right) =>
    left.createdAt === right.createdAt
      ? left.id.localeCompare(right.id)
      : left.createdAt.localeCompare(right.createdAt),
  );
  const byValidationRun = new Map<string, RunValidationRecord>();
  const bySourceRun = new Map<string, RunValidationRecord>();
  for (const validation of sorted) {
    byValidationRun.set(validation.validationRunId, validation);
    bySourceRun.set(validation.sourceRunId, validation);
  }
  return { validations, byValidationRun, bySourceRun };
}

export async function projectMapForRuns(
  ctx: OrchestratorContext,
  runs: readonly RunRecord[],
): Promise<Map<string, ProjectRecord>> {
  const { store } = ctx;
  const map = new Map<string, ProjectRecord>();
  if (typeof store.listProjects === "function") {
    for (const project of await store.listProjects())
      map.set(project.id, project);
    return map;
  }
  if (typeof store.getProject === "function") {
    for (const projectId of new Set(runs.map((run) => run.projectId))) {
      const project = await store.getProject(projectId);
      if (project) map.set(project.id, project);
    }
  }
  return map;
}

export async function loadReferencesByProject(
  ctx: OrchestratorContext,
  runs: readonly RunRecord[],
): Promise<Map<string, ApprovedReferenceRecord[]>> {
  const { store } = ctx;
  const map = new Map<string, ApprovedReferenceRecord[]>();
  if (typeof store.listApprovedReferences !== "function") return map;
  const projectIds = [
    ...new Set(
      runs
        .filter((run) => resolveRunCaptureContract(run) !== null)
        .map((run) => run.projectId),
    ),
  ];
  await Promise.all(
    projectIds.map(async (projectId) => {
      try {
        map.set(
          projectId,
          (await store.listApprovedReferences({
            projectId,
          })) as ApprovedReferenceRecord[],
        );
      } catch {
        // Missing references surface as reference-missing in the gate.
      }
    }),
  );
  return map;
}

export async function loadMaintenanceOverview(
  ctx: OrchestratorContext,
  options: { projectId?: string } = {},
) {
  const { store } = ctx;
  if (typeof store.getMaintenanceOverview === "function") {
    return store.getMaintenanceOverview(options);
  }
  return {
    limits: [],
    blockedRuns: [],
    generatedAt: new Date().toISOString(),
  };
}

export async function loadRatchetOverview(
  ctx: OrchestratorContext,
  options: { projectId?: string; limit?: number } = {},
) {
  const { store } = ctx;
  if (typeof store.getRatchetOverview === "function") {
    return store.getRatchetOverview(options);
  }
  return {
    configs: [],
    debtItems: [],
    selections: [],
    generatedAt: new Date().toISOString(),
  };
}

export async function getRunIntegrationRecord(
  ctx: OrchestratorContext,
  runId: string,
): Promise<RunIntegrationRecord | null> {
  const { store } = ctx;
  const candidate = store as FactoryStore & {
    getRunIntegrationForRun?: (
      id: string,
    ) => Promise<RunIntegrationRecord | null>;
    listRunIntegrations?: (options?: {
      projectId?: string;
      runId?: string;
    }) => Promise<RunIntegrationRecord[]>;
  };
  if (typeof candidate.getRunIntegrationForRun === "function")
    return candidate.getRunIntegrationForRun(runId);
  if (typeof candidate.listRunIntegrations === "function") {
    const list = await candidate.listRunIntegrations({ runId });
    return list.find((entry) => entry.runId === runId) ?? null;
  }
  return null;
}

export async function listRunIntegrationRecords(
  ctx: OrchestratorContext,
  options: { projectId?: string } = {},
): Promise<RunIntegrationRecord[]> {
  const { store } = ctx;
  const candidate = store as FactoryStore & {
    listRunIntegrations?: (options?: {
      projectId?: string;
    }) => Promise<RunIntegrationRecord[]>;
  };
  if (typeof candidate.listRunIntegrations !== "function") return [];
  const list = await candidate.listRunIntegrations(options);
  return options.projectId
    ? list.filter((entry) => entry.projectId === options.projectId)
    : list;
}

export async function persistOperationAudit(
  ctx: OrchestratorContext,
  audit: OperationAudit,
  runId: string | null,
): Promise<OperationRecord> {
  const { store } = ctx;
  if (typeof store.recordOperation === "function") {
    return store.recordOperation({
      ...(audit as unknown as RecordOperationInput),
      runId,
    });
  }
  return {
    ...audit,
    triggerId: null,
    runId,
  };
}

export function validationEventSummaryFor(
  ctx: OrchestratorContext,
  validation: RunValidationRecord | null,
): Record<string, unknown> | null {
  return validation
    ? {
        validationRunId: validation.validationRunId,
        status: validation.status,
        verdict: validation.verdict,
        baseRef: validation.baseRef,
        baseCommit: validation.baseCommit,
        evaluatedCommit: validation.evaluatedCommit,
        conflictFiles: validation.conflictFiles,
        requiredAction: validation.status === "conflict" ? "rework" : null,
      }
    : null;
}
