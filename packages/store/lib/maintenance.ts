import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  MAINTENANCE_TASKS,
  buildMaintenanceLimitState,
  evaluateMaintenanceAdmission,
  isMaintenanceTask,
  type MaintenanceAdmissionDecision,
  type MaintenanceBlockedRunView,
  type MaintenanceLimitState,
  type MaintenanceLimitsDraft,
  type TaskKind,
} from "@software-factory/core";
import {
  budgetSnapshotFromRecord,
  mapBudgetRow,
  type BudgetRecord,
} from "./budgets";
import { toIsoTimestamp } from "./timestamps";

export type MaintenanceQueryExecutor = Pool | PoolClient;

export interface MaintenanceCapacityRecord {
  projectId: string;
  maxConcurrentRuns: number;
  createdAt: string;
  updatedAt: string;
}

export interface MaintenanceBlockedRunRecord extends MaintenanceBlockedRunView {
  result: Record<string, unknown> | null;
}

export interface MaintenanceOverviewRecord {
  limits: MaintenanceLimitState[];
  blockedRuns: MaintenanceBlockedRunRecord[];
  generatedAt: string;
}

export interface MaintenanceLimitsUpsertResult {
  previousBudgetLimitUsd: number | null;
  previousMaxConcurrentRuns: number | null;
  budgetChanged: boolean;
  budget: BudgetRecord | null;
  capacity: MaintenanceCapacityRecord | null;
  state: MaintenanceLimitState;
}

function mapMaintenanceCapacityRow(
  row: QueryResultRow,
): MaintenanceCapacityRecord {
  return {
    projectId: String(row.project_id),
    maxConcurrentRuns: Math.max(0, Math.floor(Number(row.max_concurrent_runs) || 0)),
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

export async function queryMaintenanceCapacity(
  executor: MaintenanceQueryExecutor,
  projectId: string,
): Promise<MaintenanceCapacityRecord | null> {
  const result = await executor.query(
    "SELECT * FROM maintenance_capacity_limits WHERE project_id = $1",
    [projectId],
  );
  return result.rows[0] ? mapMaintenanceCapacityRow(result.rows[0]) : null;
}

export async function queryMaintenanceBudget(
  executor: MaintenanceQueryExecutor,
  projectId: string,
): Promise<BudgetRecord | null> {
  const result = await executor.query(
    "SELECT * FROM budgets WHERE scope = 'maintenance' AND scope_id = $1",
    [projectId],
  );
  return result.rows[0] ? mapBudgetRow(result.rows[0]) : null;
}

export async function queryActiveMaintenanceRunIds(
  executor: MaintenanceQueryExecutor,
  projectId: string,
  excludeRunId?: string | null,
): Promise<string[]> {
  const result = await executor.query(
    `SELECT id::text AS id FROM runs
     WHERE project_id = $1
       AND task = ANY($2::text[])
       AND status IN ('assigned', 'running')
     ORDER BY created_at ASC, id ASC`,
    [projectId, [...MAINTENANCE_TASKS]],
  );
  return result.rows
    .map((row) => String(row.id))
    .filter((id) => !excludeRunId || id !== excludeRunId);
}

export async function loadMaintenanceAdmission(
  executor: MaintenanceQueryExecutor,
  input: {
    projectId: string;
    task: TaskKind;
    excludeRunId?: string | null;
  },
): Promise<MaintenanceAdmissionDecision> {
  if (!isMaintenanceTask(input.task)) {
    return evaluateMaintenanceAdmission({
      task: input.task,
      projectId: input.projectId,
    });
  }
  const budget = await queryMaintenanceBudget(executor, input.projectId);
  const capacity = await queryMaintenanceCapacity(executor, input.projectId);
  const activeRuns = await queryActiveMaintenanceRunIds(
    executor,
    input.projectId,
    input.excludeRunId ?? null,
  );
  return evaluateMaintenanceAdmission({
    task: input.task,
    projectId: input.projectId,
    budget: budget
      ? { limitUsd: budget.limitUsd, reservedUsd: budget.reservedUsd }
      : null,
    capacity: capacity
      ? { maxConcurrentRuns: capacity.maxConcurrentRuns }
      : null,
    activeMaintenanceRuns: activeRuns.length,
  });
}

export async function loadMaintenanceLimitState(
  executor: MaintenanceQueryExecutor,
  projectId: string,
): Promise<MaintenanceLimitState> {
  const budget = await queryMaintenanceBudget(executor, projectId);
  const capacity = await queryMaintenanceCapacity(executor, projectId);
  const activeRuns = await queryActiveMaintenanceRunIds(executor, projectId);
  return buildMaintenanceLimitState({
    projectId,
    budget: budget
      ? { limitUsd: budget.limitUsd, reservedUsd: budget.reservedUsd }
      : null,
    capacity: capacity
      ? { maxConcurrentRuns: capacity.maxConcurrentRuns }
      : null,
    activeMaintenanceRuns: activeRuns.length,
  });
}

export async function applyMaintenanceLimitsUpsertInTransaction(
  client: PoolClient,
  draft: MaintenanceLimitsDraft,
): Promise<MaintenanceLimitsUpsertResult> {
  const existingBudgetResult = await client.query(
    "SELECT * FROM budgets WHERE scope = 'maintenance' AND scope_id = $1 FOR UPDATE",
    [draft.projectId],
  );
  const existingBudgetRow = existingBudgetResult.rows[0];
  const previousBudgetLimitUsd = existingBudgetRow
    ? Number(existingBudgetRow.limit_usd)
    : null;
  const existingCapacity = await queryMaintenanceCapacity(
    client,
    draft.projectId,
  );
  const previousMaxConcurrentRuns =
    existingCapacity?.maxConcurrentRuns ?? null;

  let budget: BudgetRecord | null = null;
  let budgetChanged = false;
  if (draft.budgetUsd !== undefined) {
    const reservedUsd = existingBudgetRow
      ? Number(existingBudgetRow.reserved_usd)
      : 0;
    if (draft.budgetUsd + 1e-9 < reservedUsd) {
      throw new Error("budget-below-reserved");
    }
    const upserted = await client.query(
      `INSERT INTO budgets (scope, scope_id, project_id, limit_usd)
       VALUES ('maintenance', $1, $1, $2)
       ON CONFLICT (scope, scope_id) DO UPDATE SET
         limit_usd = EXCLUDED.limit_usd,
         updated_at = now()
       RETURNING *`,
      [draft.projectId, draft.budgetUsd],
    );
    budget = mapBudgetRow(upserted.rows[0]);
    budgetChanged = true;
  } else if (existingBudgetRow) {
    budget = mapBudgetRow(existingBudgetRow);
  }

  let capacity = existingCapacity;
  if (draft.maxConcurrentRuns !== undefined) {
    const upserted = await client.query(
      `INSERT INTO maintenance_capacity_limits (project_id, max_concurrent_runs)
       VALUES ($1, $2)
       ON CONFLICT (project_id) DO UPDATE SET
         max_concurrent_runs = EXCLUDED.max_concurrent_runs,
         updated_at = now()
       RETURNING *`,
      [draft.projectId, draft.maxConcurrentRuns],
    );
    capacity = mapMaintenanceCapacityRow(upserted.rows[0]);
  }

  const state = await loadMaintenanceLimitState(client, draft.projectId);
  return {
    previousBudgetLimitUsd,
    previousMaxConcurrentRuns,
    budgetChanged,
    budget,
    capacity,
    state,
  };
}

export async function loadMaintenanceOverview(
  executor: MaintenanceQueryExecutor,
  options: { projectId?: string } = {},
): Promise<MaintenanceOverviewRecord> {
  const projectResult = options.projectId
    ? await executor.query(
        "SELECT id FROM projects WHERE id = $1 ORDER BY id ASC",
        [options.projectId],
      )
    : await executor.query("SELECT id FROM projects ORDER BY id ASC");
  const projectIds = projectResult.rows.map((row) => String(row.id));
  const limits: MaintenanceLimitState[] = [];
  for (const projectId of projectIds) {
    limits.push(await loadMaintenanceLimitState(executor, projectId));
  }
  const blockedParams: unknown[] = [[...MAINTENANCE_TASKS]];
  let blockedWhere = `task = ANY($1::text[])
       AND status = 'blocked'
       AND COALESCE(result->>'reason', '') LIKE 'maintenance-%'`;
  if (options.projectId) {
    blockedParams.push(options.projectId);
    blockedWhere += ` AND project_id = $${blockedParams.length}`;
  }
  const blockedResult = await executor.query(
    `SELECT id::text AS id, project_id, task, ticket_ref, status, error,
            result, created_at, finished_at
     FROM runs
     WHERE ${blockedWhere}
     ORDER BY COALESCE(finished_at, created_at) DESC, id ASC
     LIMIT 200`,
    blockedParams,
  );
  const blockedRuns: MaintenanceBlockedRunRecord[] = blockedResult.rows.map(
    (row) => {
      const result =
        row.result && typeof row.result === "object" && !Array.isArray(row.result)
          ? (row.result as Record<string, unknown>)
          : null;
      return {
        id: String(row.id),
        projectId: String(row.project_id),
        task: String(row.task),
        ticketRef: String(row.ticket_ref),
        status: String(row.status),
        reason:
          typeof result?.reason === "string" ? result.reason : "unknown",
        error: typeof row.error === "string" ? row.error : null,
        result,
        createdAt: toIsoTimestamp(row.created_at),
        finishedAt: row.finished_at ? toIsoTimestamp(row.finished_at) : null,
      };
    },
  );
  return {
    limits,
    blockedRuns,
    generatedAt: new Date().toISOString(),
  };
}

export function maintenanceBudgetSnapshot(
  projectId: string,
  budget: BudgetRecord | null,
) {
  return budget
    ? budgetSnapshotFromRecord(budget)
    : null;
}
