import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  isPlainObject,
  type OperationActor,
  type OperationCleanupAudit,
} from "@software-factory/core";

type Executor = Pool | PoolClient;

export type RunIntegrationIntentStatus =
  | "pending"
  | "accepted"
  | "failed";

export interface RunIntegrationIntentRecord {
  version: 1;
  operationId: string;
  runId: string;
  projectId: string;
  branch: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  status: RunIntegrationIntentStatus;
  workspacePath: string | null;
  workspaceOwned: boolean;
  cleanup: OperationCleanupAudit;
  actor: OperationActor;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateRunIntegrationIntentInput {
  operationId: string;
  runId: string;
  projectId: string;
  branch: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  actor: OperationActor;
}

export interface FinishRunIntegrationIntentInput {
  status: "accepted" | "failed";
  error?: string | null;
  cleanup?: OperationCleanupAudit;
  workspacePath?: string | null;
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
  return { id: "", surface: "api" };
}

function parseCleanup(
  status: unknown,
  actions: unknown,
): OperationCleanupAudit {
  return {
    required: true,
    status:
      status === "completed" ||
      status === "pending" ||
      status === "failed"
        ? status
        : "not-required",
    actions: Array.isArray(actions)
      ? actions.filter((entry): entry is string => typeof entry === "string")
      : [],
  };
}

export function rowToRunIntegrationIntent(
  row: QueryResultRow,
): RunIntegrationIntentRecord {
  return {
    version: 1,
    operationId: String(row.operation_id),
    runId: String(row.run_id),
    projectId: String(row.project_id),
    branch: String(row.branch),
    baseRef: String(row.base_ref),
    baseCommit: String(row.base_commit),
    evaluatedCommit: String(row.evaluated_commit),
    status:
      row.status === "accepted" || row.status === "failed"
        ? row.status
        : "pending",
    workspacePath:
      typeof row.workspace_path === "string" ? row.workspace_path : null,
    workspaceOwned: row.workspace_owned === true,
    cleanup: parseCleanup(row.cleanup_status, row.cleanup_actions),
    actor: parseActor(row.actor),
    error: typeof row.error === "string" ? row.error : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function insertRunIntegrationIntent(
  executor: Executor,
  input: CreateRunIntegrationIntentInput,
): Promise<RunIntegrationIntentRecord> {
  const result = await executor.query(
    `INSERT INTO run_integration_intents
      (operation_id, run_id, project_id, branch, base_ref, base_commit,
       evaluated_commit, status, actor)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8::jsonb)
     ON CONFLICT (operation_id) DO UPDATE SET updated_at = now()
     RETURNING *`,
    [
      input.operationId,
      input.runId,
      input.projectId,
      input.branch,
      input.baseRef,
      input.baseCommit,
      input.evaluatedCommit,
      JSON.stringify(input.actor),
    ],
  );
  return rowToRunIntegrationIntent(result.rows[0]!);
}

export async function setRunIntegrationIntentWorkspace(
  executor: Executor,
  operationId: string,
  workspacePath: string,
): Promise<RunIntegrationIntentRecord | null> {
  const result = await executor.query(
    `UPDATE run_integration_intents
     SET workspace_path = $2,
         workspace_owned = true,
         cleanup_status = 'pending',
         updated_at = now()
     WHERE operation_id = $1
     RETURNING *`,
    [operationId, workspacePath],
  );
  return result.rows[0] ? rowToRunIntegrationIntent(result.rows[0]) : null;
}

export async function finishRunIntegrationIntent(
  executor: Executor,
  operationId: string,
  input: FinishRunIntegrationIntentInput,
): Promise<RunIntegrationIntentRecord | null> {
  const cleanup = input.cleanup ?? {
    required: true,
    status: input.status === "accepted" ? "completed" : "failed",
    actions: [],
  };
  const result = await executor.query(
    `UPDATE run_integration_intents
     SET status = $2,
         error = $3,
         cleanup_status = $4,
         cleanup_actions = $5::jsonb,
         workspace_path = COALESCE($6, workspace_path),
         workspace_owned = CASE
           WHEN $4 = 'completed' THEN false
           ELSE workspace_owned
         END,
         updated_at = now()
     WHERE operation_id = $1
     RETURNING *`,
    [
      operationId,
      input.status,
      input.error ?? null,
      cleanup.status,
      JSON.stringify(cleanup.actions),
      input.workspacePath ?? null,
    ],
  );
  return result.rows[0] ? rowToRunIntegrationIntent(result.rows[0]) : null;
}

export async function queryRunIntegrationIntent(
  executor: Executor,
  operationId: string,
): Promise<RunIntegrationIntentRecord | null> {
  const result = await executor.query(
    "SELECT * FROM run_integration_intents WHERE operation_id = $1",
    [operationId],
  );
  return result.rows[0]
    ? rowToRunIntegrationIntent(result.rows[0])
    : null;
}

export async function queryRunIntegrationIntents(
  executor: Executor,
  options: {
    runId?: string;
    projectId?: string;
    status?: RunIntegrationIntentStatus;
    pendingCleanup?: boolean;
  } = {},
): Promise<RunIntegrationIntentRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.runId) {
    params.push(options.runId);
    conditions.push(`run_id = $${params.length}`);
  }
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.status) {
    params.push(options.status);
    conditions.push(`status = $${params.length}`);
  }
  if (options.pendingCleanup) {
    conditions.push(
      "(workspace_owned = true OR cleanup_status IN ('pending', 'failed') OR status = 'pending')",
    );
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await executor.query(
    `SELECT * FROM run_integration_intents ${where}
     ORDER BY created_at ASC, operation_id ASC`,
    params,
  );
  return result.rows.map(rowToRunIntegrationIntent);
}

export async function markRunIntegrationIntentCleanupCompleted(
  executor: Executor,
  operationId: string,
  action: string,
): Promise<RunIntegrationIntentRecord | null> {
  const result = await executor.query(
    `UPDATE run_integration_intents
     SET workspace_owned = false,
         cleanup_status = 'completed',
         cleanup_actions = cleanup_actions || $2::jsonb,
         updated_at = now()
     WHERE operation_id = $1
     RETURNING *`,
    [operationId, JSON.stringify([action])],
  );
  return result.rows[0]
    ? rowToRunIntegrationIntent(result.rows[0])
    : null;
}

export async function updateRunIntegrationIntentInTransaction(
  client: PoolClient,
  operationId: string,
  input: FinishRunIntegrationIntentInput,
): Promise<void> {
  await finishRunIntegrationIntent(client, operationId, input);
}

export async function listPendingIntegrationCleanups(
  executor: Executor,
): Promise<RunIntegrationIntentRecord[]> {
  return queryRunIntegrationIntents(executor, { pendingCleanup: true });
}
