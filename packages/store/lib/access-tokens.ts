import {
  ACCESS_TOKEN_ROTATION_GRACE_MS,
  type AccessSubject,
  type AccessSurface,
  type AccessTokenRecord,
} from "@software-factory/core";
import type { Pool, QueryResultRow } from "pg";

export const ACCESS_TOKEN_SCHEMA = `
  CREATE TABLE IF NOT EXISTS access_tokens (
    id uuid PRIMARY KEY,
    subject_kind text NOT NULL CHECK (subject_kind IN ('runner', 'operator')),
    subject_id text NOT NULL,
    surface text,
    token_hash text NOT NULL,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    rotated_from uuid REFERENCES access_tokens(id)
  );
  CREATE INDEX IF NOT EXISTS access_tokens_subject_idx
    ON access_tokens(subject_kind, subject_id, expires_at DESC);
`;

const iso = (value: unknown): string => new Date(value as string).toISOString();

function rowToAccessToken(row: QueryResultRow): AccessTokenRecord {
  const subject: AccessSubject =
    row.subject_kind === "runner"
      ? { kind: "runner", runnerId: row.subject_id }
      : {
          kind: "operator",
          operatorId: row.subject_id,
          surface: row.surface as AccessSurface,
        };
  return {
    id: row.id,
    subject,
    tokenHash: row.token_hash,
    createdAt: iso(row.created_at),
    expiresAt: iso(row.expires_at),
    revokedAt: row.revoked_at === null ? null : iso(row.revoked_at),
    rotatedFrom: row.rotated_from,
  };
}

/**
 * Persists a token record. When it rotates another token, the previous one
 * stops working after a short grace period, in the same transaction.
 */
export async function createAccessToken(
  pool: Pool,
  record: AccessTokenRecord,
): Promise<void> {
  const { subject } = record;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (record.rotatedFrom) {
      // A repeated rotation replaces the token whose response was lost.
      await client.query(
        `UPDATE access_tokens SET revoked_at = LEAST(revoked_at, $2::timestamptz)
         WHERE rotated_from = $1`,
        [record.rotatedFrom, record.createdAt],
      );
      await client.query(
        `UPDATE access_tokens
         SET revoked_at = LEAST(revoked_at, $2::timestamptz)
         WHERE id = $1`,
        [
          record.rotatedFrom,
          new Date(
            Date.parse(record.createdAt) + ACCESS_TOKEN_ROTATION_GRACE_MS,
          ).toISOString(),
        ],
      );
    }
    await client.query(
      `INSERT INTO access_tokens
         (id, subject_kind, subject_id, surface, token_hash, created_at, expires_at, revoked_at, rotated_from)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        record.id,
        subject.kind,
        subject.kind === "runner" ? subject.runnerId : subject.operatorId,
        subject.kind === "operator" ? subject.surface : null,
        record.tokenHash,
        record.createdAt,
        record.expiresAt,
        record.revokedAt,
        record.rotatedFrom,
      ],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getAccessToken(
  pool: Pool,
  id: string,
): Promise<AccessTokenRecord | null> {
  const result = await pool.query("SELECT * FROM access_tokens WHERE id = $1", [
    id,
  ]);
  return result.rows[0] ? rowToAccessToken(result.rows[0]) : null;
}

/** Newest first; the hash stays inside the store's callers. */
export async function listAccessTokens(
  pool: Pool,
): Promise<AccessTokenRecord[]> {
  const result = await pool.query(
    "SELECT * FROM access_tokens ORDER BY created_at DESC, id LIMIT 500",
  );
  return result.rows.map(rowToAccessToken);
}

/** Revokes a token and everything rotated from it. Null when it is unknown. */
export async function revokeAccessToken(
  pool: Pool,
  id: string,
  now: Date,
): Promise<AccessTokenRecord | null> {
  const result = await pool.query(
    `WITH RECURSIVE family AS (
       SELECT id FROM access_tokens WHERE id = $1
       UNION
       SELECT child.id FROM access_tokens child
       JOIN family ON child.rotated_from = family.id
     )
     UPDATE access_tokens SET revoked_at = LEAST(revoked_at, $2::timestamptz)
     WHERE id IN (SELECT id FROM family) RETURNING *`,
    [id, now.toISOString()],
  );
  const row = result.rows.find((candidate) => candidate.id === id);
  return row ? rowToAccessToken(row) : null;
}
