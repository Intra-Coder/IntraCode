import {
  OPERATION_CATALOG,
  OPERATION_KINDS,
  buildOperationAudit,
  evaluateOperationPolicy,
  isPlainObject,
  normalizeBranchName,
  redactSensitiveText,
  type OperationAudit,
  type OperationKind,
  type OperationPolicyEvaluation,
  type OperationSurface,
  type TaskKind,
} from "@software-factory/core";
import type {
  FactoryStore,
  OperationRecord,
  ProjectRecord,
  RecordOperationInput,
  RunRecord,
  SliceRecord,
} from "@software-factory/store";

export interface OperationExecutionResult {
  status: number;
  body: Record<string, unknown>;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value.trim());
}

function isInvalidUuidDatabaseError(error: unknown): boolean {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (code === "22P02") return true;
  }
  const message =
    error instanceof Error ? error.message : String(error ?? "");
  return /invalid input syntax for type uuid/i.test(message);
}

export async function safeGetRun(
  store: FactoryStore,
  runId: string,
): Promise<RunRecord | null> {
  const id = typeof runId === "string" ? runId.trim() : "";
  if (!id || typeof store.getRun !== "function") return null;
  try {
    return await store.getRun(id);
  } catch (error) {
    if (isInvalidUuidDatabaseError(error)) return null;
    throw error;
  }
}

export async function safeGetOperation(
  store: FactoryStore,
  operationId: string,
): Promise<OperationRecord | null> {
  const id = typeof operationId === "string" ? operationId.trim() : "";
  if (!id || typeof store.getOperation !== "function") return null;
  try {
    return await store.getOperation(id);
  } catch (error) {
    if (isInvalidUuidDatabaseError(error)) return null;
    throw error;
  }
}

export async function safeGetSlice(
  store: FactoryStore,
  sliceId: string,
): Promise<SliceRecord | null> {
  const id = typeof sliceId === "string" ? sliceId.trim() : "";
  if (!id || typeof store.getSlice !== "function") return null;
  try {
    return await store.getSlice(id);
  } catch (error) {
    if (isInvalidUuidDatabaseError(error)) return null;
    throw error;
  }
}

export function resolveKnownSecrets(
  env: Record<string, string | undefined> | undefined,
  extra: readonly (string | null | undefined)[] = [],
): (string | null | undefined)[] {
  return [
    env?.FACTORY_GITHUB_TOKEN,
    env?.FACTORY_DECISION_MODEL_API_KEY,
    env?.FACTORY_JEV_API_KEY,
    env?.FACTORY_JEV_DECISION_MODEL_API_KEY,
    env?.FACTORY_OPENAI_API_KEY,
    env?.FACTORY_OPENAI_DECISIONS_API_KEY,
    env?.FACTORY_GEMINI_API_KEY,
    env?.FACTORY_GEMINI_DECISION_MODEL_API_KEY,
    env?.FACTORY_GEMINI_DECISIONS_API_KEY,
    ...extra,
  ];
}

export const OPERATION_ENVELOPE_KEYS = new Set([
  "kind",
  "actor",
  "input",
  "projectId",
  "branch",
  "changeNature",
  "confirmation",
  "recommendation",
  "surface",
]);

export interface ParsedOperationEnvelope {
  kind: OperationKind | null;
  input: Record<string, unknown>;
  actorInput: unknown;
  projectIdHint: string;
  branchHint: string;
  changeNature?: unknown;
  confirmation: unknown;
  recommendation: unknown;
  surface: OperationSurface;
}

export function isPrivilegedOperationKind(
  kind: OperationKind | null,
): boolean {
  if (!kind) return false;
  return (
    OPERATION_CATALOG[kind].requiresConfirmation ||
    kind === "approve-decision" ||
    kind === "reject-decision" ||
    kind === "cancel-operation" ||
    kind === "authorize-integration" ||
    kind === "authorize-publication" ||
    kind === "promote-dev-to-main" ||
    kind === "decide-retro-proposal"
  );
}

export async function findProject(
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

export function policyFor(project: ProjectRecord): Record<string, unknown> {
  return isPlainObject(project.policy) ? project.policy : {};
}

export function resolveActorInput(input: {
  rawActor: unknown;
  rawAuthor?: unknown;
  surface: OperationSurface;
  explicitRequired?: boolean;
}): unknown {
  const { rawActor, rawAuthor, surface } = input;
  if (typeof rawActor === "string") {
    return { id: rawActor, surface };
  }
  if (isPlainObject(rawActor)) {
    return { ...rawActor, surface: rawActor.surface ?? surface };
  }
  if (typeof rawAuthor === "string" && rawAuthor.trim()) {
    return { id: rawAuthor.trim(), surface };
  }
  if (input.explicitRequired) {
    return { id: "", surface };
  }
  return { id: "human", surface };
}

export function parseOperationEnvelope(
  body: Record<string, unknown>,
  defaultSurface: OperationSurface,
): ParsedOperationEnvelope {
  const nestedInput = isPlainObject(body.input) ? body.input : null;
  const rawSource = nestedInput ?? body;
  const rawKind =
    typeof body.kind === "string"
      ? body.kind
      : typeof rawSource.kind === "string"
        ? rawSource.kind
        : null;
  const kind =
    rawKind && (OPERATION_KINDS as readonly string[]).includes(rawKind)
      ? (rawKind as OperationKind)
      : null;
  const input: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawSource)) {
    if (OPERATION_ENVELOPE_KEYS.has(key)) continue;
    input[key] = value;
  }
  const rawActor = body.actor ?? rawSource.actor;
  const rawAuthor = rawSource.author ?? body.author;
  const requestedSurface =
    typeof body.surface === "string"
      ? body.surface
      : typeof rawSource.surface === "string"
        ? rawSource.surface
        : undefined;
  const surface = (requestedSurface ?? defaultSurface) as OperationSurface;
  const actorInput = resolveActorInput({
    rawActor,
    rawAuthor,
    surface,
    explicitRequired: isPrivilegedOperationKind(kind),
  });
  const projectIdHint =
    typeof body.projectId === "string" && body.projectId.trim()
      ? body.projectId.trim()
      : typeof rawSource.projectId === "string" && rawSource.projectId.trim()
        ? rawSource.projectId.trim()
        : "";
  const branchHint =
    typeof body.branch === "string" && body.branch.trim()
      ? body.branch
      : typeof rawSource.branch === "string" && rawSource.branch.trim()
        ? rawSource.branch
        : "";
  return {
    kind,
    input,
    actorInput,
    projectIdHint,
    branchHint,
    changeNature: body.changeNature ?? rawSource.changeNature,
    confirmation: body.confirmation ?? rawSource.confirmation ?? null,
    recommendation:
      body.recommendation ?? rawSource.recommendation ?? null,
    surface,
  };
}

export function authoritativeBranch(
  project: ProjectRecord,
  run?: { projectSnapshot?: { baseBranch?: string | null } | null } | null,
): string {
  return (
    run?.projectSnapshot?.baseBranch ||
    (typeof project.baseBranch === "string" && project.baseBranch
      ? project.baseBranch
      : "dev")
  );
}

export function normalizeBranchHint(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return normalizeBranchName(raw.trim());
}

export function branchHintMismatch(
  branchHint: string,
  authoritative: string,
): boolean {
  const hint = normalizeBranchHint(branchHint);
  if (!hint) return false;
  return hint !== normalizeBranchHint(authoritative);
}

export function resolveRunIdInput(input: {
  parsed: ParsedOperationEnvelope;
  pathRunId?: string;
}): string {
  if (input.pathRunId) return input.pathRunId.trim();
  const raw = input.parsed.input.runId;
  return typeof raw === "string" ? raw.trim() : "";
}

export async function persistBlockedOperation(
  store: FactoryStore,
  audit: OperationAudit,
  options: { triggerId?: string | null; runId?: string | null } = {},
): Promise<OperationRecord> {
  if (typeof store.recordOperation === "function") {
    return store.recordOperation({
      ...(audit as RecordOperationInput),
      ...(options.triggerId !== undefined
        ? { triggerId: options.triggerId }
        : {}),
      ...(options.runId !== undefined ? { runId: options.runId } : {}),
    });
  }
  return {
    ...audit,
    triggerId: options.triggerId ?? null,
    runId: options.runId ?? null,
  };
}

export async function recordOperationFallback(
  store: FactoryStore,
  input: RecordOperationInput,
): Promise<OperationRecord> {
  if (typeof store.recordOperation === "function") {
    return store.recordOperation(input);
  }
  return {
    ...input,
    createdAt: input.createdAt ?? new Date().toISOString(),
    triggerId: input.triggerId ?? null,
    runId: input.runId ?? null,
  };
}

export function operationFailureResult(
  evaluation: ReturnType<typeof evaluateOperationPolicy>,
  stored: OperationRecord,
): OperationExecutionResult {
  const status = !evaluation.checks.input.ok || !evaluation.checks.actor.ok
    ? 400
    : evaluation.decision === "requires-confirmation"
      ? 428
      : 403;
  const error =
    status === 400
      ? `invalid operation: ${evaluation.reasons.join("; ")}`
      : evaluation.decision === "requires-confirmation"
        ? "confirmation required"
        : `operation blocked: ${evaluation.reasons.join("; ")}`;
  return {
    status,
    body: {
      error,
      decision: evaluation.decision,
      reasons: evaluation.reasons,
      operation: stored,
    },
  };
}

export function buildBlockedPreconditionAudit(input: {
  kind: OperationKind;
  actor: unknown;
  input: Record<string, unknown>;
  projectId: string;
  policy: Record<string, unknown>;
  branch: string;
  task?: TaskKind | null;
  changeNature?: unknown;
  confirmation?: unknown;
  recommendation?: unknown;
  knownSecrets?: readonly (string | null | undefined)[];
  reason: string;
  result?: Record<string, unknown>;
  cleanup?: OperationPolicyEvaluation["cleanup"];
  prohibition?: {
    reason: string;
    details?: Record<string, unknown>;
  } | null;
}): OperationAudit {
  const knownSecrets = input.knownSecrets ?? [];
  const base = evaluateOperationPolicy({
    kind: input.kind,
    actor: input.actor as Parameters<
      typeof evaluateOperationPolicy
    >[0]["actor"],
    input: input.input,
    projectId: input.projectId,
    policy: input.policy,
    branch: input.branch,
    task: input.task ?? null,
    changeNature:
      typeof input.changeNature === "string"
        ? (input.changeNature as Parameters<
            typeof evaluateOperationPolicy
          >[0]["changeNature"])
        : null,
    confirmation: input.confirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(input.recommendation)
      ? input.recommendation
      : null,
    prohibition: input.prohibition ?? null,
    knownSecrets,
  });
  const reasons = [
    input.reason,
    ...base.reasons.filter((reason) => reason !== input.reason),
  ];
  const result = {
    ...base.result,
    status: "blocked",
    reason: input.reason,
    reasons,
    ...(input.result ?? {}),
  };
  const blockedEvaluation: OperationPolicyEvaluation = {
    ...base,
    decision: "blocked",
    effectiveChoice: "blocked",
    reasons,
    result,
    alternatives: base.alternatives.map((alternative) => ({
      ...alternative,
      selected: alternative.option === "blocked",
      reason:
        alternative.option === "blocked"
          ? input.reason
          : alternative.reason,
    })),
  };
  return buildOperationAudit(blockedEvaluation, {
    id: crypto.randomUUID(),
    result,
    cleanup: input.cleanup,
    knownSecrets,
  });
}

export async function persistBlockedPrecondition(input: {
  store: FactoryStore;
  audit: OperationAudit;
  triggerId?: string | null;
  runId?: string | null;
}): Promise<OperationRecord> {
  return persistBlockedOperation(input.store, input.audit, {
    triggerId: input.triggerId,
    runId: input.runId,
  });
}

export function strippedOperationId(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("operation:")
    ? trimmed.slice("operation:".length)
    : trimmed;
}

export function resolutionTargetId(
  operation: OperationRecord,
): string | null {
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
  return strippedOperationId(raw);
}

export async function findOperationResolution(
  store: FactoryStore,
  projectId: string,
  targetOperationId: string,
): Promise<OperationRecord | null> {
  const candidate = store as FactoryStore & {
    getOperationResolution?: (
      targetOperationId: string,
    ) => Promise<OperationRecord | null>;
    listOperationResolutions?: (options?: {
      projectId?: string;
      targetOperationId?: string;
    }) => Promise<OperationRecord[]>;
  };
  if (typeof candidate.getOperationResolution === "function") {
    return candidate.getOperationResolution(targetOperationId);
  }
  if (typeof candidate.listOperationResolutions === "function") {
    const list = await candidate.listOperationResolutions({
      projectId,
      targetOperationId,
    });
    return (
      list.find(
        (operation) =>
          operation.projectId === projectId &&
          resolutionTargetId(operation) === targetOperationId,
      ) ?? null
    );
  }
  const baseStore = store as FactoryStore & {
    listAllOperations?: (options?: {
      projectId?: string;
    }) => Promise<OperationRecord[]>;
  };
  const operations =
    typeof baseStore.listAllOperations === "function"
      ? await baseStore.listAllOperations({ projectId })
      : typeof store.listOperations === "function"
        ? await store.listOperations({ projectId, limit: 100000 })
        : [];
  return (
    operations.find(
      (operation) =>
        operation.projectId === projectId &&
        resolutionTargetId(operation) === targetOperationId,
    ) ?? null
  );
}

export async function listOperationResolutions(
  store: FactoryStore,
  projectId?: string,
): Promise<OperationRecord[]> {
  const candidate = store as FactoryStore & {
    listOperationResolutions?: (options?: {
      projectId?: string;
    }) => Promise<OperationRecord[]>;
  };
  if (typeof candidate.listOperationResolutions === "function") {
    const list = await candidate.listOperationResolutions(
      projectId ? { projectId } : {},
    );
    return projectId
      ? list.filter((operation) => operation.projectId === projectId)
      : list;
  }
  const baseStore = store as FactoryStore & {
    listAllOperations?: (options?: {
      projectId?: string;
    }) => Promise<OperationRecord[]>;
  };
  const operations =
    typeof baseStore.listAllOperations === "function"
      ? await baseStore.listAllOperations(
          projectId ? { projectId } : {},
        )
      : typeof store.listOperations === "function"
        ? await store.listOperations({
            ...(projectId ? { projectId } : {}),
            limit: 100000,
          })
        : [];
  return operations.filter(
    (operation) =>
      (!projectId || operation.projectId === projectId) &&
      resolutionTargetId(operation) !== null,
  );
}

export function sanitizedErrorReason(
  error: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactSensitiveText(message, knownSecrets);
}
