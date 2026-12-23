import {
  TRIGGER_LINEAGE_VERSION,
  TRIGGER_ORIGIN_KINDS,
  isPlainObject,
  normalizeTriggerLineage,
  type SelfMaintenanceProjectFacts,
  type TriggerFacts,
  type TriggerLineage,
  type TriggerOrigin,
  type TriggerOriginKind,
  type TriggerRunFacts,
} from "@software-factory/core";

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseResult(value: unknown): Record<string, unknown> {
  if (isPlainObject(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return isPlainObject(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function parseTriggerOrigin(value: unknown): TriggerOrigin | null {
  if (!isPlainObject(value) || Object.keys(value).length === 0) return null;
  const kind = value.kind;
  if (
    typeof kind !== "string" ||
    !(TRIGGER_ORIGIN_KINDS as readonly string[]).includes(kind)
  )
    return null;
  return {
    version: 1,
    kind: kind as TriggerOriginKind,
    source: nonEmptyString(value.source),
    actorId: nonEmptyString(value.actorId),
    surface: nonEmptyString(value.surface),
    operationId: nonEmptyString(value.operationId),
    decisionId: nonEmptyString(value.decisionId),
    sourceRunId: nonEmptyString(value.sourceRunId),
    sourceTriggerId: nonEmptyString(value.sourceTriggerId),
    repository: nonEmptyString(value.repository),
    task: nonEmptyString(value.task),
    selfMaintenance: value.selfMaintenance === true,
  };
}

export function parseTriggerLineage(value: unknown): TriggerLineage | null {
  if (!isPlainObject(value)) return null;
  if (value.version !== TRIGGER_LINEAGE_VERSION && !Array.isArray(value.steps))
    return null;
  if (Object.keys(value).length === 0) return null;
  return normalizeTriggerLineage(value as unknown as TriggerLineage);
}

export function projectFactsFromRow(
  row: Record<string, unknown>,
): SelfMaintenanceProjectFacts {
  return {
    id: String(row.id ?? ""),
    name: typeof row.name === "string" ? row.name : null,
    repoPath: typeof row.repo_path === "string" ? row.repo_path : null,
    gitRemote: typeof row.git_remote === "string" ? row.git_remote : null,
    policy: isPlainObject(row.policy) ? row.policy : {},
  };
}

export function runProjectFactsFromRow(
  row: Record<string, unknown>,
): SelfMaintenanceProjectFacts {
  return {
    id: String(row.project_id ?? ""),
    name:
      typeof row.project_name === "string" ? row.project_name : null,
    policy: isPlainObject(row.project_policy) ? row.project_policy : {},
  };
}

export function runEvaluatedCommitFromRow(
  row: Record<string, unknown>,
): string | null {
  const result = parseResult(row.result);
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
    const value = nonEmptyString(candidate);
    if (value) return value;
  }
  return null;
}

export function runFactsFromRow(
  row: Record<string, unknown>,
  project?: SelfMaintenanceProjectFacts | null,
): TriggerRunFacts {
  const result = parseResult(row.result);
  return {
    id: String(row.id),
    projectId: typeof row.project_id === "string" ? row.project_id : null,
    task: typeof row.task === "string" ? row.task : null,
    project: project ?? runProjectFactsFromRow(row),
    baseRef:
      nonEmptyString(row.base_ref) ?? nonEmptyString(result.baseRef),
    baseCommit:
      nonEmptyString(row.base_commit) ?? nonEmptyString(result.baseCommit),
    evaluatedCommit: runEvaluatedCommitFromRow(row),
    triggerId: nonEmptyString(row.trigger_id),
    origin: parseTriggerOrigin(row.origin),
    lineage: parseTriggerLineage(row.lineage),
  };
}

export function triggerFactsFromRow(row: Record<string, unknown>): TriggerFacts {
  return {
    id: String(row.id),
    projectId: typeof row.project_id === "string" ? row.project_id : null,
    task: typeof row.task === "string" ? row.task : null,
    origin: parseTriggerOrigin(row.origin),
    lineage: parseTriggerLineage(row.lineage),
  };
}

export function jsonbObject(value: unknown): string {
  return JSON.stringify(value ?? {});
}

export function jsonbOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}
