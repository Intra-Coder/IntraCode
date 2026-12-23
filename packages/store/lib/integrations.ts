import crypto from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  isPlainObject,
  type OperationActor,
  type OperationCleanupAudit,
} from "@software-factory/core";

type Executor = Pool | PoolClient;

export interface RunIntegrationRecord {
  version: 1;
  id: string;
  runId: string;
  projectId: string;
  branch: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  integratedCommit: string;
  alreadyIntegrated: boolean;
  validationRunId: string | null;
  operationId: string | null;
  actor: OperationActor;
  status: "integrated";
  cleanup: OperationCleanupAudit;
  createdAt: string;
}

export interface RecordRunIntegrationInput {
  id?: string;
  runId: string;
  projectId: string;
  branch: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  integratedCommit: string;
  alreadyIntegrated?: boolean;
  validationRunId?: string | null;
  operationId?: string | null;
  actor: OperationActor;
  cleanup?: OperationCleanupAudit;
  status?: "integrated";
  createdAt?: string;
}

export interface AcceptedIntegrationEvent {
  runId: string | null;
  type: string;
  data: Record<string, unknown>;
  idempotencyKey?: string;
}

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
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
  return { id: "human", surface: "api" };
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

export function rowToRunIntegration(
  row: QueryResultRow,
): RunIntegrationRecord {
  return {
    version: 1,
    id: String(row.id),
    runId: String(row.run_id),
    projectId: String(row.project_id),
    branch: String(row.branch),
    baseRef: String(row.base_ref),
    baseCommit: String(row.base_commit),
    evaluatedCommit: String(row.evaluated_commit),
    integratedCommit: String(row.integrated_commit),
    alreadyIntegrated: row.already_integrated === true,
    validationRunId:
      typeof row.validation_run_id === "string"
        ? row.validation_run_id
        : null,
    operationId:
      typeof row.operation_id === "string" ? row.operation_id : null,
    actor: parseActor(row.actor),
    status: "integrated",
    cleanup: parseCleanup(row.cleanup),
    createdAt: toIso(row.created_at),
  };
}

export async function insertRunIntegration(
  executor: Executor,
  input: RecordRunIntegrationInput,
): Promise<RunIntegrationRecord> {
  const id = input.id ?? crypto.randomUUID();
  const cleanup = input.cleanup ?? {
    required: true,
    status: "completed",
    actions: [],
  };
  const result = await executor.query(
    `INSERT INTO run_integrations
      (id, run_id, project_id, branch, base_ref, base_commit, evaluated_commit,
       integrated_commit, already_integrated, validation_run_id, operation_id,
       actor, status, cleanup, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13,
             $14::jsonb, COALESCE($15::timestamptz, now()))
     RETURNING *`,
    [
      id,
      input.runId,
      input.projectId,
      input.branch,
      input.baseRef,
      input.baseCommit,
      input.evaluatedCommit,
      input.integratedCommit,
      input.alreadyIntegrated === true,
      input.validationRunId ?? null,
      input.operationId ?? null,
      JSON.stringify(input.actor),
      input.status ?? "integrated",
      JSON.stringify(cleanup),
      input.createdAt ?? null,
    ],
  );
  return rowToRunIntegration(result.rows[0]!);
}

export async function queryRunIntegrationForRun(
  executor: Executor,
  runId: string,
): Promise<RunIntegrationRecord | null> {
  const result = await executor.query(
    "SELECT * FROM run_integrations WHERE run_id = $1",
    [runId],
  );
  return result.rows[0] ? rowToRunIntegration(result.rows[0]) : null;
}

export async function queryRunIntegrations(
  executor: Executor,
  options: { projectId?: string; runId?: string } = {},
): Promise<RunIntegrationRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.runId) {
    params.push(options.runId);
    conditions.push(`run_id = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await executor.query(
    `SELECT * FROM run_integrations ${where} ORDER BY created_at ASC, id ASC`,
    params,
  );
  return result.rows.map(rowToRunIntegration);
}
