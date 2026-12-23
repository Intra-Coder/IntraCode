import type { PoolClient, QueryResultRow } from "pg";
import {
  capacityReservationLostError,
  evaluateFencingToken,
  evaluateReservationRenewal,
  evaluateResourceAcquisition,
  evaluateRunResourceAuthority,
  fencingRejectionMessage,
  normalizeSharedResources,
  planCapacityReconciliation,
  planResourceReconciliation,
  reservationLostError,
  resourceConflictReason,
  sharedResourceScope,
  type CapacityBlockedRunPlan,
  type FencingRejectionReason,
  type LostReservationReason,
  type ProgressKind,
  type ReconciliationRunSlice,
  type ResourceConflict,
  type SharedResourceReservation,
} from "@software-factory/core";
import {
  expireCapacityReservationIds,
  expireStaleCapacityReservations,
  releaseRunCapacityReservations,
  releaseTerminalCapacityReservationIds,
  releaseTerminalCapacityReservations,
  renewCapacityReservationInTransaction,
  rowToCapacityReservation,
  type CapacityReservationRecord,
} from "./capacity";
import { recordFencingRejection } from "./fencing";
import { recordRunFailureClassification } from "./failures";
import { applyReviewAndReworkOutcomesInTransaction } from "./outcomes";
import { refreshProjectQueueState } from "./queues";

export type ReservationRecord = SharedResourceReservation;

export type ClaimAcquisitionResult =
  | { acquired: ReservationRecord[]; blockedOwners?: string[] }
  | { conflicts: ResourceConflict[]; blockedOwners?: string[] }
  | {
      reconciled: {
        runId: string;
        keys: string[];
        reason: LostReservationReason;
      };
      blockedOwners?: string[];
    };

export type RenewalOutcome =
  | {
      status: "renewed";
      renewed: ReservationRecord[];
      progressSeq: number;
      capacityReservation: CapacityReservationRecord | null;
    }
  | {
      status: "lost";
      reason: LostReservationReason;
      keys: string[];
      renewed: [];
      error: string;
    }
  | { status: "inactive"; renewed: []; progressSeq?: number }
  | {
      status: "fencing-rejected";
      reason: FencingRejectionReason;
      error: string;
      currentFencingToken: number;
      currentRunnerId: string | null;
      renewed: [];
    }
  | {
      status: "no-resources";
      renewed: [];
      progressSeq: number;
      capacityReservation: null;
    }
  | { status: "stale-progress"; renewed: []; progressSeq: number };

export interface ReconcileSummary {
  expired: number;
  blockedRuns: string[];
  released: number;
  reconciledRuns: string[];
}

function toIsoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/**
 * Remaining validity computed with the database clock, so Runners on other
 * hosts do not depend on clock agreement to honor the reservation deadline.
 */
export const EXPIRES_IN_MS_SQL = `CASE WHEN state = 'active'
  THEN GREATEST(0, EXTRACT(EPOCH FROM (expires_at - now())) * 1000)
  ELSE 0 END AS expires_in_ms`;

export function rowToReservation(row: QueryResultRow): ReservationRecord {
  const reservation: ReservationRecord = {
    id: row.id,
    resourceKey: row.resource_key,
    scope: row.scope,
    runId: row.run_id,
    runnerId: row.runner_id,
    state: row.state,
    acquiredAt: toIsoTimestamp(row.acquired_at),
    expiresAt: toIsoTimestamp(row.expires_at),
    version: row.version,
    releasedAt: row.released_at ? toIsoTimestamp(row.released_at) : null,
    fencingToken: Number(row.fencing_token ?? 0),
  };
  if (row.expires_in_ms !== undefined && row.expires_in_ms !== null) {
    const remaining = Number(row.expires_in_ms);
    if (Number.isFinite(remaining))
      reservation.expiresInMs = Math.max(0, Math.floor(remaining));
  }
  return reservation;
}

function runRowToSlice(row: QueryResultRow): ReconciliationRunSlice {
  return {
    id: row.id,
    status: row.status,
    assignedRunner: row.assigned_runner ?? null,
    sharedResources: normalizeSharedResources(
      row.requirements?.sharedResources,
    ).keys,
  };
}

export async function lockResourceAuthority(client: PoolClient): Promise<void> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('shared-resource:reconcile'))",
  );
}

export async function getDbNow(client: PoolClient): Promise<string> {
  const result = await client.query("SELECT now() AS now");
  return toIsoTimestamp(result.rows[0]?.now ?? new Date());
}

export async function expireStaleReservations(
  client: PoolClient,
  filter: { keys?: string[]; runId?: string } = {},
): Promise<ReservationRecord[]> {
  const result = await client.query(
    `WITH expired AS (
       UPDATE shared_resource_reservations
       SET state = 'expired'
       WHERE state = 'active' AND expires_at <= now()
         AND ($1::text[] IS NULL OR resource_key = ANY($1::text[]))
         AND ($2::uuid IS NULL OR run_id = $2::uuid)
       RETURNING *
     ), logged AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'resource.expired', jsonb_build_object(
         'key', resource_key,
         'reservationId', id,
         'runId', run_id,
         'runnerId', runner_id,
         'reason', 'ttl-elapsed',
         'expiredAt', expires_at
       ) FROM expired
       RETURNING 1
     )
     SELECT * FROM expired ORDER BY resource_key, id`,
    [
      filter.keys && filter.keys.length ? filter.keys : null,
      filter.runId ?? null,
    ],
  );
  return result.rows.map(rowToReservation);
}

export async function releaseOfferedOfferForRun(
  client: PoolClient,
  runId: string,
  reason: string,
): Promise<void> {
  await client.query(
    `WITH released AS (
       UPDATE runner_offers
       SET state = 'released', released_at = now()
       WHERE run_id = $1::uuid AND state = 'offered'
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

export async function releaseRunReservations(
  client: PoolClient,
  runId: string,
  reason: string,
): Promise<ReservationRecord[]> {
  const result = await client.query(
    `WITH released AS (
       UPDATE shared_resource_reservations
       SET state = 'released', released_at = now()
       WHERE run_id = $1::uuid AND state = 'active'
       RETURNING *
     ), logged AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'resource.released', jsonb_build_object(
         'key', resource_key,
         'reservationId', id,
         'runId', run_id,
         'runnerId', runner_id,
         'reason', $2::text,
         'releasedAt', released_at,
         'version', version
       ) FROM released
       RETURNING 1
     )
     SELECT * FROM released ORDER BY resource_key, id`,
    [runId, reason],
  );
  return result.rows.map(rowToReservation);
}

async function releaseReservationIds(
  client: PoolClient,
  ids: readonly string[],
  reason: string,
): Promise<ReservationRecord[]> {
  const result = await client.query(
    `WITH released AS (
       UPDATE shared_resource_reservations
       SET state = 'released', released_at = now()
       WHERE id = ANY($1::uuid[]) AND state = 'active'
       RETURNING *
     ), logged AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'resource.released', jsonb_build_object(
         'key', resource_key,
         'reservationId', id,
         'runId', run_id,
         'runnerId', runner_id,
         'reason', $2::text,
         'releasedAt', released_at,
         'version', version
       ) FROM released
       RETURNING 1
     )
     SELECT * FROM released ORDER BY run_id, resource_key, id`,
    [ids, reason],
  );
  return result.rows.map(rowToReservation);
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function groupReleasedByRun(
  released: readonly ReservationRecord[],
): Map<string, { runnerId: string; keys: string[] }> {
  const groups = new Map<string, { runnerId: string; keys: string[] }>();
  for (const row of released) {
    const group = groups.get(row.runId) ?? {
      runnerId: row.runnerId,
      keys: [],
    };
    group.keys.push(row.resourceKey);
    groups.set(row.runId, group);
  }
  for (const group of groups.values()) group.keys.sort();
  return groups;
}

async function insertReconciledEvent(
  client: PoolClient,
  input: {
    runId: string;
    runnerId: string | null;
    keys: string[];
    action: "blocked" | "released";
    reason: string;
  },
): Promise<void> {
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, 'resource.reconciled', $2)",
    [
      input.runId,
      {
        runId: input.runId,
        runnerId: input.runnerId,
        keys: sortedUnique(input.keys),
        action: input.action,
        reason: input.reason,
      },
    ],
  );
}

export async function blockRunForLostAuthority(
  client: PoolClient,
  input: {
    runId: string;
    runnerId: string | null;
    keys: readonly string[];
    reason: LostReservationReason;
  },
): Promise<boolean> {
  const keys = sortedUnique(input.keys);
  const error = reservationLostError(keys, input.reason);
  const result = {
    reason: input.reason,
    reconciled: true,
    reconciliation: { keys, reason: input.reason },
  };
  const updated = await client.query(
    `UPDATE runs
     SET status = 'blocked',
         error = $2,
         result = COALESCE(result, '{}'::jsonb) || $3::jsonb,
         finished_at = COALESCE(finished_at, now())
     WHERE id = $1::uuid AND status IN ('assigned', 'running')
     RETURNING *`,
    [input.runId, error, JSON.stringify(result)],
  );
  if (!updated.rows[0]) return false;
  const runnerId = updated.rows[0].assigned_runner ?? input.runnerId;
  const classified = await recordRunFailureClassification(
    client,
    updated.rows[0],
  );
  const persistedResult = classified?.result ?? result;
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.blocked', $2)",
    [
      input.runId,
      {
        runnerId,
        error,
        result: persistedResult,
      },
    ],
  );
  await insertReconciledEvent(client, {
    runId: input.runId,
    runnerId,
    keys,
    action: "blocked",
    reason: input.reason,
  });
  await applyReviewAndReworkOutcomesInTransaction(client, updated.rows[0], {
    status: "blocked",
    result: persistedResult,
    failure: classified?.classification ?? null,
  });
  await releaseRunReservations(client, input.runId, "reconciled");
  await releaseRunCapacityReservations(client, input.runId, "reconciled");
  await releaseOfferedOfferForRun(client, input.runId, "reconciled");
  await refreshProjectQueueState(
    client,
    String(updated.rows[0].project_id),
  );
  return true;
}

export async function blockRunForCapacityLostAuthority(
  client: PoolClient,
  input: CapacityBlockedRunPlan,
): Promise<boolean> {
  const result = {
    reason: input.reason,
    reconciled: true,
    reconciliation: {
      reservationId: input.reservationId,
      reason: input.reason,
    },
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
  );
  const persistedResult = classified?.result ?? result;
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.blocked', $2)",
    [
      input.runId,
      {
        runnerId,
        error: input.error,
        result: persistedResult,
      },
    ],
  );
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, 'capacity.reconciled', $2)",
    [
      input.runId,
      {
        runId: input.runId,
        runnerId,
        reservationId: input.reservationId,
        action: "blocked",
        reason: input.reason,
        error: input.error,
      },
    ],
  );
  await applyReviewAndReworkOutcomesInTransaction(client, updated.rows[0], {
    status: "blocked",
    result: persistedResult,
    failure: classified?.classification ?? null,
  });
  await releaseRunReservations(client, input.runId, "reconciled");
  await releaseRunCapacityReservations(client, input.runId, "reconciled");
  await releaseOfferedOfferForRun(client, input.runId, "reconciled");
  await refreshProjectQueueState(
    client,
    String(updated.rows[0].project_id),
  );
  return true;
}

export async function blockRunForConflict(
  client: PoolClient,
  input: {
    runId: string;
    runnerId: string;
    conflicts: readonly ResourceConflict[];
  },
): Promise<boolean> {
  const error = resourceConflictReason(input.conflicts);
  const result = { reason: "shared-resource", conflicts: input.conflicts };
  const updated = await client.query(
    `UPDATE runs
     SET status = 'blocked',
         error = $2,
         result = COALESCE(result, '{}'::jsonb) || $3::jsonb,
         finished_at = COALESCE(finished_at, now())
     WHERE id = $1::uuid AND status IN ('assigned', 'running')
     RETURNING *`,
    [input.runId, error, JSON.stringify(result)],
  );
  if (!updated.rows[0]) return false;
  const runnerId = updated.rows[0].assigned_runner ?? input.runnerId;
  const classified = await recordRunFailureClassification(
    client,
    updated.rows[0],
  );
  const persistedResult = classified?.result ?? result;
  for (const conflict of input.conflicts) {
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, 'resource.conflict', $2)",
      [
        input.runId,
        {
          key: conflict.resourceKey,
          runId: input.runId,
          runnerId: input.runnerId,
          conflictingRunId: conflict.runId,
          conflictingExpiresAt: conflict.expiresAt,
          reason: "occupied",
        },
      ],
    );
  }
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.blocked', $2)",
    [
      input.runId,
      {
        runnerId,
        error,
        result: persistedResult,
      },
    ],
  );
  await applyReviewAndReworkOutcomesInTransaction(client, updated.rows[0], {
    status: "blocked",
    result: persistedResult,
    failure: classified?.classification ?? null,
  });
  await releaseRunCapacityReservations(client, input.runId, "run-blocked");
  await releaseOfferedOfferForRun(client, input.runId, "run-blocked");
  await refreshProjectQueueState(
    client,
    String(updated.rows[0].project_id),
  );
  return true;
}

export async function reconcileLostRuns(
  client: PoolClient,
  input: { runIds?: string[]; now: string },
): Promise<
  Array<{
    runId: string;
    runnerId: string | null;
    keys: string[];
    reason: LostReservationReason;
  }>
> {
  const runFilter =
    input.runIds && input.runIds.length ? input.runIds : null;
  const runsResult = await client.query(
    `SELECT * FROM runs
     WHERE status IN ('assigned', 'running')
       AND jsonb_array_length(COALESCE(requirements->'sharedResources', '[]'::jsonb)) > 0
       AND ($1::uuid[] IS NULL OR id = ANY($1::uuid[]))
     ORDER BY created_at, id
     FOR UPDATE`,
    [runFilter],
  );
  if (!runsResult.rows.length) return [];
  const ids = runsResult.rows.map((row) => row.id);
  const reservationsResult = await client.query(
    `SELECT * FROM shared_resource_reservations
     WHERE run_id = ANY($1::uuid[])
     ORDER BY run_id, resource_key, id
     FOR UPDATE`,
    [ids],
  );
  const plan = planResourceReconciliation({
    reservations: reservationsResult.rows.map(rowToReservation),
    runs: runsResult.rows.map(runRowToSlice),
    now: input.now,
  });
  const blocked: Array<{
    runId: string;
    runnerId: string | null;
    keys: string[];
    reason: LostReservationReason;
  }> = [];
  for (const run of plan.blockRuns) {
    const changed = await blockRunForLostAuthority(client, {
      runId: run.runId,
      runnerId: run.runnerId,
      keys: run.keys,
      reason: run.reason,
    });
    if (changed)
      blocked.push({
        runId: run.runId,
        runnerId: run.runnerId,
        keys: run.keys,
        reason: run.reason,
      });
  }
  return blocked;
}

export async function reconcileSharedResourcesInTransaction(
  client: PoolClient,
): Promise<ReconcileSummary> {
  await lockResourceAuthority(client);
  const now = await getDbNow(client);
  const expired = await expireStaleReservations(client);
  const runsResult = await client.query(
    `SELECT * FROM runs r
     WHERE (
       r.status IN ('assigned', 'running')
       AND jsonb_array_length(COALESCE(r.requirements->'sharedResources', '[]'::jsonb)) > 0
     ) OR EXISTS (
       SELECT 1 FROM shared_resource_reservations rr
       WHERE rr.run_id = r.id AND rr.state = 'active'
     )
     ORDER BY r.created_at, r.id
     FOR UPDATE`,
  );
  let plan = { expire: [], releaseTerminal: [], blockRuns: [] } as ReturnType<
    typeof planResourceReconciliation
  >;
  if (runsResult.rows.length) {
    const ids = runsResult.rows.map((row) => row.id);
    const reservationsResult = await client.query(
      `SELECT * FROM shared_resource_reservations
       WHERE run_id = ANY($1::uuid[])
       ORDER BY run_id, resource_key, id
       FOR UPDATE`,
      [ids],
    );
    plan = planResourceReconciliation({
      reservations: reservationsResult.rows.map(rowToReservation),
      runs: runsResult.rows.map(runRowToSlice),
      now,
    });
  }
  const blockedRuns: string[] = [];
  for (const run of plan.blockRuns) {
    const changed = await blockRunForLostAuthority(client, {
      runId: run.runId,
      runnerId: run.runnerId,
      keys: run.keys,
      reason: run.reason,
    });
    if (changed) blockedRuns.push(run.runId);
  }
  let released: ReservationRecord[] = [];
  if (plan.releaseTerminal.length) {
    const ids = sortedUnique(plan.releaseTerminal.map((row) => row.id));
    released = await releaseReservationIds(client, ids, "run-terminal");
    const groups = groupReleasedByRun(released);
    for (const [runId, group] of groups) {
      await insertReconciledEvent(client, {
        runId,
        runnerId: group.runnerId,
        keys: group.keys,
        action: "released",
        reason: "run-terminal",
      });
    }
  }
  return {
    expired: expired.length,
    blockedRuns,
    released: released.length,
    reconciledRuns: [...groupReleasedByRun(released).keys()].sort(),
  };
}

function validTtl(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export async function reconcileCapacityInTransaction(
  client: PoolClient,
  input: { now: string },
): Promise<{
  expired: number;
  blockedRuns: string[];
  released: number;
}> {
  const runsResult = await client.query(
    `SELECT * FROM runs r
     WHERE r.status IN ('assigned', 'running')
        OR EXISTS (
          SELECT 1 FROM capacity_reservations cr
          WHERE cr.run_id = r.id AND cr.state IN ('pending', 'active')
        )
     ORDER BY r.created_at, r.id
     FOR UPDATE`,
  );
  if (!runsResult.rows.length) {
    return { expired: 0, blockedRuns: [], released: 0 };
  }
  const ids = runsResult.rows.map((row) => row.id);
  const reservationsResult = await client.query(
    `SELECT * FROM capacity_reservations
     WHERE run_id = ANY($1::uuid[])
     ORDER BY acquired_at, id
     FOR UPDATE`,
    [ids],
  );
  const plan = planCapacityReconciliation({
    reservations: reservationsResult.rows.map(rowToCapacityReservation),
    runs: runsResult.rows.map(runRowToSlice),
    now: input.now,
  });
  const expiredRows = await expireCapacityReservationIds(
    client,
    plan.expire.map((row) => row.id),
  );
  const blockedRuns: string[] = [];
  for (const entry of plan.blockRuns) {
    const changed = await blockRunForCapacityLostAuthority(client, entry);
    if (changed) blockedRuns.push(entry.runId);
  }
  const releasedRows = await releaseTerminalCapacityReservationIds(
    client,
    plan.releaseTerminal.map((row) => row.id),
  );
  return {
    expired: expiredRows.length,
    blockedRuns,
    released: releasedRows.length,
  };
}

export async function acquireForClaimInTransaction(
  client: PoolClient,
  input: {
    runId: string;
    runnerId: string;
    keys: string[];
    ttlMsByKey: Record<string, number>;
    fencingToken: number;
    /** Collects every Run this acquisition reconciles to `blocked`. */
    blockedRunIds?: string[];
  },
): Promise<ClaimAcquisitionResult> {
  const normalized = normalizeSharedResources(input.keys);
  if (normalized.errors.length)
    throw new Error(normalized.errors.join("; "));
  const keys = normalized.keys;
  if (!keys.length) return { acquired: [] };
  for (const key of keys) {
    if (!validTtl(input.ttlMsByKey[key]))
      throw new Error("invalid shared resource ttl");
  }
  await lockResourceAuthority(client);
  const now = await getDbNow(client);
  const expired = await expireStaleReservations(client, { keys });
  let blockedOwners: string[] = [];
  if (expired.length) {
    const ownerIds = sortedUnique(expired.map((row) => row.runId));
    const blocked = await reconcileLostRuns(client, { runIds: ownerIds, now });
    blockedOwners = blocked
      .map((run) => run.runId)
      .filter((runId) => runId !== input.runId);
    input.blockedRunIds?.push(...blocked.map((run) => run.runId));
    const candidateBlocked = blocked.find((run) => run.runId === input.runId);
    if (candidateBlocked)
      return {
        reconciled: {
          runId: candidateBlocked.runId,
          keys: candidateBlocked.keys,
          reason: candidateBlocked.reason,
        },
        ...(blockedOwners.length ? { blockedOwners } : {}),
      };
  }
  const withBlockedOwners = <T extends object>(result: T) =>
    blockedOwners.length ? { ...result, blockedOwners } : result;
  const ownRows = await client.query(
    `SELECT * FROM shared_resource_reservations
     WHERE run_id = $1::uuid AND resource_key = ANY($2::text[])
       AND state = 'active'
     ORDER BY resource_key, id
     FOR UPDATE`,
    [input.runId, keys],
  );
  if (ownRows.rows.length) {
    const own = ownRows.rows.map(rowToReservation);
    const authority = evaluateRunResourceAuthority(keys, own, {
      runId: input.runId,
      now,
    });
    if (authority.authorized) {
      const byKey = new Map(own.map((row) => [row.resourceKey, row]));
      return withBlockedOwners({
        acquired: keys
          .map((key) => byKey.get(key))
          .filter((row): row is ReservationRecord => !!row),
      });
    }
    const blocked = await reconcileLostRuns(client, {
      runIds: [input.runId],
      now,
    });
    input.blockedRunIds?.push(...blocked.map((run) => run.runId));
    const candidateBlocked = blocked[0];
    return withBlockedOwners({
      reconciled: {
        runId: input.runId,
        keys: candidateBlocked?.keys ?? [...keys].sort(),
        reason: candidateBlocked?.reason ?? "reservation-missing",
      },
    });
  }
  const activeResult = await client.query(
    `SELECT * FROM shared_resource_reservations
     WHERE resource_key = ANY($1::text[])
       AND state = 'active' AND expires_at > now()
     ORDER BY resource_key, acquired_at, id`,
    [keys],
  );
  const decision = evaluateResourceAcquisition(
    keys,
    activeResult.rows.map(rowToReservation),
    { runId: input.runId, now },
  );
  if (!decision.allowed)
    return withBlockedOwners({ conflicts: decision.conflicts });
  const scopes = keys.map((key) => sharedResourceScope(key));
  const ttls = keys.map((key) => input.ttlMsByKey[key]!);
  const insertedResult = await client.query(
    `WITH inserted AS (
       INSERT INTO shared_resource_reservations
         (id, resource_key, run_id, runner_id, scope, state, acquired_at, expires_at, version, ttl_ms, fencing_token)
       SELECT gen_random_uuid(), k, $1::uuid, $2::text, s, 'active',
              now(), now() + (ttl::double precision * interval '1 millisecond'), 1, ttl, $6::bigint
       FROM unnest($3::text[], $4::text[], $5::double precision[]) AS t(k, s, ttl)
       RETURNING *
     ), logged AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'resource.acquired', jsonb_build_object(
         'key', resource_key,
         'reservationId', id,
         'runId', run_id,
         'runnerId', runner_id,
         'scope', scope,
         'acquiredAt', acquired_at,
         'expiresAt', expires_at,
         'version', version,
         'ttlMs', ttl_ms,
         'fencingToken', fencing_token
       ) FROM inserted
       RETURNING 1
     )
     SELECT * FROM inserted ORDER BY resource_key`,
    [input.runId, input.runnerId, keys, scopes, ttls, input.fencingToken],
  );
  return withBlockedOwners({
    acquired: insertedResult.rows.map(rowToReservation),
  });
}

export async function renewRunInTransaction(
  client: PoolClient,
  input: {
    runId: string;
    runnerId?: string | null;
    progress: { kind: ProgressKind; seq?: number; phase?: string };
    autoSeq?: boolean;
    fencingToken?: unknown;
    operation?: "progress" | "event";
    event?: {
      type: string;
      data: Record<string, unknown>;
      idempotencyKey?: string;
    };
  },
): Promise<RenewalOutcome> {
  await lockResourceAuthority(client);
  const now = await getDbNow(client);
  const runResult = await client.query(
    "SELECT * FROM runs WHERE id = $1::uuid FOR UPDATE",
    [input.runId],
  );
  const run = runResult.rows[0];
  if (!run) return { status: "inactive", renewed: [] };
  const currentFencingToken = Number(run.fencing_token ?? 0);
  const fencingDecision = evaluateFencingToken({
    currentToken: currentFencingToken,
    presentedToken: input.fencingToken,
  });
  if (!fencingDecision.accepted) {
    await recordFencingRejection(client, {
      runId: input.runId,
      operation: input.operation ?? "progress",
      runnerId: input.runnerId ?? run.assigned_runner ?? null,
      presentedToken: fencingDecision.presentedToken,
      reason: fencingDecision.reason,
      currentToken: currentFencingToken,
      currentRunnerId: run.assigned_runner ?? null,
    });
    return {
      status: "fencing-rejected",
      reason: fencingDecision.reason,
      error: fencingRejectionMessage(fencingDecision.reason),
      currentFencingToken,
      currentRunnerId: run.assigned_runner ?? null,
      renewed: [],
    };
  }
  if (
    input.runnerId !== undefined &&
    input.runnerId !== null &&
    run.assigned_runner !== input.runnerId
  ) {
    await recordFencingRejection(client, {
      runId: input.runId,
      operation: input.operation ?? "progress",
      runnerId: input.runnerId,
      presentedToken: fencingDecision.fencingToken,
      reason: "holder-mismatch",
      currentToken: currentFencingToken,
      currentRunnerId: run.assigned_runner ?? null,
    });
    return {
      status: "fencing-rejected",
      reason: "holder-mismatch",
      error: fencingRejectionMessage("holder-mismatch"),
      currentFencingToken,
      currentRunnerId: run.assigned_runner ?? null,
      renewed: [],
    };
  }
  if (!["assigned", "running"].includes(run.status))
    return { status: "inactive", renewed: [] };
  const currentSeq = Number(run.progress_seq ?? 0);
  let seq: number;
  if (input.autoSeq) {
    seq = currentSeq + 1;
  } else {
    const candidate = input.progress.seq;
    if (
      typeof candidate !== "number" ||
      !Number.isSafeInteger(candidate) ||
      candidate < 1
    )
      return { status: "stale-progress", renewed: [], progressSeq: currentSeq };
    if (candidate <= currentSeq)
      return { status: "stale-progress", renewed: [], progressSeq: currentSeq };
    seq = candidate;
  }
  const declared = normalizeSharedResources(
    run.requirements?.sharedResources,
  ).keys;
  if (declared.length) {
    await expireStaleReservations(client, { runId: input.runId });
    const rowsResult = await client.query(
      `SELECT * FROM shared_resource_reservations
       WHERE run_id = $1::uuid
       ORDER BY resource_key, acquired_at DESC, id
       FOR UPDATE`,
      [input.runId],
    );
    const reservations = rowsResult.rows.map(rowToReservation);
    const authority = evaluateRunResourceAuthority(declared, reservations, {
      runId: input.runId,
      now,
    });
    const byKey = new Map<string, ReservationRecord>();
    for (const reservation of reservations) {
      if (!byKey.has(reservation.resourceKey))
        byKey.set(reservation.resourceKey, reservation);
    }
    const notRenewable = declared.filter((key) => {
      const row = byKey.get(key);
      if (!row) return true;
      return !evaluateReservationRenewal(row, {
        now,
        progressConfirmed: true,
      }).renewable;
    });
    const lostKeys = sortedUnique([...authority.missing, ...notRenewable]);
    if (lostKeys.length) {
      const expiredSeen = reservations.some(
        (row) => row.state === "expired" && lostKeys.includes(row.resourceKey),
      );
      const reason: LostReservationReason = expiredSeen
        ? "reservation-expired"
        : "reservation-missing";
      const error = reservationLostError(lostKeys, reason);
      await blockRunForLostAuthority(client, {
        runId: input.runId,
        runnerId: run.assigned_runner ?? null,
        keys: lostKeys,
        reason,
      });
      return { status: "lost", reason, keys: lostKeys, renewed: [], error };
    }
  }
  const capacityRenewal = await renewCapacityReservationInTransaction(client, {
    runId: input.runId,
    runnerId: run.assigned_runner ?? null,
    reason: input.progress.kind,
    now,
  });
  if (capacityRenewal.status === "pending") {
    if (run.status === "assigned") {
      return { status: "inactive", renewed: [] };
    }
    const reason = "capacity-reservation-missing" as const;
    const error = capacityReservationLostError(reason);
    await blockRunForCapacityLostAuthority(client, {
      runId: input.runId,
      runnerId: run.assigned_runner ?? null,
      reservationId: capacityRenewal.reservation.id,
      reason,
      error,
    });
    return { status: "lost", reason, keys: [], renewed: [], error };
  }
  if (capacityRenewal.status === "lost") {
    await blockRunForCapacityLostAuthority(client, {
      runId: input.runId,
      runnerId: run.assigned_runner ?? null,
      reservationId: capacityRenewal.reservationId,
      reason: capacityRenewal.reason,
      error: capacityRenewal.error,
    });
    return {
      status: "lost",
      reason: capacityRenewal.reason,
      keys: [],
      renewed: [],
      error: capacityRenewal.error,
    };
  }
  let updated: ReservationRecord[] = [];
  if (declared.length) {
    const updatedResult = await client.query(
      `UPDATE shared_resource_reservations
       SET expires_at = now() + (ttl_ms * interval '1 millisecond'),
           version = version + 1
       WHERE run_id = $1::uuid
         AND state = 'active' AND expires_at > now()
         AND resource_key = ANY($2::text[])
       RETURNING *, ${EXPIRES_IN_MS_SQL}`,
      [input.runId, declared],
    );
    updated = updatedResult.rows
      .map(rowToReservation)
      .sort((left, right) => left.resourceKey.localeCompare(right.resourceKey));
    const updatedKeys = new Set(updated.map((row) => row.resourceKey));
    if (
      updated.length !== declared.length ||
      !declared.every((key) => updatedKeys.has(key))
    ) {
      const error = reservationLostError(declared, "reservation-expired");
      await blockRunForLostAuthority(client, {
        runId: input.runId,
        runnerId: run.assigned_runner ?? null,
        keys: declared,
        reason: "reservation-expired",
      });
      return {
        status: "lost",
        reason: "reservation-expired",
        keys: sortedUnique(declared),
        renewed: [],
        error,
      };
    }
  }
  // Progress advances only after every authority check and renewal succeeded.
  const seqUpdate = await client.query(
    `UPDATE runs SET progress_seq = $2
     WHERE id = $1::uuid AND progress_seq < $2
     RETURNING progress_seq`,
    [input.runId, seq],
  );
  if (!seqUpdate.rows[0])
    return { status: "stale-progress", renewed: [], progressSeq: currentSeq };
  for (const row of updated) {
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, 'resource.renewed', $2)",
      [
        input.runId,
        {
          key: row.resourceKey,
          reservationId: row.id,
          runId: row.runId,
          runnerId: row.runnerId,
          reason: input.progress.kind,
          expiresAt: row.expiresAt,
          version: row.version,
          fencingToken: row.fencingToken,
        },
      ],
    );
  }
  if (input.event) {
    if (input.event.idempotencyKey) {
      await client.query(
        `INSERT INTO events (run_id, type, data, idempotency_key)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [
          input.runId,
          input.event.type,
          input.event.data,
          input.event.idempotencyKey,
        ],
      );
    } else {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [input.runId, input.event.type, input.event.data],
      );
    }
  }
  return {
    status: "renewed",
    renewed: updated,
    progressSeq: seq,
    capacityReservation: capacityRenewal.reservation,
  };
}

export async function blockRunWithoutResources(
  client: PoolClient,
  input: {
    runId: string;
    runnerId: string;
    error: string;
    result?: Record<string, unknown>;
  },
): Promise<void> {
  const result = input.result ?? null;
  const updated = await client.query(
    `UPDATE runs
     SET status = 'blocked',
         error = $2,
         result = CASE WHEN $3::jsonb IS NULL THEN result
                       ELSE COALESCE(result, '{}'::jsonb) || $3::jsonb END,
         finished_at = COALESCE(finished_at, now())
     WHERE id = $1::uuid AND status IN ('assigned', 'running')
     RETURNING *`,
    [input.runId, input.error, result ? JSON.stringify(result) : null],
  );
  if (!updated.rows[0]) return;
  const classified = await recordRunFailureClassification(
    client,
    updated.rows[0],
  );
  const persistedResult = classified?.result ?? result;
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.blocked', $2)",
    [
      input.runId,
      {
        runnerId: input.runnerId,
        error: input.error,
        result: persistedResult,
      },
    ],
  );
  await applyReviewAndReworkOutcomesInTransaction(client, updated.rows[0], {
    status: "blocked",
    result: persistedResult,
    failure: classified?.classification ?? null,
  });
  await releaseRunCapacityReservations(client, input.runId, "run-blocked");
  await releaseOfferedOfferForRun(client, input.runId, "run-blocked");
  await refreshProjectQueueState(
    client,
    String(updated.rows[0].project_id),
  );
}

