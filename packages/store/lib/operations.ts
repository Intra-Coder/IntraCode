import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  isPlainObject,
  type OperationActor,
  type OperationAlternative,
  type OperationAudit,
  type OperationCleanupAudit,
  type OperationDecision,
  type OperationKind,
  type OperationPolicyCheck,
  type OperationRecommendation,
} from "@software-factory/core";

type Executor = Pool | PoolClient;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidValue(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value.trim());
}

export interface OperationRecord extends OperationAudit {
  triggerId: string | null;
  runId: string | null;
}

export interface RecordOperationInput extends Omit<OperationAudit, "createdAt"> {
  createdAt?: string;
  triggerId?: string | null;
  runId?: string | null;
}

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function stripOperationPrefix(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("operation:")
    ? trimmed.slice("operation:".length)
    : trimmed;
}

export function resolveOperationTargetId(
  input: Pick<
    RecordOperationInput,
    "kind" | "decision" | "input" | "result"
  >,
): string | null {
  if (input.decision !== "accepted") return null;
  if (
    input.kind !== "approve-decision" &&
    input.kind !== "reject-decision" &&
    input.kind !== "cancel-operation"
  ) {
    return null;
  }
  const resultTarget =
    isPlainObject(input.result) &&
    typeof input.result.targetOperationId === "string"
      ? stripOperationPrefix(input.result.targetOperationId)
      : "";
  if (resultTarget) return isUuidValue(resultTarget) ? resultTarget : null;
  const raw =
    input.kind === "cancel-operation"
      ? input.input.operationId
      : input.input.decisionId;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const target = stripOperationPrefix(raw);
  return target && isUuidValue(target) ? target : null;
}

function parseActor(value: unknown): OperationActor {
  if (isPlainObject(value) && typeof value.id === "string") {
    return {
      id: value.id,
      surface:
        typeof value.surface === "string"
          ? (value.surface as OperationActor["surface"])
          : "api",
    };
  }
  return { id: "", surface: "api" };
}

function parseCleanup(value: unknown): OperationCleanupAudit {
  if (isPlainObject(value)) {
    return {
      required: value.required === true,
      status:
        value.status === "completed" ||
        value.status === "pending" ||
        value.status === "failed"
          ? value.status
          : "not-required",
      actions: Array.isArray(value.actions)
        ? value.actions.filter(
            (entry): entry is string => typeof entry === "string",
          )
        : [],
    };
  }
  return { required: false, status: "not-required", actions: [] };
}

export function rowToOperationRecord(row: QueryResultRow): OperationRecord {
  const recommendation = isPlainObject(row.recommendation)
    ? (row.recommendation as OperationRecommendation)
    : null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    kind: row.kind as OperationKind,
    actor: parseActor(row.actor),
    input: isPlainObject(row.input) ? row.input : {},
    decision: row.decision as OperationDecision,
    policies: Array.isArray(row.policies)
      ? (row.policies as OperationPolicyCheck[])
      : [],
    alternatives: Array.isArray(row.alternatives)
      ? (row.alternatives as OperationAlternative[])
      : [],
    recommendation,
    effectiveChoice: String(row.effective_choice),
    result: isPlainObject(row.result) ? row.result : {},
    cleanup: parseCleanup(row.cleanup),
    triggerId: typeof row.trigger_id === "string" ? row.trigger_id : null,
    runId: typeof row.run_id === "string" ? row.run_id : null,
    createdAt: toIso(row.created_at),
  };
}


export async function insertOperationRecord(
  executor: Executor,
  input: RecordOperationInput,
): Promise<OperationRecord> {
  const targetOperationId = resolveOperationTargetId(input);
  const result = await executor.query(
    `INSERT INTO operations
      (id, project_id, kind, actor, input, decision, policies, alternatives,
       recommendation, effective_choice, result, cleanup, trigger_id, run_id,
       target_operation_id, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7::jsonb, $8::jsonb,
             $9::jsonb, $10, $11::jsonb, $12::jsonb, $13, $14, $15,
             COALESCE($16::timestamptz, now()))
     RETURNING *`,
    [
      input.id,
      input.projectId,
      input.kind,
      JSON.stringify(input.actor),
      JSON.stringify(input.input),
      input.decision,
      JSON.stringify(input.policies),
      JSON.stringify(input.alternatives),
      input.recommendation === null
        ? null
        : JSON.stringify(input.recommendation),
      input.effectiveChoice,
      JSON.stringify(input.result),
      JSON.stringify(input.cleanup),
      input.triggerId ?? null,
      input.runId ?? null,
      targetOperationId,
      input.createdAt ?? null,
    ],
  );
  return rowToOperationRecord(result.rows[0]!);
}

function operationEventData(record: OperationRecord): Record<string, unknown> {
  const eventRecord: Record<string, unknown> = { ...record };
  if (
    isPlainObject(record.input) &&
    Object.prototype.hasOwnProperty.call(record.input, "prompt")
  ) {
    const { prompt: _prompt, ...input } = record.input;
    eventRecord.input = input;
  }
  return eventRecord;
}

export async function insertOperationRecordEvent(
  executor: Executor,
  record: OperationRecord,
): Promise<void> {
  await executor.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [record.runId, "operation.recorded", operationEventData(record)],
  );
}

export async function queryOperationRecords(
  executor: Executor,
  options: {
    projectId?: string;
    kind?: OperationKind;
    limit?: number;
    unbounded?: boolean;
  } = {},
): Promise<OperationRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.kind) {
    params.push(options.kind);
    conditions.push(`kind = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  let limitClause = "";
  if (!options.unbounded) {
    const rawLimit = options.limit ?? 100;
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.floor(rawLimit), 1), 500)
      : 100;
    params.push(limit);
    limitClause = ` LIMIT $${params.length}`;
  }
  const result = await executor.query(
    `SELECT * FROM operations ${where}
     ORDER BY created_at DESC, id DESC${limitClause}`,
    params,
  );
  return result.rows.map(rowToOperationRecord);
}

export async function queryOperationRecord(
  executor: Executor,
  id: string,
): Promise<OperationRecord | null> {
  if (!isUuidValue(id)) return null;
  const result = await executor.query(
    "SELECT * FROM operations WHERE id = $1",
    [id.trim()],
  );
  return result.rows[0] ? rowToOperationRecord(result.rows[0]) : null;
}

export async function queryOperationResolution(
  executor: Executor,
  targetOperationId: string,
): Promise<OperationRecord | null> {
  const result = await executor.query(
    `SELECT * FROM operations
     WHERE target_operation_id = $1 AND decision = 'accepted'
     ORDER BY created_at ASC, id ASC
     LIMIT 1`,
    [targetOperationId],
  );
  return result.rows[0] ? rowToOperationRecord(result.rows[0]) : null;
}

export async function queryOperationResolutions(
  executor: Executor,
  options: {
    projectId?: string;
    targetOperationId?: string;
  } = {},
): Promise<OperationRecord[]> {
  const conditions: string[] = [
    "target_operation_id IS NOT NULL",
    "decision = 'accepted'",
  ];
  const params: unknown[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.targetOperationId) {
    params.push(options.targetOperationId);
    conditions.push(`target_operation_id = $${params.length}`);
  }
  const result = await executor.query(
    `SELECT * FROM operations
     WHERE ${conditions.join(" AND ")}
     ORDER BY created_at ASC, id ASC`,
    params,
  );
  return result.rows.map(rowToOperationRecord);
}
