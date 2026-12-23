import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  computeCostPerAcceptedDeliveryMetrics,
  type CostPerAcceptedDeliveryInput,
  type CostPerAcceptedDeliveryMetricDefinition,
  type CostPerAcceptedDeliveryMetricsResult,
  type CostPerAcceptedDeliveryUsageRecord,
  type DeliveryFlowScope,
} from "@software-factory/core";
import { loadDeliveryFlowInputFromPool } from "./metrics";

export interface CostPerAcceptedDeliveryMetricQueryOptions {
  definitionVersion?: number;
  runId?: string;
  projectId?: string;
  missionId?: string;
  now?: Date | string;
}

function usageRecordFromRow(
  row: QueryResultRow,
): CostPerAcceptedDeliveryUsageRecord | null {
  const runId = typeof row.run_id === "string" ? row.run_id : String(row.run_id);
  const attempt = Number(row.attempt);
  const costUsd = Number(row.cost_usd);
  if (
    !runId ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1 ||
    !Number.isFinite(costUsd) ||
    costUsd < 0
  ) {
    return null;
  }
  return { runId, attempt, costUsd };
}

/**
 * Loads only structured facts allowed in the cost per accepted delivery
 * calculation: persisted Runs with their acceptance state (from the same
 * delivery-flow loader) and the recorded real cost/attempt of each Run from
 * `attempt_usage`. Prompt, error, reasoning and secrets never enter the input.
 */
export async function loadCostPerAcceptedDeliveryInputFromPool(
  pool: Pool | PoolClient,
  filters: {
    runId?: string;
    projectId?: string;
    missionId?: string;
  } = {},
): Promise<CostPerAcceptedDeliveryInput> {
  const flowInput = await loadDeliveryFlowInputFromPool(pool, filters);
  if (flowInput.runs.length === 0) {
    return { runs: flowInput.runs, usage: [] };
  }
  const runIds = flowInput.runs.map((run) => run.runId);
  const usageRows = await pool.query(
    `SELECT run_id::text AS run_id, attempt, cost_usd
     FROM attempt_usage
     WHERE run_id::text = ANY($1::text[])
     ORDER BY run_id ASC, attempt ASC`,
    [runIds],
  );
  const usage: CostPerAcceptedDeliveryUsageRecord[] = [];
  for (const row of usageRows.rows) {
    const record = usageRecordFromRow(row);
    if (record) usage.push(record);
  }
  return { runs: flowInput.runs, usage };
}

export function computeCostMetricsForDefinition(
  input: CostPerAcceptedDeliveryInput,
  definition: CostPerAcceptedDeliveryMetricDefinition,
  scope: DeliveryFlowScope,
  now?: Date | string,
): CostPerAcceptedDeliveryMetricsResult {
  return computeCostPerAcceptedDeliveryMetrics(input, {
    definition,
    scope,
    now,
  });
}
