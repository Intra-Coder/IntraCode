import {
  ACCEPTANCE_IMPLEMENTED_STATES,
  ACCEPTANCE_STATES,
  ACCEPTANCE_STATE_LABELS,
  OPERATION_CATALOG,
  failureClassificationFromResult,
  isPlainObject,
  resolveAutonomyLevel,
  sanitizeOperationValue,
  type AcceptanceState,
  type ProofKind,
  type ProofValidityState,
  type RunContextSummary,
  type RunStatus,
  type TaskKind,
  WRITE_TASKS,
} from "@software-factory/core";
import type {
  AgentChoiceRecord,
  ArtifactRecord,
  FactoryStore,
  OperationRecord,
  ProjectRecord,
  ProofRecord,
  RunEnvironmentPublicationRecord,
  RunIntegrationRecord,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
  RunValidationRecord,
  TriggerRecord,
} from "@software-factory/store";
import type { QueueRecord, QueueRegimeRecord } from "@software-factory/store";
import {
  acceptanceProofsForRun,
  evaluateAcceptanceForRun,
} from "./acceptance";
import { inspectRunContext, summarizeRunContext } from "./context";
import { evaluateIntegrationGate } from "./integration-gate";
import { listNotices, type Notice } from "./notices";
import {
  listOperationResolutions,
  resolveKnownSecrets,
} from "./operation-shared";
import {
  evaluateSelfMaintenanceState,
  type SelfMaintenanceState,
} from "./self-maintenance";
import { integrationProofsForRun } from "./validations";
import { withTitles } from "./work-titles";

export interface DecisionsCenterEvidence {
  kind: string;
  checksum: string;
  source: "artifact" | "proof" | "review" | "validation";
  artifactId?: string;
  proofKind?: ProofKind;
  runId?: string | null;
}

export interface DecisionsCenterValidationSummary {
  id: string;
  validationRunId: string;
  sourceRunId: string;
  reviewRunId: string | null;
  projectId: string;
  status: RunValidationRecord["status"];
  verdict: RunValidationRecord["verdict"];
  trigger: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  conflictFiles: string[];
  composedTree: string | null;
  alreadyIntegrated: boolean;
  evidence: RunValidationRecord["evidence"];
  artifactChecksum: string | null;
  bindingChecksum: string | null;
  rejectionReasons: string[];
  failure: Record<string, unknown> | null;
  requiredAction: "rework" | "new-execution" | null;
  createdAt: string;
  updatedAt: string;
}

export interface DecisionsCenterArtifact {
  id: string;
  kind: string;
  path: string;
  checksum: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface DecisionsCenterProof {
  id: string;
  runId: string;
  kind: ProofKind;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  validity: ProofValidityState;
  staleReason: string | null;
  evidence: Array<{ kind: string; checksum: string }>;
}

export interface DecisionsCenterReviewSummary {
  id: string;
  reviewRunId: string;
  sourceRunId: string;
  projectId: string;
  status: RunReviewRecord["status"];
  verdict: RunReviewRecord["verdict"];
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  reviewer: RunReviewRecord["reviewer"];
  findingsCount: number;
  findings: RunReviewRecord["findings"];
  checksCount: number;
  checksPassed: number;
  rejectionReasons: string[];
  failure: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface DecisionsCenterBlockedRun {
  runId: string;
  projectId: string;
  task: TaskKind;
  ticketRef: string;
  status: RunStatus;
  priority: number;
  assignedRunner: string | null;
  triggerId: string | null;
  sliceId: string | null;
  previousRunId: string | null;
  lineageKind: RunRecord["lineageKind"];
  issue: {
    repository: string | null;
    number: number | null;
    id: string | null;
    author: string | null;
  } | null;
  reason: string;
  reasonCode: string | null;
  failure: ReturnType<typeof failureClassificationFromResult> | null;
  context: RunContextSummary;
  artifacts: DecisionsCenterArtifact[];
  evidence: DecisionsCenterEvidence[];
  proofs: DecisionsCenterProof[];
  review: DecisionsCenterReviewSummary | null;
  validation: DecisionsCenterValidationSummary | null;
  acceptance: ReturnType<typeof evaluateAcceptanceForRun>;
  integrationRecord: RunIntegrationRecord | null;
  environmentPublicationRecord: RunEnvironmentPublicationRecord | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  actions: string[];
}

export interface DecisionsCenterPendingDecision {
  id: string;
  kind:
    | "blocked-run"
    | "operation-confirmation"
    | "self-maintenance-approval"
    | "ready-to-integrate"
    | Notice["kind"];
  source: "run" | "operation" | "self-maintenance" | Notice["source"];
  projectId: string;
  runId: string | null;
  operationId: string | null;
  operationKind: OperationRecord["kind"] | null;
  title: string;
  /** Name of the work behind it, when there is a Run. */
  workTitle: string | null;
  reason: string;
  status: "pending";
  actions: string[];
  contextAvailable: boolean | null;
  contextReason: string | null;
  operation?: OperationRecord;
  createdAt: string;
}

export interface DecisionsCenterApproval {
  id: string;
  operationId: string;
  projectId: string;
  kind: OperationRecord["kind"];
  label: string;
  status: "pending" | "approved" | "rejected" | "cancelled" | "blocked";
  decision: OperationRecord["decision"];
  effectiveChoice: string;
  actor: OperationRecord["actor"];
  reason: string | null;
  recommendation: OperationRecord["recommendation"];
  runId: string | null;
  triggerId: string | null;
  createdAt: string;
}

export interface DecisionsCenterRunAcceptance {
  runId: string;
  projectId: string;
  task: TaskKind;
  ticketRef: string;
  status: RunStatus;
  issue: DecisionsCenterBlockedRun["issue"];
  acceptance: ReturnType<typeof evaluateAcceptanceForRun>;
  integrationRecord: RunIntegrationRecord | null;
  environmentPublicationRecord: RunEnvironmentPublicationRecord | null;
  proofs: DecisionsCenterProof[];
  review: DecisionsCenterReviewSummary | null;
  validation: DecisionsCenterValidationSummary | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface DecisionsCenterAcceptanceStateCatalogEntry {
  state: AcceptanceState;
  label: string;
  implemented: boolean;
}

export interface DecisionsCenterSelfMaintenance extends SelfMaintenanceState {
  task: TaskKind;
  ticketRef: string;
  createdAt: string;
  finishedAt: string | null;
}

export interface DecisionsCenterView {
  generatedAt: string;
  projectId: string | null;
  counts: {
    blockedRuns: number;
    pendingDecisions: number;
    reviews: number;
    approvals: number;
    queues: number;
    choices: number;
  };
  blockedRuns: DecisionsCenterBlockedRun[];
  pendingDecisions: DecisionsCenterPendingDecision[];
  /** Taken by an agent, to look at when there is time. They block nothing. */
  choices: AgentChoiceRecord[];
  reviews: DecisionsCenterReviewSummary[];
  approvals: DecisionsCenterApproval[];
  selfMaintenance: DecisionsCenterSelfMaintenance[];
  queues: QueueRecord[];
  queueRegimes: QueueRegimeRecord[];
  acceptance: {
    states: DecisionsCenterAcceptanceStateCatalogEntry[];
    runs: DecisionsCenterRunAcceptance[];
  };
}

function asArray<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

async function loadProjects(
  store: FactoryStore,
  runs: readonly RunRecord[],
): Promise<Map<string, ProjectRecord>> {
  const map = new Map<string, ProjectRecord>();
  if (typeof store.listProjects === "function") {
    for (const project of await store.listProjects()) map.set(project.id, project);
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

async function loadIntegrations(
  store: FactoryStore,
  options: { projectId?: string },
): Promise<Map<string, RunIntegrationRecord>> {
  const candidate = store as FactoryStore & {
    listRunIntegrations?: (options?: {
      projectId?: string;
    }) => Promise<RunIntegrationRecord[]>;
  };
  const map = new Map<string, RunIntegrationRecord>();
  if (typeof candidate.listRunIntegrations === "function") {
    const records = await candidate.listRunIntegrations(
      options.projectId ? { projectId: options.projectId } : {},
    );
    for (const record of records) {
      if (options.projectId && record.projectId !== options.projectId)
        continue;
      map.set(record.runId, record);
    }
  }
  return map;
}

async function loadEnvironmentPublications(
  store: FactoryStore,
  options: { projectId?: string },
): Promise<Map<string, RunEnvironmentPublicationRecord>> {
  const candidate = store as FactoryStore & {
    listRunEnvironmentPublications?: (options?: {
      projectId?: string;
    }) => Promise<RunEnvironmentPublicationRecord[]>;
  };
  const map = new Map<string, RunEnvironmentPublicationRecord>();
  if (typeof candidate.listRunEnvironmentPublications === "function") {
    const records = await candidate.listRunEnvironmentPublications(
      options.projectId ? { projectId: options.projectId } : {},
    );
    for (const record of records) {
      if (options.projectId && record.projectId !== options.projectId)
        continue;
      map.set(record.runId, record);
    }
  }
  return map;
}

function summarizeValidation(
  validation: RunValidationRecord,
): DecisionsCenterValidationSummary {
  const requiredAction =
    validation.status === "conflict"
      ? "rework"
      : validation.status === "invalid" ||
          validation.status === "failed" ||
          validation.status === "environment-failure"
        ? "new-execution"
        : null;
  return {
    id: validation.id,
    validationRunId: validation.validationRunId,
    sourceRunId: validation.sourceRunId,
    reviewRunId: validation.reviewRunId,
    projectId: validation.projectId,
    status: validation.status,
    verdict: validation.verdict,
    trigger: validation.trigger,
    baseRef: validation.baseRef,
    baseCommit: validation.baseCommit,
    evaluatedCommit: validation.evaluatedCommit,
    conflictFiles: validation.conflictFiles,
    composedTree: validation.composedTree,
    alreadyIntegrated: validation.alreadyIntegrated,
    evidence: validation.evidence,
    artifactChecksum: validation.artifactChecksum,
    bindingChecksum: validation.bindingChecksum,
    rejectionReasons: validation.rejectionReasons,
    failure: validation.failure,
    requiredAction,
    createdAt: validation.createdAt,
    updatedAt: validation.updatedAt,
  };
}

async function loadValidations(
  store: FactoryStore,
  options: { projectId?: string },
): Promise<{
  byValidationRun: Map<string, RunValidationRecord>;
  bySourceRun: Map<string, RunValidationRecord>;
}> {
  const validations =
    typeof store.listRunValidations === "function"
      ? await store.listRunValidations()
      : [];
  const filtered = options.projectId
    ? validations.filter(
        (validation) => validation.projectId === options.projectId,
      )
    : validations;
  const sorted = [...filtered].sort((left, right) =>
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
  return { byValidationRun, bySourceRun };
}

async function loadOperationsForCenter(
  store: FactoryStore,
  projectId?: string,
): Promise<OperationRecord[]> {
  const candidate = store as FactoryStore & {
    listAllOperations?: (options?: {
      projectId?: string;
    }) => Promise<OperationRecord[]>;
  };
  if (typeof candidate.listAllOperations === "function") {
    return candidate.listAllOperations(projectId ? { projectId } : {});
  }
  if (typeof store.listOperations !== "function") return [];
  return store.listOperations({
    ...(projectId ? { projectId } : {}),
    limit: 100000,
  });
}

async function loadProofs(
  store: FactoryStore,
  options: { projectId?: string; runIds: Iterable<string> },
): Promise<ProofRecord[]> {
  const runIds = new Set(options.runIds);
  let proofs: ProofRecord[] = [];
  if (typeof store.listProofs === "function") {
    proofs = await store.listProofs(
      options.projectId ? { projectId: options.projectId } : {},
    );
  } else if (typeof store.listRunProofs === "function") {
    for (const runId of runIds) {
      proofs.push(...(await store.listRunProofs(runId)));
    }
  }
  if (options.projectId)
    proofs = proofs.filter((proof) => proof.projectId === options.projectId);
  return proofs;
}

async function loadRunContextSummary(
  store: FactoryStore,
  run: RunRecord,
  env: Record<string, string | undefined>,
): Promise<RunContextSummary> {
  if (typeof store.getRunContextArtifact !== "function") {
    return { available: false, reason: "missing" };
  }
  try {
    return summarizeRunContext(await inspectRunContext(store, run, { env }));
  } catch {
    return { available: false, reason: "invalid" };
  }
}

function summarizeReview(review: RunReviewRecord): DecisionsCenterReviewSummary {
  return {
    id: review.id,
    reviewRunId: review.reviewRunId,
    sourceRunId: review.sourceRunId,
    projectId: review.projectId,
    status: review.status,
    verdict: review.verdict,
    baseRef: review.baseRef,
    baseCommit: review.baseCommit,
    evaluatedCommit: review.evaluatedCommit,
    diffChecksum: review.diffChecksum,
    reviewer: review.reviewer,
    findingsCount: review.findings.length,
    findings: review.findings,
    checksCount: review.checks.length,
    checksPassed: review.checks.filter((check) => check.status === "passed")
      .length,
    rejectionReasons: review.rejectionReasons,
    failure: review.failure,
    createdAt: review.createdAt,
    updatedAt: review.updatedAt,
  };
}

function summarizeProof(proof: ProofRecord): DecisionsCenterProof {
  return {
    id: proof.id,
    runId: proof.runId,
    kind: proof.kind,
    baseRef: proof.baseRef,
    baseCommit: proof.baseCommit,
    evaluatedCommit: proof.evaluatedCommit,
    validity: proof.validity,
    staleReason: proof.staleReason,
    evidence: proof.evidence.map((entry) => ({
      kind: entry.kind,
      checksum: entry.checksum,
    })),
  };
}

function summarizeArtifact(artifact: ArtifactRecord): DecisionsCenterArtifact {
  return {
    id: artifact.id,
    kind: artifact.kind,
    path: artifact.path,
    checksum: artifact.checksum,
    metadata: artifact.metadata ?? {},
    createdAt: artifact.createdAt,
  };
}

function issueForRun(run: RunRecord): DecisionsCenterBlockedRun["issue"] {
  if (run.issueNumber === null && run.issueRepository === null && !run.issueId)
    return null;
  return {
    repository: run.issueRepository,
    number: run.issueNumber,
    id: run.issueId,
    author: run.issueAuthor,
  };
}

function blockedReason(run: RunRecord): {
  reason: string;
  reasonCode: string | null;
} {
  const result = isPlainObject(run.result) ? run.result : {};
  const rawCode =
    typeof result.reason === "string" && result.reason.trim()
      ? result.reason.trim()
      : null;
  if (typeof run.error === "string" && run.error.trim()) {
    return { reason: run.error.trim(), reasonCode: rawCode };
  }
  return {
    reason: rawCode ?? "Run bloqueado",
    reasonCode: rawCode,
  };
}

function timeValue(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function byNewest<T extends { createdAt: unknown; id?: unknown }>(
  left: T,
  right: T,
): number {
  const created = timeValue(right.createdAt).localeCompare(
    timeValue(left.createdAt),
  );
  if (created !== 0) return created;
  return String(right.id ?? "").localeCompare(String(left.id ?? ""));
}

const APPROVAL_OPERATION_KINDS = new Set<OperationRecord["kind"]>([
  "approve-decision",
  "reject-decision",
  "cancel-operation",
  "pause-implementations",
  "resume-implementations",
  "authorize-integration",
  "authorize-publication",
  "promote-dev-to-main",
]);

function operationResolutionTarget(operation: OperationRecord): string | null {
  if (operation.decision !== "accepted") return null;
  if (
    operation.kind !== "approve-decision" &&
    operation.kind !== "reject-decision" &&
    operation.kind !== "cancel-operation"
  ) {
    return null;
  }
  if (typeof operation.result.targetOperationId === "string")
    return operation.result.targetOperationId;
  const raw =
    operation.kind === "cancel-operation"
      ? operation.input.operationId
      : operation.input.decisionId;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();
  return trimmed.startsWith("operation:")
    ? trimmed.slice("operation:".length)
    : trimmed;
}

function resolutionStatus(
  resolution: OperationRecord,
): DecisionsCenterApproval["status"] {
  if (resolution.kind === "reject-decision") return "rejected";
  if (resolution.kind === "cancel-operation") return "cancelled";
  return "approved";
}

function isApprovalOperation(operation: OperationRecord): boolean {
  const definition = OPERATION_CATALOG[operation.kind];
  return (
    definition?.requiresConfirmation === true ||
    APPROVAL_OPERATION_KINDS.has(operation.kind) ||
    operation.decision === "requires-confirmation"
  );
}

function operationReason(operation: OperationRecord): string | null {
  const failedPolicy = operation.policies.find(
    (entry) =>
      entry.ok === false &&
      typeof entry.reason === "string" &&
      entry.reason.trim().length > 0,
  );
  if (failedPolicy?.reason) return failedPolicy.reason.trim();
  if (
    typeof operation.input.reason === "string" &&
    operation.input.reason.trim().length > 0
  )
    return operation.input.reason.trim();
  if (
    typeof operation.result.reason === "string" &&
    operation.result.reason.trim().length > 0
  )
    return operation.result.reason.trim();
  if (operation.decision === "requires-confirmation")
    return "confirmation required";
  return null;
}

function operationTitle(operation: OperationRecord): string {
  const label = OPERATION_CATALOG[operation.kind]?.label ?? operation.kind;
  const target = [
    operation.input.runId,
    operation.input.decisionId,
    operation.input.operationId,
    operation.input.ticketRef,
    operation.input.projectId,
  ].find(
    (value): value is string =>
      typeof value === "string" && value.trim().length > 0,
  );
  return target ? `${label}: ${target}` : label;
}

function approvalStatus(
  operation: OperationRecord,
): DecisionsCenterApproval["status"] {
  if (operation.decision === "requires-confirmation") return "pending";
  if (operation.decision === "blocked") return "blocked";
  if (operation.kind === "reject-decision") return "rejected";
  if (operation.kind === "cancel-operation") return "cancelled";
  return "approved";
}

export async function loadDecisionsCenter(
  store: FactoryStore,
  options: {
    projectId?: string;
    env?: Record<string, string | undefined>;
    knownSecrets?: readonly (string | null | undefined)[];
    now?: Date;
  } = {},
): Promise<DecisionsCenterView> {
  const env = options.env ?? {};
  const knownSecrets = resolveKnownSecrets(env, options.knownSecrets);
  const projectId = options.projectId;
  const allRuns =
    typeof store.listRuns === "function"
      ? await store.listRuns(500)
      : [];
  const runs = await withTitles(
    store,
    projectId
      ? allRuns.filter((run) => run.projectId === projectId)
      : allRuns,
  );
  const titleByRun = new Map(runs.map(({ id, title }) => [id, title]));
  const [
    projects,
    reviewsRaw,
    publicationsRaw,
    operationsRaw,
    resolutionsRaw,
    validationsMaps,
    queuesRaw,
    regimesRaw,
  ] = await Promise.all([
    loadProjects(store, runs),
    typeof store.listRunReviews === "function"
      ? store.listRunReviews()
      : Promise.resolve([] as RunReviewRecord[]),
    typeof store.listRunPublications === "function"
      ? store.listRunPublications()
      : Promise.resolve([] as RunPublicationRecord[]),
    loadOperationsForCenter(store, projectId),
    listOperationResolutions(store, projectId),
    loadValidations(store, { projectId }),
    typeof store.listRunQueues === "function"
      ? store.listRunQueues(projectId ? { projectId } : {})
      : Promise.resolve([] as QueueRecord[]),
    typeof store.listQueueRegimes === "function"
      ? store.listQueueRegimes(projectId ? { projectId } : {})
      : Promise.resolve([] as QueueRegimeRecord[]),
  ]);
  const operations = projectId
    ? operationsRaw.filter((operation) => operation.projectId === projectId)
    : operationsRaw;
  const resolutions = new Map<string, OperationRecord>();
  for (const resolution of resolutionsRaw) {
    const targetId = operationResolutionTarget(resolution);
    if (targetId && !resolutions.has(targetId))
      resolutions.set(targetId, resolution);
  }
  const queues = projectId
    ? queuesRaw.filter((queue) => queue.projectId === projectId)
    : queuesRaw;
  const queueRegimes = projectId
    ? regimesRaw.filter((regime) => regime.projectId === projectId)
    : regimesRaw;
  const reviews = projectId
    ? reviewsRaw.filter((review) => review.projectId === projectId)
    : reviewsRaw;
  const publications = projectId
    ? publicationsRaw.filter((entry) => entry.projectId === projectId)
    : publicationsRaw;
  const reviewByRun = new Map<string, RunReviewRecord>();
  for (const review of reviews) {
    reviewByRun.set(review.reviewRunId, review);
    reviewByRun.set(review.sourceRunId, review);
  }
  const publicationByRun = new Map<string, RunPublicationRecord>();
  for (const publication of publications)
    publicationByRun.set(publication.runId, publication);
  const runIds = new Set(runs.map((run) => run.id));
  for (const run of runs) {
    if (run.previousRunId) runIds.add(run.previousRunId);
  }
  for (const review of reviews) {
    runIds.add(review.reviewRunId);
    runIds.add(review.sourceRunId);
  }
  const [proofs, integrationsByRun, environmentPublicationsByRun] =
    await Promise.all([
      loadProofs(store, { projectId, runIds }),
      loadIntegrations(store, { projectId }),
      loadEnvironmentPublications(store, { projectId }),
    ]);
  const proofsByRun = new Map<string, ProofRecord[]>();
  for (const proof of proofs) {
    const entries = proofsByRun.get(proof.runId) ?? [];
    entries.push(proof);
    proofsByRun.set(proof.runId, entries);
  }
  const selfMaintenanceByRun = new Map<string, SelfMaintenanceState>();
  for (const run of runs) {
    const linkedReview = reviewByRun.get(run.id) ?? null;
    const reviewProofs = linkedReview
      ? (proofsByRun.get(linkedReview.reviewRunId) ?? [])
      : [];
    selfMaintenanceByRun.set(
      run.id,
      evaluateSelfMaintenanceState({
        run,
        project: projects.get(run.projectId) ?? null,
        linkedReview,
        reviewProofs,
        publication: publicationByRun.get(run.id) ?? null,
        operations,
        env,
        knownSecrets,
      }),
    );
  }
  const pendingDecisions: Omit<DecisionsCenterPendingDecision, "workTitle">[] =
    [];
  const selfMaintenance: DecisionsCenterSelfMaintenance[] = [...runs]
    .sort(byNewest)
    .flatMap((run) => {
      const state = selfMaintenanceByRun.get(run.id);
      if (!state?.required || !state.decisionId) return [];
      return [
        {
          ...state,
          task: run.task,
          ticketRef: run.ticketRef,
          createdAt: run.createdAt,
          finishedAt: run.finishedAt,
        },
      ];
    });
  for (const entry of selfMaintenance) {
    if (
      entry.status !== "pending" ||
      !entry.decisionId ||
      !entry.origin.evaluatedCommit
    ) {
      continue;
    }
    const run = runs.find((candidate) => candidate.id === entry.runId);
    if (!run || run.status !== "succeeded") continue;
    pendingDecisions.push({
      id: entry.decisionId,
      kind: "self-maintenance-approval",
      source: "self-maintenance",
      projectId: entry.projectId,
      runId: entry.runId,
      operationId: null,
      operationKind: null,
      title: `Aprovar mudança na IntraCode: ${entry.task} ${entry.ticketRef}`,
      reason: "human approval required for IntraCode self-maintenance change",
      status: "pending",
      actions: entry.actions,
      contextAvailable: null,
      contextReason: null,
      createdAt: entry.finishedAt ?? entry.createdAt,
    });
  }

  const blockedRunRecords = runs
    // A message that failed says so in the conversation.
    .filter((run) => run.status === "blocked" && run.task !== "dispatch")
    .sort(byNewest);
  const blockedRuns: DecisionsCenterBlockedRun[] = [];
  for (const run of blockedRunRecords) {
    const linkedReview = reviewByRun.get(run.id) ?? null;
    const publication = publicationByRun.get(run.id) ?? null;
    const validationRecord =
      validationsMaps.bySourceRun.get(run.id) ??
      validationsMaps.byValidationRun.get(run.id) ??
      null;
    const validation = validationRecord
      ? summarizeValidation(validationRecord)
      : null;
    const ownArtifacts =
      typeof store.listArtifacts === "function"
        ? asArray(await store.listArtifacts(run.id))
        : [];
    const artifacts = ownArtifacts.map(summarizeArtifact);
    const context = await loadRunContextSummary(store, run, env);
    const runProofs = proofsByRun.get(run.id) ?? [];
    const reviewProofs = linkedReview
      ? (proofsByRun.get(linkedReview.reviewRunId) ?? [])
      : [];
    const validationProofs = validationRecord
      ? (proofsByRun.get(validationRecord.validationRunId) ?? [])
      : [];
    const acceptanceProofs = acceptanceProofsForRun({
      runId: run.id,
      linkedReview,
      runProofs,
      reviewProofs,
    });
    const integrationRecord = integrationsByRun.get(run.id) ?? null;
    const environmentPublicationRecord =
      environmentPublicationsByRun.get(run.id) ?? null;
    const acceptance = evaluateAcceptanceForRun({
      run,
      project: projects.get(run.projectId) ?? null,
      proofs: acceptanceProofs,
      linkedReview,
      publication,
      integration: integrationRecord,
      environmentPublication: environmentPublicationRecord,
    });
    const evidence: DecisionsCenterEvidence[] = [];
    const seenEvidence = new Set<string>();
    const addEvidence = (entry: DecisionsCenterEvidence) => {
      const key = [
        entry.source,
        entry.kind,
        entry.checksum,
        entry.proofKind ?? "",
        entry.runId ?? "",
      ].join(":");
      if (seenEvidence.has(key)) return;
      seenEvidence.add(key);
      evidence.push(entry);
    };
    for (const artifact of ownArtifacts) {
      if (!artifact.checksum) continue;
      addEvidence({
        kind: artifact.kind,
        checksum: artifact.checksum,
        source: "artifact",
        artifactId: artifact.id,
        runId: run.id,
      });
    }
    for (const proof of acceptanceProofs) {
      for (const entry of proof.evidence) {
        addEvidence({
          kind: entry.kind,
          checksum: entry.checksum,
          source: "proof",
          proofKind: proof.kind,
          runId: proof.runId,
        });
      }
    }
    for (const proof of validationProofs) {
      for (const entry of proof.evidence) {
        addEvidence({
          kind: entry.kind,
          checksum: entry.checksum,
          source: "proof",
          proofKind: proof.kind,
          runId: proof.runId,
        });
      }
    }
    if (validationRecord) {
      for (const entry of validationRecord.evidence) {
        addEvidence({
          kind: entry.kind,
          checksum: entry.checksum,
          source: "validation",
          runId: validationRecord.validationRunId,
        });
      }
      if (validationRecord.artifactChecksum) {
        addEvidence({
          kind: "integration-validation",
          checksum: validationRecord.artifactChecksum,
          source: "validation",
          runId: validationRecord.validationRunId,
        });
      }
    }
    if (linkedReview) {
      for (const entry of linkedReview.evidence) {
        addEvidence({
          kind: entry.kind,
          checksum: entry.checksum,
          source: "review",
          runId: linkedReview.reviewRunId,
        });
      }
      if (linkedReview.artifactChecksum) {
        addEvidence({
          kind: "review",
          checksum: linkedReview.artifactChecksum,
          source: "review",
          runId: linkedReview.reviewRunId,
        });
      }
    }
    const { reason, reasonCode } = blockedReason(run);
    const failure = failureClassificationFromResult(run.result);
    const blockedActions = ["respond-to-blocked", "retry-blocked-run"];
    if (validation?.requiredAction === "rework")
      blockedActions.push("rework");
    const item: DecisionsCenterBlockedRun = {
      runId: run.id,
      projectId: run.projectId,
      task: run.task,
      ticketRef: run.ticketRef,
      status: run.status,
      priority: run.priority,
      assignedRunner: run.assignedRunner,
      triggerId: run.triggerId,
      sliceId: run.sliceId,
      previousRunId: run.previousRunId,
      lineageKind: run.lineageKind,
      issue: issueForRun(run),
      reason,
      reasonCode,
      failure: failure && failure.category ? failure : null,
      context,
      artifacts,
      evidence,
      proofs: [...runProofs, ...reviewProofs, ...validationProofs]
        .filter(
          (proof, index, list) =>
            list.findIndex((entry) => entry.id === proof.id) === index,
        )
        .map(summarizeProof),
      review: linkedReview ? summarizeReview(linkedReview) : null,
      validation,
      acceptance,
      integrationRecord,
      environmentPublicationRecord,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      actions: blockedActions,
    };
    blockedRuns.push(item);
    pendingDecisions.push({
      id: `run:${run.id}`,
      kind: "blocked-run",
      source: "run",
      projectId: run.projectId,
      runId: run.id,
      operationId: null,
      operationKind: null,
      title: `Responder bloqueio: ${run.task} ${run.ticketRef}`,
      reason,
      status: "pending",
      actions: blockedActions,
      contextAvailable: context.available,
      contextReason: context.reason ?? null,
      createdAt: run.finishedAt ?? run.createdAt,
    });
  }

  const continued = new Set(runs.map((run) => run.previousRunId));
  const asked = new Set(
    operations
      .filter(
        ({ id, kind, decision }) =>
          kind === "authorize-integration" &&
          decision === "requires-confirmation" &&
          !resolutions.has(id),
      )
      .map(({ runId }) => runId),
  );
  for (const run of runs) {
    const project = projects.get(run.projectId);
    if (
      !project ||
      run.status !== "succeeded" ||
      !WRITE_TASKS.includes(run.task) ||
      // A correction replaces the delivery that it came from.
      continued.has(run.id) ||
      asked.has(run.id) ||
      integrationsByRun.has(run.id)
    )
      continue;
    const linkedReview = reviewByRun.get(run.id) ?? null;
    const validation = validationsMaps.bySourceRun.get(run.id) ?? null;
    const proofsOf = (id: string | undefined) =>
      id ? (proofsByRun.get(id) ?? []) : [];
    const gate = await evaluateIntegrationGate(store, {
      run,
      project,
      proofs: integrationProofsForRun({
        runId: run.id,
        runProofs: proofsOf(run.id),
        validation,
        validationProofs: proofsOf(validation?.validationRunId),
        linkedReview,
        reviewProofs: proofsOf(linkedReview?.reviewRunId),
      }),
      publication: publicationByRun.get(run.id) ?? null,
      linkedReview,
      validation,
      selfMaintenance: selfMaintenanceByRun.get(run.id)!,
    });
    if (!gate.allowed) continue;
    // Below that level IntraCode never integrates, so a person does it.
    const factoryIntegrates =
      resolveAutonomyLevel(project.policy, {
        branch: project.baseBranch,
        changeNature: "integration",
      }).level >= OPERATION_CATALOG["authorize-integration"].minimumAutonomy;
    pendingDecisions.push({
      id: `delivery:${run.id}`,
      kind: "ready-to-integrate",
      source: "run",
      projectId: run.projectId,
      runId: run.id,
      operationId: null,
      operationKind: null,
      title: `${factoryIntegrates ? "Autorizar a integração" : "Integrar"}: ${run.title}`,
      reason: factoryIntegrates
        ? "a entrega foi conferida e espera autorização para integrar"
        : "a entrega foi conferida; com a autonomia deste projeto, quem integra é uma pessoa",
      status: "pending",
      actions: factoryIntegrates ? ["authorize-integration"] : [],
      contextAvailable: null,
      contextReason: null,
      createdAt: run.finishedAt ?? run.createdAt,
    });
  }

  for (const notice of await listNotices(store, {
    projectId,
    now: options.now ?? new Date(),
  }))
    pendingDecisions.push({
      ...notice,
      runId: null,
      operationId: null,
      operationKind: null,
      status: "pending",
      contextAvailable: null,
      contextReason: null,
    });

  const choices =
    typeof store.listChoices === "function"
      ? await store.listChoices({ projectId, state: "pending" })
      : [];

  const approvals: DecisionsCenterApproval[] = [];
  for (const operation of [...operations].sort(byNewest)) {
    if (
      operation.decision === "requires-confirmation" &&
      !resolutions.has(operation.id)
    ) {
      pendingDecisions.push({
        id: `operation:${operation.id}`,
        kind: "operation-confirmation",
        source: "operation",
        projectId: operation.projectId,
        runId: operation.runId,
        operationId: operation.id,
        operationKind: operation.kind,
        title: operationTitle(operation),
        reason: operationReason(operation) ?? "confirmation required",
        status: "pending",
        actions: ["approve-decision", "reject-decision", "cancel-operation"],
        contextAvailable: null,
        contextReason: null,
        operation,
        createdAt: operation.createdAt,
      });
    }
    if (!isApprovalOperation(operation)) continue;
    const resolution = resolutions.get(operation.id);
    approvals.push({
      id: operation.id,
      operationId: operation.id,
      projectId: operation.projectId,
      kind: operation.kind,
      label: OPERATION_CATALOG[operation.kind]?.label ?? operation.kind,
      status: resolution
        ? resolutionStatus(resolution)
        : approvalStatus(operation),
      decision: operation.decision,
      effectiveChoice: operation.effectiveChoice,
      actor: operation.actor,
      reason: operationReason(operation),
      recommendation: operation.recommendation,
      runId: operation.runId,
      triggerId: operation.triggerId,
      createdAt: operation.createdAt,
    });
  }

  const reviewSummaries = [...reviews]
    .sort(byNewest)
    .map(summarizeReview);

  const acceptanceRuns: DecisionsCenterRunAcceptance[] = [];
  for (const run of runs) {
    const linkedReview = reviewByRun.get(run.id) ?? null;
    const publication = publicationByRun.get(run.id) ?? null;
    const validationRecord =
      validationsMaps.bySourceRun.get(run.id) ??
      validationsMaps.byValidationRun.get(run.id) ??
      null;
    const validation = validationRecord
      ? summarizeValidation(validationRecord)
      : null;
    const runProofs = proofsByRun.get(run.id) ?? [];
    const reviewProofs = linkedReview
      ? (proofsByRun.get(linkedReview.reviewRunId) ?? [])
      : [];
    const validationProofs = validationRecord
      ? (proofsByRun.get(validationRecord.validationRunId) ?? [])
      : [];
    const acceptanceProofs = acceptanceProofsForRun({
      runId: run.id,
      linkedReview,
      runProofs,
      reviewProofs,
    });
    const integrationRecord = integrationsByRun.get(run.id) ?? null;
    const environmentPublicationRecord =
      environmentPublicationsByRun.get(run.id) ?? null;
    acceptanceRuns.push({
      runId: run.id,
      projectId: run.projectId,
      task: run.task,
      ticketRef: run.ticketRef,
      status: run.status,
      issue: issueForRun(run),
      acceptance: evaluateAcceptanceForRun({
        run,
        project: projects.get(run.projectId) ?? null,
        proofs: acceptanceProofs,
        linkedReview,
        publication,
        integration: integrationRecord,
        environmentPublication: environmentPublicationRecord,
      }),
      integrationRecord,
      environmentPublicationRecord,
      proofs: [...runProofs, ...reviewProofs, ...validationProofs]
        .filter(
          (proof, index, list) =>
            list.findIndex((entry) => entry.id === proof.id) === index,
        )
        .map(summarizeProof),
      review: linkedReview ? summarizeReview(linkedReview) : null,
      validation,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
    });
  }
  acceptanceRuns.sort((left, right) =>
    byNewest(
      { createdAt: left.createdAt, id: left.runId },
      { createdAt: right.createdAt, id: right.runId },
    ),
  );
  const view: DecisionsCenterView = {
    generatedAt: (options.now ?? new Date()).toISOString(),
    projectId: projectId ?? null,
    counts: {
      blockedRuns: blockedRuns.length,
      pendingDecisions: pendingDecisions.length,
      reviews: reviewSummaries.length,
      approvals: approvals.length,
      queues: queues.length,
      choices: choices.length,
    },
    blockedRuns,
    pendingDecisions: pendingDecisions.map((decision) => ({
      ...decision,
      workTitle: decision.runId
        ? (titleByRun.get(decision.runId) ?? null)
        : null,
    })),
    choices,
    reviews: reviewSummaries,
    approvals,
    selfMaintenance,
    queues,
    queueRegimes,
    acceptance: {
      states: ACCEPTANCE_STATES.map((state) => ({
        state,
        label: ACCEPTANCE_STATE_LABELS[state],
        implemented: ACCEPTANCE_IMPLEMENTED_STATES.includes(state),
      })),
      runs: acceptanceRuns,
    },
  };
  return sanitizeOperationValue(view, knownSecrets);
}
