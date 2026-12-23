import type { Pool } from "pg";
import {
  evaluateFencingToken,
  fencingRejectionMessage,
  type FencingRejectionReason,
} from "@software-factory/core";
import { recordFencingRejection } from "./fencing";
import { isUuidValue } from "./operations";
import { rowToRun } from "./run-records";

export type FencedEventOutcome =
  | { ok: true }
  | {
      ok: false;
      status: 400 | 404 | 409;
      error: string;
      reason?: FencingRejectionReason;
      currentFencingToken?: number;
      currentRunnerId?: string | null;
    };

export async function addEvent(
  pool: Pool,
  runId: string | null,
  type: string,
  data: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<void> {
  if (
    runId &&
    (type.startsWith("acceptance.") || type.startsWith("integration."))
  ) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM runs WHERE id = $1 FOR UPDATE", [
        runId,
      ]);
      if (idempotencyKey) {
        await client.query(
          `INSERT INTO events (run_id, type, data, idempotency_key)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
          [runId, type, data, idempotencyKey],
        );
      } else {
        await client.query(
          "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
          [runId, type, data],
        );
      }
      await client.query("COMMIT");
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
    return;
  }
  if (idempotencyKey) {
    await pool.query(
      `INSERT INTO events (run_id, type, data, idempotency_key)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [runId, type, data, idempotencyKey],
    );
    return;
  }
  await pool.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [runId, type, data],
  );
}

export async function addFencedEvent(
  pool: Pool,
  input: {
    runId: string;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
    runnerId?: string | null;
    fencingToken?: unknown;
  },
): Promise<FencedEventOutcome> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const runResult = await client.query(
      "SELECT * FROM runs WHERE id::text = $1 FOR UPDATE",
      [input.runId],
    );
    const row = runResult.rows[0];
    if (!row) {
      // Only legacy cleanup.* events for unknown Runs keep the historical
      // append-only behavior; real Runs and other events require a token.
      if (!input.type.startsWith("cleanup.")) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, error: "run not found" };
      }
      if (input.idempotencyKey) {
        await client.query(
          `INSERT INTO events (run_id, type, data, idempotency_key)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
          [input.runId, input.type, input.data, input.idempotencyKey],
        );
      } else {
        await client.query(
          "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
          [input.runId, input.type, input.data],
        );
      }
      await client.query("COMMIT");
      return { ok: true };
    }
    const run = rowToRun(row);
    const decision = evaluateFencingToken({
      currentToken: run.fencingToken,
      presentedToken: input.fencingToken,
    });
    let reason: FencingRejectionReason | null = decision.accepted
      ? null
      : decision.reason;
    if (
      !reason &&
      input.runnerId !== undefined &&
      input.runnerId !== null &&
      run.assignedRunner !== input.runnerId
    )
      reason = "holder-mismatch";
    if (reason) {
      await recordFencingRejection(client, {
        runId: run.id,
        operation: "event",
        runnerId: input.runnerId ?? null,
        presentedToken: decision.accepted
          ? decision.fencingToken
          : decision.presentedToken,
        reason,
        currentToken: run.fencingToken,
        currentRunnerId: run.assignedRunner,
      });
      await client.query("COMMIT");
      return {
        ok: false,
        status: reason === "missing-token" ? 400 : 409,
        error: fencingRejectionMessage(reason),
        reason,
        currentFencingToken: run.fencingToken,
        currentRunnerId: run.assignedRunner,
      };
    }
    if (input.idempotencyKey) {
      await client.query(
        `INSERT INTO events (run_id, type, data, idempotency_key)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [input.runId, input.type, input.data, input.idempotencyKey],
      );
    } else {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [input.runId, input.type, input.data],
      );
    }
    await client.query("COMMIT");
    return { ok: true };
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

/**
 * Appends a runner-emitted event only while the run is active and assigned
 * to that runner, so late events cannot change a finalized context.
 */
export async function addRunnerEvent(
  pool: Pool,
  runId: string,
  runnerId: string,
  type: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO events (run_id, type, data)
       SELECT id, $3, $4 FROM runs
       WHERE id=$1 AND assigned_runner=$2 AND status IN ('assigned','running')`,
    [runId, runnerId, type, data],
  );
  return result.rowCount === 1;
}

/** Events recorded after `afterId`, oldest first, to follow work live. */
export async function listEventsAfter(
  pool: Pool,
  input: {
    afterId?: number;
    runId?: string | null;
    projectId?: string | null;
    limit?: number;
  },
): Promise<{ lastId: number; events: Array<Record<string, unknown>> }> {
  if (input.afterId === undefined) {
    const latest = await pool.query(
      "SELECT COALESCE(max(id), 0)::text AS id FROM events",
    );
    return { lastId: Number(latest.rows[0].id), events: [] };
  }
  const result = await pool.query(
    `SELECT e.id::text, e.run_id, e.type, e.data, e.created_at
       FROM events e LEFT JOIN runs r ON r.id = e.run_id
      WHERE e.id > $1 AND ($2::text IS NULL OR e.run_id::text = $2)
        AND ($3::text IS NULL OR r.project_id = $3)
      ORDER BY e.id LIMIT $4`,
    [
      input.afterId,
      input.runId ?? null,
      input.projectId ?? null,
      input.limit ?? 200,
    ],
  );
  const events = result.rows.map((row) => ({
    id: Number(row.id),
    runId: row.run_id,
    type: row.type,
    data: row.data,
    createdAt: row.created_at,
  }));
  return { lastId: events.at(-1)?.id ?? input.afterId, events };
}

export async function getEvents(
  pool: Pool,
  runId?: string,
  limit = 100,
): Promise<Array<Record<string, unknown>>> {
  return listEvents(pool, { runId, limit });
}

export async function listEvents(
  pool: Pool,
  options: {
    runId?: string;
    types?: string[];
    runnerId?: string;
    type?: string;
    limit?: number;
  } = {},
): Promise<Array<Record<string, unknown>>> {
  if (options.runId && !isUuidValue(options.runId)) return [];
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.runId) {
    params.push(options.runId);
    conditions.push(`run_id = $${params.length}`);
  }
  if (options.types?.length) {
    params.push(options.types);
    conditions.push(`type = ANY($${params.length}::text[])`);
  } else if (options.type) {
    params.push(options.type);
    conditions.push(`type = $${params.length}`);
  }
  if (options.runnerId) {
    params.push(options.runnerId);
    conditions.push(`data->>'runnerId' = $${params.length}`);
  }
  const rawLimit = options.limit ?? 100;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.floor(rawLimit), 1), 1000)
    : 100;
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT * FROM events ${where} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
    params,
  );
  return result.rows.map((row) => ({
    id: row.id,
    runId: row.run_id,
    type: row.type,
    data: row.data,
    createdAt: row.created_at,
  }));
}
