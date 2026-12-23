import type { PoolClient, QueryResultRow } from "pg";
import {
  CAPACITY_STAGES,
  DEFAULT_CAPACITY_POLICY,
  DEFAULT_HEARTBEAT_TTL_MS,
  DEFAULT_OFFER_TTL_MS,
  RUN_CONTEXT_KIND,
  TASK_KINDS,
  evaluateHeartbeatHealth,
  evaluateOrphanReassignment,
  isPlainObject,
  normalizeManifestReports,
  normalizeSharedResources,
  planCapacityReconciliation,
  planOfferReconciliation,
  planResourceReconciliation,
  resolveCapacityReservationTtlMs,
  resolveReassignmentPolicy,
  resolveResourceTtlMs,
  resourceConflictReason,
  runContextChecksum,
  selectRunnerFallbackExecution,
  selectRunnerForRun,
  selectionDecisionEventData,
  serializeRunContext,
  sharedResourceScope,
  validateResourceKeysForRun,
  verifyRunContext,
  type CapacityPolicy,
  type CapacityReservation,
  type CapacityStage,
  type ConsumptionSample,
  type OrphanReassignmentBlockReason,
  type OrphanReassignmentReason,
  type RunnerCapabilities,
  type RunnerKind,
  type RunnerManifestReport,
  type RunnerOffer,
  type RunnerSelectionCandidate,
  type RunnerSignal,
  type RunnerSnapshot,
  type RunReassignment,
  type RunRequirements,
  type RunStatus,
  type SelectionDecision,
  type SelectionFallbackContext,
  type SelectExecutionInput,
  type TaskKind,
} from "@software-factory/core";
import {
  releaseRunCapacityReservations,
  rowToCapacityReservation,
} from "./capacity";
import { recordRunFailureClassification } from "./failures";
import { rowToOffer } from "./offers";
import { applyReviewAndReworkOutcomesInTransaction } from "./outcomes";
import { refreshProjectQueueState } from "./queues";
import { rowToConsumptionSample, snapshotForRunner } from "./rows";
import {
  acquireForClaimInTransaction,
  getDbNow,
  releaseRunReservations,
  rowToReservation,
  type ReservationRecord,
} from "./reservations";

export interface ReassignmentReconciliationSummary {
  reassignedRuns: string[];
  reassignmentBlockedRuns: string[];
}

interface MappedRunner {
  id: string;
  name: string;
  kind: RunnerKind;
  profile: string;
  host: string;
  workspaceRoot: string;
  capabilities: RunnerCapabilities;
  measurementLimits: RunnerSignal[];
  margins: CapacityPolicy;
  metrics: RunnerSnapshot;
  lastSeen: string | null;
  reconciliationRequired: boolean;
  stage: CapacityStage;
  manifestReports: RunnerManifestReport[];
}

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapRunnerRow(row: QueryResultRow): MappedRunner {
  const rawMetrics: Record<string, unknown> =
    row.metrics && typeof row.metrics === "object" ? row.metrics : {};
  const stageCandidate =
    typeof row.capacity_stage === "string"
      ? row.capacity_stage
      : typeof rawMetrics.stage === "string"
        ? rawMetrics.stage
        : "normal";
  const stage = (
    (CAPACITY_STAGES as readonly string[]).includes(stageCandidate)
      ? stageCandidate
      : "normal"
  ) as CapacityStage;
  const metrics = { ...rawMetrics, stage } as RunnerSnapshot;
  const capabilities =
    row.capabilities &&
    Array.isArray(row.capabilities.tasks) &&
    row.capabilities.tasks.length > 0
      ? (row.capabilities as RunnerCapabilities)
      : { tasks: [...TASK_KINDS] };
  const margins = {
    ...DEFAULT_CAPACITY_POLICY,
    ...(row.margins && typeof row.margins === "object" ? row.margins : {}),
  } as CapacityPolicy;
  const parsedReports = normalizeManifestReports(
    Array.isArray(row.manifest_reports) ? row.manifest_reports : [],
  );
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as RunnerKind,
    profile: typeof row.profile === "string" ? row.profile : "default",
    host: row.host,
    workspaceRoot: row.workspace_root,
    capabilities,
    measurementLimits: Array.isArray(row.measurement_limits)
      ? (row.measurement_limits as RunnerSignal[])
      : [],
    margins,
    metrics,
    lastSeen: row.last_seen ? new Date(row.last_seen).toISOString() : null,
    reconciliationRequired: row.reconciliation_required === true,
    stage,
    manifestReports: parsedReports.ok ? parsedReports.value : [],
  };
}



interface ContextVerification {
  available: boolean;
  checksum?: string;
  reason?: string;
}

async function verifyPersistedContextInTransaction(
  client: PoolClient,
  runRow: QueryResultRow,
): Promise<ContextVerification> {
  const artifactResult = await client.query(
    `SELECT * FROM artifacts
     WHERE run_id=$1 AND kind=$2 AND content IS NOT NULL
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [runRow.id, RUN_CONTEXT_KIND],
  );
  const artifact = artifactResult.rows[0];
  if (!artifact) return { available: false, reason: "missing" };
  if (
    typeof artifact.content !== "string" ||
    artifact.content.length === 0 ||
    typeof artifact.checksum !== "string"
  )
    return { available: false, reason: "corrupt" };
  if (runContextChecksum(artifact.content) !== artifact.checksum.toLowerCase())
    return { available: false, reason: "corrupt" };
  const verification = verifyRunContext(
    artifact.content,
    artifact.checksum.toLowerCase(),
  );
  if (!verification.ok) {
    const reason =
      verification.reason === "checksum-mismatch"
        ? "corrupt"
        : verification.reason === "missing-field"
          ? "invalid"
          : verification.reason;
    return { available: false, reason };
  }
  const context = verification.value;
  if (serializeRunContext(context) !== artifact.content)
    return { available: false, reason: "divergent" };
  if (
    context.run.id !== runRow.id ||
    context.project.id !== runRow.project_id ||
    context.run.task !== runRow.task ||
    context.run.ticketRef !== runRow.ticket_ref ||
    context.run.prompt !== runRow.prompt
  )
    return { available: false, reason: "divergent" };
  const result = isPlainObject(runRow.result) ? runRow.result : {};
  const expectedBaseCommit =
    typeof result.baseCommit === "string" &&
    /^[a-f0-9]{40}$/.test(result.baseCommit)
      ? result.baseCommit
      : typeof runRow.base_commit === "string" &&
          /^[a-f0-9]{40}$/.test(runRow.base_commit)
        ? runRow.base_commit
        : null;
  if (
    expectedBaseCommit !== null &&
    context.base.commit !== expectedBaseCommit
  )
    return { available: false, reason: "divergent" };
  const metadata = isPlainObject(artifact.metadata) ? artifact.metadata : {};
  if (metadata.finalized === true)
    return { available: false, reason: "divergent" };
  if (
    typeof metadata.packagedStatus === "string" &&
    metadata.packagedStatus !== "running"
  )
    return { available: false, reason: "divergent" };
  const events = await client.query(
    `SELECT type, data FROM events
     WHERE run_id=$1 AND type IN ('context.packaged', 'context.finalized')
     ORDER BY created_at ASC, id ASC`,
    [runRow.id],
  );
  const packaged = events.rows.filter((row) => row.type === "context.packaged");
  const finalized = events.rows.filter(
    (row) => row.type === "context.finalized",
  );
  if (finalized.length > 0 || packaged.length !== 1)
    return { available: false, reason: "divergent" };
  const eventData = isPlainObject(packaged[0]?.data)
    ? (packaged[0].data as Record<string, unknown>)
    : null;
  const bytes = new TextEncoder().encode(artifact.content).length;
  if (
    !eventData ||
    eventData.checksum !== artifact.checksum.toLowerCase() ||
    eventData.artifactId !== artifact.id ||
    eventData.version !== context.version ||
    eventData.bytes !== bytes
  )
    return { available: false, reason: "divergent" };
  return {
    available: true,
    checksum: artifact.checksum.toLowerCase(),
  };
}

async function releaseOffersForReassignment(
  client: PoolClient,
  runId: string,
  reason = "reassigned",
): Promise<void> {
  await client.query(
    `WITH released AS (
       UPDATE runner_offers
       SET state = 'released', released_at = now()
       WHERE run_id = $1::uuid AND state IN ('offered', 'confirmed')
       RETURNING *
     ), logged AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'offer.released', jsonb_build_object(
         'offerId', id,
         'runId', run_id,
         'runnerId', runner_id,
         'projectId', project_id,
         'task', task,
         'leaseMs', lease_ms,
         'offeredAt', offered_at,
         'expiresAt', expires_at,
         'reason', $2::text,
         'releasedAt', released_at
       ) FROM released
       RETURNING 1
     )
     SELECT * FROM released`,
    [runId, reason],
  );
}

export async function blockRunForReassignment(
  client: PoolClient,
  input: {
    runId: string;
    runnerId: string | null;
    fencingToken: number;
    reason: OrphanReassignmentBlockReason | "shared-resource-conflict" | "run-changed";
    error: string;
    contextReason?: string;
    trigger?: string;
    periodEnd?: string | Date | null;
  },
): Promise<boolean> {
  const result = {
    reason: "reassignment-blocked",
    reassignment: {
      reason: input.reason,
      runnerId: input.runnerId,
      fencingToken: input.fencingToken,
      ...(input.contextReason
        ? { contextReason: input.contextReason }
        : {}),
    },
    reconciled: true,
  };
  const updated = await client.query(
    `UPDATE runs
     SET status = 'blocked',
         error = $2,
         result = COALESCE(result, '{}'::jsonb) || $3::jsonb,
         finished_at = COALESCE(finished_at, now())
     WHERE id = $1::uuid AND status IN ('assigned', 'running')
     RETURNING *`,
    [input.runId, input.error, JSON.stringify(result)],
  );
  if (!updated.rows[0]) return false;
  const runnerId = updated.rows[0].assigned_runner ?? input.runnerId;
  const classified = await recordRunFailureClassification(
    client,
    updated.rows[0],
    { periodEnd: input.periodEnd },
  );
  const persistedResult = classified?.result ?? result;
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.blocked', $2)",
    [input.runId, { runnerId, error: input.error, result: persistedResult }],
  );
  await client.query(
    `INSERT INTO events (run_id, type, data, idempotency_key)
     VALUES ($1, 'run.reassignment_blocked', $2, $3)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
    [
      input.runId,
      {
        runId: input.runId,
        runnerId,
        reason: input.reason,
        error: input.error,
        fencingToken: input.fencingToken,
        ...(input.contextReason
          ? { contextReason: input.contextReason }
          : {}),
        ...(input.trigger ? { trigger: input.trigger } : {}),
        failure: classified?.classification ?? null,
      },
      `run-reassignment-blocked:${input.runId}:${input.fencingToken}:${input.reason}`,
    ],
  );
  await client.query(
    `INSERT INTO events (run_id, type, data, idempotency_key)
     VALUES ($1, 'run.reconciled', $2, $3)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
    [
      input.runId,
      {
        runId: input.runId,
        runnerId,
        status: "blocked",
        reason: "reassignment-blocked",
        reassignmentReason: input.reason,
        fencingToken: input.fencingToken,
        trigger: input.trigger ?? "reconcile",
        error: input.error,
        failure: classified?.classification ?? null,
      },
      `run-reconciled:${input.runId}:blocked:reassignment-blocked:${input.fencingToken}:${input.reason}`,
    ],
  );
  await applyReviewAndReworkOutcomesInTransaction(client, updated.rows[0], {
    status: "blocked",
    result: persistedResult,
    failure: classified?.classification ?? null,
  });
  await releaseRunReservations(client, input.runId, "reassignment-blocked");
  await releaseRunCapacityReservations(
    client,
    input.runId,
    "reassignment-blocked",
  );
  await releaseOffersForReassignment(client, input.runId);
  await refreshProjectQueueState(
    client,
    String(updated.rows[0].project_id),
  );
  return true;
}

type ReassignRunOutcome =
  | {
      ok: true;
      toFencingToken: number;
      fromFencingToken: number;
    }
  | {
      ok: false;
      reason: OrphanReassignmentBlockReason | "shared-resource-conflict" | "run-changed";
      error: string;
    };

async function reassignRunInTransaction(
  client: PoolClient,
  input: {
    runRow: QueryResultRow;
    project: { id: string; policy: Record<string, unknown> };
    targetRunnerId: string;
    oldRunnerId: string | null;
    holderLostReason: OrphanReassignmentReason;
    contextChecksum: string;
    selectionRecord: Record<string, unknown>;
    estimate: { diskMb: number; memoryMb: number; cpuCores: number };
    trigger: string;
    now: string;
    offerTtlMs: number;
  },
): Promise<ReassignRunOutcome> {
  const runId = input.runRow.id as string;
  const oldToken = Number(input.runRow.fencing_token ?? 0);
  const newToken = oldToken + 1;
  const reassignment: RunReassignment = {
    at: input.now,
    fromRunnerId: input.oldRunnerId,
    toRunnerId: input.targetRunnerId,
    fromFencingToken: oldToken,
    toFencingToken: newToken,
    reason: input.holderLostReason,
    contextChecksum: input.contextChecksum,
    trigger: input.trigger,
  };
  await releaseOffersForReassignment(client, runId);
  await releaseRunReservations(client, runId, "reassigned");
  await releaseRunCapacityReservations(client, runId, "reassigned");
  const declared = normalizeSharedResources(
    isPlainObject(input.runRow.requirements)
      ? input.runRow.requirements.sharedResources
      : [],
  ).keys;
  if (declared.length) {
    const targetRunner = await client.query(
      "SELECT host FROM runners WHERE id = $1",
      [input.targetRunnerId],
    );
    const host = targetRunner.rows[0]?.host ?? null;
    const validationErrors = validateResourceKeysForRun(declared, {
      projectId: input.project.id,
      host,
      requireHost: true,
    });
    if (validationErrors.length) {
      return {
        ok: false,
        reason: "shared-resource-conflict",
        error: `reassignment blocked: ${validationErrors.join("; ")}`,
      };
    }
    const ttlMsByKey = Object.fromEntries(
      declared.map((key) => [
        key,
        resolveResourceTtlMs(input.project.policy, sharedResourceScope(key)),
      ]),
    );
    const acquisition = await acquireForClaimInTransaction(client, {
      runId,
      runnerId: input.targetRunnerId,
      keys: declared,
      ttlMsByKey,
      fencingToken: newToken,
    });
    if ("conflicts" in acquisition) {
      return {
        ok: false,
        reason: "shared-resource-conflict",
        error: `reassignment blocked: ${resourceConflictReason(acquisition.conflicts)}`,
      };
    }
    if ("reconciled" in acquisition) {
      return {
        ok: false,
        reason: "run-changed",
        error:
          "reassignment blocked: shared resource authority changed during reconciliation; preserved for recovery",
      };
    }
  }
  const updatedRun = await client.query(
    `UPDATE runs
     SET status = 'assigned',
         assigned_runner = $2,
         started_at = NULL,
         finished_at = NULL,
         error = NULL,
         selection = $3::jsonb,
         fencing_token = $4::bigint,
         attempts = '{}'::text[],
         reassignments = COALESCE(reassignments, '[]'::jsonb) || $5::jsonb
     WHERE id = $1::uuid
       AND status IN ('assigned', 'running')
       AND assigned_runner IS NOT DISTINCT FROM $6
       AND fencing_token = $7::bigint
     RETURNING *`,
    [
      runId,
      input.targetRunnerId,
      JSON.stringify(input.selectionRecord),
      newToken,
      JSON.stringify([reassignment]),
      input.oldRunnerId,
      oldToken,
    ],
  );
  if (!updatedRun.rows[0]) {
    return {
      ok: false,
      reason: "run-changed",
      error: "reassignment blocked: run changed during reconciliation; preserved for recovery",
    };
  }
  const offerTtlMs = input.offerTtlMs;
  const offerResult = await client.query(
    `INSERT INTO runner_offers
       (id, run_id, runner_id, project_id, task, state, lease_ms, offered_at, expires_at, fencing_token)
     VALUES (gen_random_uuid(), $1::uuid, $2, $3, $4, 'offered', $5::double precision,
             now(), now() + ($5::double precision * interval '1 millisecond'), $6::bigint)
     RETURNING *`,
    [
      runId,
      input.targetRunnerId,
      input.project.id,
      input.runRow.task,
      offerTtlMs,
      newToken,
    ],
  );
  const offerRow = offerResult.rows[0];
  const capacityTtlMs = resolveCapacityReservationTtlMs(input.project.policy);
  const reserved = await client.query(
    `INSERT INTO capacity_reservations
       (id, run_id, runner_id, project_id, task, disk_mb, memory_mb, cpu_cores, state, expires_at, version, ttl_ms, fencing_token)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 'pending',
             now() + ($8::double precision * interval '1 millisecond'), 1, $8::double precision, $9::bigint)
     RETURNING *`,
    [
      runId,
      input.targetRunnerId,
      input.project.id,
      input.runRow.task,
      input.estimate.diskMb,
      input.estimate.memoryMb,
      input.estimate.cpuCores,
      capacityTtlMs,
      newToken,
    ],
  );
  const reservationRow = reserved.rows[0];
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      runId,
      "offer.created",
      {
        offerId: offerRow.id,
        runId,
        runnerId: input.targetRunnerId,
        projectId: input.project.id,
        task: input.runRow.task,
        leaseMs: offerRow.lease_ms,
        offeredAt: offerRow.offered_at,
        expiresAt: offerRow.expires_at,
        diskMb: reservationRow.disk_mb,
        memoryMb: reservationRow.memory_mb,
        cpuCores: reservationRow.cpu_cores,
        fencingToken: newToken,
      },
    ],
  );
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      runId,
      "capacity.reserved",
      {
        reservationId: reservationRow.id,
        offerId: offerRow.id,
        runId,
        runnerId: input.targetRunnerId,
        projectId: input.project.id,
        task: input.runRow.task,
        diskMb: reservationRow.disk_mb,
        memoryMb: reservationRow.memory_mb,
        cpuCores: reservationRow.cpu_cores,
        state: "pending",
        expiresAt: reservationRow.expires_at,
        version: reservationRow.version,
        ttlMs: reservationRow.ttl_ms,
        fencingToken: newToken,
      },
    ],
  );
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      runId,
      "run.assigned",
      { runnerId: input.targetRunnerId, fencingToken: newToken },
    ],
  );
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      runId,
      "run.reassigned",
      {
        runId,
        fromRunnerId: input.oldRunnerId,
        toRunnerId: input.targetRunnerId,
        fromFencingToken: oldToken,
        toFencingToken: newToken,
        reason: input.holderLostReason,
        contextChecksum: input.contextChecksum,
        trigger: input.trigger,
        reassignedAt: input.now,
        previousStatus: input.runRow.status,
        offerId: offerRow.id,
        capacityReservationId: reservationRow.id,
      },
    ],
  );
  return { ok: true, fromFencingToken: oldToken, toFencingToken: newToken };
}

/**
 * Reconciles active Runs whose holder was lost. When the project policy allows
 * reassignment, the persisted run context is intact and reconciled local facts
 * show no unpersisted work, the Run receives a new fencing epoch and is offered
 * to another eligible Runner. Otherwise the Run blocks for recovery preserving
 * local work instead of assuming transfer. Runs owned by projects without the
 * policy are left to the existing authority-loss reconciliation paths.
 */
export async function reconcileOrphanReassignmentsInTransaction(
  client: PoolClient,
  options: {
    trigger: string;
    heartbeatTtlMs?: number;
    offerTtlMs?: number;
    now?: string;
  },
): Promise<ReassignmentReconciliationSummary> {
  const heartbeatTtlMs = options.heartbeatTtlMs ?? DEFAULT_HEARTBEAT_TTL_MS;
  const offerTtlMs =
    typeof options.offerTtlMs === "number" &&
    Number.isFinite(options.offerTtlMs) &&
    options.offerTtlMs > 0
      ? options.offerTtlMs
      : DEFAULT_OFFER_TTL_MS;
  const now = options.now ?? (await getDbNow(client));
  const nowDate = new Date(now);
  const runsResult = await client.query(
    `SELECT * FROM runs
     WHERE status IN ('assigned', 'running')
     ORDER BY created_at ASC, id ASC
     FOR UPDATE`,
  );
  if (!runsResult.rows.length)
    return { reassignedRuns: [], reassignmentBlockedRuns: [] };
  const runRows = runsResult.rows;
  const runIds = runRows.map((row) => row.id);
  const [projectsResult, runnersResult, offersResult, capacityResult, sharedResult] =
    await Promise.all([
      client.query("SELECT * FROM projects ORDER BY id"),
      client.query("SELECT * FROM runners ORDER BY id"),
      client.query(
        `SELECT * FROM runner_offers
         WHERE run_id = ANY($1::uuid[])
         ORDER BY offered_at ASC, id ASC`,
        [runIds],
      ),
      client.query(
        `SELECT * FROM capacity_reservations
         WHERE run_id = ANY($1::uuid[])
         ORDER BY acquired_at ASC, id ASC`,
        [runIds],
      ),
      client.query(
        `SELECT * FROM shared_resource_reservations
         WHERE run_id = ANY($1::uuid[])
         ORDER BY resource_key ASC, id ASC`,
        [runIds],
      ),
    ]);
  const projectById = new Map(
    projectsResult.rows.map((row) => [
      row.id as string,
      {
        id: row.id as string,
        policy: isPlainObject(row.policy)
          ? (row.policy as Record<string, unknown>)
          : {},
      },
    ]),
  );
  const runners = runnersResult.rows.map(mapRunnerRow);
  const runnerById = new Map(runners.map((runner) => [runner.id, runner]));
  const offers = offersResult.rows.map(rowToOffer) as RunnerOffer[];
  const capacityReservations = capacityResult.rows.map(
    rowToCapacityReservation,
  );
  const sharedReservations = sharedResult.rows.map(
    rowToReservation,
  ) as ReservationRecord[];
  const runSlices = runRows.map((row) => ({
    id: row.id as string,
    status: row.status as RunStatus,
    assignedRunner:
      typeof row.assigned_runner === "string" ? row.assigned_runner : null,
    fencingToken: Number(row.fencing_token ?? 0),
    sharedResources: normalizeSharedResources(
      isPlainObject(row.requirements)
        ? (row.requirements as Record<string, unknown>).sharedResources
        : [],
    ).keys,
  }));
  const offerPlan = planOfferReconciliation({
    runs: runSlices,
    offers,
    now,
  });
  const capacityPlan = planCapacityReconciliation({
    reservations: capacityReservations,
    runs: runSlices,
    now,
  });
  const sharedPlan = planResourceReconciliation({
    reservations: sharedReservations,
    runs: runSlices,
    now,
  });
  const lossReasonByRun = new Map<string, OrphanReassignmentReason>();
  for (const row of runRows) {
    const runId = row.id as string;
    const assignedRunner =
      typeof row.assigned_runner === "string" ? row.assigned_runner : null;
    if (!assignedRunner) {
      lossReasonByRun.set(runId, "runner-missing");
      continue;
    }
    const runner = runnerById.get(assignedRunner);
    if (!runner) {
      lossReasonByRun.set(runId, "runner-missing");
      continue;
    }
    if (
      evaluateHeartbeatHealth(runner.lastSeen, nowDate, heartbeatTtlMs).status !==
      "healthy"
    ) {
      lossReasonByRun.set(runId, "runner-absent");
      continue;
    }
    const offerEntry = offerPlan.find((entry) => entry.runId === runId);
    if (offerEntry) {
      lossReasonByRun.set(
        runId,
        offerEntry.reason as OrphanReassignmentReason,
      );
      continue;
    }
    const capacityEntry = capacityPlan.blockRuns.find(
      (entry) => entry.runId === runId,
    );
    if (capacityEntry) {
      lossReasonByRun.set(runId, capacityEntry.reason);
      continue;
    }
    const sharedEntry = sharedPlan.blockRuns.find(
      (entry) => entry.runId === runId,
    );
    if (sharedEntry) {
      lossReasonByRun.set(runId, sharedEntry.reason);
    }
  }
  const reassignedRuns: string[] = [];
  const reassignmentBlockedRuns: string[] = [];
  for (const row of runRows) {
    const runId = row.id as string;
    const holderLostReason = lossReasonByRun.get(runId) ?? null;
    if (!holderLostReason) continue;
    const project = projectById.get(row.project_id as string);
    const policy = project?.policy ?? {};
    if (!resolveReassignmentPolicy(policy).enabled) continue;
    const oldRunnerId =
      typeof row.assigned_runner === "string" ? row.assigned_runner : null;
    const oldToken = Number(row.fencing_token ?? 0);
    const oldRunner = oldRunnerId ? runnerById.get(oldRunnerId) : null;
    const manifestReport =
      oldRunner?.manifestReports.find(
        (entry) =>
          entry.runId === runId &&
          (entry.fencingToken === null
            ? oldToken === 0
            : entry.fencingToken === oldToken),
      ) ?? null;
    const artifacts = await client.query(
      `SELECT count(*)::int AS count FROM artifacts
       WHERE run_id = $1
         AND kind IN ('report', 'run-summary')
         AND content IS NOT NULL
         AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
      [runId],
    );
    const hasPersistedDelivery = artifacts.rows[0]?.count === 2;
    const context = await verifyPersistedContextInTransaction(client, row);
    const reassignments = Array.isArray(row.reassignments)
      ? row.reassignments
      : [];
    const decision = evaluateOrphanReassignment({
      run: {
        id: runId,
        status: row.status as RunStatus,
        assignedRunner: oldRunnerId,
        fencingToken: oldToken,
        reassignmentsCount: reassignments.length,
      },
      policy,
      holderLostReason,
      context,
      manifestReport,
      hasPersistedDelivery,
    });
    if (decision.action === "skip") continue;
    if (decision.action === "block") {
      const changed = await blockRunForReassignment(client, {
        runId,
        runnerId: oldRunnerId,
        fencingToken: oldToken,
        reason: decision.reason,
        error: decision.error,
        ...(decision.contextReason
          ? { contextReason: decision.contextReason }
          : {}),
        trigger: options.trigger,
      });
      if (changed) reassignmentBlockedRuns.push(runId);
      continue;
    }
    if (!project) continue;
    const requirements = isPlainObject(row.requirements)
      ? (row.requirements as unknown as RunRequirements)
      : ({ diskMb: 0, memoryMb: 0, cpuCores: 1 } as RunRequirements);
    const reservationsByRunner = new Map<string, CapacityReservation[]>();
    for (const reservation of capacityReservations) {
      if (reservation.runId === runId) continue;
      if (reservation.state === "expired" || reservation.state === "released")
        continue;
      if (reservation.expiresAt <= now) continue;
      const list = reservationsByRunner.get(reservation.runnerId) ?? [];
      list.push(reservation);
      reservationsByRunner.set(reservation.runnerId, list);
    }
    const candidates: RunnerSelectionCandidate[] = runners
      .filter((runner) => !oldRunnerId || runner.id !== oldRunnerId)
      .map((runner) => ({
        id: runner.id,
        name: runner.name,
        kind: runner.kind,
        profile: runner.profile,
        host: runner.host,
        workspaceRoot: runner.workspaceRoot,
        capabilities: runner.capabilities,
        measurementLimits: runner.measurementLimits,
        margins: runner.margins,
        snapshot: snapshotForRunner(runner),
        lastSeen: runner.lastSeen,
        requiresReconciliation: runner.reconciliationRequired,
        stage: runner.stage,
        activeReservations: reservationsByRunner.get(runner.id) ?? [],
      }));
    const observationRows = await client.query(
      `SELECT obs.run_id, obs.project_id, obs.task, obs.disk_mb, obs.memory_mb,
              obs.cpu_cores, obs.observed_at, r.requirements
       FROM capacity_observations obs
       JOIN runs r ON r.id = obs.run_id
       WHERE obs.project_id = $1 AND obs.task = $2
       ORDER BY obs.observed_at DESC, obs.run_id DESC
       LIMIT 20`,
      [row.project_id, row.task],
    );
    const selection = selectRunnerForRun({
      run: {
        projectId: row.project_id as string,
        task: row.task as TaskKind,
        requirements,
      },
      candidates,
      policy,
      now: nowDate,
      heartbeatTtlMs,
      history: observationRows.rows.map(rowToConsumptionSample),
    });
    if (!selection.selectedRunnerId) {
      const changed = await blockRunForReassignment(client, {
        runId,
        runnerId: oldRunnerId,
        fencingToken: oldToken,
        reason: "no-eligible-runner",
        error:
          "reassignment blocked: no eligible runner available; preserved for recovery",
        trigger: options.trigger,
      });
      if (changed) reassignmentBlockedRuns.push(runId);
      continue;
    }
    const selectionRecord: Record<string, unknown> = {
      selectedRunnerId: selection.selectedRunnerId,
      selectedRunnerName: selection.selectedRunnerName,
      selectedProfile: selection.selectedProfile,
      selectedFitRank: selection.selectedFitRank,
      selectedHeadroom: selection.selectedHeadroom,
      evaluations: selection.evaluations,
      reasons: selection.reasons,
      estimate: selection.estimate,
      capacityRejected: selection.capacityRejected,
      evaluatedAt: nowDate.toISOString(),
      reassignment: {
        fromRunnerId: oldRunnerId,
        reason: decision.reason,
        contextChecksum: decision.contextChecksum,
      },
    };
    const outcome = await reassignRunInTransaction(client, {
      runRow: row,
      project,
      targetRunnerId: selection.selectedRunnerId,
      oldRunnerId,
      holderLostReason: decision.reason,
      contextChecksum: decision.contextChecksum,
      selectionRecord,
      estimate: selection.estimate.estimated,
      trigger: options.trigger,
      now,
      offerTtlMs,
    });
    if (outcome.ok) {
      reassignedRuns.push(runId);
    } else {
      const changed = await blockRunForReassignment(client, {
        runId,
        runnerId: oldRunnerId,
        fencingToken: oldToken,
        reason:
          outcome.reason === "shared-resource-conflict" ||
          outcome.reason === "run-changed"
            ? outcome.reason
            : "no-eligible-runner",
        error: outcome.error,
        trigger: options.trigger,
      });
      if (changed) reassignmentBlockedRuns.push(runId);
    }
  }
  return { reassignedRuns, reassignmentBlockedRuns };
}

export interface RunnerSaturationTransferInput {
  runId: string;
  fromRunnerId: string;
  fencingToken: number;
  fallback: SelectionFallbackContext;
  selection: SelectExecutionInput;
  heartbeatTtlMs: number;
  offerTtlMs: number;
  trigger: string;
  /** Attempt count recorded in the atomic `selection.decided` audit event. */
  selectionAttempt?: number;
}

export type RunnerSaturationTransferTransactionResult =
  | {
      status: "transferred";
      runRow: QueryResultRow;
      decision: SelectionDecision;
      selection: Record<string, unknown>;
      offerRow: QueryResultRow;
      capacityRow: QueryResultRow;
      fromFencingToken: number;
      toFencingToken: number;
    }
  | { status: "blocked"; decision: SelectionDecision }
  | { status: "conflict"; decision: SelectionDecision; error: string }
  | { status: "inactive" };

/**
 * Transfers an active Run whose current Runner classified saturation to
 * another eligible Runner. The new Runner must pass the same deterministic
 * heartbeat/capacity/policy selection as a claim, receives a new fencing epoch
 * and a pending Offer/capacity reservation, and the previous Offer/reservations
 * are released. The Run's attempt history is preserved because only the Runner
 * dimension changed. The target still has to confirm the Offer before any
 * runtime is created.
 */
export async function transferRunForRunnerSaturationInTransaction(
  client: PoolClient,
  input: RunnerSaturationTransferInput,
): Promise<RunnerSaturationTransferTransactionResult> {
  const runResult = await client.query(
    "SELECT * FROM runs WHERE id = $1::uuid FOR UPDATE",
    [input.runId],
  );
  const runRow = runResult.rows[0];
  if (
    !runRow ||
    runRow.assigned_runner !== input.fromRunnerId ||
    !["assigned", "running"].includes(String(runRow.status))
  )
    return { status: "inactive" };
  const oldToken = Number(runRow.fencing_token ?? 0);
  if (oldToken !== input.fencingToken) return { status: "inactive" };
  const projectResult = await client.query(
    "SELECT * FROM projects WHERE id = $1",
    [runRow.project_id],
  );
  const projectRow = projectResult.rows[0];
  if (!projectRow) return { status: "inactive" };
  const policy = isPlainObject(projectRow.policy)
    ? (projectRow.policy as Record<string, unknown>)
    : {};
  const now = await getDbNow(client);
  const nowDate = new Date(now);
  const [runnersResult, capacityResult, observationRows] = await Promise.all([
    client.query("SELECT * FROM runners ORDER BY id"),
    client.query(
      `SELECT * FROM capacity_reservations
       WHERE state IN ('pending', 'active') AND expires_at > now()
       ORDER BY acquired_at, id`,
    ),
    client.query(
      `SELECT obs.run_id, obs.project_id, obs.task, obs.disk_mb, obs.memory_mb,
              obs.cpu_cores, obs.observed_at, r.requirements
       FROM capacity_observations obs
       JOIN runs r ON r.id = obs.run_id
       WHERE obs.project_id = $1 AND obs.task = $2
       ORDER BY obs.observed_at DESC, obs.run_id DESC
       LIMIT 20`,
      [runRow.project_id, runRow.task],
    ),
  ]);
  const runners = runnersResult.rows.map(mapRunnerRow);
  const reservationsByRunner = new Map<string, CapacityReservation[]>();
  for (const row of capacityResult.rows) {
    const reservation = rowToCapacityReservation(row);
    if (reservation.runId === input.runId) continue;
    const list = reservationsByRunner.get(reservation.runnerId) ?? [];
    list.push(reservation);
    reservationsByRunner.set(reservation.runnerId, list);
  }
  const candidates: RunnerSelectionCandidate[] = runners.map((runner) => ({
    id: runner.id,
    name: runner.name,
    kind: runner.kind,
    profile: runner.profile,
    host: runner.host,
    workspaceRoot: runner.workspaceRoot,
    capabilities: runner.capabilities,
    measurementLimits: runner.measurementLimits,
    margins: runner.margins,
    snapshot: snapshotForRunner(runner),
    lastSeen: runner.lastSeen,
    requiresReconciliation: runner.reconciliationRequired,
    stage: runner.stage,
    activeReservations: reservationsByRunner.get(runner.id) ?? [],
  }));
  const requirements = isPlainObject(runRow.requirements)
    ? (runRow.requirements as unknown as RunRequirements)
    : ({ diskMb: 0, memoryMb: 0, cpuCores: 1 } as RunRequirements);
  const computed = selectRunnerFallbackExecution({
    run: {
      projectId: String(runRow.project_id),
      task: runRow.task as TaskKind,
      requirements,
    },
    candidates,
    policy,
    now: nowDate,
    heartbeatTtlMs: input.heartbeatTtlMs,
    history: observationRows.rows.map(rowToConsumptionSample),
    excludedRunnerId: input.fromRunnerId,
    selection: input.selection,
    fallback: input.fallback,
  });
  const decision = computed.decision;
  if (!decision.choice || !decision.choice.runnerId)
    return { status: "blocked", decision };
  const targetRunnerId = decision.choice.runnerId;
  if (targetRunnerId === input.fromRunnerId)
    return { status: "blocked", decision };
  const declared = normalizeSharedResources(
    isPlainObject(runRow.requirements)
      ? runRow.requirements.sharedResources
      : [],
  ).keys;
  let ttlMsByKey: Record<string, number> = {};
  if (declared.length) {
    const targetRunner = runners.find((runner) => runner.id === targetRunnerId);
    const validationErrors = validateResourceKeysForRun(declared, {
      projectId: String(runRow.project_id),
      host: targetRunner?.host ?? null,
      requireHost: true,
    });
    if (validationErrors.length)
      return {
        status: "conflict",
        decision,
        error: `runner-saturation fallback blocked: ${validationErrors.join("; ")}`,
      };
    ttlMsByKey = Object.fromEntries(
      declared.map((key) => [
        key,
        resolveResourceTtlMs(policy, sharedResourceScope(key)),
      ]),
    );
  }
  const oldTokenNow = oldToken;
  const newToken = oldTokenNow + 1;
  const reason = "runner-saturation";
  await releaseOffersForReassignment(client, input.runId, reason);
  await releaseRunReservations(client, input.runId, reason);
  await releaseRunCapacityReservations(client, input.runId, reason);
  if (declared.length) {
    const acquisition = await acquireForClaimInTransaction(client, {
      runId: input.runId,
      runnerId: targetRunnerId,
      keys: declared,
      ttlMsByKey,
      fencingToken: newToken,
    });
    if ("conflicts" in acquisition)
      return {
        status: "conflict",
        decision,
        error: `runner-saturation fallback blocked: ${resourceConflictReason(acquisition.conflicts)}`,
      };
    if ("reconciled" in acquisition)
      return {
        status: "conflict",
        decision,
        error:
          "runner-saturation fallback blocked: shared resource authority changed during fallback",
      };
  }
  const selection: Record<string, unknown> = {
    selectedRunnerId: computed.runnerSelection.selectedRunnerId,
    selectedRunnerName: computed.runnerSelection.selectedRunnerName,
    selectedProfile: computed.runnerSelection.selectedProfile,
    selectedFitRank: computed.runnerSelection.selectedFitRank,
    selectedHeadroom: computed.runnerSelection.selectedHeadroom,
    evaluations: computed.runnerSelection.evaluations,
    reasons: computed.runnerSelection.reasons,
    estimate: computed.result.estimate,
    capacityRejected: computed.result.capacityRejected,
    evaluatedAt: now,
    decision: structuredClone(decision),
    pendingFallback: {
      cause: input.fallback.cause,
      previous: structuredClone(input.fallback.previous),
    },
  };
  const updatedRun = await client.query(
    `UPDATE runs
     SET status = 'assigned',
         assigned_runner = $2,
         started_at = NULL,
         finished_at = NULL,
         error = NULL,
         selection = $3::jsonb,
         fencing_token = $4::bigint
     WHERE id = $1::uuid
       AND status IN ('assigned', 'running')
       AND assigned_runner = $5
       AND fencing_token = $6::bigint
     RETURNING *`,
    [
      input.runId,
      targetRunnerId,
      JSON.stringify(selection),
      newToken,
      input.fromRunnerId,
      oldTokenNow,
    ],
  );
  if (!updatedRun.rows[0])
    return { status: "inactive" };
  const offerResult = await client.query(
    `INSERT INTO runner_offers
       (id, run_id, runner_id, project_id, task, state, lease_ms, offered_at, expires_at, fencing_token)
     VALUES (gen_random_uuid(), $1::uuid, $2, $3, $4, 'offered', $5::double precision,
             now(), now() + ($5::double precision * interval '1 millisecond'), $6::bigint)
     RETURNING *`,
    [
      input.runId,
      targetRunnerId,
      String(runRow.project_id),
      runRow.task,
      input.offerTtlMs,
      newToken,
    ],
  );
  const offerRow = offerResult.rows[0];
  const capacityTtlMs = resolveCapacityReservationTtlMs(policy);
  const reserved = await client.query(
    `INSERT INTO capacity_reservations
       (id, run_id, runner_id, project_id, task, disk_mb, memory_mb, cpu_cores, state, expires_at, version, ttl_ms, fencing_token)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 'pending',
             now() + ($8::double precision * interval '1 millisecond'), 1, $8::double precision, $9::bigint)
     RETURNING *`,
    [
      input.runId,
      targetRunnerId,
      String(runRow.project_id),
      runRow.task,
      computed.result.estimate.estimated.diskMb,
      computed.result.estimate.estimated.memoryMb,
      computed.result.estimate.estimated.cpuCores,
      capacityTtlMs,
      newToken,
    ],
  );
  const capacityRow = reserved.rows[0];
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      input.runId,
      "offer.created",
      {
        offerId: offerRow.id,
        runId: input.runId,
        runnerId: targetRunnerId,
        projectId: runRow.project_id,
        task: runRow.task,
        leaseMs: offerRow.lease_ms,
        offeredAt: offerRow.offered_at,
        expiresAt: offerRow.expires_at,
        diskMb: capacityRow.disk_mb,
        memoryMb: capacityRow.memory_mb,
        cpuCores: capacityRow.cpu_cores,
        fencingToken: newToken,
      },
    ],
  );
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      input.runId,
      "capacity.reserved",
      {
        reservationId: capacityRow.id,
        offerId: offerRow.id,
        runId: input.runId,
        runnerId: targetRunnerId,
        projectId: runRow.project_id,
        task: runRow.task,
        diskMb: capacityRow.disk_mb,
        memoryMb: capacityRow.memory_mb,
        cpuCores: capacityRow.cpu_cores,
        state: "pending",
        expiresAt: capacityRow.expires_at,
        version: capacityRow.version,
        ttlMs: capacityRow.ttl_ms,
        fencingToken: newToken,
      },
    ],
  );
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      input.runId,
      "run.assigned",
      { runnerId: targetRunnerId, fencingToken: newToken },
    ],
  );
  const attemptCount =
    typeof input.selectionAttempt === "number" &&
    Number.isInteger(input.selectionAttempt) &&
    input.selectionAttempt >= 0
      ? input.selectionAttempt
      : Array.isArray(runRow.attempts)
        ? runRow.attempts.length
        : 0;
  const selectionEvent = selectionDecisionEventData(
    {
      id: String(input.runId),
      projectId: String(runRow.project_id),
      task: String(runRow.task),
    },
    decision,
    attemptCount,
  );
  await client.query(
    `INSERT INTO events (run_id, type, data, idempotency_key)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
    [
      input.runId,
      "selection.decided",
      selectionEvent,
      `selection:${input.runId}:${input.fromRunnerId}:${attemptCount}:${decision.choice?.spec ?? "none"}`,
    ],
  );
  return {
    status: "transferred",
    runRow: updatedRun.rows[0],
    decision,
    selection,
    offerRow,
    capacityRow,
    fromFencingToken: oldTokenNow,
    toFencingToken: newToken,
  };
}
