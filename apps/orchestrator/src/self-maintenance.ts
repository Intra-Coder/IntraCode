import {
  compareProofToBase,
  evaluateOperationPolicy,
  evaluateSelfMaintenanceGate,
  isPlainObject,
  buildOperationAudit,
  sanitizeOperationValue,
  selfMaintenanceDecisionId,
  type OperationSurface,
  type SelfMaintenanceDecisionFact,
  type SelfMaintenanceGateReason,
  type SelfMaintenanceHumanApprovalSummary,
  type SelfMaintenanceIndependentReviewSummary,
  type SelfMaintenanceOrigin,
} from "@software-factory/core";
import type {
  FactoryStore,
  OperationRecord,
  ProjectRecord,
  RecordOperationInput,
  ProofRecord,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
} from "@software-factory/store";
import { resolveKnownSecrets, safeGetRun } from "./operation-shared";
import { projectCurrentBase } from "./proofs";

export interface SelfMaintenancePolicySummary {
  version: 1;
  requireHumanApproval: true;
  prohibitRecursiveTriggers: true;
}

export interface SelfMaintenanceState {
  runId: string;
  projectId: string;
  required: boolean;
  decisionId: string | null;
  status: "not-required" | "pending" | "approved" | "rejected";
  allowed: boolean;
  reasons: SelfMaintenanceGateReason[];
  requiredAction: "human-approval" | "new-execution" | "rework" | null;
  origin: SelfMaintenanceOrigin;
  humanApproval: SelfMaintenanceHumanApprovalSummary;
  independentReview: SelfMaintenanceIndependentReviewSummary;
  actions: string[];
  policy: SelfMaintenancePolicySummary;
}

export interface SelfMaintenanceOperationResult {
  status: number;
  body: Record<string, unknown>;
}

export function decisionsFromOperations(
  operations: readonly OperationRecord[],
): SelfMaintenanceDecisionFact[] {
  return operations
    .filter(
      (operation) =>
        operation.kind === "approve-decision" ||
        operation.kind === "reject-decision",
    )
    .map((operation) => {
      const input = isPlainObject(operation.input) ? operation.input : {};
      const result = isPlainObject(operation.result) ? operation.result : {};
      const actor = isPlainObject(operation.actor)
        ? operation.actor
        : typeof operation.actor === "string"
          ? { id: operation.actor }
          : null;
      return {
        decisionId:
          typeof input.decisionId === "string"
            ? input.decisionId
            : typeof result.decisionId === "string"
              ? result.decisionId
              : null,
        operationId: operation.id,
        kind: operation.kind,
        decision: operation.decision,
        actor,
        reason:
          typeof input.reason === "string"
            ? input.reason
            : typeof result.reason === "string"
              ? result.reason
              : null,
        evaluatedCommit:
          typeof input.evaluatedCommit === "string"
            ? input.evaluatedCommit
            : typeof result.evaluatedCommit === "string"
              ? result.evaluatedCommit
              : null,
        createdAt: operation.createdAt,
      };
    });
}

function deliveredChangeCommit(
  run: RunRecord,
  publication?: RunPublicationRecord | { commitSha?: unknown } | null,
): string | null {
  const result = isPlainObject(run.result) ? run.result : {};
  const resultPublication = isPlainObject(result.publication)
    ? result.publication
    : null;
  const codeDelivery = isPlainObject(result.codeDelivery)
    ? result.codeDelivery
    : null;
  for (const candidate of [
    publication?.commitSha,
    resultPublication?.commitSha,
    codeDelivery?.commitSha,
  ]) {
    if (typeof candidate === "string" && candidate.trim())
      return candidate.trim();
  }
  return null;
}

function reviewProofIsCurrent(input: {
  reviewProofs: readonly ProofRecord[];
  linkedReview: RunReviewRecord | null;
  expectedCommit: string | null;
  currentBase: ReturnType<typeof projectCurrentBase>;
}): boolean {
  const { linkedReview, expectedCommit, currentBase } = input;
  if (!linkedReview || !expectedCommit) return false;
  return input.reviewProofs.some(
    (proof) =>
      proof.kind === "review" &&
      proof.runId === linkedReview.reviewRunId &&
      proof.evaluatedCommit === expectedCommit &&
      proof.validity === "current" &&
      (!currentBase || !compareProofToBase(proof, currentBase).stale),
  );
}

export function evaluateSelfMaintenanceState(input: {
  run: RunRecord;
  project: ProjectRecord | null | undefined;
  linkedReview: RunReviewRecord | null;
  reviewProofs?: readonly ProofRecord[];
  publication?: RunPublicationRecord | { commitSha?: unknown } | null;
  operations?: readonly OperationRecord[];
  env?: Record<string, string | undefined>;
  knownSecrets?: readonly (string | null | undefined)[];
}): SelfMaintenanceState {
  const secrets = resolveKnownSecrets(input.env, input.knownSecrets);
  const expectedCommit = deliveredChangeCommit(
    input.run,
    input.publication ?? null,
  );
  const currentBase = projectCurrentBase(input.project ?? null);
  const proofCurrent = reviewProofIsCurrent({
    reviewProofs: input.reviewProofs ?? [],
    linkedReview: input.linkedReview,
    expectedCommit,
    currentBase,
  });
  const review = input.linkedReview;
  const gate = evaluateSelfMaintenanceGate({
    project: input.project
      ? {
          id: input.project.id,
          name: input.project.name,
          repoPath: input.project.repoPath,
          gitRemote: input.project.gitRemote,
          policy: input.project.policy,
        }
      : { id: input.run.projectId },
    task: input.run.task,
    runId: input.run.id,
    evaluatedCommit: expectedCommit,
    baseRef:
      review?.baseRef ??
      input.project?.baseSnapshot?.ref ??
      input.run.baseSnapshot?.ref ??
      null,
    baseCommit:
      review?.baseCommit ??
      input.project?.baseSnapshot?.commit ??
      input.run.baseSnapshot?.commit ??
      null,
    independentReview: review
      ? {
          status: review.status,
          verdict: review.verdict,
          evaluatedCommit: review.evaluatedCommit,
          baseRef: review.baseRef,
          baseCommit: review.baseCommit,
          proofCurrent,
        }
      : null,
    decisions: decisionsFromOperations(input.operations ?? []),
    knownSecrets: secrets,
  });
  const status: SelfMaintenanceState["status"] = gate.required
    ? gate.humanApproval.status === "not-required"
      ? "pending"
      : gate.humanApproval.status
    : "not-required";
  const actions =
    gate.required && gate.humanApproval.status !== "approved"
      ? ["approve-self-maintenance", "reject-self-maintenance"]
      : [];
  const state: SelfMaintenanceState = {
    runId: input.run.id,
    projectId: input.run.projectId,
    required: gate.required,
    decisionId: gate.decisionId,
    status,
    allowed: gate.allowed,
    reasons: gate.reasons,
    requiredAction: gate.requiredAction,
    origin: gate.origin,
    humanApproval: gate.humanApproval,
    independentReview: gate.independentReview,
    actions,
    policy: {
      version: gate.policy.version,
      requireHumanApproval: true,
      prohibitRecursiveTriggers: true,
    },
  };
  return sanitizeOperationValue(state, secrets);
}

async function findProjectRecord(
  store: FactoryStore,
  projectId: string,
): Promise<ProjectRecord | null> {
  if (typeof store.getProject === "function") {
    return store.getProject(projectId);
  }
  if (typeof store.listProjects === "function") {
    const projects = await store.listProjects();
    return projects.find((project) => project.id === projectId) ?? null;
  }
  return null;
}

async function getLinkedReview(
  store: FactoryStore,
  runId: string,
): Promise<RunReviewRecord | null> {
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

async function listRunProofs(
  store: FactoryStore,
  runId: string,
): Promise<ProofRecord[]> {
  return typeof store.listRunProofs === "function"
    ? store.listRunProofs(runId)
    : [];
}

async function listProjectOperations(
  store: FactoryStore,
  projectId: string,
): Promise<OperationRecord[]> {
  const candidate = store as FactoryStore & {
    listSelfMaintenanceDecisionOperations?: (input: {
      projectId: string;
    }) => Promise<OperationRecord[]>;
    listAllOperations?: (options?: {
      projectId?: string;
    }) => Promise<OperationRecord[]>;
  };
  if (typeof candidate.listSelfMaintenanceDecisionOperations === "function") {
    return candidate.listSelfMaintenanceDecisionOperations({ projectId });
  }
  if (typeof candidate.listAllOperations === "function") {
    return candidate.listAllOperations({ projectId });
  }
  return typeof store.listOperations === "function"
    ? store.listOperations({ projectId, limit: 100000 })
    : [];
}

async function getRunPublication(
  store: FactoryStore,
  runId: string,
): Promise<RunPublicationRecord | null> {
  return typeof store.getRunPublication === "function"
    ? store.getRunPublication(runId)
    : null;
}

export async function loadSelfMaintenanceState(input: {
  store: FactoryStore;
  run: RunRecord;
  project: ProjectRecord | null | undefined;
  env?: Record<string, string | undefined>;
  knownSecrets?: readonly (string | null | undefined)[];
  linkedReview?: RunReviewRecord | null;
  reviewProofs?: readonly ProofRecord[];
  publication?: RunPublicationRecord | { commitSha?: unknown } | null;
  operations?: readonly OperationRecord[];
}): Promise<SelfMaintenanceState> {
  const linkedReview =
    input.linkedReview !== undefined
      ? input.linkedReview
      : await getLinkedReview(input.store, input.run.id);
  const reviewProofs =
    input.reviewProofs !== undefined
      ? input.reviewProofs
      : linkedReview
        ? await listRunProofs(input.store, linkedReview.reviewRunId)
        : [];
  const publication =
    input.publication !== undefined
      ? input.publication
      : await getRunPublication(input.store, input.run.id);
  const operations =
    input.operations !== undefined
      ? input.operations
      : await listProjectOperations(input.store, input.run.projectId);
  return evaluateSelfMaintenanceState({
    run: input.run,
    project: input.project,
    linkedReview,
    reviewProofs,
    publication,
    operations,
    env: input.env,
    knownSecrets: input.knownSecrets,
  });
}

function normalizeDecisionKind(
  raw: unknown,
): "approve-decision" | "reject-decision" | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  if (
    [
      "approve",
      "approved",
      "approve-decision",
      "approve-self-maintenance",
    ].includes(value)
  )
    return "approve-decision";
  if (
    [
      "reject",
      "rejected",
      "reject-decision",
      "reject-self-maintenance",
    ].includes(value)
  )
    return "reject-decision";
  return null;
}

async function persistOperationAudit(
  store: FactoryStore,
  audit: ReturnType<typeof buildOperationAudit>,
  run: RunRecord,
): Promise<OperationRecord> {
  const input = {
    ...audit,
    triggerId: run.triggerId ?? null,
    runId: run.id,
  };
  if (typeof store.recordOperation === "function") {
    return store.recordOperation(input);
  }
  return {
    ...input,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}

export async function executeSelfMaintenanceDecisionOperation(input: {
  store: FactoryStore;
  env?: Record<string, string | undefined>;
  runId: string;
  body: Record<string, unknown>;
  defaultSurface?: OperationSurface;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<SelfMaintenanceOperationResult> {
  const env = input.env ?? {};
  const secrets = resolveKnownSecrets(env, input.knownSecrets);
  const run = await safeGetRun(input.store, input.runId);
  if (!run) return { status: 404, body: { error: "run not found" } };
  const project = await findProjectRecord(input.store, run.projectId);
  if (!project) return { status: 404, body: { error: "project not found" } };
  const state = await loadSelfMaintenanceState({
    store: input.store,
    run,
    project,
    env,
    knownSecrets: input.knownSecrets,
  });
  if (!state.required) {
    return {
      status: 409,
      body: {
        error: "run is not a self-maintenance change",
        selfMaintenance: state,
      },
    };
  }
  const expectedCommit = state.origin.evaluatedCommit;
  if (!expectedCommit) {
    return {
      status: 409,
      body: {
        error: "run has no delivered commit for self-maintenance approval",
        selfMaintenance: state,
      },
    };
  }
  const decisionId = selfMaintenanceDecisionId({
    runId: run.id,
    evaluatedCommit: expectedCommit,
  });
  const body = input.body;
  const nested = isPlainObject(body.input) ? body.input : null;
  const source = nested ?? body;
  const kind = normalizeDecisionKind(
    source.decision ?? source.choice ?? body.decision,
  );
  if (!kind) {
    return {
      status: 400,
      body: { error: "decision must be approve or reject" },
    };
  }
  const rawEvaluatedCommit = source.evaluatedCommit ?? body.evaluatedCommit;
  if (
    typeof rawEvaluatedCommit === "string" &&
    rawEvaluatedCommit.trim() &&
    rawEvaluatedCommit.trim() !== expectedCommit
  ) {
    return {
      status: 409,
      body: {
        error: "evaluatedCommit does not match the current delivery",
        expectedEvaluatedCommit: expectedCommit,
        selfMaintenance: state,
      },
    };
  }
  if (
    typeof source.decisionId === "string" &&
    source.decisionId.trim() &&
    source.decisionId.trim() !== decisionId
  ) {
    return {
      status: 409,
      body: {
        error: "decisionId does not match the current delivery",
        expectedDecisionId: decisionId,
        selfMaintenance: state,
      },
    };
  }
  const rawActor =
    body.actor ?? source.actor ?? body.author ?? source.author ?? null;
  const requestedSurface =
    typeof body.surface === "string"
      ? body.surface
      : typeof source.surface === "string"
        ? source.surface
        : undefined;
  const surface = requestedSurface ?? input.defaultSurface ?? "api";
  let actorInput: unknown;
  if (typeof rawActor === "string") {
    actorInput = { id: rawActor, surface };
  } else if (isPlainObject(rawActor)) {
    actorInput = { ...rawActor, surface: rawActor.surface ?? surface };
  } else {
    actorInput = { id: "", surface };
  }
  const branch =
    typeof body.branch === "string" && body.branch.trim()
      ? body.branch
      : typeof source.branch === "string" && source.branch.trim()
        ? source.branch
        : typeof run.projectSnapshot?.baseBranch === "string" &&
            run.projectSnapshot.baseBranch
          ? run.projectSnapshot.baseBranch
          : typeof project.baseBranch === "string" && project.baseBranch
            ? project.baseBranch
            : "dev";
  const operationInput: Record<string, unknown> = {
    decisionId,
    reason: source.reason ?? body.reason,
    runId: run.id,
    evaluatedCommit: expectedCommit,
  };
  const recommendation =
    body.recommendation ?? source.recommendation ?? null;
  const confirmation = body.confirmation ?? source.confirmation ?? null;
  const evaluation = evaluateOperationPolicy({
    kind,
    actor: actorInput as Parameters<typeof evaluateOperationPolicy>[0]["actor"],
    input: operationInput,
    projectId: run.projectId,
    policy: isPlainObject(project.policy) ? project.policy : {},
    branch,
    confirmation: confirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(recommendation) ? recommendation : null,
    knownSecrets: secrets,
  });
  const accepted = evaluation.decision === "accepted";
  const choice =
    kind === "approve-decision" ? "approved" : "rejected";
  const result: Record<string, unknown> = {
    status: accepted ? "accepted" : evaluation.decision,
    decisionId,
    choice: accepted ? choice : null,
    runId: run.id,
    projectId: run.projectId,
    task: run.task,
    evaluatedCommit: expectedCommit,
    origin: state.origin,
    approved: accepted && kind === "approve-decision",
    rejected: accepted && kind === "reject-decision",
    reason: evaluation.input.reason ?? null,
  };
  const nowMs = Date.now();
  const previousMs = state.humanApproval.decidedAt
    ? Date.parse(state.humanApproval.decidedAt)
    : Number.NaN;
  const createdAt = new Date(
    Number.isFinite(previousMs) && previousMs >= nowMs
      ? previousMs + 1
      : nowMs,
  ).toISOString();
  const audit = buildOperationAudit(evaluation, {
    id: globalThis.crypto.randomUUID(),
    createdAt,
    result,
    knownSecrets: secrets,
  });
  if (!accepted) {
    const stored = await persistOperationAudit(input.store, audit, run);
    const status =
      !evaluation.checks.input.ok || !evaluation.checks.actor.ok
        ? 400
        : evaluation.decision === "requires-confirmation"
          ? 428
          : 403;
    return {
      status,
      body: {
        error:
          status === 400
            ? `invalid operation: ${evaluation.reasons.join("; ")}`
            : `operation blocked: ${evaluation.reasons.join("; ")}`,
        decision: evaluation.decision,
        reasons: evaluation.reasons,
        operation: stored,
        selfMaintenance: await loadSelfMaintenanceState({
          store: input.store,
          run,
          project,
          env,
          knownSecrets: input.knownSecrets,
        }),
      },
    };
  }
  const decisionEvent = sanitizeOperationValue(
    {
      decisionId,
      runId: run.id,
      projectId: run.projectId,
      task: run.task,
      evaluatedCommit: expectedCommit,
      origin: state.origin,
      humanDecision: {
        choice,
        operationId: audit.id,
        decision: audit.decision,
        actorId: audit.actor.id,
        reason: result.reason,
      },
      result: {
        status: "accepted",
        approved: result.approved === true,
        rejected: result.rejected === true,
      },
    },
    secrets,
  ) as Record<string, unknown>;
  const decisionStore = input.store as FactoryStore & {
    recordSelfMaintenanceDecision?: (input: {
      decisionId: string;
      operation: RecordOperationInput;
      event: Record<string, unknown>;
    }) => Promise<OperationRecord>;
  };
  let stored: OperationRecord;
  if (typeof decisionStore.recordSelfMaintenanceDecision === "function") {
    stored = await decisionStore.recordSelfMaintenanceDecision({
      decisionId,
      operation: {
        ...audit,
        triggerId: run.triggerId ?? null,
        runId: run.id,
      } as RecordOperationInput,
      event: decisionEvent,
    });
  } else {
    stored = await persistOperationAudit(input.store, audit, run);
    if (typeof input.store.addEvent === "function") {
      await input.store.addEvent(
        run.id,
        "self-maintenance.decision",
        decisionEvent,
      );
    }
  }
  const selfMaintenance = await loadSelfMaintenanceState({
    store: input.store,
    run,
    project,
    env,
    knownSecrets: input.knownSecrets,
  });
  return {
    status: 201,
    body: {
      status: "accepted",
      decision: stored.decision,
      choice,
      decisionId,
      evaluatedCommit: expectedCommit,
      operation: stored,
      selfMaintenance,
    },
  };
}
