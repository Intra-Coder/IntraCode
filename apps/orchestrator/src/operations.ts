import type { GitHubClientAdapter } from "@software-factory/github";
import { resolveAccessPolicy } from "./access";
import { executeControlOperation, isControlOperation } from "./control-operations";
import { createHash } from "node:crypto";
import {
  OPERATION_KINDS,
  TASK_KINDS,
  TRIGGER_RECURSION_REASON,
  buildOperationAudit,
  buildTriggerLineage,
  buildTriggerOrigin,
  classifyTicket,
  evaluateOperationPolicy,
  evaluateRetroProposalDecision,
  interpretNaturalLanguageCommand,
  isPlainObject,
  normalizeSharedResources,
  redactSensitiveText,
  sanitizeOperationValue,
  validateResourceKeysForRun,
  type OperationKind,
  type ModelTier,
  type OperationSurface,
  type RunRequirements,
  type TaskKind,
  type TicketClassification,
} from "@software-factory/core";
import { computeResponseTriggerIdentity } from "@software-factory/github";
import type {
  RunDispatch,
  FactoryStore,
  OperationRecord,
  ProjectRecord,
  RecordOperationInput,
  RetroProposalRecord,
} from "@software-factory/store";
import { inspectBlockedRunContext } from "./context";
import { parseDispatch } from "./dispatch";
import { executeEnvironmentPublicationOperation } from "./environment-publication";
import {
  OPERATION_ENVELOPE_KEYS,
  authoritativeBranch,
  branchHintMismatch,
  buildBlockedPreconditionAudit,
  findOperationResolution,
  findProject,
  normalizeBranchHint,
  operationFailureResult,
  parseOperationEnvelope,
  persistBlockedOperation,
  policyFor,
  recordOperationFallback,
  resolveActorInput,
  resolveKnownSecrets,
  isUuid,
  resolveRunIdInput,
  resolutionTargetId,
  safeGetOperation,
  safeGetRun,
  safeGetSlice,
  strippedOperationId,
  type OperationExecutionResult,
  type ParsedOperationEnvelope,
} from "./operation-shared";
import {
  buildRejectionAudit,
  defaultOriginKind,
  evaluateTriggerAdmission,
  loadTriggerDerivation,
  recordTriggerRejection,
} from "./trigger-lineage";

export type { OperationExecutionResult } from "./operation-shared";

export interface CreateTriggerPreparedInput {
  runId?: string;
  missionId?: string | null;
  sliceId?: string | null;
  classification?: TicketClassification;
  modelTier?: ModelTier;
  labels?: string[];
  visualCaptureContract?: import("@software-factory/core").VisualCaptureContract | null;
}

export interface RetryBlockedRunPreparedInput {
  id?: string;
  classification?: TicketClassification;
  modelTier?: ModelTier;
  missionId?: string | null;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const resolutionQueues = new Map<string, Promise<unknown>>();

async function withResolutionLock<T>(
  targetOperationId: string,
  action: () => Promise<T>,
): Promise<T> {
  const previous = resolutionQueues.get(targetOperationId) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const tail = previous.then(() => current);
  resolutionQueues.set(targetOperationId, tail);
  await previous;
  try {
    return await action();
  } finally {
    releaseCurrent();
    if (resolutionQueues.get(targetOperationId) === tail)
      resolutionQueues.delete(targetOperationId);
  }
}

async function safeGetRetroProposal(
  store: FactoryStore,
  proposalId: string,
): Promise<RetroProposalRecord | null> {
  const id = typeof proposalId === "string" ? proposalId.trim() : "";
  if (!id || typeof store.getRetroProposal !== "function") return null;
  try {
    return await store.getRetroProposal(id);
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? (error as { code?: unknown }).code
        : null;
    const message = error instanceof Error ? error.message : String(error ?? "");
    if (code === "22P02" || /invalid input syntax for type uuid/i.test(message))
      return null;
    throw error;
  }
}

async function persistResolutionOperation(
  store: FactoryStore,
  input: RecordOperationInput,
  targetOperationId: string,
): Promise<OperationRecord> {
  const candidate = store as FactoryStore & {
    recordOperationResolution?: (
      input: RecordOperationInput,
      targetOperationId: string,
    ) => Promise<OperationRecord>;
  };
  if (typeof candidate.recordOperationResolution === "function") {
    return candidate.recordOperationResolution(input, targetOperationId);
  }
  return recordOperationFallback(store, input);
}

function positiveNumber(
  value: unknown,
  fallback: number,
  name: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, value: fallback };
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    return { ok: false, error: `${name} must be a positive number` };
  return { ok: true, value };
}

export async function executeCreateTriggerOperation(input: {
  store: FactoryStore;
  env?: Record<string, string | undefined>;
  body: Record<string, unknown>;
  defaultSurface?: OperationSurface;
  prepared?: CreateTriggerPreparedInput;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<OperationExecutionResult> {
  const env = input.env ?? {};
  const knownSecrets = resolveKnownSecrets(env, input.knownSecrets);
  const body = input.body;
  const prepared = input.prepared;
  const nestedInput = isPlainObject(body.input) ? body.input : null;
  const rawSource = nestedInput ?? body;
  if (body.kind !== undefined && body.kind !== "create-trigger") {
    return {
      status: 400,
      body: { error: "POST /api/triggers only accepts kind create-trigger" },
    };
  }
  const projectId =
    typeof body.projectId === "string" && body.projectId.trim()
      ? body.projectId.trim()
      : typeof rawSource.projectId === "string" && rawSource.projectId.trim()
        ? rawSource.projectId.trim()
        : "";
  if (!projectId) {
    return { status: 400, body: { error: "projectId is required" } };
  }
  const project = await findProject(input.store, projectId);
  if (!project) {
    return { status: 404, body: { error: "project not found" } };
  }

  const operationInput: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawSource)) {
    if (OPERATION_ENVELOPE_KEYS.has(key)) continue;
    operationInput[key] = value;
  }
  const rawActor = body.actor ?? rawSource.actor;
  const rawAuthor = rawSource.author ?? body.author;
  const rawRecommendation =
    body.recommendation ?? rawSource.recommendation ?? null;
  const rawConfirmation =
    body.confirmation ?? rawSource.confirmation ?? null;
  const requestedSurface =
    typeof body.surface === "string"
      ? body.surface
      : typeof rawSource.surface === "string"
        ? rawSource.surface
        : undefined;
  const surface = (requestedSurface ??
    input.defaultSurface ??
    "api") as OperationSurface;
  const actorInput = resolveActorInput({
    rawActor,
    rawAuthor,
    surface,
    explicitRequired: false,
  });
  const branch = authoritativeBranch(project);
  const requestedBranchHint =
    typeof body.branch === "string" && body.branch.trim()
      ? body.branch
      : typeof rawSource.branch === "string" && rawSource.branch.trim()
        ? rawSource.branch
        : "";

  const rejectCreate = async (
    status: number,
    error: string,
    extraResult?: Record<string, unknown>,
  ): Promise<OperationExecutionResult> => {
    const rawTask = operationInput.task;
    const audit = buildBlockedPreconditionAudit({
      kind: "create-trigger",
      actor: actorInput,
      input: operationInput,
      projectId,
      policy: policyFor(project),
      branch,
      task:
        typeof rawTask === "string" &&
        (TASK_KINDS as readonly string[]).includes(rawTask)
          ? (rawTask as TaskKind)
          : null,
      confirmation: rawConfirmation,
      recommendation: rawRecommendation,
      knownSecrets: knownSecrets,
      reason: error,
      result: extraResult,
    });
    const stored = await persistBlockedOperation(input.store, audit);
    return {
      status,
      body: {
        error,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [error],
        operation: stored,
      },
    };
  };

  if (branchHintMismatch(requestedBranchHint, branch)) {
    return rejectCreate(
      400,
      `branch does not match the project base branch: ${branch}`,
    );
  }

  if (
    operationInput.prompt !== undefined &&
    typeof operationInput.prompt !== "string"
  ) {
    return rejectCreate(400, "prompt must be a string");
  }
  const prompt =
    typeof operationInput.prompt === "string"
      ? redactSensitiveText(operationInput.prompt, knownSecrets)
      : "";
  operationInput.prompt = prompt;

  const rawPriority = operationInput.priority;
  let priority = 50;
  if (rawPriority !== undefined) {
    if (
      typeof rawPriority !== "number" ||
      !Number.isFinite(rawPriority) ||
      !Number.isInteger(rawPriority)
    ) {
      return rejectCreate(400, "priority must be an integer");
    }
    priority = rawPriority;
  }
  operationInput.priority = priority;

  let requirements: RunRequirements = {
    diskMb: 2048,
    memoryMb: 1024,
    cpuCores: 1,
  };
  if (operationInput.requirements !== undefined) {
    if (!isPlainObject(operationInput.requirements)) {
      return rejectCreate(400, "requirements must be an object");
    }
    const { sharedResources: rawResources, ...rest } =
      operationInput.requirements;
    const disk = positiveNumber(rest.diskMb, 2048, "requirements.diskMb");
    if (!disk.ok) return rejectCreate(400, disk.error);
    const memory = positiveNumber(
      rest.memoryMb,
      1024,
      "requirements.memoryMb",
    );
    if (!memory.ok) return rejectCreate(400, memory.error);
    const cpu = positiveNumber(
      rest.cpuCores,
      1,
      "requirements.cpuCores",
    );
    if (!cpu.ok) return rejectCreate(400, cpu.error);
    requirements = {
      diskMb: disk.value,
      memoryMb: memory.value,
      cpuCores: cpu.value,
    };
    if (rawResources !== undefined) {
      if (
        !Array.isArray(rawResources) ||
        !rawResources.every((item) => typeof item === "string")
      ) {
        return rejectCreate(
          400,
          "requirements.sharedResources must be a string array",
        );
      }
      const normalized = normalizeSharedResources(rawResources);
      if (normalized.errors.length)
        return rejectCreate(400, normalized.errors.join("; "));
      const scopeErrors = validateResourceKeysForRun(normalized.keys, {
        projectId,
      });
      if (scopeErrors.length)
        return rejectCreate(400, scopeErrors.join("; "));
      requirements = { ...requirements, sharedResources: normalized.keys };
    }
  }
  requirements = sanitizeOperationValue(requirements, knownSecrets);
  operationInput.requirements = requirements;

  const ticketRef =
    typeof operationInput.ticketRef === "string"
      ? redactSensitiveText(operationInput.ticketRef, knownSecrets)
      : "";
  operationInput.ticketRef = ticketRef;
  const classification =
    prepared?.classification ??
    classifyTicket({
      title: ticketRef,
      body: prompt,
      ...(prepared?.labels?.length ? { labels: prepared.labels } : {}),
    });
  let modelTier: "economy" | "standard" | "premium";
  if (operationInput.modelTier !== undefined) {
    if (
      typeof operationInput.modelTier !== "string" ||
      !["economy", "standard", "premium"].includes(operationInput.modelTier)
    ) {
      return rejectCreate(400, "invalid model tier");
    }
    modelTier = operationInput.modelTier as
      | "economy"
      | "standard"
      | "premium";
  } else if (prepared?.modelTier !== undefined) {
    modelTier = prepared.modelTier;
  } else {
    modelTier = classification.recommendedModelTier;
  }
  operationInput.modelTier = modelTier;

  const target = parseDispatch(operationInput, policyFor(project));
  if (!target.ok) return rejectCreate(400, target.error);

  if (operationInput.sliceId !== undefined) {
    if (
      typeof operationInput.sliceId !== "string" ||
      !operationInput.sliceId.trim()
    ) {
      return rejectCreate(400, "sliceId must be a string");
    }
    if (typeof input.store.getSlice === "function") {
      const slice = await safeGetSlice(
        input.store,
        operationInput.sliceId.trim(),
      );
      if (!slice) return rejectCreate(400, "slice not found");
      if (slice.projectId !== projectId)
        return rejectCreate(400, "slice belongs to another project");
      operationInput.sliceId = slice.id;
    }
  }

  let missionId: string | null | undefined = prepared?.missionId;
  if (operationInput.missionId !== undefined) {
    if (operationInput.missionId === null) {
      missionId = null;
    } else if (
      typeof operationInput.missionId !== "string" ||
      !operationInput.missionId.trim()
    ) {
      return rejectCreate(400, "missionId must be a non-empty string");
    } else {
      const mission =
        typeof input.store.getMission === "function"
          ? await input.store.getMission(operationInput.missionId.trim())
          : null;
      if (!mission) return rejectCreate(400, "mission not found");
      if (mission.projectId !== projectId) {
        return rejectCreate(400, "mission belongs to another project");
      }
      missionId = mission.id;
    }
  }
  if (
    operationInput.identity !== undefined &&
    (typeof operationInput.identity !== "string" ||
      !operationInput.identity.trim())
  ) {
    return rejectCreate(400, "identity must be a non-empty string");
  }
  const sanitizedOperationInput = sanitizeOperationValue(
    operationInput,
    knownSecrets,
  ) as Record<string, unknown>;

  const task =
    typeof sanitizedOperationInput.task === "string" &&
    (TASK_KINDS as readonly string[]).includes(
      sanitizedOperationInput.task,
    )
      ? (sanitizedOperationInput.task as TaskKind)
      : undefined;
  if (task === "qa")
    return rejectCreate(400, "qa Runs are created by start-qa");
  if (task === "dispatch")
    return rejectCreate(400, "dispatch Runs are created by a message");
  if (task === "ratchet") {
    return rejectCreate(
      400,
      "ratchet tasks must be created by the ratchet schedule with a bounded debt item selection",
    );
  }
  const operationId = crypto.randomUUID();
  const rawOriginKind = operationInput.originKind;
  const rawSourceRunId = operationInput.sourceRunId;
  const rawSourceTriggerId = operationInput.sourceTriggerId;
  const rawDecisionId = operationInput.decisionId;
  const originKind = defaultOriginKind({
    originKind: rawOriginKind,
    sourceRunId: rawSourceRunId,
    sourceTriggerId: rawSourceTriggerId,
    decisionId: rawDecisionId,
  });
  if (!originKind.ok) {
    return { status: 400, body: { error: originKind.error } };
  }
  const derivation = await loadTriggerDerivation({
    store: input.store,
    projectId,
    sourceRunId: rawSourceRunId,
    sourceTriggerId: rawSourceTriggerId,
  });
  if (!derivation.ok) {
    return { status: derivation.status, body: { error: derivation.error } };
  }
  const actorId =
    isPlainObject(actorInput) && typeof actorInput.id === "string"
      ? actorInput.id
      : typeof actorInput === "string"
        ? actorInput
        : "human";
  const triggerOrigin = buildTriggerOrigin({
    kind: originKind.kind,
    source:
      typeof operationInput.source === "string"
        ? operationInput.source
        : null,
    actorId,
    surface,
    operationId,
    decisionId: typeof rawDecisionId === "string" ? rawDecisionId : null,
    sourceRunId: derivation.derivation.sourceRun?.id ?? null,
    sourceTriggerId: derivation.derivation.sourceTrigger?.id ?? null,
    repository: project.gitRemote ?? null,
    task: task ?? null,
    knownSecrets: knownSecrets,
  });
  const admission = evaluateTriggerAdmission({
    project,
    task,
    origin: triggerOrigin,
    triggerId: null,
    derivation: derivation.derivation,
    knownSecrets: knownSecrets,
  });
  const plannedTriggerId = crypto.randomUUID();
  const triggerLineage = admission.allowed
    ? buildTriggerLineage({
        triggerId: plannedTriggerId,
        task,
        origin: admission.origin,
        sourceRun: derivation.derivation.sourceRunFacts,
        sourceTrigger: derivation.derivation.sourceTriggerFacts,
        project: {
          id: project.id,
          name: project.name,
          repoPath: project.repoPath,
          gitRemote: project.gitRemote,
          policy: project.policy,
        },
        knownSecrets: knownSecrets,
      })
    : admission.lineage;
  const evaluation = evaluateOperationPolicy({
    kind: "create-trigger",
    actor: actorInput as Parameters<typeof evaluateOperationPolicy>[0]["actor"],
    input: sanitizedOperationInput,
    projectId,
    policy: policyFor(project),
    branch,
    task,
    confirmation: rawConfirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(rawRecommendation)
      ? rawRecommendation
      : null,
    prohibition: admission.allowed
      ? null
      : {
          reason: admission.reason ?? TRIGGER_RECURSION_REASON,
          details: {
            origin: admission.origin,
            lineage: admission.lineage,
            sourceRunId: derivation.derivation.sourceRun?.id ?? null,
            sourceTriggerId: derivation.derivation.sourceTrigger?.id ?? null,
          },
        },
    knownSecrets: knownSecrets,
  });
  const audit = buildOperationAudit(evaluation, {
    id: operationId,
    knownSecrets: knownSecrets,
    ...(!admission.allowed
      ? {
          result: {
            ...evaluation.result,
            status: evaluation.decision,
            reason: admission.reason ?? TRIGGER_RECURSION_REASON,
            origin: admission.origin,
            lineage: admission.lineage,
            sourceRunId: derivation.derivation.sourceRun?.id ?? null,
            sourceTriggerId: derivation.derivation.sourceTrigger?.id ?? null,
          },
        }
      : {}),
  });

  if (evaluation.decision !== "accepted") {
    const stored = await persistBlockedOperation(input.store, audit);
    if (!admission.allowed) {
      const rejectionEvent = buildRejectionAudit({
        projectId,
        task: task ?? null,
        ticketRef,
        origin: admission.origin,
        lineage: admission.lineage,
        reason: admission.reason ?? TRIGGER_RECURSION_REASON,
        relation: "create-trigger",
        sourceRunId: derivation.derivation.sourceRun?.id ?? null,
        sourceTriggerId: derivation.derivation.sourceTrigger?.id ?? null,
        actorId,
        surface,
        repository: project.gitRemote ?? null,
        evaluation: admission,
        knownSecrets: knownSecrets,
        extra: {
          eventType: "manual",
          labelOrCommand: "manual-trigger",
          author:
            typeof rawAuthor === "string" && rawAuthor.trim()
              ? redactSensitiveText(rawAuthor.trim(), knownSecrets)
              : actorId,
          operationId: stored.id,
        },
      });
      await recordTriggerRejection({
        store: input.store,
        sourceRunId: derivation.derivation.sourceRun?.id ?? null,
        payload: rejectionEvent,
      });
    }
    const failure = operationFailureResult(evaluation, stored);
    if (!admission.allowed) {
      failure.body = {
        ...failure.body,
        reason: admission.reason ?? TRIGGER_RECURSION_REASON,
        origin: admission.origin,
        lineage: admission.lineage,
      };
    }
    return failure;
  }

  if (typeof input.store.acceptStructuredTrigger !== "function") {
    return {
      status: 500,
      body: { error: "structured trigger persistence unavailable" },
    };
  }
  if (!task)
    return {
      status: 400,
      body: { error: "task is required" },
    };
  const author =
    typeof rawAuthor === "string" && rawAuthor.trim()
      ? redactSensitiveText(rawAuthor.trim(), knownSecrets)
      : evaluation.actor.id || "human";
  const identity =
    typeof operationInput.identity === "string" && operationInput.identity.trim()
      ? `manual:${projectId}:${redactSensitiveText(operationInput.identity.trim(), knownSecrets)}`
      : `manual:${projectId}:${crypto.randomUUID()}`;
  const stateDigest = createHash("sha256")
    .update(stableStringify(evaluation.input))
    .digest("hex");
  const acceptedPrompt =
    typeof evaluation.input.prompt === "string"
      ? evaluation.input.prompt
      : prompt;
  const acceptedTicketRef =
    typeof evaluation.input.ticketRef === "string"
      ? evaluation.input.ticketRef
      : ticketRef;
  const acceptedRequirements = isPlainObject(evaluation.input.requirements)
    ? (evaluation.input.requirements as unknown as RunRequirements)
    : requirements;
  const acceptedModelTier =
    evaluation.input.modelTier === "economy" ||
    evaluation.input.modelTier === "standard" ||
    evaluation.input.modelTier === "premium"
      ? (evaluation.input.modelTier as "economy" | "standard" | "premium")
      : modelTier;
  const accepted = await input.store.acceptStructuredTrigger({
    projectId,
    task,
    ticketRef: acceptedTicketRef,
    prompt: acceptedPrompt,
    priority,
    requirements: acceptedRequirements,
    modelTier: acceptedModelTier,
    author,
    identity,
    stateDigest,
    labelOrCommand: "manual-trigger",
    ...(prepared?.runId ? { id: prepared.runId } : {}),
    ...(typeof operationInput.sliceId === "string"
      ? { sliceId: operationInput.sliceId }
      : prepared?.sliceId !== undefined
        ? { sliceId: prepared.sliceId }
        : {}),
    ...(missionId !== undefined ? { missionId } : {}),
    ...(Object.values(target.dispatch).some(Boolean)
      ? { dispatch: target.dispatch as RunDispatch }
      : {}),
    classification,
    ...(prepared?.labels ? { labels: prepared.labels } : {}),
    ...(prepared?.visualCaptureContract
      ? { visualCaptureContract: prepared.visualCaptureContract }
      : {}),
    triggerId: plannedTriggerId,
    origin: admission.origin,
    lineage: triggerLineage,
    operation: audit as RecordOperationInput,
    knownSecrets,
  });
  return {
    status: accepted.status === "accepted" ? 201 : 200,
    body: {
      status: accepted.status,
      decision: accepted.operation.decision,
      reasons: evaluation.reasons,
      triggerId: accepted.triggerId,
      runId: accepted.runId,
      trigger: accepted.trigger,
      run: accepted.run,
      origin: accepted.trigger.origin ?? admission.origin,
      lineage: accepted.trigger.lineage ?? triggerLineage,
      operation: accepted.operation,
    },
  };
}

export function formatStructuredHumanResponse(
  reason: string,
  content: Record<string, unknown>,
): string {
  return JSON.stringify({ reason, content }, null, 2);
}

async function executeRespondToBlockedOperation(input: {
  store: FactoryStore;
  env: Record<string, string | undefined>;
  body: Record<string, unknown>;
  defaultSurface: OperationSurface;
  pathRunId?: string;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<OperationExecutionResult> {
  const knownSecrets = resolveKnownSecrets(input.env, input.knownSecrets);
  const parsed = parseOperationEnvelope(input.body, input.defaultSurface);
  const rawRunId = resolveRunIdInput({
    parsed,
    pathRunId: input.pathRunId,
  });
  const rejectDetached = async (
    projectIdHint: string,
    status: number,
    reason: string,
  ): Promise<OperationExecutionResult> => {
    const project = projectIdHint
      ? await findProject(input.store, projectIdHint)
      : null;
    if (!project)
      return { status, body: { error: reason } };
    const audit = buildBlockedPreconditionAudit({
      kind: "respond-to-blocked",
      actor: parsed.actorInput,
      input: {
        ...parsed.input,
        ...(rawRunId ? { runId: rawRunId } : {}),
      },
      projectId: project.id,
      policy: policyFor(project),
      branch: authoritativeBranch(project),
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets: knownSecrets,
      reason,
    });
    const stored = await persistBlockedOperation(input.store, audit, {
      runId: isUuid(rawRunId) ? rawRunId.trim() : null,
    });
    return {
      status,
      body: {
        error: reason,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [reason],
        operation: stored,
      },
    };
  };
  if (!rawRunId)
    return rejectDetached(parsed.projectIdHint, 400, "runId is required");
  const run = await safeGetRun(input.store, rawRunId);
  if (!run)
    return rejectDetached(parsed.projectIdHint, 404, "run not found");
  const project = await findProject(input.store, run.projectId);
  if (!project)
    return { status: 404, body: { error: "project not found" } };
  const branch = authoritativeBranch(project, run);
  const rejectRun = async (
    status: number,
    reason: string,
    extraResult?: Record<string, unknown>,
  ): Promise<OperationExecutionResult> => {
    const audit = buildBlockedPreconditionAudit({
      kind: "respond-to-blocked",
      actor: parsed.actorInput,
      input: { ...parsed.input, runId: run.id },
      projectId: run.projectId,
      policy: policyFor(project),
      branch,
      task: run.task,
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets: knownSecrets,
      reason,
      result: extraResult,
    });
    const stored = await persistBlockedOperation(input.store, audit, {
      runId: run.id,
    });
    return {
      status,
      body: {
        error: reason,
        ...(extraResult && "contextReason" in extraResult
          ? { reason: extraResult.contextReason }
          : {}),
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [reason],
        operation: stored,
      },
    };
  };
  if (parsed.projectIdHint && parsed.projectIdHint !== run.projectId) {
    return rejectRun(400, "projectId does not match the run project");
  }
  if (branchHintMismatch(parsed.branchHint, branch)) {
    return rejectRun(
      400,
      `branch does not match the run base branch: ${branch}`,
    );
  }
  if (run.task === "ratchet") {
    return rejectRun(
      400,
      "ratchet tasks must be created by the ratchet schedule with a bounded debt item selection",
    );
  }
  if (run.status !== "blocked") {
    return rejectRun(
      409,
      "only blocked runs can receive a human response",
    );
  }
  const context = await inspectBlockedRunContext(input.store, run, {
    env: input.env,
  });
  if (!context.available) {
    return rejectRun(409, "previous run context unavailable", {
      contextReason: context.reason ?? null,
    });
  }
  const operationInput: Record<string, unknown> = {
    ...parsed.input,
    runId: run.id,
  };
  const evaluation = evaluateOperationPolicy({
    kind: "respond-to-blocked",
    actor: parsed.actorInput as Parameters<
      typeof evaluateOperationPolicy
    >[0]["actor"],
    input: operationInput,
    projectId: run.projectId,
    policy: policyFor(project),
    branch,
    task: run.task,
    confirmation: parsed.confirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(parsed.recommendation)
      ? parsed.recommendation
      : null,
    knownSecrets: knownSecrets,
  });
  const audit = buildOperationAudit(evaluation, {
    id: crypto.randomUUID(),
    knownSecrets: knownSecrets,
  });
  if (evaluation.decision !== "accepted") {
    const stored = await persistBlockedOperation(input.store, audit);
    return operationFailureResult(evaluation, stored);
  }
  const author =
    typeof evaluation.input.author === "string" &&
    evaluation.input.author.trim()
      ? redactSensitiveText(evaluation.input.author.trim(), knownSecrets)
      : evaluation.actor.id || "human";
  const reason = String(evaluation.input.reason);
  const content = isPlainObject(evaluation.input.content)
    ? evaluation.input.content
    : {};
  const responseText = formatStructuredHumanResponse(reason, content);
  const identitySource = stableStringify({ reason, content });
  const { identity, digest } = computeResponseTriggerIdentity({
    repository: run.issueRepository,
    issueNumber: run.issueNumber,
    previousRunId: run.id,
    response: identitySource,
  });
  const accepted = await input.store.acceptHumanResponse({
    projectId: run.projectId,
    previousRunId: run.id,
    response: responseText,
    author,
    identity,
    stateDigest: digest,
    repository: run.issueRepository,
    issueNumber: run.issueNumber,
    issueId: run.issueId,
    issueAuthor: run.issueAuthor,
    surface: input.defaultSurface,
    operation: audit as RecordOperationInput,
    knownSecrets,
  });
  if (!accepted) {
    return {
      status: 409,
      body: { error: "only blocked runs can receive a human response" },
    };
  }
  if (accepted.status === "rejected") {
    let blockedOperation = accepted.operation;
    if (!blockedOperation) {
      const blockedAudit = buildBlockedPreconditionAudit({
        kind: "respond-to-blocked",
        actor: parsed.actorInput,
        input: { ...parsed.input, runId: run.id },
        projectId: run.projectId,
        policy: policyFor(project),
        branch,
        task: run.task,
        confirmation: parsed.confirmation,
        recommendation: parsed.recommendation,
        knownSecrets,
        reason: accepted.reason,
        prohibition: {
          reason: accepted.reason,
          details: {
            triggerRecursion: true,
            origin: accepted.origin,
            lineage: accepted.lineage,
            sourceRunId: run.id,
            sourceTriggerId: run.triggerId ?? null,
            runId: null,
            runtimeCreated: false,
          },
        },
        result: {
          status: "blocked",
          decision: "blocked",
          reason: accepted.reason,
          runId: null,
          runtimeCreated: false,
          previousRunId: run.id,
          sourceRunId: run.id,
          sourceTriggerId: run.triggerId ?? null,
          origin: accepted.origin,
          lineage: accepted.lineage,
        },
      });
      blockedOperation = await persistBlockedOperation(input.store, blockedAudit, {
        runId: run.id,
      });
    }
    return {
      status: 409,
      body: {
        error: "recursive self-maintenance trigger rejected",
        reason: accepted.reason,
        origin: accepted.origin,
        lineage: accepted.lineage,
        decision: "blocked",
        operation: blockedOperation,
      },
    };
  }
  let operation = accepted.operation;
  if (!operation) {
    const deduplicated = accepted.status === "deduplicated";
    operation = await recordOperationFallback(input.store, {
      ...audit,
      triggerId: accepted.triggerId,
      runId: accepted.runId,
      effectiveChoice: deduplicated
        ? "deduplicate-human-response"
        : audit.effectiveChoice,
      result: {
        ...audit.result,
        status: accepted.status,
        deduplicated,
        triggerId: accepted.triggerId,
        runId: accepted.runId,
        previousRunId: run.id,
        lineageKind: "human-response",
      },
    });
  }
  const successor =
    accepted.run ??
    (accepted.runId ? await safeGetRun(input.store, accepted.runId) : null);
  return {
    status: accepted.status === "accepted" ? 201 : 200,
    body: {
      status: accepted.status,
      decision: operation.decision,
      reasons: evaluation.reasons,
      triggerId: accepted.triggerId,
      runId: accepted.runId,
      previousRunId: run.id,
      lineageKind: "human-response",
      trigger: null,
      run: successor,
      operation,
    },
  };
}

async function executeRetryBlockedRunOperation(input: {
  store: FactoryStore;
  env: Record<string, string | undefined>;
  body: Record<string, unknown>;
  defaultSurface: OperationSurface;
  pathRunId?: string;
  prepared?: RetryBlockedRunPreparedInput;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<OperationExecutionResult> {
  const knownSecrets = resolveKnownSecrets(input.env, input.knownSecrets);
  const parsed = parseOperationEnvelope(input.body, input.defaultSurface);
  const rawRunId = resolveRunIdInput({
    parsed,
    pathRunId: input.pathRunId,
  });
  const rejectDetached = async (
    projectIdHint: string,
    status: number,
    reason: string,
  ): Promise<OperationExecutionResult> => {
    const project = projectIdHint
      ? await findProject(input.store, projectIdHint)
      : null;
    if (!project)
      return { status, body: { error: reason } };
    const audit = buildBlockedPreconditionAudit({
      kind: "retry-blocked-run",
      actor: parsed.actorInput,
      input: {
        ...parsed.input,
        ...(rawRunId ? { runId: rawRunId } : {}),
      },
      projectId: project.id,
      policy: policyFor(project),
      branch: authoritativeBranch(project),
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets: knownSecrets,
      reason,
    });
    const stored = await persistBlockedOperation(input.store, audit, {
      runId: isUuid(rawRunId) ? rawRunId.trim() : null,
    });
    return {
      status,
      body: {
        error: reason,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [reason],
        operation: stored,
      },
    };
  };
  if (!rawRunId)
    return rejectDetached(parsed.projectIdHint, 400, "runId is required");
  const run = await safeGetRun(input.store, rawRunId);
  if (!run)
    return rejectDetached(parsed.projectIdHint, 404, "run not found");
  const project = await findProject(input.store, run.projectId);
  if (!project)
    return { status: 404, body: { error: "project not found" } };
  const branch = authoritativeBranch(project, run);
  const rejectRun = async (
    status: number,
    reason: string,
    extraResult?: Record<string, unknown>,
  ): Promise<OperationExecutionResult> => {
    const audit = buildBlockedPreconditionAudit({
      kind: "retry-blocked-run",
      actor: parsed.actorInput,
      input: { ...parsed.input, runId: run.id },
      projectId: run.projectId,
      policy: policyFor(project),
      branch,
      task: run.task,
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets: knownSecrets,
      reason,
      result: extraResult,
    });
    const stored = await persistBlockedOperation(input.store, audit, {
      runId: run.id,
    });
    return {
      status,
      body: {
        error: reason,
        ...(extraResult && "contextReason" in extraResult
          ? { reason: extraResult.contextReason }
          : {}),
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [reason],
        operation: stored,
      },
    };
  };
  if (parsed.projectIdHint && parsed.projectIdHint !== run.projectId) {
    return rejectRun(400, "projectId does not match the run project");
  }
  if (branchHintMismatch(parsed.branchHint, branch)) {
    return rejectRun(
      400,
      `branch does not match the run base branch: ${branch}`,
    );
  }
  let missionId: string | null | undefined = input.prepared?.missionId;
  if (parsed.input.missionId !== undefined) {
    if (parsed.input.missionId === null) {
      missionId = null;
    } else if (
      typeof parsed.input.missionId !== "string" ||
      !parsed.input.missionId.trim()
    ) {
      return rejectRun(400, "missionId must be a non-empty string");
    } else {
      const mission =
        typeof input.store.getMission === "function"
          ? await input.store.getMission(parsed.input.missionId.trim())
          : null;
      if (!mission) return rejectRun(400, "mission not found");
      if (mission.projectId !== run.projectId) {
        return rejectRun(400, "mission belongs to another project");
      }
      missionId = mission.id;
    }
  }
  if (run.task === "ratchet") {
    return rejectRun(
      400,
      "ratchet tasks must be created by the ratchet schedule with a bounded debt item selection",
    );
  }
  if (run.status !== "blocked") {
    return rejectRun(409, "only blocked runs can be requeued");
  }
  const context = await inspectBlockedRunContext(input.store, run, {
    env: input.env,
  });
  if (!context.available) {
    return rejectRun(409, "previous run context unavailable", {
      contextReason: context.reason ?? null,
    });
  }
  const operationInput: Record<string, unknown> = {
    ...parsed.input,
    runId: run.id,
  };
  const evaluation = evaluateOperationPolicy({
    kind: "retry-blocked-run",
    actor: parsed.actorInput as Parameters<
      typeof evaluateOperationPolicy
    >[0]["actor"],
    input: operationInput,
    projectId: run.projectId,
    policy: policyFor(project),
    branch,
    task: run.task,
    confirmation: parsed.confirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(parsed.recommendation)
      ? parsed.recommendation
      : null,
    knownSecrets: knownSecrets,
  });
  const audit = buildOperationAudit(evaluation, {
    id: crypto.randomUUID(),
    knownSecrets: knownSecrets,
  });
  if (evaluation.decision !== "accepted") {
    const stored = await persistBlockedOperation(input.store, audit);
    return operationFailureResult(evaluation, stored);
  }
  let accepted: Awaited<ReturnType<FactoryStore["requeueBlockedRun"]>>;
  try {
    accepted = await input.store.requeueBlockedRun(run.id, {
      kind: "retry",
      ...(input.prepared?.id ? { id: input.prepared.id } : {}),
      ...(input.prepared?.classification
        ? { classification: input.prepared.classification }
        : {}),
      ...(input.prepared?.modelTier
        ? { modelTier: input.prepared.modelTier }
        : {}),
      ...(missionId !== undefined ? { missionId } : {}),
      actorId: evaluation.actor.id,
      surface: input.defaultSurface,
      operation: audit as RecordOperationInput,
      knownSecrets,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error as { code?: string }).code === TRIGGER_RECURSION_REASON
    ) {
      let blockedOperation = (
        error as Error & { operation?: OperationRecord }
      ).operation;
      if (!blockedOperation) {
        const blockedAudit = buildBlockedPreconditionAudit({
          kind: "retry-blocked-run",
          actor: parsed.actorInput,
          input: { ...parsed.input, runId: run.id },
          projectId: run.projectId,
          policy: policyFor(project),
          branch,
          task: run.task,
          confirmation: parsed.confirmation,
          recommendation: parsed.recommendation,
          knownSecrets,
          reason: TRIGGER_RECURSION_REASON,
          prohibition: {
            reason: TRIGGER_RECURSION_REASON,
            details: {
              triggerRecursion: true,
              origin: null,
              lineage: null,
              sourceRunId: run.id,
              sourceTriggerId: run.triggerId ?? null,
              runId: null,
              runtimeCreated: false,
            },
          },
          result: {
            status: "blocked",
            decision: "blocked",
            reason: TRIGGER_RECURSION_REASON,
            runId: null,
            runtimeCreated: false,
            previousRunId: run.id,
            sourceRunId: run.id,
            sourceTriggerId: run.triggerId ?? null,
          },
        });
        blockedOperation = await persistBlockedOperation(
          input.store,
          blockedAudit,
          { runId: run.id },
        );
      }
      return {
        status: 409,
        body: {
          error: "recursive self-maintenance trigger rejected",
          reason: TRIGGER_RECURSION_REASON,
          decision: "blocked",
          operation: blockedOperation,
        },
      };
    }
    throw error;
  }
  if (!accepted) {
    return {
      status: 409,
      body: { error: "only blocked runs can be requeued" },
    };
  }
  const {
    operation: storedOperation,
    deduplicated: reportedDeduplicated,
    ...runRecord
  } = accepted as typeof accepted & {
    operation?: OperationRecord;
    deduplicated?: boolean;
  };
  const deduplicated = reportedDeduplicated === true;
  let operation = storedOperation;
  if (!operation) {
    operation = await recordOperationFallback(input.store, {
      ...audit,
      triggerId: null,
      runId: accepted.id,
      effectiveChoice: deduplicated
        ? "deduplicate-retry"
        : audit.effectiveChoice,
      result: {
        ...audit.result,
        status: deduplicated ? "deduplicated" : "accepted",
        deduplicated,
        runId: accepted.id,
        previousRunId: run.id,
        lineageKind: "retry",
      },
    });
  }
  return {
    status: deduplicated ? 200 : 201,
    body: {
      status: deduplicated ? "deduplicated" : "accepted",
      decision: operation.decision,
      reasons: evaluation.reasons,
      triggerId: null,
      runId: accepted.id,
      previousRunId: run.id,
      lineageKind: "retry",
      trigger: null,
      run: runRecord,
      operation,
    },
  };
}

async function executeApproveOrRejectDecisionOperation(input: {
  store: FactoryStore;
  env: Record<string, string | undefined>;
  body: Record<string, unknown>;
  defaultSurface: OperationSurface;
  kind: "approve-decision" | "reject-decision";
  executeSpecial?: OperationSpecialHandler;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<OperationExecutionResult> {
  const knownSecrets = resolveKnownSecrets(input.env, input.knownSecrets);
  const parsed = parseOperationEnvelope(input.body, input.defaultSurface);
  const rawDecisionId =
    typeof parsed.input.decisionId === "string"
      ? parsed.input.decisionId.trim()
      : "";
  const rejectDetached = async (
    status: number,
    reason: string,
  ): Promise<OperationExecutionResult> => {
    const project = parsed.projectIdHint
      ? await findProject(input.store, parsed.projectIdHint)
      : null;
    if (!project) return { status, body: { error: reason } };
    const audit = buildBlockedPreconditionAudit({
      kind: input.kind,
      actor: parsed.actorInput,
      input: parsed.input,
      projectId: project.id,
      policy: policyFor(project),
      branch: authoritativeBranch(project),
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets: knownSecrets,
      reason,
      result: {
        decisionId: rawDecisionId || null,
        targetOperationId: rawDecisionId
          ? strippedOperationId(rawDecisionId) || null
          : null,
        choice: null,
        applied: false,
      },
    });
    const stored = await persistBlockedOperation(input.store, audit);
    return {
      status,
      body: {
        error: reason,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [reason],
        operation: stored,
      },
    };
  };
  if (!rawDecisionId)
    return rejectDetached(400, "decisionId is required");
  if (rawDecisionId.startsWith("run:")) {
    return rejectDetached(
      400,
      "decision must reference a pending operation",
    );
  }
  const targetId = strippedOperationId(rawDecisionId);
  if (!targetId)
    return rejectDetached(400, "decisionId is required");
  const target = await safeGetOperation(input.store, targetId);
  if (!target) return rejectDetached(404, "decision not found");
  const project = await findProject(input.store, target.projectId);
  if (!project)
    return { status: 404, body: { error: "project not found" } };
  const branch = authoritativeBranch(project);
  const rejectTarget = async (
    status: number,
    reason: string,
    extraResult: Record<string, unknown> = {},
  ): Promise<OperationExecutionResult> => {
    const audit = buildBlockedPreconditionAudit({
      kind: input.kind,
      actor: parsed.actorInput,
      input: { ...parsed.input, decisionId: rawDecisionId },
      projectId: target.projectId,
      policy: policyFor(project),
      branch,
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets: knownSecrets,
      reason,
      result: {
        decisionId: rawDecisionId,
        targetOperationId: target.id,
        targetOperationKind: target.kind,
        choice: null,
        applied: false,
        ...extraResult,
      },
    });
    const stored = await persistBlockedOperation(input.store, audit, {
      triggerId: target.triggerId ?? null,
      runId: target.runId ?? null,
    });
    return {
      status,
      body: {
        error: reason,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons) ? audit.result.reasons : [reason],
        operation: stored,
        ...(extraResult.resolution !== undefined
          ? { resolution: extraResult.resolution }
          : {}),
      },
    };
  };
  if (parsed.projectIdHint && parsed.projectIdHint !== target.projectId) {
    return rejectTarget(
      400,
      "projectId does not match the decision project",
    );
  }
  return withResolutionLock(target.id, async () => {
    const freshTarget =
      (await safeGetOperation(input.store, target.id)) ?? target;
    const resolution = await findOperationResolution(
      input.store,
      freshTarget.projectId,
      freshTarget.id,
    );
    if (freshTarget.decision !== "requires-confirmation" || resolution) {
      return rejectTarget(409, "decision is not pending", {
        resolution: resolution
          ? {
              operationId: resolution.id,
              kind: resolution.kind,
              effectiveChoice: resolution.effectiveChoice,
            }
          : null,
      });
    }
    const operationInput: Record<string, unknown> = {
      ...parsed.input,
      decisionId: rawDecisionId,
    };
    const evaluation = evaluateOperationPolicy({
      kind: input.kind,
      actor: parsed.actorInput as Parameters<
        typeof evaluateOperationPolicy
      >[0]["actor"],
      input: operationInput,
      projectId: freshTarget.projectId,
      policy: policyFor(project),
      branch,
      confirmation: parsed.confirmation as Parameters<
        typeof evaluateOperationPolicy
      >[0]["confirmation"],
      recommendation: isPlainObject(parsed.recommendation)
        ? parsed.recommendation
        : null,
      knownSecrets: knownSecrets,
    });
    const choice =
      input.kind === "approve-decision" ? "approved" : "rejected";
    const baseResult: Record<string, unknown> = {
      decisionId: rawDecisionId,
      targetOperationId: freshTarget.id,
      targetOperationKind: freshTarget.kind,
      reason: evaluation.input.reason ?? null,
    };
    if (evaluation.decision !== "accepted") {
      const failureResult = {
        status: evaluation.decision,
        choice: null,
        applied: false,
        ...baseResult,
      };
      const audit = buildOperationAudit(evaluation, {
        id: crypto.randomUUID(),
        result: failureResult,
        knownSecrets: knownSecrets,
      });
      const stored = await persistBlockedOperation(input.store, audit, {
        triggerId: freshTarget.triggerId ?? null,
        runId: freshTarget.runId ?? null,
      });
      return operationFailureResult(evaluation, stored);
    }
    if (input.kind === "reject-decision") {
      const audit = buildOperationAudit(evaluation, {
        id: crypto.randomUUID(),
        result: {
          status: "accepted",
          choice: "rejected",
          applied: false,
          ...baseResult,
        },
        knownSecrets: knownSecrets,
      });
      const operation = await persistResolutionOperation(
        input.store,
        {
          ...audit,
          triggerId: freshTarget.triggerId ?? null,
          runId: freshTarget.runId ?? null,
        },
        freshTarget.id,
      );
      return {
        status: 201,
        body: {
          status: "accepted",
          decision: operation.decision,
          reasons: evaluation.reasons,
          choice: "rejected",
          decisionId: rawDecisionId,
          targetOperationId: freshTarget.id,
          operation,
        },
      };
    }
    const targetResult = await executeOperation({
      store: input.store,
      env: input.env,
      body: {
        kind: freshTarget.kind,
        projectId: freshTarget.projectId,
        actor: evaluation.actor,
        input: { ...freshTarget.input },
        confirmation: { confirmed: true, by: evaluation.actor.id },
        ...(freshTarget.recommendation
          ? { recommendation: freshTarget.recommendation }
          : {}),
      },
      defaultSurface: parsed.surface,
      executeSpecial: input.executeSpecial,
    });
    const targetAccepted =
      (targetResult.status === 200 || targetResult.status === 201) &&
      targetResult.body.decision === "accepted";
    if (!targetAccepted) {
      const rawReasons = Array.isArray(targetResult.body.reasons)
        ? targetResult.body.reasons.filter(
            (entry): entry is string => typeof entry === "string",
          )
        : [];
      const reason = `target operation blocked: ${
        rawReasons.join("; ") ||
        (typeof targetResult.body.error === "string"
          ? targetResult.body.error
          : `status ${targetResult.status}`)
      }`;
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
      const audit = buildOperationAudit(blockedEvaluation, {
        id: crypto.randomUUID(),
        result: {
          status: "blocked",
          choice: null,
          applied: false,
          ...baseResult,
          reason,
          targetExecutionStatus: targetResult.status,
        },
        knownSecrets: knownSecrets,
      });
      const stored = await persistBlockedOperation(input.store, audit, {
        triggerId: freshTarget.triggerId ?? null,
        runId: freshTarget.runId ?? null,
      });
      return {
        status: targetResult.status === 409 ? 409 : 403,
        body: {
          error: reason,
          decision: "blocked",
          reasons: [reason],
          operation: stored,
        },
      };
    }
    const targetOperation = isPlainObject(targetResult.body.operation)
      ? (targetResult.body.operation as Record<string, unknown>)
      : null;
    const audit = buildOperationAudit(evaluation, {
      id: crypto.randomUUID(),
      result: {
        status: "accepted",
        choice: "approved",
        applied: true,
        ...baseResult,
        targetExecution: {
          status: targetResult.status,
          decision: targetResult.body.decision ?? null,
          effectiveChoice:
            typeof targetResult.body.effectiveChoice === "string"
              ? targetResult.body.effectiveChoice
              : typeof targetOperation?.effectiveChoice === "string"
                ? targetOperation.effectiveChoice
                : null,
          operationId:
            typeof targetOperation?.id === "string"
              ? targetOperation.id
              : null,
        },
      },
      knownSecrets: knownSecrets,
    });
    const operation = await persistResolutionOperation(
      input.store,
      {
        ...audit,
        triggerId: freshTarget.triggerId ?? null,
        runId: freshTarget.runId ?? null,
      },
      freshTarget.id,
    );
    return {
      status: 201,
      body: {
        status: "accepted",
        decision: operation.decision,
        reasons: evaluation.reasons,
        choice: "approved",
        decisionId: rawDecisionId,
        targetOperationId: freshTarget.id,
        operation,
        targetOperation,
      },
    };
  });
}

async function executeCancelOperation(input: {
  store: FactoryStore;
  env: Record<string, string | undefined>;
  body: Record<string, unknown>;
  defaultSurface: OperationSurface;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<OperationExecutionResult> {
  const knownSecrets = resolveKnownSecrets(input.env, input.knownSecrets);
  const parsed = parseOperationEnvelope(input.body, input.defaultSurface);
  const rawOperationId =
    typeof parsed.input.operationId === "string"
      ? parsed.input.operationId.trim()
      : "";
  const rejectDetached = async (
    status: number,
    reason: string,
  ): Promise<OperationExecutionResult> => {
    const project = parsed.projectIdHint
      ? await findProject(input.store, parsed.projectIdHint)
      : null;
    if (!project) return { status, body: { error: reason } };
    const audit = buildBlockedPreconditionAudit({
      kind: "cancel-operation",
      actor: parsed.actorInput,
      input: parsed.input,
      projectId: project.id,
      policy: policyFor(project),
      branch: authoritativeBranch(project),
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets: knownSecrets,
      reason,
      result: {
        operationId: rawOperationId || null,
        targetOperationId: rawOperationId
          ? strippedOperationId(rawOperationId) || null
          : null,
        cancelled: false,
        choice: null,
      },
    });
    const stored = await persistBlockedOperation(input.store, audit);
    return {
      status,
      body: {
        error: reason,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [reason],
        operation: stored,
      },
    };
  };
  if (!rawOperationId)
    return rejectDetached(400, "operationId is required");
  const targetId = strippedOperationId(rawOperationId);
  if (!targetId)
    return rejectDetached(400, "operationId is required");
  const target = await safeGetOperation(input.store, targetId);
  if (!target) return rejectDetached(404, "operation not found");
  const project = await findProject(input.store, target.projectId);
  if (!project)
    return { status: 404, body: { error: "project not found" } };
  const branch = authoritativeBranch(project);
  const rejectTarget = async (
    status: number,
    reason: string,
    extraResult: Record<string, unknown> = {},
  ): Promise<OperationExecutionResult> => {
    const audit = buildBlockedPreconditionAudit({
      kind: "cancel-operation",
      actor: parsed.actorInput,
      input: { ...parsed.input, operationId: rawOperationId },
      projectId: target.projectId,
      policy: policyFor(project),
      branch,
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets: knownSecrets,
      reason,
      result: {
        operationId: rawOperationId,
        targetOperationId: target.id,
        targetOperationKind: target.kind,
        cancelled: false,
        choice: null,
        ...extraResult,
      },
    });
    const stored = await persistBlockedOperation(input.store, audit, {
      triggerId: target.triggerId ?? null,
      runId: target.runId ?? null,
    });
    return {
      status,
      body: {
        error: reason,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons) ? audit.result.reasons : [reason],
        operation: stored,
        ...(extraResult.resolution !== undefined
          ? { resolution: extraResult.resolution }
          : {}),
      },
    };
  };
  if (parsed.projectIdHint && parsed.projectIdHint !== target.projectId) {
    return rejectTarget(
      400,
      "projectId does not match the operation project",
    );
  }
  return withResolutionLock(target.id, async () => {
    const freshTarget =
      (await safeGetOperation(input.store, target.id)) ?? target;
    const resolution = await findOperationResolution(
      input.store,
      freshTarget.projectId,
      freshTarget.id,
    );
    if (freshTarget.decision !== "requires-confirmation" || resolution) {
      return rejectTarget(409, "operation is not pending", {
        resolution: resolution
          ? {
              operationId: resolution.id,
              kind: resolution.kind,
              effectiveChoice: resolution.effectiveChoice,
            }
          : null,
      });
    }
    const operationInput: Record<string, unknown> = {
      ...parsed.input,
      operationId: rawOperationId,
    };
    const evaluation = evaluateOperationPolicy({
      kind: "cancel-operation",
      actor: parsed.actorInput as Parameters<
        typeof evaluateOperationPolicy
      >[0]["actor"],
      input: operationInput,
      projectId: freshTarget.projectId,
      policy: policyFor(project),
      branch,
      confirmation: parsed.confirmation as Parameters<
        typeof evaluateOperationPolicy
      >[0]["confirmation"],
      recommendation: isPlainObject(parsed.recommendation)
        ? parsed.recommendation
        : null,
      knownSecrets: knownSecrets,
    });
    const baseResult: Record<string, unknown> = {
      operationId: rawOperationId,
      targetOperationId: freshTarget.id,
      targetOperationKind: freshTarget.kind,
      reason: evaluation.input.reason ?? null,
    };
    if (evaluation.decision !== "accepted") {
      const audit = buildOperationAudit(evaluation, {
        id: crypto.randomUUID(),
        result: {
          status: evaluation.decision,
          cancelled: false,
          choice: null,
          ...baseResult,
        },
        knownSecrets: knownSecrets,
      });
      const stored = await persistBlockedOperation(input.store, audit, {
        triggerId: freshTarget.triggerId ?? null,
        runId: freshTarget.runId ?? null,
      });
      return operationFailureResult(evaluation, stored);
    }
    const audit = buildOperationAudit(evaluation, {
      id: crypto.randomUUID(),
      result: {
        status: "accepted",
        cancelled: true,
        choice: "cancelled",
        ...baseResult,
      },
      knownSecrets: knownSecrets,
    });
    const operation = await persistResolutionOperation(
      input.store,
      {
        ...audit,
        triggerId: freshTarget.triggerId ?? null,
        runId: freshTarget.runId ?? null,
      },
      freshTarget.id,
    );
    return {
      status: 201,
      body: {
        status: "accepted",
        decision: operation.decision,
        reasons: evaluation.reasons,
        choice: "cancelled",
        operationId: rawOperationId,
        cancelled: true,
        targetOperationId: freshTarget.id,
        operation,
      },
    };
  });
}

async function executeDecideRetroProposalOperation(input: {
  store: FactoryStore;
  env: Record<string, string | undefined>;
  body: Record<string, unknown>;
  defaultSurface: OperationSurface;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<OperationExecutionResult> {
  const knownSecrets = resolveKnownSecrets(input.env, input.knownSecrets);
  const parsed = parseOperationEnvelope(input.body, input.defaultSurface);
  const rawProposalId =
    typeof parsed.input.proposalId === "string"
      ? parsed.input.proposalId.trim()
      : "";

  const rejectDetached = async (
    status: number,
    reason: string,
  ): Promise<OperationExecutionResult> => {
    const project = parsed.projectIdHint
      ? await findProject(input.store, parsed.projectIdHint)
      : null;
    if (!project) return { status, body: { error: reason } };
    const audit = buildBlockedPreconditionAudit({
      kind: "decide-retro-proposal",
      actor: parsed.actorInput,
      input: parsed.input,
      projectId: project.id,
      policy: policyFor(project),
      branch: authoritativeBranch(project),
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets,
      reason,
      result: {
        status: "blocked",
        proposalId: rawProposalId || null,
        decision:
          typeof parsed.input.decision === "string"
            ? parsed.input.decision
            : null,
        materializedWork: false,
        triggerId: null,
        runId: null,
      },
    });
    const stored = await persistBlockedOperation(input.store, audit);
    return {
      status,
      body: {
        error: reason,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [reason],
        operation: stored,
      },
    };
  };

  if (!rawProposalId) {
    return rejectDetached(400, "proposalId is required");
  }
  const proposal = await safeGetRetroProposal(input.store, rawProposalId);
  if (!proposal) {
    return rejectDetached(404, "retro proposal not found");
  }
  const project = await findProject(input.store, proposal.projectId);
  if (!project) return { status: 404, body: { error: "project not found" } };
  const branch = authoritativeBranch(project);

  const rejectProposal = async (
    status: number,
    reason: string,
    extraResult: Record<string, unknown> = {},
  ): Promise<OperationExecutionResult> => {
    const audit = buildBlockedPreconditionAudit({
      kind: "decide-retro-proposal",
      actor: parsed.actorInput,
      input: { ...parsed.input, proposalId: proposal.id },
      projectId: proposal.projectId,
      policy: policyFor(project),
      branch,
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets,
      reason,
      result: {
        status: "blocked",
        proposalId: proposal.id,
        decision:
          typeof parsed.input.decision === "string"
            ? parsed.input.decision
            : null,
        materializedWork: false,
        triggerId: null,
        runId: null,
        ...extraResult,
      },
    });
    const stored = await persistBlockedOperation(input.store, audit);
    return {
      status,
      body: {
        error: reason,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [reason],
        operation: stored,
      },
    };
  };

  if (parsed.projectIdHint && parsed.projectIdHint !== proposal.projectId) {
    return rejectProposal(
      400,
      "projectId does not match the proposal project",
    );
  }
  if (branchHintMismatch(parsed.branchHint, branch)) {
    return rejectProposal(
      400,
      `branch does not match the project base branch: ${branch}`,
    );
  }

  const operationInput: Record<string, unknown> = {
    ...parsed.input,
    proposalId: proposal.id,
  };
  const evaluation = evaluateOperationPolicy({
    kind: "decide-retro-proposal",
    actor: parsed.actorInput as Parameters<
      typeof evaluateOperationPolicy
    >[0]["actor"],
    input: operationInput,
    projectId: proposal.projectId,
    policy: policyFor(project),
    branch,
    confirmation: parsed.confirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(parsed.recommendation)
      ? parsed.recommendation
      : null,
    knownSecrets,
  });
  if (evaluation.decision !== "accepted") {
    const audit = buildOperationAudit(evaluation, {
      id: crypto.randomUUID(),
      knownSecrets,
      result: {
        ...evaluation.result,
        proposalId: proposal.id,
        decision:
          typeof evaluation.input.decision === "string"
            ? evaluation.input.decision
            : null,
        materializedWork: false,
        triggerId: null,
        runId: null,
      },
    });
    const stored = await persistBlockedOperation(input.store, audit);
    return operationFailureResult(evaluation, stored);
  }

  const operationId = crypto.randomUUID();
  const decidedAt = new Date().toISOString();
  const domainDecision = evaluateRetroProposalDecision({
    proposal,
    decision: evaluation.input.decision,
    reason: evaluation.input.reason,
    actor: evaluation.actor,
    operationId,
    decidedAt,
    recommendation: parsed.recommendation,
    knownSecrets,
  });
  if (!domainDecision.ok) {
    const reason = domainDecision.errors.join("; ");
    const status =
      domainDecision.reason === "proposal-not-pending" ||
      domainDecision.reason === "invalid-proposal"
        ? 409
        : 400;
    return rejectProposal(status, reason, {
      domainReason: domainDecision.reason,
    });
  }
  const action = domainDecision.decision.choice;
  const effectiveChoice = `${action}-retro-proposal`;
  const audit = buildOperationAudit(evaluation, {
    id: operationId,
    effectiveChoice,
    knownSecrets,
    result: {
      status: "accepted",
      proposalId: proposal.id,
      decision: action,
      proposalStatus: domainDecision.decision.status,
      reason: domainDecision.decision.reason,
      triggerId: null,
      runId: null,
      materializedWork: domainDecision.decision.materializedWork,
    },
  });
  if (typeof input.store.applyRetroProposalDecision !== "function") {
    return {
      status: 501,
      body: { error: "retro proposal decision persistence unavailable" },
    };
  }
  try {
    const applied = await input.store.applyRetroProposalDecision({
      proposalId: proposal.id,
      projectId: proposal.projectId,
      decision: domainDecision.decision,
      work: domainDecision.work,
      operation: audit as RecordOperationInput,
      knownSecrets,
    });
    return {
      status: 201,
      body: {
        status: "accepted",
        decision: applied.operation.decision,
        reasons: evaluation.reasons,
        proposalId: proposal.id,
        proposalStatus: applied.proposal.status,
        choice: action,
        effectiveChoice: applied.operation.effectiveChoice,
        materializedWork: domainDecision.decision.materializedWork,
        triggerId: applied.triggerId,
        runId: applied.runId,
        trigger: applied.trigger,
        run: applied.run,
        proposal: applied.proposal,
        operation: applied.operation,
      },
    };
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? (error as { code?: unknown }).code
        : null;
    if (code === "retro-proposal-not-found") {
      return rejectProposal(404, "retro proposal not found");
    }
    if (
      code === "retro-proposal-not-pending" ||
      code === "retro-proposal-decision-conflict"
    ) {
      return rejectProposal(409, "retro proposal is not pending");
    }
    throw error;
  }
}

async function executeCatalogOperationProposal(input: {
  store: FactoryStore;
  env: Record<string, string | undefined>;
  body: Record<string, unknown>;
  defaultSurface: OperationSurface;
  kind: OperationKind;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<OperationExecutionResult> {
  const knownSecrets = resolveKnownSecrets(input.env, input.knownSecrets);
  const parsed = parseOperationEnvelope(input.body, input.defaultSurface);
  const projectId =
    parsed.projectIdHint ||
    (typeof parsed.input.projectId === "string"
      ? parsed.input.projectId.trim()
      : "");
  if (!projectId)
    return { status: 400, body: { error: "projectId is required" } };
  const project = await findProject(input.store, projectId);
  if (!project)
    return { status: 404, body: { error: "project not found" } };
  const task =
    typeof parsed.input.task === "string" &&
    (TASK_KINDS as readonly string[]).includes(parsed.input.task)
      ? (parsed.input.task as TaskKind)
      : undefined;
  const branch =
    input.kind === "authorize-integration" ||
    input.kind === "promote-dev-to-main"
      ? parsed.branchHint || authoritativeBranch(project)
      : authoritativeBranch(project);
  const evaluation = evaluateOperationPolicy({
    kind: input.kind,
    actor: parsed.actorInput as Parameters<
      typeof evaluateOperationPolicy
    >[0]["actor"],
    input: parsed.input,
    projectId,
    policy: policyFor(project),
    branch,
    task,
    changeNature:
      typeof parsed.changeNature === "string"
        ? (parsed.changeNature as Parameters<
            typeof evaluateOperationPolicy
          >[0]["changeNature"])
        : null,
    confirmation: parsed.confirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(parsed.recommendation)
      ? parsed.recommendation
      : null,
    knownSecrets: knownSecrets,
  });
  const audit = buildOperationAudit(evaluation, {
    id: crypto.randomUUID(),
    knownSecrets: knownSecrets,
  });
  if (evaluation.decision !== "accepted") {
    const stored = await persistBlockedOperation(input.store, audit);
    return operationFailureResult(evaluation, stored);
  }
  const operation = await recordOperationFallback(input.store, {
    ...audit,
    result: {
      ...audit.result,
      status: "not-implemented",
      reason: "operation kind requires an execution handler that is not configured",
      requestedEffect: evaluation.intendedEffect,
    },
  });
  return {
    status: 501,
    body: {
      error: `operation kind "${input.kind}" requires an execution handler that is not configured`,
      decision: evaluation.decision,
      reasons: evaluation.reasons,
      operation,
    },
  };
}

export type OperationSpecialHandler = (input: {
  kind: OperationKind;
  body: Record<string, unknown>;
  defaultSurface: OperationSurface;
  pathRunId?: string;
}) => Promise<OperationExecutionResult | null>;

export async function executeOperation(input: {
  store: FactoryStore;
  env?: Record<string, string | undefined>;
  body: Record<string, unknown>;
  defaultSurface?: OperationSurface;
  pathRunId?: string;
  executeSpecial?: OperationSpecialHandler;
  preparedRetry?: RetryBlockedRunPreparedInput;
  knownSecrets?: readonly (string | null | undefined)[];
  github?: GitHubClientAdapter;
}): Promise<OperationExecutionResult> {
  const env = input.env ?? {};
  const knownSecrets = resolveKnownSecrets(env, input.knownSecrets);
  const body = isPlainObject(input.body) ? input.body : {};
  const defaultSurface = input.defaultSurface ?? "api";
  const rawKind = typeof body.kind === "string" ? body.kind : null;
  const kind =
    rawKind && (OPERATION_KINDS as readonly string[]).includes(rawKind)
      ? (rawKind as OperationKind)
      : null;
  if (!kind) {
    return {
      status: 400,
      body: {
        error: `kind must be one of ${OPERATION_KINDS.join(", ")}`,
      },
    };
  }
  if (input.executeSpecial) {
    const special = await input.executeSpecial({
      kind,
      body,
      defaultSurface,
      pathRunId: input.pathRunId,
    });
    if (special) return special;
  }
  if (isControlOperation(kind))
    return executeControlOperation({
      store: input.store,
      kind,
      body,
      defaultSurface,
      knownSecrets,
      github: input.github,
      authenticated: resolveAccessPolicy(env ?? {}).required,
      createTrigger: (trigger) =>
        executeCreateTriggerOperation({
          store: input.store,
          env,
          body: trigger,
          defaultSurface,
          knownSecrets,
        }),
    });
  if (kind === "create-trigger") {
    return executeCreateTriggerOperation({
      store: input.store,
      env,
      body,
      defaultSurface,
      knownSecrets,
    });
  }
  if (kind === "pause-implementations" || kind === "resume-implementations") {
    return executeImplementationPauseOperation({
      store: input.store,
      env,
      body,
      defaultSurface,
      forcedKind: kind,
      knownSecrets,
    });
  }
  if (kind === "respond-to-blocked") {
    return executeRespondToBlockedOperation({
      store: input.store,
      env,
      body,
      defaultSurface,
      pathRunId: input.pathRunId,
      knownSecrets,
    });
  }
  if (kind === "retry-blocked-run") {
    return executeRetryBlockedRunOperation({
      store: input.store,
      env,
      body,
      defaultSurface,
      pathRunId: input.pathRunId,
      prepared: input.preparedRetry,
      knownSecrets,
    });
  }
  if (kind === "approve-decision" || kind === "reject-decision") {
    return executeApproveOrRejectDecisionOperation({
      store: input.store,
      env,
      body,
      defaultSurface,
      kind,
      executeSpecial: input.executeSpecial,
      knownSecrets,
    });
  }
  if (kind === "cancel-operation") {
    return executeCancelOperation({
      store: input.store,
      env,
      body,
      defaultSurface,
      knownSecrets,
    });
  }
  if (kind === "authorize-publication") {
    return executeEnvironmentPublicationOperation({
      store: input.store,
      env,
      body,
      defaultSurface,
      pathRunId: input.pathRunId,
      knownSecrets,
    });
  }
  if (kind === "decide-retro-proposal") {
    return executeDecideRetroProposalOperation({
      store: input.store,
      env,
      body,
      defaultSurface,
      knownSecrets,
    });
  }
  return executeCatalogOperationProposal({
    store: input.store,
    env,
    body,
    defaultSurface,
    kind,
    knownSecrets,
  });
}

export async function executeNaturalLanguageCommandOperation(input: {
  store: FactoryStore;
  env?: Record<string, string | undefined>;
  body: Record<string, unknown>;
  defaultSurface?: OperationSurface;
  executeSpecial?: OperationSpecialHandler;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<OperationExecutionResult> {
  const env = input.env ?? {};
  const knownSecrets = resolveKnownSecrets(env, input.knownSecrets);
  const body = isPlainObject(input.body) ? input.body : {};
  const parsed = parseOperationEnvelope(
    body,
    input.defaultSurface ?? "api",
  );
  const nestedInput = isPlainObject(body.input) ? body.input : null;
  const rawSource = nestedInput ?? body;
  const rawCommand =
    typeof body.command === "string"
      ? body.command
      : typeof rawSource.command === "string"
        ? rawSource.command
        : typeof rawSource.text === "string"
          ? rawSource.text
          : "";
  const interpretation = interpretNaturalLanguageCommand(rawCommand, {
    knownSecrets: knownSecrets,
  });
  if (!interpretation.recognized || !interpretation.kind) {
    return {
      status: 400,
      body: {
        error:
          interpretation.reasons[0] ??
          "command could not be interpreted",
        decision: "blocked",
        recognized: false,
        reasons: interpretation.reasons,
        command: interpretation.command,
        proposal: null,
        interpretation,
      },
    };
  }
  const kind = interpretation.kind;
  const proposal = {
    kind,
    input: interpretation.input,
    branch: interpretation.branch,
  };
  const bodyActor = body.actor ?? rawSource.actor;
  const bodyAuthor = rawSource.author ?? body.author;
  if (
    kind === "cancel-operation" ||
    kind === "pause-implementations" ||
    kind === "resume-implementations" ||
    kind === "authorize-integration" ||
    kind === "authorize-publication" ||
    kind === "promote-dev-to-main" ||
    kind === "approve-decision" ||
    kind === "reject-decision"
  ) {
    parsed.actorInput = resolveActorInput({
      rawActor: bodyActor,
      rawAuthor: bodyAuthor,
      surface: parsed.surface,
      explicitRequired: true,
    });
  } else {
    parsed.actorInput = resolveActorInput({
      rawActor: bodyActor,
      rawAuthor: bodyAuthor,
      surface: parsed.surface,
      explicitRequired: false,
    });
  }
  const projectId =
    parsed.projectIdHint ||
    (typeof parsed.input.projectId === "string"
      ? parsed.input.projectId.trim()
      : "");
  if (!projectId) {
    return {
      status: 400,
      body: {
        error: "projectId is required",
        decision: "blocked",
        recognized: true,
        reasons: ["projectId is required"],
        command: interpretation.command,
        proposal,
        interpretation,
      },
    };
  }
  const project = await findProject(input.store, projectId);
  if (!project) {
    return {
      status: 404,
      body: {
        error: "project not found",
        decision: "blocked",
        recognized: true,
        reasons: ["project not found"],
        command: interpretation.command,
        proposal,
        interpretation,
      },
    };
  }
  const authoritative = authoritativeBranch(project);
  const branch =
    kind === "authorize-integration" || kind === "promote-dev-to-main"
      ? parsed.branchHint || interpretation.branch || authoritative
      : authoritative;
  const result = await executeOperation({
    store: input.store,
    env,
    body: {
      kind,
      projectId,
      branch,
      actor: parsed.actorInput,
      input: {
        ...interpretation.input,
        command: interpretation.command,
      },
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      ...(parsed.changeNature !== undefined
        ? { changeNature: parsed.changeNature }
        : {}),
    },
    defaultSurface: parsed.surface,
    executeSpecial: input.executeSpecial,
    knownSecrets,
  });
  return {
    status: result.status,
    body: {
      ...result.body,
      recognized: true,
      command: interpretation.command,
      proposal,
      interpretation,
    },
  };
}

const IMPLEMENTATION_PAUSE_KINDS = [
  "pause-implementations",
  "resume-implementations",
] as const;

type ImplementationPauseKind = (typeof IMPLEMENTATION_PAUSE_KINDS)[number];

export async function executeImplementationPauseOperation(input: {
  store: FactoryStore;
  env?: Record<string, string | undefined>;
  body: Record<string, unknown>;
  defaultSurface?: OperationSurface;
  forcedKind?: ImplementationPauseKind;
  knownSecrets?: readonly (string | null | undefined)[];
}): Promise<OperationExecutionResult> {
  const env = input.env ?? {};
  const knownSecrets = resolveKnownSecrets(env, input.knownSecrets);
  const body = input.body;
  const nestedInput = isPlainObject(body.input) ? body.input : null;
  const rawSource = nestedInput ?? body;
  const rawKind = input.forcedKind ?? body.kind;
  if (
    typeof rawKind !== "string" ||
    !(IMPLEMENTATION_PAUSE_KINDS as readonly string[]).includes(rawKind)
  ) {
    return {
      status: 400,
      body: {
        error:
          "operation kind must be pause-implementations or resume-implementations",
      },
    };
  }
  const kind = rawKind as ImplementationPauseKind;
  const defaultSurface = input.defaultSurface ?? "api";
  const envelopeBody = { ...body, kind };
  const parsed = parseOperationEnvelope(envelopeBody, defaultSurface);
  const projectId =
    parsed.projectIdHint ||
    (typeof parsed.input.projectId === "string"
      ? parsed.input.projectId.trim()
      : "");
  if (!projectId) {
    return { status: 400, body: { error: "projectId is required" } };
  }
  const project = await findProject(input.store, projectId);
  if (!project) {
    return { status: 404, body: { error: "project not found" } };
  }
  const operationInput: Record<string, unknown> = {
    ...parsed.input,
    projectId,
  };
  const branch = authoritativeBranch(project);
  if (branchHintMismatch(parsed.branchHint, branch)) {
    const reason = `branch does not match the project base branch: ${branch}`;
    const audit = buildBlockedPreconditionAudit({
      kind,
      actor: parsed.actorInput,
      input: operationInput,
      projectId,
      policy: policyFor(project),
      branch,
      confirmation: parsed.confirmation,
      recommendation: parsed.recommendation,
      knownSecrets: knownSecrets,
      reason,
    });
    const stored = await persistBlockedOperation(input.store, audit);
    return {
      status: 400,
      body: {
        error: reason,
        decision: "blocked",
        reasons: Array.isArray(audit.result.reasons)
          ? audit.result.reasons
          : [reason],
        operation: stored,
      },
    };
  }
  const evaluation = evaluateOperationPolicy({
    kind,
    actor: parsed.actorInput as Parameters<
      typeof evaluateOperationPolicy
    >[0]["actor"],
    input: operationInput,
    projectId,
    policy: policyFor(project),
    branch,
    confirmation: parsed.confirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(parsed.recommendation)
      ? parsed.recommendation
      : null,
    knownSecrets: knownSecrets,
  });
  const audit = buildOperationAudit(evaluation, {
    id: crypto.randomUUID(),
    knownSecrets: knownSecrets,
  });
  if (evaluation.decision !== "accepted") {
    const stored = await persistBlockedOperation(input.store, audit);
    return operationFailureResult(evaluation, stored);
  }
  if (typeof input.store.applyImplementationPauseOperation !== "function") {
    return {
      status: 500,
      body: { error: "implementation pause persistence unavailable" },
    };
  }
  const reason =
    typeof evaluation.input.reason === "string"
      ? evaluation.input.reason.trim()
      : "";
  const applied = await input.store.applyImplementationPauseOperation({
    projectId,
    kind,
    mode: kind === "pause-implementations" ? "paused" : "active",
    reason,
    operation: audit as RecordOperationInput,
  });
  return {
    status: 200,
    body: {
      status: "accepted",
      decision: "accepted",
      reasons: evaluation.reasons,
      projectId,
      regime: applied.queueRegime.regime,
      mode: kind === "pause-implementations" ? "paused" : "active",
      queueRegime: applied.queueRegime,
      project: applied.project,
      operation: applied.operation,
    },
  };
}

export async function listOperationRecords(
  store: FactoryStore,
  options: {
    projectId?: string;
    kind?: OperationKind;
    limit?: number;
  } = {},
): Promise<OperationRecord[]> {
  if (typeof store.listOperations !== "function") return [];
  return store.listOperations(options);
}

export async function getOperationRecord(
  store: FactoryStore,
  id: string,
): Promise<OperationRecord | null> {
  return safeGetOperation(store, id);
}
