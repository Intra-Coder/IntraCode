import type { Pool } from "pg";
import type { RetentionItemKind } from "@software-factory/core";
import { lockResourceAuthority } from "./reservations";
import {
  applyRetentionLocalReportInTransaction,
  cleanRetentionArtifactInTransaction,
  cleanRetentionRunResultInTransaction,
  recordRetentionExpirationCheckedInTransaction,
  type RetentionArtifactRecord,
  type RetentionCleanupRecord,
  type RetentionGrantEventRecord,
  type RetentionLocalItemRecord,
  type RetentionLocalReportItemInput,
  rowToRetentionArtifact,
  rowToRetentionCleanup,
  rowToRetentionGrantEvent,
  rowToRetentionLocalItem,
} from "./retention";
import { rowToRun, type RunRecord } from "./run-records";

export async function listRetentionRuns(
  pool: Pool,
  projectId?: string,
): Promise<RunRecord[]> {
  const result = projectId
    ? await pool.query(
        "SELECT * FROM runs WHERE project_id = $1 ORDER BY created_at ASC, id ASC",
        [projectId],
      )
    : await pool.query("SELECT * FROM runs ORDER BY created_at ASC, id ASC");
  return result.rows.map(rowToRun);
}

export async function listRetentionArtifacts(
  pool: Pool,
  projectId?: string,
): Promise<RetentionArtifactRecord[]> {
  const result = projectId
    ? await pool.query(
        `SELECT a.id, a.run_id, r.project_id, a.kind, a.checksum, a.created_at,
                  octet_length(a.content)::bigint AS bytes,
                  (a.content IS NOT NULL AND a.checksum = encode(sha256(convert_to(a.content,'UTF8')),'hex')) AS verified
           FROM artifacts a JOIN runs r ON r.id = a.run_id
           WHERE a.content IS NOT NULL AND r.project_id = $1
           ORDER BY a.created_at ASC, a.id ASC`,
        [projectId],
      )
    : await pool.query(
        `SELECT a.id, a.run_id, r.project_id, a.kind, a.checksum, a.created_at,
                  octet_length(a.content)::bigint AS bytes,
                  (a.content IS NOT NULL AND a.checksum = encode(sha256(convert_to(a.content,'UTF8')),'hex')) AS verified
           FROM artifacts a JOIN runs r ON r.id = a.run_id
           WHERE a.content IS NOT NULL
           ORDER BY a.created_at ASC, a.id ASC`,
      );
  return result.rows.map(rowToRetentionArtifact);
}

export async function listRetentionGrantEvents(
  pool: Pool,
  projectId?: string,
): Promise<RetentionGrantEventRecord[]> {
  const result = projectId
    ? await pool.query(
        `SELECT e.run_id, e.type, e.data, e.created_at
           FROM events e JOIN runs r ON r.id = e.run_id
           WHERE e.type IN ('acceptance.granted','integration.granted')
             AND r.project_id = $1
           ORDER BY e.created_at ASC, e.id ASC`,
        [projectId],
      )
    : await pool.query(
        `SELECT e.run_id, e.type, e.data, e.created_at
           FROM events e JOIN runs r ON r.id = e.run_id
           WHERE e.type IN ('acceptance.granted','integration.granted')
           ORDER BY e.created_at ASC, e.id ASC`,
      );
  return result.rows
    .filter((row) => row.run_id !== null)
    .map(rowToRetentionGrantEvent);
}

export async function listRetentionCleanups(
  pool: Pool,
  options: { projectId?: string; runnerId?: string } = {},
): Promise<RetentionCleanupRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.runnerId) {
    params.push(options.runnerId);
    conditions.push(`runner_id = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT * FROM retention_cleanups ${where}
       ORDER BY cleaned_at DESC, id DESC`,
    params,
  );
  return result.rows.map(rowToRetentionCleanup);
}

export async function listRetentionLocalItems(
  pool: Pool,
  options: { projectId?: string; runnerId?: string } = {},
): Promise<RetentionLocalItemRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.runnerId) {
    params.push(options.runnerId);
    conditions.push(`runner_id = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT * FROM retention_local_items ${where}
       ORDER BY project_id NULLS LAST, item_kind, item_id`,
    params,
  );
  return result.rows.map(rowToRetentionLocalItem);
}

export async function recordRetentionExpiration(
  pool: Pool,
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
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const result = await recordRetentionExpirationCheckedInTransaction(
      client,
      input,
    );
    await client.query("COMMIT");
    return result;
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

export async function cleanRetentionArtifact(
  pool: Pool,
  input: {
    artifactId: string;
    projectId: string;
    runId: string;
    reason: string;
  },
): Promise<{
  cleaned: boolean;
  freedBytes: number;
  record: RetentionCleanupRecord | null;
}> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const result = await cleanRetentionArtifactInTransaction(client, input);
    await client.query("COMMIT");
    return result;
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

export async function cleanRetentionRunResult(
  pool: Pool,
  input: {
    runId: string;
    projectId: string;
    reason: string;
  },
): Promise<{
  cleaned: boolean;
  freedBytes: number;
  record: RetentionCleanupRecord | null;
}> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const result = await cleanRetentionRunResultInTransaction(client, input);
    await client.query("COMMIT");
    return result;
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

export async function recordRetentionLocalReport(
  pool: Pool,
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
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const result = await applyRetentionLocalReportInTransaction(client, input);
    await client.query("COMMIT");
    return result;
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
