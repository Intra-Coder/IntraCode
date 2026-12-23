import type { PoolClient, QueryResultRow } from "pg";
import type { RunnerOffer, TaskKind } from "@software-factory/core";
import { releaseRunCapacityReservations } from "./capacity";
import { refreshProjectQueueState } from "./queues";
import { releaseRunReservations } from "./reservations";

function toIsoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function rowToOffer(row: QueryResultRow): RunnerOffer {
  return {
    id: row.id,
    runId: row.run_id,
    runnerId: row.runner_id,
    projectId: row.project_id,
    task: row.task as TaskKind,
    state: row.state,
    leaseMs: Number(row.lease_ms),
    offeredAt: toIsoTimestamp(row.offered_at),
    expiresAt: toIsoTimestamp(row.expires_at),
    confirmedAt: row.confirmed_at ? toIsoTimestamp(row.confirmed_at) : null,
    expiredAt: row.expired_at ? toIsoTimestamp(row.expired_at) : null,
    releasedAt: row.released_at ? toIsoTimestamp(row.released_at) : null,
    fencingToken: Number(row.fencing_token ?? 0),
  };
}

/**
 * Expires unconfirmed offers whose lease elapsed, releases their pending
 * capacity and shared-resource reservations, and returns their Runs to the
 * queue. The caller must hold the shared-resource and capacity-selection
 * transaction locks. Compares milliseconds, as `isOfferExpired` does: otherwise
 * a reconciliation in between would block the Run instead of requeuing it.
 */
export async function expireStaleOffersInTransaction(
  client: PoolClient,
  options: { runId?: string } = {},
): Promise<RunnerOffer[]> {
  const expiredResult = await client.query(
    `WITH expired AS (
       UPDATE runner_offers
       SET state = 'expired', expired_at = now()
       WHERE state = 'offered' AND date_trunc('milliseconds', expires_at) <= now()
         AND ($1::uuid IS NULL OR run_id = $1::uuid)
       RETURNING *
     ), logged AS (
       INSERT INTO events (run_id, type, data)
       SELECT run_id, 'offer.expired', jsonb_build_object(
         'offerId', id,
         'runId', run_id,
         'runnerId', runner_id,
         'projectId', project_id,
         'task', task,
         'leaseMs', lease_ms,
         'offeredAt', offered_at,
         'expiresAt', expires_at,
         'expiredAt', expired_at,
         'reason', 'lease-elapsed'
       ) FROM expired
       RETURNING 1
     )
     SELECT * FROM expired ORDER BY offered_at, id`,
    [options.runId ?? null],
  );
  const expired = expiredResult.rows.map(rowToOffer);
  for (const offer of expired) {
    const runResult = await client.query(
      "SELECT * FROM runs WHERE id = $1 FOR UPDATE",
      [offer.runId],
    );
    const run = runResult.rows[0];
    if (
      run &&
      run.status === "assigned" &&
      run.assigned_runner === offer.runnerId
    ) {
      await client.query(
        `UPDATE runs
         SET status = 'queued', assigned_runner = NULL, started_at = NULL
         WHERE id = $1 AND status = 'assigned' AND assigned_runner = $2`,
        [offer.runId, offer.runnerId],
      );
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.requeued', $2)",
        [
          offer.runId,
          {
            reason: "offer-expired",
            offerId: offer.id,
            previousRunnerId: offer.runnerId,
          },
        ],
      );
      await refreshProjectQueueState(client, offer.projectId);
    }
    await releaseRunCapacityReservations(client, offer.runId, "offer-expired");
    await releaseRunReservations(client, offer.runId, "offer-expired");
  }
  return expired;
}
