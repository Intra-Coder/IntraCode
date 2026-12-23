import {
  buildTriggerOrigin,
  evaluateTriggerRecursion,
  isPlainObject,
  redactSensitiveText,
  sanitizeOperationValue,
  TRIGGER_RECURSION_REASON,
  type SelfMaintenanceProjectFacts,
  type TriggerFacts,
  type TriggerLineage,
  type TriggerOrigin,
  type TriggerRecursionEvaluation,
  type TriggerRunFacts,
} from "@software-factory/core";
import type {
  FactoryStore,
  ProjectRecord,
  RunRecord,
  TriggerRecord,
} from "@software-factory/store";
import { safeGetRun } from "./operation-shared";

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function runEvaluatedCommit(run: RunRecord): string | null {
  if (!isPlainObject(run.result)) return null;
  const result = run.result;
  const codeDelivery = isPlainObject(result.codeDelivery)
    ? result.codeDelivery
    : null;
  const publication = isPlainObject(result.publication)
    ? result.publication
    : null;
  for (const candidate of [
    codeDelivery?.commitSha,
    result.commitSha,
    publication?.commitSha,
  ]) {
    if (typeof candidate === "string" && candidate.trim())
      return candidate.trim();
  }
  return null;
}

export function selfMaintenanceProjectFacts(
  project: ProjectRecord | null | undefined,
  fallback?: {
    id: string;
    name?: string | null;
    repoPath?: string | null;
    gitRemote?: string | null;
    policy?: Record<string, unknown> | null;
  },
): SelfMaintenanceProjectFacts {
  if (project) {
    return {
      id: project.id,
      name: project.name,
      repoPath: project.repoPath,
      gitRemote: project.gitRemote,
      policy: project.policy,
    };
  }
  return {
    id: fallback?.id ?? "unknown",
    name: fallback?.name ?? null,
    repoPath: fallback?.repoPath ?? null,
    gitRemote: fallback?.gitRemote ?? null,
    policy: fallback?.policy ?? null,
  };
}

async function runProjectFacts(
  store: FactoryStore,
  run: RunRecord,
): Promise<SelfMaintenanceProjectFacts> {
  let project: ProjectRecord | null = null;
  if (typeof store.getProject === "function") {
    try {
      project = await store.getProject(run.projectId);
    } catch {
      project = null;
    }
  }
  return selfMaintenanceProjectFacts(project, {
    id: run.projectId,
    name: run.projectSnapshot?.name ?? null,
    policy: run.projectSnapshot?.policy ?? null,
  });
}

export function triggerFactsFromRecord(trigger: TriggerRecord): TriggerFacts {
  return {
    id: trigger.id,
    projectId: trigger.projectId,
    task: trigger.task,
    origin: trigger.origin ?? null,
    lineage: trigger.lineage ?? null,
  };
}

export function runFactsFromRecord(
  run: RunRecord,
  project: SelfMaintenanceProjectFacts,
): TriggerRunFacts {
  const result = isPlainObject(run.result) ? run.result : {};
  return {
    id: run.id,
    projectId: run.projectId,
    task: run.task,
    project,
    baseRef:
      typeof result.baseRef === "string"
        ? result.baseRef
        : (run.baseSnapshot?.ref ?? null),
    baseCommit:
      typeof result.baseCommit === "string"
        ? result.baseCommit
        : (run.baseSnapshot?.commit ?? null),
    evaluatedCommit: runEvaluatedCommit(run),
    triggerId: run.triggerId ?? null,
    origin: run.origin ?? null,
    lineage: run.lineage ?? null,
  };
}

export interface TriggerDerivation {
  sourceRun: RunRecord | null;
  sourceTrigger: TriggerRecord | null;
  sourceRunFacts: TriggerRunFacts | null;
  sourceTriggerFacts: TriggerFacts | null;
}

export type TriggerDerivationLookup =
  | { ok: true; derivation: TriggerDerivation }
  | { ok: false; status: 400; error: string };

export async function loadTriggerDerivation(input: {
  store: FactoryStore;
  projectId: string;
  sourceRunId?: unknown;
  sourceTriggerId?: unknown;
}): Promise<TriggerDerivationLookup> {
  const rawRunId = input.sourceRunId;
  if (
    rawRunId !== undefined &&
    rawRunId !== null &&
    typeof rawRunId !== "string"
  )
    return {
      ok: false,
      status: 400,
      error: "sourceRunId must be a non-empty string",
    };
  const sourceRunId = nonEmptyString(rawRunId);
  if (rawRunId !== undefined && rawRunId !== null && !sourceRunId)
    return {
      ok: false,
      status: 400,
      error: "sourceRunId must be a non-empty string",
    };
  let sourceRun: RunRecord | null = null;
  if (sourceRunId) {
    if (typeof input.store.getRun !== "function")
      return {
        ok: false,
        status: 400,
        error: "source run lookup unavailable",
      };
    sourceRun = await safeGetRun(input.store, sourceRunId);
    if (!sourceRun)
      return { ok: false, status: 400, error: "source run not found" };
    if (sourceRun.projectId !== input.projectId)
      return {
        ok: false,
        status: 400,
        error: "source run belongs to another project",
      };
  }

  const rawTriggerId = input.sourceTriggerId;
  if (
    rawTriggerId !== undefined &&
    rawTriggerId !== null &&
    typeof rawTriggerId !== "string"
  )
    return {
      ok: false,
      status: 400,
      error: "sourceTriggerId must be a non-empty string",
    };
  const requestedTriggerId = nonEmptyString(rawTriggerId);
  if (rawTriggerId !== undefined && rawTriggerId !== null && !requestedTriggerId)
    return {
      ok: false,
      status: 400,
      error: "sourceTriggerId must be a non-empty string",
    };
  const sourceTriggerId = requestedTriggerId ?? sourceRun?.triggerId ?? null;
  let sourceTrigger: TriggerRecord | null = null;
  if (sourceTriggerId) {
    if (typeof input.store.getTrigger !== "function") {
      if (requestedTriggerId)
        return {
          ok: false,
          status: 400,
          error: "source trigger lookup unavailable",
        };
    } else {
      sourceTrigger = await input.store.getTrigger(sourceTriggerId);
      if (!sourceTrigger) {
        if (requestedTriggerId)
          return {
            ok: false,
            status: 400,
            error: "source trigger not found",
          };
      } else if (sourceTrigger.projectId !== input.projectId) {
        return {
          ok: false,
          status: 400,
          error: "source trigger belongs to another project",
        };
      }
    }
  }

  const sourceRunFacts = sourceRun
    ? runFactsFromRecord(sourceRun, await runProjectFacts(input.store, sourceRun))
    : null;
  return {
    ok: true,
    derivation: {
      sourceRun,
      sourceTrigger,
      sourceRunFacts,
      sourceTriggerFacts: sourceTrigger
        ? triggerFactsFromRecord(sourceTrigger)
        : null,
    },
  };
}

export function evaluateTriggerAdmission(input: {
  project: ProjectRecord;
  task?: string | null;
  origin: TriggerOrigin;
  triggerId?: string | null;
  derivation: TriggerDerivation;
  knownSecrets?: readonly (string | null | undefined)[];
}): TriggerRecursionEvaluation {
  return evaluateTriggerRecursion({
    project: selfMaintenanceProjectFacts(input.project),
    task: input.task,
    triggerId: input.triggerId ?? null,
    origin: input.origin,
    sourceRun: input.derivation.sourceRunFacts,
    sourceTrigger: input.derivation.sourceTriggerFacts,
    knownSecrets: input.knownSecrets,
  });
}

export function buildRejectionAudit(input: {
  projectId: string;
  task: string | null;
  ticketRef?: string | null;
  origin: TriggerOrigin;
  lineage: TriggerLineage;
  reason: string;
  relation: string;
  sourceRunId?: string | null;
  sourceTriggerId?: string | null;
  actorId?: string | null;
  surface?: string | null;
  repository?: string | null;
  evaluation?: TriggerRecursionEvaluation | null;
  knownSecrets?: readonly (string | null | undefined)[];
  extra?: Record<string, unknown>;
}): Record<string, unknown> {
  const secrets = input.knownSecrets ?? [];
  const payload: Record<string, unknown> = {
    version: 1,
    projectId: input.projectId,
    task: input.task,
    ticketRef: input.ticketRef ?? null,
    source: input.relation,
    actorId: input.actorId ?? null,
    surface: input.surface ?? null,
    repository: input.repository ?? null,
    sourceRunId: input.sourceRunId ?? null,
    sourceTriggerId: input.sourceTriggerId ?? null,
    origin: input.origin,
    lineage: input.lineage,
    decision: "blocked",
    reason: input.reason,
    result: {
      status: "blocked",
      reason: input.reason,
      runId: null,
      runtimeCreated: false,
    },
    ...(input.evaluation
      ? {
          targetSelfMaintenance: input.evaluation.targetSelfMaintenance,
          sourceSelfMaintenance: input.evaluation.sourceSelfMaintenance,
          policy: {
            version: input.evaluation.policy.version,
            requireHumanApproval: true,
            prohibitRecursiveTriggers: true,
          },
        }
      : {}),
    ...(input.extra ?? {}),
  };
  return sanitizeOperationValue(payload, secrets);
}

export async function recordTriggerRejection(input: {
  store: FactoryStore;
  sourceRunId?: string | null;
  payload: Record<string, unknown>;
  idempotencyKey?: string;
}): Promise<void> {
  if (typeof input.store.addEvent !== "function") return;
  await input.store.addEvent(
    input.sourceRunId ?? null,
    "trigger.rejected",
    input.payload,
    input.idempotencyKey,
  );
}

export function sanitizedText(
  value: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return redactSensitiveText(trimmed, knownSecrets) || null;
}

export function defaultOriginKind(input: {
  originKind?: unknown;
  sourceRunId?: unknown;
  sourceTriggerId?: unknown;
  decisionId?: unknown;
}):
  | { ok: true; kind: "manual" | "human-decision" | "automation" }
  | { ok: false; error: string } {
  const raw = input.originKind;
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== "string")
      return {
        ok: false,
        error: "originKind must be manual, human-decision or automation",
      };
    const value = raw.trim().toLowerCase();
    if (
      value !== "manual" &&
      value !== "human-decision" &&
      value !== "automation"
    )
      return {
        ok: false,
        error: "originKind must be manual, human-decision or automation",
      };
    return { ok: true, kind: value };
  }
  if (nonEmptyString(input.decisionId)) return { ok: true, kind: "human-decision" };
  if (nonEmptyString(input.sourceRunId) || nonEmptyString(input.sourceTriggerId))
    return { ok: true, kind: "automation" };
  return { ok: true, kind: "manual" };
}

export { TRIGGER_RECURSION_REASON };
