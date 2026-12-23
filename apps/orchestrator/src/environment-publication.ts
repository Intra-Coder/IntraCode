import {
  StoreError,
  type AcceptedEnvironmentPublicationEvent,
  type FactoryStore,
  type OperationRecord,
  type ProjectRecord,
  type ProofEvidenceEntry,
  type ProofRecord,
  type RecordOperationInput,
  type RecordRunEnvironmentPublicationInput,
  type RunEnvironmentPublicationRecord,
  type RunIntegrationRecord,
  type RunPublicationRecord,
  type RunRecord,
  type RunReviewRecord,
} from "@software-factory/store";
import {
  buildOperationAudit,
  evaluateOperationPolicy,
  isGitCommitSha,
  isPlainObject,
  redactSensitiveText,
  sanitizeOperationValue,
  type OperationActor,
  type OperationCleanupAudit,
  type OperationSurface,
} from "@software-factory/core";
import {
  acceptanceProofsForRun,
  evaluateAcceptanceForRun,
} from "./acceptance";
import {
  authoritativeBranch,
  branchHintMismatch,
  buildBlockedPreconditionAudit,
  findProject,
  operationFailureResult,
  parseOperationEnvelope,
  persistBlockedOperation,
  policyFor,
  resolveKnownSecrets,
  safeGetRun,
  type OperationExecutionResult,
  type ParsedOperationEnvelope,
} from "./operation-shared";
import { loadSelfMaintenanceState } from "./self-maintenance";

interface ParsedPublicationEnvelope extends ParsedOperationEnvelope {
  runId: string;
}

function parsePublicationEnvelope(
  body: Record<string, unknown>,
  defaultSurface: OperationSurface,
  pathRunId?: string,
): ParsedPublicationEnvelope {
  const parsed = parseOperationEnvelope(
    { ...body, kind: "authorize-publication" },
    defaultSurface,
  );
  const rawRunId = pathRunId ?? parsed.input.runId ?? body.runId;
  const runId = typeof rawRunId === "string" ? rawRunId.trim() : "";
  if (runId) parsed.input.runId = runId;
  return { ...parsed, runId };
}

async function listRunProofs(
  store: FactoryStore,
  runId: string,
): Promise<ProofRecord[]> {
  return typeof store.listRunProofs === "function"
    ? store.listRunProofs(runId)
    : [];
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

async function getCodePublication(
  store: FactoryStore,
  runId: string,
): Promise<RunPublicationRecord | null> {
  const candidate = store as FactoryStore & {
    getRunPublication?: (
      id: string,
    ) => Promise<RunPublicationRecord | null>;
  };
  if (typeof candidate.getRunPublication === "function")
    return candidate.getRunPublication(runId);
  return null;
}

async function getIntegrationRecord(
  store: FactoryStore,
  runId: string,
): Promise<RunIntegrationRecord | null> {
  const candidate = store as FactoryStore & {
    getRunIntegrationForRun?: (
      id: string,
    ) => Promise<RunIntegrationRecord | null>;
    listRunIntegrations?: (options?: {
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

export async function getEnvironmentPublicationRecord(
  store: FactoryStore,
  runId: string,
): Promise<RunEnvironmentPublicationRecord | null> {
  const candidate = store as FactoryStore & {
    getRunEnvironmentPublicationForRun?: (
      id: string,
    ) => Promise<RunEnvironmentPublicationRecord | null>;
    listRunEnvironmentPublications?: (options?: {
      runId?: string;
    }) => Promise<RunEnvironmentPublicationRecord[]>;
  };
  if (typeof candidate.getRunEnvironmentPublicationForRun === "function")
    return candidate.getRunEnvironmentPublicationForRun(runId);
  if (typeof candidate.listRunEnvironmentPublications === "function") {
    const list = await candidate.listRunEnvironmentPublications({ runId });
    return list.find((entry) => entry.runId === runId) ?? null;
  }
  return null;
}

export async function listEnvironmentPublicationRecords(
  store: FactoryStore,
  options: { projectId?: string } = {},
): Promise<RunEnvironmentPublicationRecord[]> {
  const candidate = store as FactoryStore & {
    listRunEnvironmentPublications?: (options?: {
      projectId?: string;
    }) => Promise<RunEnvironmentPublicationRecord[]>;
  };
  if (typeof candidate.listRunEnvironmentPublications !== "function")
    return [];
  const list = await candidate.listRunEnvironmentPublications(options);
  return options.projectId
    ? list.filter((entry) => entry.projectId === options.projectId)
    : list;
}

async function persistOperationAudit(
  store: FactoryStore,
  audit: ReturnType<typeof buildOperationAudit>,
  runId: string | null,
): Promise<OperationRecord> {
  return persistBlockedOperation(store, audit, { runId });
}

async function evaluateUnavailableRunPublication(input: {
  store: FactoryStore;
  env: Record<string, string | undefined>;
  parsed: ParsedPublicationEnvelope;
  projectId: string;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<OperationExecutionResult> {
  const knownSecrets = resolveKnownSecrets(input.env, input.knownSecrets);
  const project = await findProject(input.store, input.projectId);
  if (!project) {
    return { status: 404, body: { error: "project not found" } };
  }
  const branch = authoritativeBranch(project);
  if (branchHintMismatch(input.parsed.branchHint, branch)) {
    const reason = `branch does not match the project base branch: ${branch}`;
    const audit = buildBlockedPreconditionAudit({
      kind: "authorize-publication",
      actor: input.parsed.actorInput,
      input: input.parsed.input,
      projectId: input.projectId,
      policy: policyFor(project),
      branch,
      confirmation: input.parsed.confirmation,
      recommendation: input.parsed.recommendation,
      knownSecrets: knownSecrets,
      reason,
    });
    const stored = await persistOperationAudit(input.store, audit, null);
    return {
      status: 400,
      body: {
        error: reason,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [reason],
        operation: stored,
        audit: stored,
      },
    };
  }
  const evaluation = evaluateOperationPolicy({
    kind: "authorize-publication",
    actor: input.parsed.actorInput as Parameters<
      typeof evaluateOperationPolicy
    >[0]["actor"],
    input: input.parsed.input,
    projectId: input.projectId,
    policy: policyFor(project),
    branch,
    confirmation: input.parsed.confirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(input.parsed.recommendation)
      ? input.parsed.recommendation
      : null,
    knownSecrets: knownSecrets,
  });
  if (evaluation.decision !== "accepted") {
    const audit = buildOperationAudit(evaluation, {
      id: crypto.randomUUID(),
      result: {
        ...evaluation.result,
        runId: input.parsed.runId || null,
        environment:
          typeof input.parsed.input.environment === "string"
            ? input.parsed.input.environment.trim() || null
            : null,
        operationKind: "authorize-publication",
        published: false,
        requiredAction: null,
      },
      knownSecrets: knownSecrets,
    });
    const stored = await persistOperationAudit(input.store, audit, null);
    return operationFailureResult(evaluation, stored);
  }
  const audit = buildBlockedPreconditionAudit({
    kind: "authorize-publication",
    actor: input.parsed.actorInput,
    input: input.parsed.input,
    projectId: input.projectId,
    policy: policyFor(project),
    branch,
    confirmation: input.parsed.confirmation,
    recommendation: input.parsed.recommendation,
    knownSecrets: knownSecrets,
    reason: "run not found",
    result: {
      runId: input.parsed.runId || null,
      environment:
        typeof input.parsed.input.environment === "string"
          ? input.parsed.input.environment.trim() || null
          : null,
      operationKind: "authorize-publication",
      published: false,
    },
  });
  const stored = await persistOperationAudit(input.store, audit, null);
  return {
    status: 404,
    body: {
      error: "run not found",
      decision: "blocked",
      reasons: Array.isArray(audit.result.reasons)
        ? audit.result.reasons
        : ["run not found"],
      operation: stored,
      audit: stored,
    },
  };
}

function aggregateEvidence(proofs: readonly ProofRecord[]): ProofEvidenceEntry[] {
  const seen = new Set<string>();
  const evidence: ProofEvidenceEntry[] = [];
  for (const proof of proofs) {
    for (const entry of proof.evidence) {
      const key = `${entry.kind}:${entry.checksum}`;
      if (seen.has(key)) continue;
      seen.add(key);
      evidence.push({ kind: entry.kind, checksum: entry.checksum });
    }
  }
  return evidence;
}

export async function executeEnvironmentPublicationOperation(input: {
  store: FactoryStore;
  env?: Record<string, string | undefined>;
  body: Record<string, unknown>;
  defaultSurface?: OperationSurface;
  pathRunId?: string;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<OperationExecutionResult> {
  const env = input.env ?? {};
  const knownSecrets = resolveKnownSecrets(env, input.knownSecrets);
  const body = isPlainObject(input.body) ? input.body : {};
  const defaultSurface = input.defaultSurface ?? "api";
  const parsed = parsePublicationEnvelope(
    body,
    defaultSurface,
    input.pathRunId,
  );
  if (!parsed.runId) {
    if (parsed.projectIdHint || typeof parsed.input.projectId === "string") {
      const projectId =
        parsed.projectIdHint ||
        String(parsed.input.projectId ?? "").trim();
      if (projectId)
        return evaluateUnavailableRunPublication({
          store: input.store,
          env,
          parsed,
          projectId,
          knownSecrets,
        });
    }
    return {
      status: 400,
      body: { error: "runId is required for publication operations" },
    };
  }
  const existingRun = await safeGetRun(input.store, parsed.runId);
  if (!existingRun) {
    const fallbackProjectId =
      parsed.projectIdHint ||
      (typeof parsed.input.projectId === "string"
        ? parsed.input.projectId.trim()
        : "");
    if (fallbackProjectId) {
      return evaluateUnavailableRunPublication({
        store: input.store,
        env,
        parsed,
        projectId: fallbackProjectId,
      });
    }
    return { status: 404, body: { error: "run not found" } };
  }
  const project = await findProject(input.store, existingRun.projectId);
  if (!project) {
    return { status: 404, body: { error: "project not found" } };
  }
  const run = existingRun;
  const operationInput: Record<string, unknown> = {
    ...parsed.input,
    runId: run.id,
  };
  const branch = authoritativeBranch(project, run);
  const rejectPrecondition = async (
    status: number,
    reason: string,
    extraResult: Record<string, unknown> = {},
  ): Promise<OperationExecutionResult> => {
    const audit = buildBlockedPreconditionAudit({
      kind: "authorize-publication",
      actor: parsed.actorInput,
      input: operationInput,
      projectId: run.projectId,
      policy: policyFor(project),
      branch,
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets,
      reason,
      result: {
        runId: run.id,
        environment:
          typeof operationInput.environment === "string"
            ? operationInput.environment.trim() || null
            : null,
        operationKind: "authorize-publication",
        published: false,
        ...extraResult,
      },
    });
    const stored = await persistOperationAudit(input.store, audit, run.id);
    return {
      status,
      body: {
        error: reason,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [reason],
        operation: stored,
        audit: stored,
      },
    };
  };
  if (
    parsed.projectIdHint &&
    parsed.projectIdHint !== existingRun.projectId
  ) {
    return rejectPrecondition(
      400,
      "projectId does not match the run project",
    );
  }
  if (branchHintMismatch(parsed.branchHint, branch)) {
    return rejectPrecondition(
      400,
      `branch does not match the run base branch: ${branch}`,
    );
  }
  const codePublication = await getCodePublication(input.store, run.id);
  const proofs = await listRunProofs(input.store, run.id);
  const linkedReview = await getLinkedReview(input.store, run.id);
  const reviewProofs =
    linkedReview && linkedReview.reviewRunId !== run.id
      ? await listRunProofs(input.store, linkedReview.reviewRunId)
      : [];
  const acceptanceProofs = acceptanceProofsForRun({
    runId: run.id,
    linkedReview,
    runProofs: proofs,
    reviewProofs,
  });
  const integrationRecord = await getIntegrationRecord(input.store, run.id);
  const existingPublication = await getEnvironmentPublicationRecord(
    input.store,
    run.id,
  );
  const readiness = evaluateAcceptanceForRun({
    run,
    project,
    proofs: acceptanceProofs,
    linkedReview,
    publication: codePublication,
    integration: integrationRecord,
    environmentPublication: existingPublication,
  });
  const selfMaintenance = await loadSelfMaintenanceState({
    store: input.store,
    run,
    project,
    env,
    linkedReview,
    reviewProofs,
    publication: codePublication,
    knownSecrets,
  });
  const reasons: string[] = [...readiness.reasons];
  let evidenceReady = readiness.allowed && run.status === "succeeded";
  let requiredAction = readiness.requiredAction;
  if (selfMaintenance.required && !selfMaintenance.allowed) {
    for (const reason of selfMaintenance.reasons) {
      if (!reasons.includes(reason)) reasons.push(reason);
    }
    evidenceReady = false;
    requiredAction =
      selfMaintenance.humanApproval.status !== "approved"
        ? "human-approval"
        : (requiredAction ?? selfMaintenance.requiredAction);
  }
  if (run.status !== "succeeded") {
    evidenceReady = false;
    requiredAction = "new-execution";
    if (!reasons.includes("run-not-succeeded"))
      reasons.unshift("run-not-succeeded");
  }
  const evaluationCommit = readiness.expectedEvaluatedCommit;
  const currentBase = readiness.currentBase;
  if (evidenceReady && !isGitCommitSha(evaluationCommit)) {
    evidenceReady = false;
    requiredAction = "new-execution";
    reasons.push("evaluated-commit-unavailable");
  }
  if (evidenceReady && (!currentBase || !isGitCommitSha(currentBase.commit))) {
    evidenceReady = false;
    requiredAction = "new-execution";
    if (!reasons.includes("base-unobserved")) reasons.push("base-unobserved");
  }
  const evidenceReason = evidenceReady
    ? null
    : reasons.join(", ") || "acceptance proof unavailable";
  const evaluation = evaluateOperationPolicy({
    kind: "authorize-publication",
    actor: parsed.actorInput as Parameters<
      typeof evaluateOperationPolicy
    >[0]["actor"],
    input: operationInput,
    projectId: run.projectId,
    policy: policyFor(project),
    branch,
    confirmation: parsed.confirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(parsed.recommendation)
      ? parsed.recommendation
      : null,
    evidence: {
      ok: evidenceReady,
      reason: evidenceReason,
      details: {
        allowed: evidenceReady,
        reasons,
        missingKinds: readiness.missingKinds,
        requiredAction,
        state: readiness.state,
        stateLabel: readiness.stateLabel,
        proofIds: acceptanceProofs.map((proof) => proof.id),
        baseRef: currentBase?.ref ?? null,
        baseCommit: currentBase?.commit ?? null,
        evaluatedCommit: evaluationCommit,
      },
    },
    knownSecrets,
  });
  const operationId = crypto.randomUUID();
  const environment =
    typeof evaluation.input.environment === "string"
      ? evaluation.input.environment.trim()
      : "";
  const refusePublicationConflict = async (
    reason: string,
    existing: RunEnvironmentPublicationRecord | null,
  ): Promise<OperationExecutionResult> => {
    const blockedEvaluation = {
      ...evaluation,
      decision: "blocked" as const,
      effectiveChoice: "blocked",
      reasons: [reason],
      result: { status: "blocked", reason, reasons: [reason] },
      alternatives: evaluation.alternatives.map((alternative) => ({
        ...alternative,
        selected: alternative.option === "blocked",
        reason:
          alternative.option === "blocked" ? reason : alternative.reason,
      })),
    };
    const conflictResult: Record<string, unknown> = {
      status: "blocked",
      reason,
      reasons: [reason],
      runId: run.id,
      environment: environment || null,
      existingEnvironment: existing?.environment ?? null,
      existingEvaluatedCommit: existing?.evaluatedCommit ?? null,
      operationKind: "authorize-publication",
      published: false,
      evaluatedCommit: evaluationCommit,
      baseRef: currentBase?.ref ?? null,
      baseCommit: currentBase?.commit ?? null,
      requiredAction: null,
      proofIds: acceptanceProofs.map((proof) => proof.id),
    };
    const audit = buildOperationAudit(blockedEvaluation, {
      id: operationId,
      result: conflictResult,
      cleanup: {
        required: false,
        status: "not-required",
        actions: ["no disposable publication workspace required"],
      },
      knownSecrets,
    });
    const storedOperation = await persistOperationAudit(
      input.store,
      audit,
      run.id,
    );
    if (typeof input.store.addEvent === "function") {
      await input.store.addEvent(
        run.id,
        "publication.refused",
        sanitizeOperationValue(
          {
            runId: run.id,
            projectId: run.projectId,
            mode: "publication",
            operationKind: "authorize-publication",
            decision: "blocked",
            effectiveChoice: "blocked",
            reasons: [reason],
            requiredAction: null,
            environment: environment || null,
            existingEnvironment: existing?.environment ?? null,
            existingEvaluatedCommit: existing?.evaluatedCommit ?? null,
            published: false,
            evaluatedCommit: evaluationCommit,
            baseRef: currentBase?.ref ?? null,
            baseCommit: currentBase?.commit ?? null,
            state: readiness.state,
            stateLabel: readiness.stateLabel,
            operation: storedOperation,
            audit: storedOperation,
          },
          knownSecrets,
        ),
        `publication:${run.id}:conflict:${environment || "none"}:${existing?.environment ?? "none"}:${existing?.evaluatedCommit ?? "none"}:${evaluationCommit ?? "none"}:${reason}`,
      );
    }
    return {
      status: 409,
      body: {
        accepted: false,
        allowed: false,
        runId: run.id,
        decision: "blocked",
        reasons: [reason],
        requiredAction: null,
        environment: environment || null,
        existingEnvironment: existing?.environment ?? null,
        existingEvaluatedCommit: existing?.evaluatedCommit ?? null,
        operationKind: "authorize-publication",
        published: false,
        evaluatedCommit: evaluationCommit,
        baseRef: currentBase?.ref ?? null,
        baseCommit: currentBase?.commit ?? null,
        proofIds: acceptanceProofs.map((proof) => proof.id),
        state: readiness.state,
        stateLabel: readiness.stateLabel,
        states: readiness.states,
        acceptance: readiness,
        proofs: acceptanceProofs,
        audit: storedOperation,
        operation: storedOperation,
        error: `publication refused: ${reason}`,
      },
    };
  };
  if (evaluation.decision !== "accepted") {
    const evidenceCheck = evaluation.checks.evidence;
    const policyReasons = evaluation.reasons.filter(
      (reason) =>
        !(
          evidenceCheck &&
          !evidenceCheck.ok &&
          reason === evidenceCheck.reason
        ),
    );
    const responseReasons = evidenceReady
      ? evaluation.reasons
      : Array.from(new Set([...reasons, ...policyReasons]));
    const result: Record<string, unknown> = {
      status: evaluation.decision,
      reason: evaluation.reasons[0] ?? null,
      reasons: responseReasons,
      runId: run.id,
      environment: environment || null,
      operationKind: "authorize-publication",
      published: false,
      requiredAutonomy: evaluation.requiredAutonomy,
      effectiveAutonomy: evaluation.effectiveAutonomy,
      evaluatedCommit: evaluationCommit,
      baseRef: currentBase?.ref ?? null,
      baseCommit: currentBase?.commit ?? null,
      requiredAction,
      proofIds: acceptanceProofs.map((proof) => proof.id),
    };
    const audit = buildOperationAudit(evaluation, {
      id: operationId,
      result,
      knownSecrets,
    });
    const storedOperation = await persistOperationAudit(
      input.store,
      audit,
      run.id,
    );
    let status: number;
    if (!evaluation.checks.actor.ok || !evaluation.checks.input.ok)
      status = 400;
    else if (evidenceCheck && !evidenceCheck.ok) status = 409;
    else if (evaluation.decision === "requires-confirmation") status = 428;
    else status = 403;
    const error =
      status === 400
        ? `invalid operation: ${responseReasons.join("; ")}`
        : evaluation.decision === "requires-confirmation"
          ? "confirmation required"
          : !evidenceReady && operationInput.runId !== undefined
            ? `publication refused: ${reasons.join(", ")}; required action: ${requiredAction}`
            : `operation blocked: ${evaluation.reasons.join("; ")}`;
    const eventType =
      evaluation.decision === "requires-confirmation"
        ? "publication.confirmation_required"
        : "publication.refused";
    if (typeof input.store.addEvent === "function") {
      await input.store.addEvent(
        run.id,
        eventType,
        sanitizeOperationValue(
          {
            runId: run.id,
            projectId: run.projectId,
            mode: "publication",
            operationKind: "authorize-publication",
            decision: evaluation.decision,
            effectiveChoice: evaluation.effectiveChoice,
            reasons: responseReasons,
            requiredAction,
            environment: environment || null,
            published: false,
            evaluatedCommit: evaluationCommit,
            baseRef: currentBase?.ref ?? null,
            baseCommit: currentBase?.commit ?? null,
            state: readiness.state,
            stateLabel: readiness.stateLabel,
            selfMaintenance,
            operation: storedOperation,
            audit: storedOperation,
          },
          knownSecrets,
        ),
        `publication:${run.id}:${eventType}:${environment || "none"}:${currentBase?.ref ?? "none"}:${currentBase?.commit ?? "none"}:${evaluationCommit ?? "none"}:${responseReasons.join("+")}:${evaluation.effectiveChoice}`,
      );
    }
    return {
      status,
      body: {
        accepted: false,
        allowed: false,
        runId: run.id,
        decision: evaluation.decision,
        reasons: responseReasons,
        requiredAction,
        environment: environment || null,
        operationKind: "authorize-publication",
        published: false,
        evaluatedCommit: evaluationCommit,
        baseRef: currentBase?.ref ?? null,
        baseCommit: currentBase?.commit ?? null,
        proofIds: acceptanceProofs.map((proof) => proof.id),
        state: readiness.state,
        stateLabel: readiness.stateLabel,
        states: readiness.states,
        acceptance: readiness,
        proofs: acceptanceProofs,
        selfMaintenance,
        audit: storedOperation,
        operation: storedOperation,
        error,
      },
    };
  }

  if (
    existingPublication &&
    existingPublication.environment !== environment
  ) {
    return refusePublicationConflict(
      `run already published to another environment: ${existingPublication.environment}`,
      existingPublication,
    );
  }
  if (
    existingPublication &&
    existingPublication.evaluatedCommit !== evaluationCommit
  ) {
    return refusePublicationConflict(
      `run already published for a different evaluated commit: ${existingPublication.evaluatedCommit}`,
      existingPublication,
    );
  }

  const publicationId = crypto.randomUUID();
  const evidence = aggregateEvidence(acceptanceProofs);
  const proofIds = acceptanceProofs.map((proof) => proof.id);
  const cleanup: OperationCleanupAudit = {
    required: false,
    status: "not-required",
    actions: ["no disposable publication workspace required"],
  };
  const sanitizedReason =
    typeof evaluation.input.reason === "string" && evaluation.input.reason.trim()
      ? redactSensitiveText(evaluation.input.reason.trim(), knownSecrets)
      : null;
  const audit = buildOperationAudit(evaluation, {
    id: operationId,
    effectiveChoice: "authorize-publication",
    result: {
      status: "accepted",
      reason: sanitizedReason,
      runId: run.id,
      environment,
      operationKind: "authorize-publication",
      published: true,
      publicationId,
      evaluatedCommit: evaluationCommit,
      baseRef: currentBase!.ref,
      baseCommit: currentBase!.commit,
      requiredAutonomy: evaluation.requiredAutonomy,
      effectiveAutonomy: evaluation.effectiveAutonomy,
      proofIds,
      evidence,
      operationId,
    },
    cleanup,
    knownSecrets,
  });
  const publicationInput: RecordRunEnvironmentPublicationInput = {
    id: publicationId,
    runId: run.id,
    projectId: run.projectId,
    environment,
    baseRef: currentBase!.ref,
    baseCommit: currentBase!.commit,
    evaluatedCommit: evaluationCommit!,
    operationId,
    actor: evaluation.actor as OperationActor,
    proofIds,
    evidence,
    cleanup,
  };
  const eventData = sanitizeOperationValue(
    {
      runId: run.id,
      projectId: run.projectId,
      mode: "publication",
      operationKind: "authorize-publication",
      environment,
      baseRef: currentBase!.ref,
      baseCommit: currentBase!.commit,
      evaluatedCommit: evaluationCommit,
      proofIds,
      evidence,
      state: "delivery-published",
      stateLabel: "Entrega publicada",
      published: true,
      publicationId,
      selfMaintenance,
      audit,
      operation: audit,
    },
    knownSecrets,
  );
  const grantedKey = `publication:${run.id}:granted:${environment}:${currentBase!.ref}:${currentBase!.commit}:${evaluationCommit}:${publicationId}`;
  const recordedKey = `publication:${run.id}:recorded:${environment}:${evaluationCommit}`;
  const publicationStore = input.store as FactoryStore & {
    acceptRunEnvironmentPublication?: (input: {
      publication: RecordRunEnvironmentPublicationInput;
      operation: RecordOperationInput;
      events?: AcceptedEnvironmentPublicationEvent[];
    }) => Promise<{
      publication: RunEnvironmentPublicationRecord;
      operation: OperationRecord;
      deduplicated: boolean;
    }>;
  };
  let storedPublication: RunEnvironmentPublicationRecord;
  let storedOperation: OperationRecord;
  let deduplicated = false;
  if (
    typeof publicationStore.acceptRunEnvironmentPublication === "function"
  ) {
    try {
      const accepted =
        await publicationStore.acceptRunEnvironmentPublication({
          publication: publicationInput,
          operation: audit as unknown as RecordOperationInput,
          events: [
            {
              runId: run.id,
              type: "publication.granted",
              data: eventData,
              idempotencyKey: grantedKey,
            },
            {
              runId: run.id,
              type: "publication.recorded",
              data: eventData,
              idempotencyKey: recordedKey,
            },
          ],
        });
      storedPublication = accepted.publication;
      storedOperation = accepted.operation;
      deduplicated = accepted.deduplicated;
    } catch (error) {
      if (
        (error instanceof StoreError &&
          error.code === "environment-publication-conflict") ||
        (error instanceof Error &&
          /already published/i.test(error.message))
      ) {
        const current = await getEnvironmentPublicationRecord(
          input.store,
          run.id,
        );
        return refusePublicationConflict(
          redactSensitiveText(error.message, knownSecrets),
          current ?? existingPublication,
        );
      }
      throw error;
    }
  } else if (existingPublication) {
    if (
      existingPublication.environment !== environment ||
      existingPublication.evaluatedCommit !== evaluationCommit
    ) {
      return refusePublicationConflict(
        existingPublication.environment !== environment
          ? `run already published to another environment: ${existingPublication.environment}`
          : `run already published for a different evaluated commit: ${existingPublication.evaluatedCommit}`,
        existingPublication,
      );
    }
    storedPublication = existingPublication;
    storedOperation = await persistOperationAudit(
      input.store,
      buildOperationAudit(evaluation, {
        id: operationId,
        effectiveChoice: "deduplicate-publication",
        result: {
          ...audit.result,
          status: "deduplicated",
          deduplicated: true,
          publicationId: existingPublication.id,
          evaluatedCommit: existingPublication.evaluatedCommit,
        },
        cleanup,
        knownSecrets,
      }),
      run.id,
    );
    deduplicated = true;
  } else {
    storedPublication = {
      version: 1,
      ...publicationInput,
      id: publicationId,
      operationId: publicationInput.operationId ?? operationId,
      status: "published",
      proofIds,
      evidence,
      cleanup,
      createdAt: new Date().toISOString(),
    };
    storedOperation = await persistOperationAudit(input.store, audit, run.id);
    if (typeof input.store.addEvent === "function") {
      await input.store.addEvent(
        run.id,
        "publication.granted",
        eventData,
        grantedKey,
      );
      await input.store.addEvent(
        run.id,
        "publication.recorded",
        eventData,
        recordedKey,
      );
    }
  }
  const freshAcceptance = evaluateAcceptanceForRun({
    run,
    project,
    proofs: acceptanceProofs,
    linkedReview,
    publication: codePublication,
    integration: integrationRecord,
    environmentPublication: storedPublication,
  });
  return {
    status: 200,
    body: {
      accepted: true,
      allowed: true,
      runId: run.id,
      decision: storedOperation.decision,
      reasons: [],
      requiredAction: null,
      environment,
      operationKind: "authorize-publication",
      published: true,
      publicationId: storedPublication.id,
      evaluatedCommit: evaluationCommit,
      baseRef: currentBase!.ref,
      baseCommit: currentBase!.commit,
      proofIds,
      evidence,
      cleanup,
      state: freshAcceptance.state,
      stateLabel: freshAcceptance.stateLabel,
      states: freshAcceptance.states,
      acceptance: freshAcceptance,
      proofs: acceptanceProofs,
      selfMaintenance,
      audit: storedOperation,
      operation: storedOperation,
      environmentPublicationRecord: storedPublication,
      deduplicated,
    },
  };
}
