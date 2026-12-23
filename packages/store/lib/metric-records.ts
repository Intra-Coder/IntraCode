import type { Pool } from "pg";
import {
  type AnyMetricDefinitionContent,
  type AnyMetricsResult,
  computeCostPerAcceptedDeliveryMetrics,
  COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1,
  type CostPerAcceptedDeliveryMetricsResult,
  DELIVERY_FLOW_DEFINITION_CONTENT_V1,
  DELIVERY_FLOW_DEFINITION_ID,
  type DeliveryFlowMetricsResult,
  planMetricDefinitionVersion,
  RELIABILITY_DEFINITION_CONTENT_V1,
  RELIABILITY_DEFINITION_ID,
  type ReliabilityMetricsResult,
  type TaskKind,
} from "@software-factory/core";
import {
  type CostPerAcceptedDeliveryMetricQueryOptions,
  loadCostPerAcceptedDeliveryInputFromPool,
} from "./cost-metrics";
import {
  computeMetricsForDefinition,
  computeReliabilityMetricsForDefinition,
  type CreateMetricDefinitionInput,
  type CreateMetricDefinitionResult,
  type DeliveryFlowMetricQueryOptions,
  getMetricDefinitionFromPool,
  getMetricSnapshotFromPool,
  insertMetricSnapshotInTransaction,
  listMetricDefinitionsFromPool,
  type ListMetricDefinitionsOptions,
  listMetricSnapshotsFromPool,
  type ListMetricSnapshotsOptions,
  loadDeliveryFlowInputFromPool,
  loadReliabilityInputFromPool,
  type MetricDefinitionRecord,
  metricDefinitionRecordToModel,
  type MetricSnapshotQueryOptions,
  type MetricSnapshotRecord,
  type ReliabilityMetricQueryOptions,
  rowToMetricDefinition,
  scopeForMetricFilters,
} from "./metrics";
import { toIsoTimestamp } from "./run-records";
import { StoreError } from "./store-error";

export interface ConsumptionObservationRecord {
  runId: string;
  projectId: string;
  task: TaskKind;
  runnerId: string;
  diskMb: number;
  memoryMb: number;
  cpuCores: number;
  observedAt: string;
  measuredAt: string | null;
}

export async function getConsumptionObservation(
  pool: Pool,
  runId: string,
): Promise<ConsumptionObservationRecord | null> {
  const result = await pool.query(
    "SELECT * FROM capacity_observations WHERE run_id = $1",
    [runId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    runId: row.run_id,
    projectId: row.project_id,
    task: row.task as TaskKind,
    runnerId: row.runner_id,
    diskMb: row.disk_mb,
    memoryMb: row.memory_mb,
    cpuCores: row.cpu_cores,
    observedAt: toIsoTimestamp(row.observed_at),
    measuredAt: row.measured_at ? toIsoTimestamp(row.measured_at) : null,
  };
}

async function ensureBuiltinMetricDefinition(pool: Pool): Promise<void> {
  const builtins: AnyMetricDefinitionContent[] = [
    DELIVERY_FLOW_DEFINITION_CONTENT_V1,
    RELIABILITY_DEFINITION_CONTENT_V1,
  ];
  for (const content of builtins) {
    const existing = await getMetricDefinitionFromPool(
      pool,
      undefined,
      content.id,
    );
    if (existing) continue;
    try {
      await createMetricDefinition(pool, {
        content,
        requestedVersion: 1,
      });
    } catch (error) {
      if (
        error instanceof StoreError &&
        (error.code === "metric-definition-conflict" ||
          error.code === "metric-definition-invalid")
      ) {
        const after = await getMetricDefinitionFromPool(
          pool,
          undefined,
          content.id,
        );
        if (after) continue;
      }
      throw error;
    }
  }
}

export async function createMetricDefinition(
  pool: Pool,
  input: CreateMetricDefinitionInput,
): Promise<CreateMetricDefinitionResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `metric-definition:${input.content.id}`,
    ]);
    const existingResult = await client.query(
      `SELECT * FROM metric_definitions
         WHERE definition_id = $1
         ORDER BY version ASC`,
      [input.content.id],
    );
    const existingRecords = existingResult.rows.map(rowToMetricDefinition);
    const plan = planMetricDefinitionVersion({
      content: input.content,
      existing: existingRecords.map(metricDefinitionRecordToModel),
      requestedVersion: input.requestedVersion ?? null,
    });
    if (!plan.ok) {
      throw new StoreError(
        plan.reason === "invalid-version"
          ? "metric-definition-invalid"
          : "metric-definition-conflict",
        plan.error,
      );
    }
    if (plan.action === "existing") {
      const record = existingRecords.find(
        (entry) =>
          entry.id === plan.definition.id &&
          entry.version === plan.definition.version,
      );
      if (!record) {
        throw new StoreError(
          "metric-definition-not-found",
          "metric definition version not found",
        );
      }
      await client.query("COMMIT");
      return { definition: record, created: false };
    }
    const content: AnyMetricDefinitionContent = {
      id: plan.definition.id,
      title: plan.definition.title,
      description: plan.definition.description,
      formulas: plan.definition.formulas,
      parameters: plan.definition.parameters,
      aggregation: plan.definition.aggregation,
    } as AnyMetricDefinitionContent;
    const inserted = await client.query(
      `INSERT INTO metric_definitions
          (id, definition_id, version, hash, content)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         RETURNING *`,
      [
        crypto.randomUUID(),
        plan.definition.id,
        plan.definition.version,
        plan.definition.hash,
        JSON.stringify(content),
      ],
    );
    const record = rowToMetricDefinition(inserted.rows[0]);
    await client.query(
      `INSERT INTO events (run_id, type, data, idempotency_key)
         VALUES (NULL, 'metric-definition.recorded', $1, $2)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [
        {
          definitionId: record.id,
          version: record.version,
          hash: record.hash,
        },
        `metric-definition:${record.id}:${record.version}:recorded`,
      ],
    );
    await client.query("COMMIT");
    return { definition: record, created: true };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function listMetricDefinitions(
  pool: Pool,
  options: ListMetricDefinitionsOptions = {},
): Promise<MetricDefinitionRecord[]> {
  await ensureBuiltinMetricDefinition(pool);
  return listMetricDefinitionsFromPool(pool, options);
}

export async function getMetricDefinition(
  pool: Pool,
  version?: number,
  definitionId = DELIVERY_FLOW_DEFINITION_ID,
): Promise<MetricDefinitionRecord | null> {
  await ensureBuiltinMetricDefinition(pool);
  return getMetricDefinitionFromPool(pool, version, definitionId);
}

export async function getDeliveryFlowMetrics(
  pool: Pool,
  options: DeliveryFlowMetricQueryOptions = {},
): Promise<DeliveryFlowMetricsResult> {
  await ensureBuiltinMetricDefinition(pool);
  const definitionRecord = await getMetricDefinitionFromPool(
    pool,
    options.definitionVersion,
    DELIVERY_FLOW_DEFINITION_ID,
  );
  if (!definitionRecord) {
    throw new StoreError(
      "metric-definition-not-found",
      "metric definition not found",
    );
  }
  const input = await loadDeliveryFlowInputFromPool(pool, options);
  const scope = scopeForMetricFilters(options);
  return computeMetricsForDefinition(
    input,
    metricDefinitionRecordToModel(
      definitionRecord,
    ) as DeliveryFlowMetricsResult["definition"],
    scope,
    options.now,
  );
}

export async function getReliabilityMetrics(
  pool: Pool,
  options: ReliabilityMetricQueryOptions = {},
): Promise<ReliabilityMetricsResult> {
  await ensureBuiltinMetricDefinition(pool);
  const definitionRecord = await getMetricDefinitionFromPool(
    pool,
    options.definitionVersion,
    RELIABILITY_DEFINITION_ID,
  );
  if (!definitionRecord) {
    throw new StoreError(
      "metric-definition-not-found",
      "metric definition not found",
    );
  }
  const input = await loadReliabilityInputFromPool(pool, options);
  const scope = scopeForMetricFilters(options);
  return computeReliabilityMetricsForDefinition(
    input,
    metricDefinitionRecordToModel(
      definitionRecord,
    ) as ReliabilityMetricsResult["definition"],
    scope,
    options.now,
  );
}

export async function getCostPerAcceptedDeliveryMetrics(
  pool: Pool,
  options: CostPerAcceptedDeliveryMetricQueryOptions = {},
): Promise<CostPerAcceptedDeliveryMetricsResult> {
  if (
    options.definitionVersion !== undefined &&
    options.definitionVersion !==
      COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.version
  ) {
    throw new StoreError(
      "metric-definition-not-found",
      "cost metric definition not found",
    );
  }
  const input = await loadCostPerAcceptedDeliveryInputFromPool(pool, options);
  return computeCostPerAcceptedDeliveryMetrics(input, {
    definition: COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1,
    scope: scopeForMetricFilters(options),
    now: options.now,
  });
}

export async function recordMetricSnapshot(
  pool: Pool,
  options: MetricSnapshotQueryOptions = {},
): Promise<MetricSnapshotRecord> {
  const result: AnyMetricsResult =
    options.definitionId === RELIABILITY_DEFINITION_ID
      ? await getReliabilityMetrics(pool, options)
      : await getDeliveryFlowMetrics(pool, options);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const snapshot = await insertMetricSnapshotInTransaction(client, {
      definition: result.definition,
      scope: result.scope,
      generatedAt: result.generatedAt,
      inputChecksum: result.inputChecksum,
      result,
    });
    await client.query(
      `UPDATE metric_definitions
         SET used_at = COALESCE(used_at, now())
         WHERE definition_id = $1 AND version = $2`,
      [result.definition.id, result.definition.version],
    );
    await client.query(
      `INSERT INTO events (run_id, type, data, idempotency_key)
         VALUES (NULL, 'metric-snapshot.recorded', $1, $2)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [
        JSON.stringify({
          snapshotId: snapshot.id,
          definitionId: result.definition.id,
          definitionVersion: result.definition.version,
          definitionHash: result.definition.hash,
          scope: result.scope,
          inputChecksum: result.inputChecksum,
          summary: result.summary,
        }),
        `metric-snapshot:${snapshot.id}:recorded`,
      ],
    );
    await client.query("COMMIT");
    return snapshot;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function listMetricSnapshots(
  pool: Pool,
  options: ListMetricSnapshotsOptions = {},
): Promise<MetricSnapshotRecord[]> {
  return listMetricSnapshotsFromPool(pool, options);
}

export async function getMetricSnapshot(
  pool: Pool,
  id: string,
): Promise<MetricSnapshotRecord | null> {
  return getMetricSnapshotFromPool(pool, id);
}
