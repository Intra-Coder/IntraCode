import type { Pool } from "pg";
import {
  insertOperationRecord,
  insertOperationRecordEvent,
  isUuidValue,
  type OperationRecord,
  queryOperationRecord,
  queryOperationRecords,
  queryOperationResolution,
  queryOperationResolutions,
  type RecordOperationInput,
  resolveOperationTargetId,
  rowToOperationRecord,
} from "./operations";
import { StoreError } from "./store-error";

export async function recordOperation(
  pool: Pool,
  input: RecordOperationInput,
): Promise<OperationRecord> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const record = await insertOperationRecord(client, input);
    await insertOperationRecordEvent(client, record);
    await client.query("COMMIT");
    return record;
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

export async function listOperations(
  pool: Pool,
  options: {
    projectId?: string;
    kind?: import("@software-factory/core").OperationKind;
    limit?: number;
  } = {},
): Promise<OperationRecord[]> {
  return queryOperationRecords(pool, options);
}

export async function listAllOperations(
  pool: Pool,
  options: {
    projectId?: string;
    kind?: import("@software-factory/core").OperationKind;
  } = {},
): Promise<OperationRecord[]> {
  return queryOperationRecords(pool, { ...options, unbounded: true });
}

export async function listSelfMaintenanceDecisionOperations(
  pool: Pool,
  input: {
    projectId: string;
  },
): Promise<OperationRecord[]> {
  const result = await pool.query(
    `SELECT * FROM operations
       WHERE project_id = $1
         AND kind IN ('approve-decision', 'reject-decision')
       ORDER BY created_at ASC, id ASC`,
    [input.projectId],
  );
  return result.rows.map(rowToOperationRecord);
}

export async function recordSelfMaintenanceDecision(
  pool: Pool,
  input: {
    decisionId: string;
    operation: RecordOperationInput;
    event: Record<string, unknown>;
  },
): Promise<OperationRecord> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `self-maintenance-decision:${input.decisionId}`,
    ]);
    const latest = await client.query(
      `SELECT (extract(epoch from max(created_at)) * 1000)::bigint AS latest_ms
         FROM operations
         WHERE kind IN ('approve-decision', 'reject-decision')
           AND COALESCE(input->>'decisionId', result->>'decisionId') = $1`,
      [input.decisionId],
    );
    const latestMs = Number(latest.rows[0]?.latest_ms ?? 0);
    const nowMs = Date.now();
    const createdAt = new Date(
      Math.max(nowMs, Number.isFinite(latestMs) ? latestMs + 1 : nowMs),
    ).toISOString();
    const record = await insertOperationRecord(client, {
      ...input.operation,
      createdAt,
    });
    await insertOperationRecordEvent(client, record);
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [record.runId, "self-maintenance.decision", input.event],
    );
    await client.query("COMMIT");
    return record;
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

export async function getOperation(
  pool: Pool,
  id: string,
): Promise<OperationRecord | null> {
  if (!isUuidValue(id)) return null;
  return queryOperationRecord(pool, id.trim());
}

export async function getOperationResolution(
  pool: Pool,
  targetOperationId: string,
): Promise<OperationRecord | null> {
  return queryOperationResolution(pool, targetOperationId);
}

export async function listOperationResolutions(
  pool: Pool,
  options: {
    projectId?: string;
    targetOperationId?: string;
  } = {},
): Promise<OperationRecord[]> {
  return queryOperationResolutions(pool, options);
}

export async function recordOperationResolution(
  pool: Pool,
  input: RecordOperationInput,
  targetOperationId: string,
): Promise<OperationRecord> {
  if (!isUuidValue(targetOperationId)) {
    throw new StoreError(
      "operation-resolution-conflict",
      "target operation not found",
    );
  }
  const derivedTarget = resolveOperationTargetId(input);
  if (!derivedTarget || derivedTarget !== targetOperationId) {
    throw new StoreError(
      "operation-resolution-conflict",
      "resolution does not reference the target operation",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `operation-resolution:${targetOperationId}`,
    ]);
    const targetResult = await client.query(
      "SELECT * FROM operations WHERE id = $1 FOR UPDATE",
      [targetOperationId],
    );
    if (!targetResult.rows[0]) {
      throw new StoreError(
        "operation-resolution-conflict",
        "target operation not found",
      );
    }
    const target = rowToOperationRecord(targetResult.rows[0]);
    if (target.decision !== "requires-confirmation") {
      throw new StoreError(
        "operation-resolution-conflict",
        "operation is not pending",
      );
    }
    const existing = await queryOperationResolution(client, targetOperationId);
    if (existing) {
      throw new StoreError(
        "operation-resolution-conflict",
        "operation already resolved",
      );
    }
    const record = await insertOperationRecord(client, input);
    await insertOperationRecordEvent(client, record);
    await client.query("COMMIT");
    return record;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    if (
      error instanceof Error &&
      "code" in error &&
      (error as { code?: string }).code === "23505"
    ) {
      throw new StoreError(
        "operation-resolution-conflict",
        "operation already resolved",
      );
    }
    throw error;
  } finally {
    client.release();
  }
}
