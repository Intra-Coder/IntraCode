import crypto from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  DELIVERY_FLOW_DEFINITION_ID,
  RELIABILITY_DEFINITION_ID,
  computeDeliveryFlowMetrics,
  computeReliabilityMetrics,
  failureClassificationFromResult,
  isGitCommitSha,
  isPlainObject,
  validateMetricDefinitionContent,
  type AnyMetricDefinition,
  type AnyMetricDefinitionContent,
  type AnyMetricsResult,
  type AnyMetricValues,
  type DeliveryFlowInput,
  type DeliveryFlowMetricDefinition,
  type DeliveryFlowMetricsResult,
  type DeliveryFlowReviewRecord,
  type DeliveryFlowRunRecord,
  type DeliveryFlowScope,
  type DeliveryFlowScopeKind,
  type MetricDefinitionId,
  type ReliabilityInput,
  type ReliabilityMetricDefinition,
  type ReliabilityMetricsResult,
  type ReliabilityRunRecord,
} from "@software-factory/core";
import { toIsoTimestamp } from "./timestamps";

export type MetricDefinitionRecord = AnyMetricDefinition & {
  usedAt: string | null;
  createdAt: string;
};

export interface CreateMetricDefinitionInput {
  content: AnyMetricDefinitionContent;
  requestedVersion?: number | null;
}

export interface CreateMetricDefinitionResult {
  definition: MetricDefinitionRecord;
  created: boolean;
}

export interface MetricSnapshotRecord {
  id: string;
  definition: { id: string; version: number; hash: string };
  scope: DeliveryFlowScope;
  generatedAt: string;
  inputChecksum: string;
  summary: AnyMetricValues;
  result: AnyMetricsResult;
  createdAt: string;
}

export interface DeliveryFlowMetricQueryOptions {
  definitionId?: MetricDefinitionId;
  definitionVersion?: number;
  runId?: string;
  projectId?: string;
  missionId?: string;
  now?: Date | string;
}

export type ReliabilityMetricQueryOptions = DeliveryFlowMetricQueryOptions;
export type MetricSnapshotQueryOptions = DeliveryFlowMetricQueryOptions;

export interface ListMetricDefinitionsOptions {
  definitionId?: string;
  latest?: boolean;
  limit?: number;
}

export interface ListMetricSnapshotsOptions {
  definitionId?: string;
  scopeKind?: DeliveryFlowScopeKind;
  scopeId?: string;
  runId?: string;
  projectId?: string;
  missionId?: string;
  definitionVersion?: number;
  limit?: number;
}

function parseStoredContent(
  row: QueryResultRow,
): AnyMetricDefinitionContent {
  const validated = validateMetricDefinitionContent(row.content);
  if (!validated.ok) {
    throw new Error(
      `invalid stored metric definition: ${validated.errors.join("; ")}`,
    );
  }
  if (validated.content.id !== String(row.definition_id)) {
    throw new Error(
      `invalid stored metric definition: content id ${validated.content.id} does not match ${String(row.definition_id)}`,
    );
  }
  return validated.content;
}

export function rowToMetricDefinition(
  row: QueryResultRow,
): MetricDefinitionRecord {
  const content = parseStoredContent(row);
  return {
    ...content,
    id: String(row.definition_id),
    version: Number(row.version),
    hash: String(row.hash),
    usedAt: row.used_at ? toIsoTimestamp(row.used_at) : null,
    createdAt: toIsoTimestamp(row.created_at),
  } as MetricDefinitionRecord;
}

export function metricDefinitionRecordToModel(
  record: MetricDefinitionRecord,
): AnyMetricDefinition {
  return {
    id: record.id,
    version: record.version,
    hash: record.hash,
    title: record.title,
    description: record.description,
    formulas: record.formulas,
    parameters: record.parameters,
    aggregation: record.aggregation,
  } as AnyMetricDefinition;
}

function normalizeScope(value: unknown): DeliveryFlowScope {
  if (!isPlainObject(value)) return { kind: "global", id: null };
  const kind = value.kind;
  if (
    kind !== "global" &&
    kind !== "run" &&
    kind !== "project" &&
    kind !== "mission"
  ) {
    return { kind: "global", id: null };
  }
  if (kind === "global") return { kind, id: null };
  return {
    kind,
    id: typeof value.id === "string" && value.id.length > 0 ? value.id : null,
  };
}

export function rowToMetricSnapshot(
  row: QueryResultRow,
): MetricSnapshotRecord {
  const result = isPlainObject(row.result)
    ? (row.result as unknown as DeliveryFlowMetricsResult)
    : ({} as DeliveryFlowMetricsResult);
  const scope = normalizeScope({
    kind: row.scope_kind,
    id: row.scope_id ?? null,
  });
  return {
    id: String(row.id),
    definition: {
      id: String(row.definition_id),
      version: Number(row.definition_version),
      hash: String(row.definition_hash),
    },
    scope,
    generatedAt: toIsoTimestamp(row.generated_at),
    inputChecksum: String(row.input_checksum),
    summary: result.summary,
    result,
    createdAt: toIsoTimestamp(row.created_at),
  };
}

export async function listMetricDefinitionsFromPool(
  pool: Pool | PoolClient,
  options: ListMetricDefinitionsOptions = {},
): Promise<MetricDefinitionRecord[]> {
  const rawLimit = options.limit ?? 500;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), 1000)
    : 500;
  const params: unknown[] = [];
  let where = "";
  if (options.definitionId) {
    params.push(options.definitionId);
    where = `WHERE definition_id = $${params.length}`;
  }
  params.push(limit);
  const limitPlaceholder = `$${params.length}`;
  const result = options.latest
    ? await pool.query(
        `SELECT DISTINCT ON (definition_id) *
         FROM metric_definitions
         ${where}
         ORDER BY definition_id ASC, version DESC
         LIMIT ${limitPlaceholder}`,
        params,
      )
    : await pool.query(
        `SELECT * FROM metric_definitions
         ${where}
         ORDER BY definition_id ASC, version ASC
         LIMIT ${limitPlaceholder}`,
        params,
      );
  return result.rows.map(rowToMetricDefinition);
}

export async function getMetricDefinitionFromPool(
  pool: Pool | PoolClient,
  version?: number,
  definitionId: string = DELIVERY_FLOW_DEFINITION_ID,
): Promise<MetricDefinitionRecord | null> {
  if (version !== undefined) {
    const result = await pool.query(
      `SELECT * FROM metric_definitions
       WHERE definition_id = $1 AND version = $2`,
      [definitionId, version],
    );
    return result.rows[0] ? rowToMetricDefinition(result.rows[0]) : null;
  }
  const result = await pool.query(
    `SELECT * FROM metric_definitions
     WHERE definition_id = $1
     ORDER BY version DESC
     LIMIT 1`,
    [definitionId],
  );
  return result.rows[0] ? rowToMetricDefinition(result.rows[0]) : null;
}

export async function markMetricDefinitionUsedInPool(
  pool: Pool | PoolClient,
  version: number,
  definitionId: string = DELIVERY_FLOW_DEFINITION_ID,
): Promise<MetricDefinitionRecord | null> {
  const result = await pool.query(
    `UPDATE metric_definitions
     SET used_at = COALESCE(used_at, now())
     WHERE definition_id = $1 AND version = $2
     RETURNING *`,
    [definitionId, version],
  );
  return result.rows[0] ? rowToMetricDefinition(result.rows[0]) : null;
}

function terminalStatus(status: string): boolean {
  return (
    status === "blocked" ||
    status === "succeeded" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "expired"
  );
}

function expectedEvaluatedCommitFromRow(row: QueryResultRow): string | null {
  const result = isPlainObject(row.result) ? row.result : {};
  const codeDelivery = isPlainObject(result.codeDelivery)
    ? result.codeDelivery
    : null;
  const resultPublication = isPlainObject(result.publication)
    ? result.publication
    : null;
  for (const candidate of [
    row.publication_commit_sha,
    resultPublication?.commitSha,
    codeDelivery?.commitSha,
    result.commitSha,
  ]) {
    if (isGitCommitSha(candidate)) return candidate.trim();
  }
  return null;
}

function reviewEventRecord(
  event: QueryResultRow,
): DeliveryFlowReviewRecord | null {
  const data = isPlainObject(event.data) ? event.data : {};
  const verdict = data.verdict;
  if (verdict !== "approved" && verdict !== "findings") return null;
  const reviewedRunId =
    typeof data.reviewedRunId === "string" && data.reviewedRunId.trim()
      ? data.reviewedRunId.trim()
      : typeof data.deliveryRunId === "string" && data.deliveryRunId.trim()
        ? data.deliveryRunId.trim()
        : typeof data.sourceRunId === "string" && data.sourceRunId.trim()
          ? data.sourceRunId.trim()
          : typeof event.run_id === "string"
            ? event.run_id
            : undefined;
  return {
    reviewId:
      typeof data.reviewId === "string" && data.reviewId.trim()
        ? data.reviewId.trim()
        : typeof event.id !== "undefined"
          ? `event:${String(event.id)}`
          : undefined,
    ...(reviewedRunId ? { reviewedRunId } : {}),
    verdict,
    at: toIsoTimestamp(event.created_at),
  };
}

export async function loadDeliveryFlowInputFromPool(
  pool: Pool | PoolClient,
  filters: {
    runId?: string;
    projectId?: string;
    missionId?: string;
    createdAfter?: string;
  } = {},
): Promise<DeliveryFlowInput> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filters.runId) {
    params.push(filters.runId);
    conditions.push(`r.id::text = $${params.length}`);
  }
  if (filters.projectId) {
    params.push(filters.projectId);
    conditions.push(`r.project_id = $${params.length}`);
  }
  if (filters.missionId) {
    params.push(filters.missionId);
    conditions.push(`r.mission_id = $${params.length}`);
  }
  if (filters.createdAfter) {
    params.push(filters.createdAfter);
    conditions.push(`r.created_at >= $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const runRows = await pool.query(
    `SELECT r.id, r.project_id, r.mission_id, r.task, r.ticket_ref, r.status,
            r.created_at, r.started_at, r.finished_at, r.previous_run_id,
            r.result,
            pub.commit_sha AS publication_commit_sha,
            ep.status AS environment_publication_status,
            ep.evaluated_commit AS environment_publication_commit,
            ep.created_at AS environment_publication_created_at,
            COALESCE(cardinality(r.attempts), 0)::int AS attempts,
            EXISTS (
              SELECT 1 FROM run_proofs p
              WHERE p.run_id = r.id AND p.kind = 'delivery'
            ) AS has_delivery_proof
     FROM runs r
     LEFT JOIN run_publications pub ON pub.run_id = r.id
     LEFT JOIN run_environment_publications ep ON ep.run_id = r.id
     ${where}
     ORDER BY r.created_at ASC, r.id ASC`,
    params,
  );
  const runRowsById = new Map<string, QueryResultRow>();
  for (const row of runRows.rows) runRowsById.set(String(row.id), row);
  const eventsByRunId = new Map<string, QueryResultRow[]>();
  if (runRowsById.size > 0) {
    const eventRows = await pool.query(
      `SELECT id, run_id, type, data, created_at
       FROM events
       WHERE run_id::text = ANY($1::text[])
         AND type IN (
           'acceptance.granted',
           'integration.granted',
           'publication.granted',
           'review.recorded',
           'review.verdict'
         )
       ORDER BY created_at ASC, id ASC`,
      [[...runRowsById.keys()]],
    );
    for (const event of eventRows.rows) {
      const runId = String(event.run_id);
      const list = eventsByRunId.get(runId) ?? [];
      list.push(event);
      eventsByRunId.set(runId, list);
    }
  }
  const reviews: DeliveryFlowReviewRecord[] = [];
  const runs: DeliveryFlowRunRecord[] = [];
  for (const row of runRows.rows) {
    const runId = String(row.id);
    const status = String(row.status);
    const events = eventsByRunId.get(runId) ?? [];
    const expectedCommit = expectedEvaluatedCommitFromRow(row);
    const persisted =
      row.has_delivery_proof === true && status === "succeeded";
    let acceptedAt: string | null = null;
    let integratedAt: string | null = null;
    let publishedAt: string | null = null;
    const matchesExpectedCommit = (commit: unknown): boolean => {
      const value = typeof commit === "string" ? commit.trim() : "";
      if (!value) return false;
      return expectedCommit === null ? true : value === expectedCommit;
    };
    if (
      persisted &&
      row.environment_publication_status === "published" &&
      matchesExpectedCommit(row.environment_publication_commit)
    ) {
      publishedAt = row.environment_publication_created_at
        ? toIsoTimestamp(row.environment_publication_created_at)
        : new Date(0).toISOString();
    }
    for (const event of events) {
      if (event.type === "acceptance.granted" && acceptedAt === null) {
        acceptedAt = toIsoTimestamp(event.created_at);
      }
      if (event.type === "integration.granted" && integratedAt === null) {
        integratedAt = toIsoTimestamp(event.created_at);
      }
      if (event.type === "publication.granted" && !publishedAt && persisted) {
        const data = isPlainObject(event.data) ? event.data : {};
        if (matchesExpectedCommit(data.evaluatedCommit)) {
          publishedAt = toIsoTimestamp(event.created_at);
        }
      }
      if (event.type === "review.recorded" || event.type === "review.verdict") {
        const review = reviewEventRecord(event);
        if (review) reviews.push(review);
      }
    }
    const acceptanceState = publishedAt
      ? "delivery-published"
      : acceptedAt
        ? "delivery-accepted"
        : integratedAt
          ? "delivery-integrated"
          : persisted
            ? "delivery-persisted"
            : terminalStatus(status)
              ? "run-closed"
              : null;
    runs.push({
      runId,
      projectId: String(row.project_id),
      missionId:
        typeof row.mission_id === "string" && row.mission_id.length > 0
          ? row.mission_id
          : null,
      task: typeof row.task === "string" ? row.task : null,
      ticketRef: typeof row.ticket_ref === "string" ? row.ticket_ref : null,
      status,
      createdAt: toIsoTimestamp(row.created_at),
      startedAt: row.started_at ? toIsoTimestamp(row.started_at) : null,
      finishedAt: row.finished_at ? toIsoTimestamp(row.finished_at) : null,
      attempts: Number(row.attempts ?? 0),
      previousRunId:
        typeof row.previous_run_id === "string"
          ? row.previous_run_id
          : null,
      acceptanceState,
      acceptedAt,
      integratedAt,
      deliveryPersistedAt:
        status === "succeeded" && row.finished_at
          ? toIsoTimestamp(row.finished_at)
          : null,
    });
  }
  return { runs, reviews };
}

export async function loadReliabilityInputFromPool(
  pool: Pool | PoolClient,
  filters: {
    runId?: string;
    projectId?: string;
    missionId?: string;
  } = {},
): Promise<ReliabilityInput> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filters.runId) {
    params.push(filters.runId);
    conditions.push(`r.id::text = $${params.length}`);
  }
  if (filters.projectId) {
    params.push(filters.projectId);
    conditions.push(`r.project_id = $${params.length}`);
  }
  if (filters.missionId) {
    params.push(filters.missionId);
    conditions.push(`r.mission_id = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = await pool.query(
    `SELECT r.id, r.project_id, r.mission_id, r.task, r.ticket_ref, r.status,
            r.created_at, r.result->'failure' AS failure
     FROM runs r
     ${where}
     ORDER BY r.created_at ASC, r.id ASC`,
    params,
  );
  const runs: ReliabilityRunRecord[] = [];
  for (const row of rows.rows) {
    const classification = failureClassificationFromResult({
      failure: row.failure,
    });
    runs.push({
      runId: String(row.id),
      projectId: String(row.project_id),
      missionId:
        typeof row.mission_id === "string" && row.mission_id.length > 0
          ? row.mission_id
          : null,
      task: typeof row.task === "string" ? row.task : null,
      ticketRef: typeof row.ticket_ref === "string" ? row.ticket_ref : null,
      status: typeof row.status === "string" ? row.status : null,
      createdAt: toIsoTimestamp(row.created_at),
      failure: classification
        ? {
            category: classification.category,
            cause: classification.cause,
            functionalRegression: classification.functionalRegression,
          }
        : null,
    });
  }
  return { runs };
}

export async function insertMetricSnapshotInTransaction(
  client: PoolClient,
  input: {
    definition: AnyMetricDefinition;
    scope: DeliveryFlowScope;
    generatedAt: string;
    inputChecksum: string;
    result: AnyMetricsResult;
  },
): Promise<MetricSnapshotRecord> {
  const inserted = await client.query(
    `INSERT INTO metric_snapshots
      (id, definition_id, definition_version, definition_hash, scope_kind,
       scope_id, generated_at, input_checksum, result)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
     RETURNING *`,
    [
      crypto.randomUUID(),
      input.definition.id,
      input.definition.version,
      input.definition.hash,
      input.scope.kind,
      input.scope.id,
      input.generatedAt,
      input.inputChecksum,
      JSON.stringify(input.result),
    ],
  );
  return rowToMetricSnapshot(inserted.rows[0]);
}

export async function listMetricSnapshotsFromPool(
  pool: Pool | PoolClient,
  options: ListMetricSnapshotsOptions = {},
): Promise<MetricSnapshotRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.definitionId) {
    params.push(options.definitionId);
    conditions.push(`definition_id = $${params.length}`);
  }
  if (options.scopeKind) {
    params.push(options.scopeKind);
    conditions.push(`scope_kind = $${params.length}`);
  }
  if (options.scopeId) {
    params.push(options.scopeId);
    conditions.push(`scope_id = $${params.length}`);
  }
  if (options.runId) {
    params.push("run");
    conditions.push(`scope_kind = $${params.length}`);
    params.push(options.runId);
    conditions.push(`scope_id = $${params.length}`);
  }
  if (options.projectId) {
    params.push("project");
    conditions.push(`scope_kind = $${params.length}`);
    params.push(options.projectId);
    conditions.push(`scope_id = $${params.length}`);
  }
  if (options.missionId) {
    params.push("mission");
    conditions.push(`scope_kind = $${params.length}`);
    params.push(options.missionId);
    conditions.push(`scope_id = $${params.length}`);
  }
  if (options.definitionVersion !== undefined) {
    params.push(options.definitionVersion);
    conditions.push(`definition_version = $${params.length}`);
  }
  const rawLimit = options.limit ?? 200;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), 1000)
    : 200;
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT * FROM metric_snapshots
     ${where}
     ORDER BY created_at DESC, id DESC
     LIMIT $${params.length}`,
    params,
  );
  return result.rows.map(rowToMetricSnapshot);
}

export async function getMetricSnapshotFromPool(
  pool: Pool | PoolClient,
  id: string,
): Promise<MetricSnapshotRecord | null> {
  const result = await pool.query(
    "SELECT * FROM metric_snapshots WHERE id::text = $1",
    [id],
  );
  return result.rows[0] ? rowToMetricSnapshot(result.rows[0]) : null;
}

export function scopeForMetricFilters(filters: {
  runId?: string;
  projectId?: string;
  missionId?: string;
}): DeliveryFlowScope {
  if (filters.runId) return { kind: "run", id: filters.runId };
  if (filters.missionId) return { kind: "mission", id: filters.missionId };
  if (filters.projectId) return { kind: "project", id: filters.projectId };
  return { kind: "global", id: null };
}

export function computeMetricsForDefinition(
  input: DeliveryFlowInput,
  definition: DeliveryFlowMetricDefinition,
  scope: DeliveryFlowScope,
  now?: Date | string,
): DeliveryFlowMetricsResult {
  return computeDeliveryFlowMetrics(input, { definition, scope, now });
}

export function computeReliabilityMetricsForDefinition(
  input: ReliabilityInput,
  definition: ReliabilityMetricDefinition,
  scope: DeliveryFlowScope,
  now?: Date | string,
): ReliabilityMetricsResult {
  return computeReliabilityMetrics(input, { definition, scope, now });
}
