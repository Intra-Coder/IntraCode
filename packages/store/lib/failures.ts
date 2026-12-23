import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  CAPACITY_STAGES,
  classifyRunFailure,
  failureClassificationFromResult,
  fallbackAuditFields,
  isPlainObject,
  summarizeFailureMetrics,
  type CapacityStage,
  type CapacityStageFact,
  type FailureEventFact,
  type FailureMetrics,
  type RunFailureClassification,
  type RunStatus,
} from "@software-factory/core";

const FAILURE_STATUSES = new Set<RunStatus>(["failed", "blocked"]);

const PRE_EXECUTION_BLOCK_REASONS = new Set([
  "budget-exhausted",
  "budget-insufficient",
  "quota-exhausted",
  "quota-blocked",
  "fallback-blocked",
  "invalid-authorization",
  "no-eligible-alternative",
]);

function isPreExecutionBlock(
  result: Record<string, unknown> | null,
  events: readonly FailureEventFact[],
): boolean {
  if (isPlainObject(result)) {
    const reason = result.reason;
    if (
      typeof reason === "string" &&
      PRE_EXECUTION_BLOCK_REASONS.has(reason)
    )
      return true;
    if (isPlainObject(result.budget) || isPlainObject(result.quota))
      return true;
  }
  return events.some(
    (event) =>
      event.type === "budget.blocked" ||
      event.type === "quota.blocked" ||
      event.type === "fallback.blocked",
  );
}

function toIso(value: unknown): string | null {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "string" && value.length > 0) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

function mapEventRows(rows: QueryResultRow[]): FailureEventFact[] {
  return rows.map((row) => ({
    type: String(row.type),
    data: isPlainObject(row.data) ? row.data : {},
    createdAt: toIso(row.created_at),
  }));
}

function stageFromData(data: unknown): CapacityStage | null {
  if (!isPlainObject(data)) return null;
  const raw = data.to ?? data.stage;
  return typeof raw === "string" &&
    CAPACITY_STAGES.includes(raw as CapacityStage)
    ? (raw as CapacityStage)
    : null;
}

async function dbNow(client: PoolClient | Pool): Promise<string> {
  const result = await client.query("SELECT now() AS now");
  return toIso(result.rows[0]?.now) ?? new Date().toISOString();
}

export function withoutFailureField(
  result: Record<string, unknown>,
): Record<string, unknown> {
  const { failure: _failure, ...rest } = result;
  return rest;
}

async function gatherEvidence(
  client: PoolClient,
  runRow: QueryResultRow,
  window: { periodStart: string; periodEnd: string },
): Promise<{
  events: FailureEventFact[];
  capacityStages: CapacityStageFact[];
  artifactsVerified: boolean;
}> {
  const { periodStart, periodEnd } = window;
  const runEventsResult = await client.query(
    `SELECT type, data, created_at FROM events
     WHERE run_id = $1::uuid
       AND created_at >= $2::timestamptz
       AND created_at <= $3::timestamptz
     ORDER BY created_at ASC, id ASC`,
    [runRow.id, periodStart, periodEnd],
  );
  const events = mapEventRows(runEventsResult.rows);
  const capacityStages: CapacityStageFact[] = [];
  const runnerId =
    typeof runRow.assigned_runner === "string" &&
    runRow.assigned_runner.length > 0
      ? runRow.assigned_runner
      : null;
  if (runnerId) {
    const reconciliationEvents = await client.query(
      `SELECT type, data, created_at FROM events
       WHERE run_id IS NULL
         AND type = 'runner.reconciliation-required'
         AND data->>'runnerId' = $1
         AND created_at >= $2::timestamptz
         AND created_at <= $3::timestamptz
       ORDER BY created_at ASC, id ASC`,
      [runnerId, periodStart, periodEnd],
    );
    events.push(...mapEventRows(reconciliationEvents.rows));

    const stageEvents = await client.query(
      `SELECT type, data, created_at FROM (
         SELECT id, type, data, created_at FROM events
         WHERE run_id IS NULL
           AND type = 'capacity.stage-changed'
           AND data->>'runnerId' = $1
           AND created_at <= $2::timestamptz
         ORDER BY created_at DESC, id DESC
         LIMIT 50
       ) recent
       ORDER BY created_at ASC, id ASC`,
      [runnerId, periodEnd],
    );
    let startStage: CapacityStageFact | null = null;
    for (const row of stageEvents.rows) {
      const stage = stageFromData(row.data);
      if (!stage) continue;
      const at = toIso(row.created_at);
      if (at && at <= periodStart) startStage = { stage, at };
      if (at && at >= periodStart && at <= periodEnd)
        capacityStages.push({ stage, at });
    }
    if (startStage) capacityStages.unshift(startStage);

    const runnerResult = await client.query(
      "SELECT capacity_stage, stage_updated_at FROM runners WHERE id = $1",
      [runnerId],
    );
    const runnerRow = runnerResult.rows[0];
    const currentRaw = runnerRow?.capacity_stage;
    const stageUpdatedAt = toIso(runnerRow?.stage_updated_at);
    if (
      typeof currentRaw === "string" &&
      CAPACITY_STAGES.includes(currentRaw as CapacityStage) &&
      stageUpdatedAt !== null &&
      stageUpdatedAt <= periodEnd
    )
      capacityStages.push({
        stage: currentRaw as CapacityStage,
        at: stageUpdatedAt,
      });
  }

  const artifactsResult = await client.query(
    `SELECT count(*)::int AS count FROM artifacts
     WHERE run_id = $1::uuid
       AND kind IN ('report', 'run-summary')
       AND content IS NOT NULL
       AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
    [runRow.id],
  );
  return {
    events,
    capacityStages,
    artifactsVerified: artifactsResult.rows[0]?.count === 2,
  };
}

export async function classifyRunFailureForTransition(
  client: PoolClient,
  runRow: QueryResultRow,
  options: {
    status?: RunStatus;
    result?: Record<string, unknown> | null;
    error?: string | null;
    periodEnd?: string | Date | null;
  } = {},
): Promise<RunFailureClassification | null> {
  const status = (options.status ?? runRow.status) as RunStatus;
  if (!FAILURE_STATUSES.has(status)) return null;
  const requestedResult = isPlainObject(options.result)
    ? withoutFailureField(options.result)
    : null;
  const persistedResult = isPlainObject(runRow.result)
    ? withoutFailureField(runRow.result)
    : null;
  const classificationSource =
    options.result !== undefined ? requestedResult : persistedResult;
  const now = await dbNow(client);
  let periodEnd =
    toIso(options.periodEnd) ??
    toIso(runRow.finished_at) ??
    now;
  if (Date.parse(periodEnd) > Date.parse(now)) periodEnd = now;
  const periodStart =
    toIso(runRow.started_at) ?? toIso(runRow.created_at) ?? periodEnd;
  const gathered = await gatherEvidence(client, runRow, {
    periodStart,
    periodEnd,
  });
  const effectiveResult =
    options.result !== undefined ? options.result : runRow.result;
  return classifyRunFailure({
    status,
    result: classificationSource,
    error: options.error !== undefined ? options.error : runRow.error,
    events: gathered.events,
    capacityStages: gathered.capacityStages,
    verification: isPreExecutionBlock(
      isPlainObject(effectiveResult) ? effectiveResult : null,
      gathered.events,
    )
      ? null
      : {
          artifactsVerified: gathered.artifactsVerified,
          deliveryVerified: gathered.artifactsVerified ? null : false,
        },
    now,
  });
}

export async function insertFailureClassifiedEvent(
  client: PoolClient,
  runId: string,
  status: RunStatus,
  classification: RunFailureClassification,
): Promise<void> {
  await client.query(
    `INSERT INTO events (run_id, type, data, idempotency_key)
     VALUES ($1, 'run.failure-classified', $2, $3)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
    [
      runId,
      JSON.stringify({
        runId,
        status,
        category: classification.category,
        cause: classification.cause,
        functionalRegression: classification.functionalRegression,
        retryable: classification.retryable,
        fallback: classification.fallback,
        ...fallbackAuditFields(classification.fallbackTaxonomy),
        classification,
      }),
      `failure-classified:${runId}`,
    ],
  );
}

export async function applyRunFailureClassification(
  client: PoolClient,
  runRow: QueryResultRow,
  options: {
    status?: RunStatus;
    result?: Record<string, unknown> | null;
    error?: string | null;
    periodEnd?: string | Date | null;
  } = {},
): Promise<{
  classification: RunFailureClassification;
  result: Record<string, unknown>;
} | null> {
  const status = (options.status ?? runRow.status) as RunStatus;
  if (!FAILURE_STATUSES.has(status)) return null;
  const source = isPlainObject(options.result)
    ? options.result
    : isPlainObject(runRow.result)
      ? runRow.result
      : null;
  const base = source ? withoutFailureField(source) : {};
  const classification = await classifyRunFailureForTransition(
    client,
    runRow,
    { ...options, result: base },
  );
  if (!classification) return null;
  const merged = { ...base, failure: classification };
  await client.query(
    "UPDATE runs SET result = $2::jsonb WHERE id = $1::uuid",
    [runRow.id, JSON.stringify(merged)],
  );
  await insertFailureClassifiedEvent(client, runRow.id, status, classification);
  return { classification, result: merged };
}

export async function recordRunFailureClassification(
  client: PoolClient,
  updatedRow: QueryResultRow,
  options: { periodEnd?: string | Date | null } = {},
): Promise<{
  classification: RunFailureClassification;
  result: Record<string, unknown>;
} | null> {
  const status = updatedRow.status as RunStatus;
  if (!FAILURE_STATUSES.has(status)) return null;
  return applyRunFailureClassification(client, updatedRow, {
    status,
    result: isPlainObject(updatedRow.result) ? updatedRow.result : null,
    error: typeof updatedRow.error === "string" ? updatedRow.error : null,
    periodEnd: options.periodEnd,
  });
}

export async function queryFailureMetrics(
  client: Pool | PoolClient,
): Promise<FailureMetrics> {
  const result = await client.query(
    `SELECT result->'failure' AS failure FROM runs
     WHERE status IN ('failed', 'blocked')
       AND result->'failure' IS NOT NULL`,
  );
  const failures: RunFailureClassification[] = [];
  for (const row of result.rows) {
    const failure = failureClassificationFromResult({
      failure: row.failure,
    });
    if (failure) failures.push(failure);
  }
  return summarizeFailureMetrics(failures);
}
