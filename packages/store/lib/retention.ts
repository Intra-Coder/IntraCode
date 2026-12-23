import crypto from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import {
  RETENTION_ITEM_KINDS,
  evaluateRetentionItem,
  isPlainObject,
  resolveRetentionPolicy,
  type RetentionEvaluation,
  type RetentionItemKind,
  type RetentionLifecycle,
} from "@software-factory/core";

export interface RetentionCleanupRecord {
  id: string;
  itemKind: RetentionItemKind;
  itemId: string;
  projectId: string | null;
  runId: string | null;
  runnerId: string | null;
  reason: string;
  freedBytes: number;
  details: Record<string, unknown>;
  cleanedAt: string;
}

export interface RetentionLocalItemRecord {
  runnerId: string;
  itemId: string;
  itemKind: RetentionItemKind;
  projectId: string | null;
  runId: string | null;
  owner: "factory" | "unknown";
  shared: boolean;
  status: string;
  expired: boolean;
  protected: boolean;
  approximateBytes: number;
  freedBytes: number;
  ttlSeconds: number | null;
  ageSeconds: number | null;
  createdAt: string | null;
  reasons: string[];
  reportedAt: string;
}

export interface RetentionArtifactRecord {
  id: string;
  runId: string;
  projectId: string;
  kind: string;
  checksum: string | null;
  createdAt: string;
  bytes: number;
  verified: boolean;
}

export interface RetentionGrantEventRecord {
  runId: string;
  type: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface RetentionLocalReportItemInput {
  itemId: string;
  itemKind: RetentionItemKind;
  projectId?: string | null;
  runId?: string | null;
  owner?: "factory" | "unknown";
  shared?: boolean;
  status: string;
  expired: boolean;
  protected: boolean;
  approximateBytes?: number;
  freedBytes?: number;
  ttlSeconds?: number | null;
  ageSeconds?: number | null;
  createdAt?: string | null;
  reasons?: string[];
  reason?: string | null;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return String(value);
}

function toIsoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

function asRetentionKind(value: unknown): RetentionItemKind {
  return typeof value === "string" &&
    (RETENTION_ITEM_KINDS as readonly string[]).includes(value)
    ? (value as RetentionItemKind)
    : "artifact";
}

function asNonNegativeNumber(value: unknown): number {
  const raw = typeof value === "string" ? Number(value) : value;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0
    ? raw
    : 0;
}

function asFiniteOrNull(value: unknown): number | null {
  const raw = typeof value === "string" ? Number(value) : value;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

export function rowToRetentionCleanup(
  row: QueryResultRow,
): RetentionCleanupRecord {
  return {
    id: String(row.id),
    itemKind: asRetentionKind(row.item_kind),
    itemId: String(row.item_id),
    projectId: typeof row.project_id === "string" ? row.project_id : null,
    runId: typeof row.run_id === "string" ? row.run_id : null,
    runnerId: typeof row.runner_id === "string" ? row.runner_id : null,
    reason: String(row.reason),
    freedBytes: asNonNegativeNumber(row.freed_bytes),
    details: isPlainObject(row.details) ? row.details : {},
    cleanedAt: toIso(row.cleaned_at),
  };
}

export function rowToRetentionLocalItem(
  row: QueryResultRow,
): RetentionLocalItemRecord {
  return {
    runnerId: String(row.runner_id),
    itemId: String(row.item_id),
    itemKind: asRetentionKind(row.item_kind),
    projectId: typeof row.project_id === "string" ? row.project_id : null,
    runId: typeof row.run_id === "string" ? row.run_id : null,
    owner: row.owner === "unknown" ? "unknown" : "factory",
    shared: row.shared === true,
    status: String(row.status),
    expired: row.expired === true,
    protected: row.protected === true,
    approximateBytes: asNonNegativeNumber(row.approximate_bytes),
    freedBytes: asNonNegativeNumber(row.freed_bytes),
    ttlSeconds: asFiniteOrNull(row.ttl_seconds),
    ageSeconds: asFiniteOrNull(row.age_seconds),
    createdAt: toIsoOrNull(row.item_created_at),
    reasons: Array.isArray(row.reasons)
      ? row.reasons.filter((entry): entry is string => typeof entry === "string")
      : [],
    reportedAt: toIso(row.reported_at),
  };
}

export function rowToRetentionArtifact(
  row: QueryResultRow,
): RetentionArtifactRecord {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    projectId: String(row.project_id),
    kind: String(row.kind),
    checksum: typeof row.checksum === "string" ? row.checksum : null,
    createdAt: toIso(row.created_at),
    bytes: asNonNegativeNumber(row.bytes),
    verified: row.verified === true,
  };
}

export function rowToRetentionGrantEvent(
  row: QueryResultRow,
): RetentionGrantEventRecord {
  return {
    runId: String(row.run_id),
    type: String(row.type),
    data: isPlainObject(row.data) ? row.data : {},
    createdAt: toIso(row.created_at),
  };
}

async function insertRetentionEvent(
  client: Pick<PoolClient, "query">,
  input: {
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey: string;
  },
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO events (run_id, type, data, idempotency_key)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [input.runId, input.type, input.data, input.idempotencyKey],
  );
  return result.rows.length > 0;
}

export async function recordRetentionExpirationCheckedInTransaction(
  client: Pick<PoolClient, "query">,
  input: {
    projectId: string | null;
    runId: string | null;
    itemKind: RetentionItemKind;
    itemId: string;
    ttlSeconds: number;
    ageSeconds: number | null;
    expiresAt?: string | null;
    reason: string;
    runnerId?: string | null;
  },
): Promise<boolean> {
  if (input.runId && !input.runnerId) {
    const runResult = await client.query(
      "SELECT * FROM runs WHERE id = $1::uuid FOR UPDATE",
      [input.runId],
    );
    const runRow = runResult.rows?.[0];
    if (!runRow) return false;
    let createdAt: string | null = null;
    let bytes = 0;
    if (input.itemKind === "run-result") {
      createdAt = toIsoOrNull(runRow.finished_at ?? runRow.created_at);
      bytes =
        runRow.result === null || runRow.result === undefined
          ? 0
          : Buffer.byteLength(JSON.stringify(runRow.result) ?? "", "utf8");
    } else if (input.itemKind === "artifact") {
      const artifact = await client.query(
        `SELECT created_at, octet_length(content)::bigint AS bytes
         FROM artifacts WHERE id = $1 AND run_id = $2::uuid AND content IS NOT NULL`,
        [input.itemId, input.runId],
      );
      const row = artifact.rows?.[0];
      if (!row) return false;
      createdAt = toIsoOrNull(row.created_at);
      bytes = asNonNegativeNumber(row.bytes);
    } else {
      return recordRetentionExpirationInTransaction(client, input);
    }
    const evaluation = await evaluateRetentionCleanupInTransaction(
      client,
      runRow,
      {
        kind: input.itemKind,
        createdAt,
        approximateBytes: bytes,
      },
    );
    if (evaluation.protected || !evaluation.expired) return false;
  }
  return recordRetentionExpirationInTransaction(client, input);
}

export async function recordRetentionExpirationInTransaction(
  client: Pick<PoolClient, "query">,
  input: {
    projectId: string | null;
    runId: string | null;
    itemKind: RetentionItemKind;
    itemId: string;
    ttlSeconds: number;
    ageSeconds: number | null;
    expiresAt?: string | null;
    reason: string;
    runnerId?: string | null;
  },
): Promise<boolean> {
  return insertRetentionEvent(client, {
    runId: input.runId,
    type: "retention.expired",
    data: {
      itemId: input.itemId,
      kind: input.itemKind,
      projectId: input.projectId,
      runId: input.runId,
      ttlSeconds: input.ttlSeconds,
      ageSeconds: input.ageSeconds,
      expiresAt: input.expiresAt ?? null,
      reason: input.reason,
      ...(input.runnerId ? { runnerId: input.runnerId } : {}),
    },
    idempotencyKey: `retention:expired:${input.itemKind}:${input.itemId}${
      input.runnerId ? `:${input.runnerId}` : ""
    }`,
  });
}

async function dbNowDate(client: Pick<PoolClient, "query">): Promise<Date> {
  const result = await client.query("SELECT now() AS now");
  const raw = result.rows?.[0]?.now;
  const iso = toIso(raw);
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

interface RetentionProtectionState {
  lifecycle: RetentionLifecycle;
  deliveryPersisted: boolean;
}

const ACTIVE_PROTECTION_STATUSES = new Set(["queued", "assigned", "running"]);

async function loadRetentionProtectionState(
  client: Pick<PoolClient, "query">,
  runRow: QueryResultRow,
): Promise<RetentionProtectionState> {
  const runId = String(runRow.id);
  const projectId = String(runRow.project_id);
  const status = String(runRow.status);
  const [pendingReviews, pendingReworks, activeIntegration, grants, proofs, verifiedArtifacts] =
    await Promise.all([
      client.query(
        `SELECT 1 FROM run_reviews rr
         LEFT JOIN runs worker ON worker.id = rr.review_run_id
         WHERE (rr.review_run_id = $1::uuid OR rr.source_run_id = $1::uuid)
           AND (rr.status = 'scheduled' OR worker.status IN ('queued','assigned','running'))
         LIMIT 1`,
        [runId],
      ),
      client.query(
        `SELECT 1 FROM run_reworks rw
         LEFT JOIN runs worker ON worker.id = rw.rework_run_id
         WHERE ($1::uuid IN (rw.source_run_id, rw.review_run_id, rw.branch_owner_run_id)
                OR rw.rework_run_id = $1::uuid)
           AND (rw.status = 'scheduled' OR worker.status IN ('queued','assigned','running'))
         LIMIT 1`,
        [runId],
      ),
      client.query(
        `SELECT 1 FROM runs
         WHERE project_id = $1
           AND task = 'integration-validation'
           AND status IN ('queued','assigned','running')
         LIMIT 1`,
        [projectId],
      ),
      client.query(
        `SELECT type, data FROM events
         WHERE run_id = $1::uuid
           AND type IN ('acceptance.granted','integration.granted')`,
        [runId],
      ),
      client.query("SELECT kind FROM run_proofs WHERE run_id = $1::uuid", [
        runId,
      ]),
      client.query(
        `SELECT kind FROM artifacts
         WHERE run_id = $1::uuid
           AND content IS NOT NULL
           AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')
           AND kind IN ('report', 'run-summary')`,
        [runId],
      ),
    ]);
  const accepted = grants.rows.some((row) => row.type === "acceptance.granted");
  const integrationGranted = grants.rows.some(
    (row) => row.type === "integration.granted",
  );
  let lifecycle: RetentionLifecycle;
  if (ACTIVE_PROTECTION_STATUSES.has(status)) lifecycle = "active";
  else if (pendingReviews.rows.length > 0 || pendingReworks.rows.length > 0)
    lifecycle = "in-review";
  else if (activeIntegration.rows.length > 0 || (integrationGranted && !accepted))
    lifecycle = "in-integration";
  else if (accepted) lifecycle = "accepted";
  else if (["blocked", "succeeded", "failed", "cancelled", "expired"].includes(status))
    lifecycle = "terminal";
  else lifecycle = "unknown";
  const proofKinds = new Set(proofs.rows.map((row) => String(row.kind)));
  const artifactKinds = new Set(
    verifiedArtifacts.rows.map((row) => String(row.kind)),
  );
  const deliveryPersisted =
    accepted ||
    proofKinds.has("delivery") ||
    (status === "succeeded" &&
      artifactKinds.has("report") &&
      artifactKinds.has("run-summary"));
  return { lifecycle, deliveryPersisted };
}

async function evaluateRetentionCleanupInTransaction(
  client: Pick<PoolClient, "query">,
  runRow: QueryResultRow,
  input: {
    kind: RetentionItemKind;
    createdAt: string | null;
    approximateBytes: number;
  },
): Promise<RetentionEvaluation> {
  const project = await client.query(
    "SELECT policy FROM projects WHERE id = $1",
    [runRow.project_id],
  );
  const policy = resolveRetentionPolicy(project.rows[0]?.policy);
  const state = await loadRetentionProtectionState(client, runRow);
  const now = await dbNowDate(client);
  const activeConsumers =
    state.lifecycle === "active" ||
    state.lifecycle === "in-review" ||
    state.lifecycle === "in-integration"
      ? 1
      : 0;
  return evaluateRetentionItem(
    {
      id: String(runRow.id),
      kind: input.kind,
      runId: String(runRow.id),
      owner: "factory",
      shared: false,
      createdAt: input.createdAt,
      activeConsumers,
      lifecycle: state.lifecycle,
      deliveryPersisted: state.deliveryPersisted,
      changesPresent: false,
      approximateBytes: input.approximateBytes,
    },
    policy,
    { now },
  );
}

function cleanupIsStillAuthorized(evaluation: RetentionEvaluation): boolean {
  return evaluation.status === "expirable" && evaluation.cleanupCandidate;
}

export async function cleanRetentionArtifactInTransaction(
  client: PoolClient,
  input: {
    artifactId: string;
    projectId: string;
    runId: string;
    reason: string;
  },
): Promise<{ cleaned: boolean; freedBytes: number; record: RetentionCleanupRecord | null }> {
  const selected = await client.query(
    `SELECT id, run_id, created_at, octet_length(content)::bigint AS bytes
     FROM artifacts
     WHERE id = $1 AND content IS NOT NULL
     FOR UPDATE`,
    [input.artifactId],
  );
  const row = selected.rows[0];
  if (!row) {
    return { cleaned: false, freedBytes: 0, record: null };
  }
  const runResult = await client.query(
    "SELECT * FROM runs WHERE id = $1::uuid FOR UPDATE",
    [row.run_id],
  );
  const runRow = runResult.rows[0];
  if (!runRow) return { cleaned: false, freedBytes: 0, record: null };
  const evaluation = await evaluateRetentionCleanupInTransaction(
    client,
    runRow,
    {
      kind: "artifact",
      createdAt: toIsoOrNull(row.created_at),
      approximateBytes: asNonNegativeNumber(row.bytes),
    },
  );
  if (!cleanupIsStillAuthorized(evaluation)) {
    return { cleaned: false, freedBytes: 0, record: null };
  }
  const freedBytes = asNonNegativeNumber(row.bytes);
  const inserted = await client.query(
    `INSERT INTO retention_cleanups
      (id, item_kind, item_id, project_id, run_id, reason, freed_bytes, details)
     VALUES ($1, 'artifact', $2, $3, $4, $5, $6, $7::jsonb)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [
      crypto.randomUUID(),
      input.artifactId,
      input.projectId,
      input.runId,
      input.reason,
      freedBytes,
      JSON.stringify({ artifactId: input.artifactId, runId: input.runId }),
    ],
  );
  if (!inserted.rows[0]) {
    // The cleanup was already recorded (crash/retry): clear remaining content
    // without duplicating records or events.
    await client.query("UPDATE artifacts SET content = NULL WHERE id = $1", [
      input.artifactId,
    ]);
    return { cleaned: false, freedBytes: 0, record: null };
  }
  await client.query("UPDATE artifacts SET content = NULL WHERE id = $1", [
    input.artifactId,
  ]);
  const record = rowToRetentionCleanup(inserted.rows[0]);
  await insertRetentionEvent(client, {
    runId: input.runId,
    type: "retention.cleaned",
    data: {
      itemId: record.itemId,
      kind: "artifact",
      projectId: input.projectId,
      runId: input.runId,
      reason: record.reason,
      freedBytes: record.freedBytes,
    },
    idempotencyKey: `retention:cleaned:artifact:${record.itemId}`,
  });
  return { cleaned: true, freedBytes, record };
}

export async function cleanRetentionRunResultInTransaction(
  client: PoolClient,
  input: { runId: string; projectId: string; reason: string },
): Promise<{ cleaned: boolean; freedBytes: number; record: RetentionCleanupRecord | null }> {
  const selected = await client.query(
    `SELECT id, project_id, status, result, created_at, finished_at,
            octet_length(result::text)::bigint AS total_bytes,
            CASE WHEN jsonb_typeof(result) = 'object' AND result ? 'failure'
                 THEN octet_length(jsonb_build_object('failure', result->'failure')::text)::bigint
                 ELSE 0 END AS preserved_bytes,
            (jsonb_typeof(result) = 'object' AND result ? 'failure'
              AND (SELECT count(*) FROM jsonb_object_keys(result)) = 1) AS already_cleaned
     FROM runs
     WHERE id = $1 AND result IS NOT NULL
     FOR UPDATE`,
    [input.runId],
  );
  const row = selected.rows[0];
  if (!row || row.already_cleaned === true) {
    return { cleaned: false, freedBytes: 0, record: null };
  }
  const evaluation = await evaluateRetentionCleanupInTransaction(
    client,
    row,
    {
      kind: "run-result",
      createdAt: toIsoOrNull(row.finished_at ?? row.created_at),
      approximateBytes: Math.max(
        0,
        asNonNegativeNumber(row.total_bytes) -
          asNonNegativeNumber(row.preserved_bytes),
      ),
    },
  );
  if (!cleanupIsStillAuthorized(evaluation)) {
    return { cleaned: false, freedBytes: 0, record: null };
  }
  const freedBytes = Math.max(
    0,
    asNonNegativeNumber(row.total_bytes) -
      asNonNegativeNumber(row.preserved_bytes),
  );
  const clearPayload = () =>
    client.query(
      `UPDATE runs
       SET result = CASE
         WHEN jsonb_typeof(result) = 'object' AND result ? 'failure'
           THEN jsonb_build_object('failure', result->'failure')
         ELSE NULL END
       WHERE id = $1`,
      [input.runId],
    );
  const inserted = await client.query(
    `INSERT INTO retention_cleanups
      (id, item_kind, item_id, project_id, run_id, reason, freed_bytes, details)
     VALUES ($1, 'run-result', $2, $3, $4, $5, $6, $7::jsonb)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [
      crypto.randomUUID(),
      input.runId,
      input.projectId,
      input.runId,
      input.reason,
      freedBytes,
      JSON.stringify({
        runId: input.runId,
        preservedFailure: row.result && typeof row.result === "object"
          ? Object.prototype.hasOwnProperty.call(row.result, "failure")
          : false,
      }),
    ],
  );
  if (!inserted.rows[0]) {
    await clearPayload();
    return { cleaned: false, freedBytes: 0, record: null };
  }
  await clearPayload();
  const record = rowToRetentionCleanup(inserted.rows[0]);
  await insertRetentionEvent(client, {
    runId: input.runId,
    type: "retention.cleaned",
    data: {
      itemId: record.itemId,
      kind: "run-result",
      projectId: input.projectId,
      runId: input.runId,
      reason: record.reason,
      freedBytes: record.freedBytes,
    },
    idempotencyKey: `retention:cleaned:run-result:${record.itemId}`,
  });
  return { cleaned: true, freedBytes, record };
}

export async function applyRetentionLocalReportInTransaction(
  client: PoolClient,
  input: {
    runnerId: string;
    items: RetentionLocalReportItemInput[];
    reportedAt?: Date;
  },
): Promise<{
  recorded: number;
  cleaned: RetentionCleanupRecord[];
  expiredEvents: number;
}> {
  await client.query("DELETE FROM retention_local_items WHERE runner_id = $1", [
    input.runnerId,
  ]);
  const reportedAt = input.reportedAt ?? new Date();
  const cleaned: RetentionCleanupRecord[] = [];
  let expiredEvents = 0;
  for (const item of input.items) {
    await client.query(
      `INSERT INTO retention_local_items
        (runner_id, item_id, item_kind, project_id, run_id, owner, shared, status, expired, protected,
         approximate_bytes, freed_bytes, ttl_seconds, age_seconds, item_created_at,
         reasons, reported_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17)`,
      [
        input.runnerId,
        item.itemId,
        item.itemKind,
        item.projectId ?? null,
        item.runId ?? null,
        item.owner === "unknown" ? "unknown" : "factory",
        item.shared === true,
        item.status,
        item.expired,
        item.protected,
        asNonNegativeNumber(item.approximateBytes),
        asNonNegativeNumber(item.freedBytes),
        item.ttlSeconds ?? null,
        item.ageSeconds ?? null,
        item.createdAt ?? null,
        JSON.stringify(item.reasons ?? []),
        reportedAt,
      ],
    );
    const freedBytes = asNonNegativeNumber(item.freedBytes);
    if (item.status === "cleaned" || freedBytes > 0) {
      const reason =
        (typeof item.reason === "string" && item.reason.trim()) ||
        item.reasons?.[0] ||
        "retention expired; cleanup completed";
      const inserted = await client.query(
        `INSERT INTO retention_cleanups
          (id, item_kind, item_id, project_id, run_id, runner_id, reason, freed_bytes, details)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
         ON CONFLICT DO NOTHING
         RETURNING *`,
        [
          crypto.randomUUID(),
          item.itemKind,
          item.itemId,
          item.projectId ?? null,
          item.runId ?? null,
          input.runnerId,
          reason,
          freedBytes,
          JSON.stringify({ runnerId: input.runnerId }),
        ],
      );
      if (inserted.rows[0]) {
        const record = rowToRetentionCleanup(inserted.rows[0]);
        cleaned.push(record);
        await insertRetentionEvent(client, {
          runId: record.runId,
          type: "retention.cleaned",
          data: {
            itemId: record.itemId,
            kind: record.itemKind,
            projectId: record.projectId,
            runId: record.runId,
            runnerId: input.runnerId,
            reason: record.reason,
            freedBytes: record.freedBytes,
          },
          idempotencyKey: `retention:cleaned:${record.itemKind}:${record.itemId}:${input.runnerId}`,
        });
      }
    }
    if (item.expired) {
      const inserted = await recordRetentionExpirationInTransaction(client, {
        projectId: item.projectId ?? null,
        runId: item.runId ?? null,
        itemKind: item.itemKind,
        itemId: item.itemId,
        ttlSeconds: item.ttlSeconds ?? 0,
        ageSeconds: item.ageSeconds ?? null,
        reason:
          (typeof item.reason === "string" && item.reason.trim()) ||
          item.reasons?.[0] ||
          "retention expired",
        runnerId: input.runnerId,
      });
      if (inserted) expiredEvents += 1;
    }
  }
  return { recorded: input.items.length, cleaned, expiredEvents };
}
