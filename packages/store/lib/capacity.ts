import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  capacityReservationLostError,
  isCapacityReservationActive,
  type CapacityLostReservationReason,
  type CapacityReservation,
  type CapacityReservationState,
  type CapacityReservationStateFilter,
  type ProgressKind,
  type TaskKind,
} from "@software-factory/core";

export type CapacityReservationRecord = CapacityReservation;

function toIsoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function rowToCapacityReservation(
  row: QueryResultRow,
): CapacityReservationRecord {
  return {
    id: row.id,
    runId: row.run_id,
    runnerId: row.runner_id,
    projectId: row.project_id,
    task: row.task as TaskKind,
    diskMb: Number(row.disk_mb),
    memoryMb: Number(row.memory_mb),
    cpuCores: Number(row.cpu_cores),
    state: row.state as CapacityReservationState,
    acquiredAt: toIsoTimestamp(row.acquired_at),
    expiresAt: toIsoTimestamp(row.expires_at),
    version: Number(row.version ?? 1),
    ttlMs: Number(row.ttl_ms ?? 60_000),
    expiredAt: row.expired_at ? toIsoTimestamp(row.expired_at) : null,
    releasedAt: row.released_at ? toIsoTimestamp(row.released_at) : null,
    fencingToken: Number(row.fencing_token ?? 0),
  };
}

export async function expireStaleCapacityReservations(
  client: PoolClient,
  options: { runId?: string } = {},
): Promise<CapacityReservationRecord[]> {
  const result = await client.query(
    `WITH expired AS (
       UPDATE capacity_reservations
       SET state = 'expired', expired_at = now()
       WHERE state IN ('pending', 'active') AND expires_at <= now()
         AND ($1::uuid IS NULL OR run_id = $1::uuid)
       RETURNING *
     ), logged AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'capacity.expired', jsonb_build_object(
         'reservationId', id,
         'runId', run_id,
         'runnerId', runner_id,
         'projectId', project_id,
         'task', task,
         'reason', 'ttl-elapsed',
         'acquiredAt', acquired_at,
         'expiresAt', expires_at,
         'expiredAt', expired_at,
         'version', version,
         'ttlMs', ttl_ms
       ) FROM expired
       RETURNING 1
     )
     SELECT * FROM expired ORDER BY acquired_at, id`,
    [options.runId ?? null],
  );
  return result.rows.map(rowToCapacityReservation);
}

export async function expireCapacityReservationIds(
  client: PoolClient,
  ids: readonly string[],
): Promise<CapacityReservationRecord[]> {
  if (!ids.length) return [];
  const result = await client.query(
    `WITH expired AS (
       UPDATE capacity_reservations
       SET state = 'expired', expired_at = now()
       WHERE id = ANY($1::uuid[]) AND state IN ('pending', 'active')
       RETURNING *
     ), logged AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'capacity.expired', jsonb_build_object(
         'reservationId', id,
         'runId', run_id,
         'runnerId', runner_id,
         'projectId', project_id,
         'task', task,
         'reason', 'ttl-elapsed',
         'acquiredAt', acquired_at,
         'expiresAt', expires_at,
         'expiredAt', expired_at,
         'version', version,
         'ttlMs', ttl_ms
       ) FROM expired
       RETURNING 1
     )
     SELECT * FROM expired ORDER BY acquired_at, id`,
    [ids],
  );
  return result.rows.map(rowToCapacityReservation);
}

export async function releaseTerminalCapacityReservationIds(
  client: PoolClient,
  ids: readonly string[],
): Promise<CapacityReservationRecord[]> {
  if (!ids.length) return [];
  const result = await client.query(
    `WITH released AS (
       UPDATE capacity_reservations
       SET state = 'released', released_at = now()
       WHERE id = ANY($1::uuid[]) AND state IN ('pending', 'active')
       RETURNING *
     ), logged AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'capacity.released', jsonb_build_object(
         'reservationId', id,
         'runId', run_id,
         'runnerId', runner_id,
         'projectId', project_id,
         'task', task,
         'diskMb', disk_mb,
         'memoryMb', memory_mb,
         'cpuCores', cpu_cores,
         'reason', 'run-terminal',
         'releasedAt', released_at,
         'version', version,
         'expiresAt', expires_at
       ) FROM released
       RETURNING 1
     ), reconciled AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'capacity.reconciled', jsonb_build_object(
         'runId', run_id,
         'runnerId', runner_id,
         'reservationId', id,
         'action', 'released',
         'reason', 'run-terminal'
       ) FROM released
       RETURNING 1
     )
     SELECT * FROM released ORDER BY acquired_at, id`,
    [ids],
  );
  return result.rows.map(rowToCapacityReservation);
}

export async function releaseRunCapacityReservations(
  client: PoolClient,
  runId: string,
  reason: string,
): Promise<CapacityReservationRecord[]> {
  const result = await client.query(
    `WITH released AS (
       UPDATE capacity_reservations
       SET state = 'released', released_at = now()
       WHERE run_id = $1::uuid AND state IN ('pending', 'active')
       RETURNING *
     ), logged AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'capacity.released', jsonb_build_object(
         'reservationId', id,
         'runId', run_id,
         'runnerId', runner_id,
         'projectId', project_id,
         'task', task,
         'diskMb', disk_mb,
         'memoryMb', memory_mb,
         'cpuCores', cpu_cores,
         'reason', $2::text,
         'releasedAt', released_at,
         'version', version,
         'expiresAt', expires_at
       ) FROM released
       RETURNING 1
     )
     SELECT * FROM released ORDER BY acquired_at, id`,
    [runId, reason],
  );
  return result.rows.map(rowToCapacityReservation);
}

export async function releaseTerminalCapacityReservations(
  client: Pool | PoolClient,
): Promise<CapacityReservationRecord[]> {
  const result = await client.query(
    `WITH released AS (
       UPDATE capacity_reservations res
       SET state = 'released', released_at = now()
       FROM runs r
       WHERE r.id = res.run_id
         AND r.status IN ('blocked','succeeded','failed','cancelled','expired')
         AND res.state IN ('pending', 'active')
       RETURNING res.*
     ), logged AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'capacity.released', jsonb_build_object(
         'reservationId', id,
         'runId', run_id,
         'runnerId', runner_id,
         'projectId', project_id,
         'task', task,
         'diskMb', disk_mb,
         'memoryMb', memory_mb,
         'cpuCores', cpu_cores,
         'reason', 'run-terminal',
         'releasedAt', released_at,
         'version', version,
         'expiresAt', expires_at
       ) FROM released
       RETURNING 1
     ), reconciled AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'capacity.reconciled', jsonb_build_object(
         'runId', run_id,
         'runnerId', runner_id,
         'reservationId', id,
         'action', 'released',
         'reason', 'run-terminal'
       ) FROM released
       RETURNING 1
     )
     SELECT * FROM released ORDER BY acquired_at, id`,
  );
  return result.rows.map(rowToCapacityReservation);
}

export type CapacityRenewalOutcome =
  | { status: "renewed"; reservation: CapacityReservationRecord }
  | {
      status: "lost";
      reason: CapacityLostReservationReason;
      reservationId: string | null;
      error: string;
    }
  | { status: "pending"; reservation: CapacityReservationRecord };

export async function renewCapacityReservationInTransaction(
  client: PoolClient,
  input: {
    runId: string;
    runnerId: string | null;
    reason: ProgressKind;
    now: string;
  },
): Promise<CapacityRenewalOutcome> {
  await expireStaleCapacityReservations(client, { runId: input.runId });
  const rowsResult = await client.query(
    `SELECT * FROM capacity_reservations
     WHERE run_id = $1::uuid
     ORDER BY acquired_at DESC, id DESC
     FOR UPDATE`,
    [input.runId],
  );
  const rows = rowsResult.rows.map(rowToCapacityReservation);
  const latest = rows[0];
  if (!latest) {
    const reason: CapacityLostReservationReason =
      "capacity-reservation-missing";
    return {
      status: "lost",
      reason,
      reservationId: null,
      error: capacityReservationLostError(reason),
    };
  }
  if (latest.state === "pending") {
    return { status: "pending", reservation: latest };
  }
  if (!isCapacityReservationActive(latest, input.now)) {
    const reason: CapacityLostReservationReason =
      latest.state === "expired" ||
      (latest.state === "active" &&
        Date.parse(latest.expiresAt) <= Date.parse(input.now))
        ? "capacity-reservation-expired"
        : "capacity-reservation-missing";
    return {
      status: "lost",
      reason,
      reservationId: latest.id,
      error: capacityReservationLostError(reason),
    };
  }
  const updated = await client.query(
    `UPDATE capacity_reservations
     SET expires_at = now() + (ttl_ms * interval '1 millisecond'),
         version = version + 1
     WHERE id = $1::uuid
       AND state = 'active' AND expires_at > now()
     RETURNING *`,
    [latest.id],
  );
  if (!updated.rows[0]) {
    const reason: CapacityLostReservationReason =
      "capacity-reservation-expired";
    return {
      status: "lost",
      reason,
      reservationId: latest.id,
      error: capacityReservationLostError(reason),
    };
  }
  const reservation = rowToCapacityReservation(updated.rows[0]);
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, 'capacity.renewed', $2)",
    [
      input.runId,
      {
        reservationId: reservation.id,
        runId: reservation.runId,
        runnerId: reservation.runnerId,
        projectId: reservation.projectId,
        task: reservation.task,
        reason: input.reason,
        expiresAt: reservation.expiresAt,
        version: reservation.version,
        ttlMs: reservation.ttlMs,
      },
    ],
  );
  return { status: "renewed", reservation };
}

export async function listOutstandingCapacityReservations(
  pool: {
    query: (
      text: string,
      values?: unknown[],
    ) => Promise<{ rows: QueryResultRow[] }>;
  },
  options: {
    runnerId?: string;
    runId?: string;
    state?: CapacityReservationStateFilter;
    limit?: number;
  } = {},
): Promise<CapacityReservationRecord[]> {
  const state = options.state ?? "all";
  const limit = options.limit ?? 200;
  const result = await pool.query(
    `SELECT * FROM capacity_reservations
     WHERE state IN ('pending', 'active')
       AND expires_at > now()
       AND ($1::text IS NULL OR state = $1::text)
       AND ($2::text IS NULL OR runner_id = $2::text)
       AND ($3::uuid IS NULL OR run_id::text = $3::text)
     ORDER BY acquired_at DESC, id ASC
     LIMIT $4`,
    [
      state === "all" ? null : state,
      options.runnerId ?? null,
      options.runId ?? null,
      limit,
    ],
  );
  return result.rows.map(rowToCapacityReservation);
}
