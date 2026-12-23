import {
  evaluateSecretUse,
  type SecretEnvironment,
  type SecretGrant,
  type SecretRefusal,
  type TaskKind,
} from "@software-factory/core";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { toIsoString } from "./run-records";
import { StoreError } from "./store-error";

/** Only sealed values live here; the key to read them never does. */
export const VAULT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS vault_secrets (
    id uuid PRIMARY KEY,
    project_id text NOT NULL REFERENCES projects(id),
    environment text NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    integration text,
    origins jsonb NOT NULL,
    version integer NOT NULL DEFAULT 1,
    key_id text,
    enc text,
    ct text,
    expires_at timestamptz,
    registered_by text NOT NULL,
    registered_at timestamptz NOT NULL DEFAULT now(),
    replaced_at timestamptz,
    retired_at timestamptz,
    CHECK (retired_at IS NOT NULL OR (enc IS NOT NULL AND ct IS NOT NULL))
  );
  ALTER TABLE vault_secrets ADD COLUMN IF NOT EXISTS note text;
  ALTER TABLE vault_secrets ADD COLUMN IF NOT EXISTS replaced_by text;
  CREATE UNIQUE INDEX IF NOT EXISTS vault_secrets_name_idx
    ON vault_secrets(project_id, environment, name) WHERE retired_at IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS vault_secrets_integration_idx
    ON vault_secrets(project_id, environment, integration)
    WHERE retired_at IS NULL AND integration IS NOT NULL;
  CREATE TABLE IF NOT EXISTS vault_grants (
    id uuid PRIMARY KEY,
    secret_id uuid NOT NULL REFERENCES vault_secrets(id),
    task text NOT NULL,
    run_id uuid,
    actions jsonb NOT NULL,
    expires_at timestamptz NOT NULL,
    reason text NOT NULL,
    granted_by text NOT NULL,
    granted_at timestamptz NOT NULL DEFAULT now(),
    revoked_by text,
    revoked_at timestamptz
  );
  CREATE INDEX IF NOT EXISTS vault_grants_secret_idx ON vault_grants(secret_id);
  CREATE TABLE IF NOT EXISTS vault_uses (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    project_id text NOT NULL,
    secret_id uuid NOT NULL REFERENCES vault_secrets(id),
    secret_version integer NOT NULL,
    grant_id uuid,
    actor text NOT NULL,
    run_id uuid,
    action text NOT NULL,
    outcome text NOT NULL,
    detail text
  );
  CREATE INDEX IF NOT EXISTS vault_uses_project_idx ON vault_uses(project_id, id DESC);
`;

export interface VaultSecret {
  id: string;
  projectId: string;
  environment: SecretEnvironment;
  name: string;
  kind: string;
  /** The integration that uses it, or null when a browser does. */
  integration: string | null;
  origins: string[];
  /** Readable by everyone, agents included: who a test account is. */
  note: string | null;
  version: number;
  keyId: string;
  expiresAt: string | null;
  registeredBy: string;
  registeredAt: string;
  replacedAt: string | null;
  replacedBy: string | null;
  grants: SecretGrant[];
}

export interface SealedSecret {
  keyId: string;
  enc: string;
  ct: string;
}

export interface VaultUse {
  id: number;
  at: string;
  projectId: string;
  secretId: string;
  secretName: string;
  environment: string;
  secretVersion: number;
  grantId: string | null;
  actor: string;
  runId: string | null;
  action: string;
  /** `started` stays only when the Orchestrator ended in the middle. */
  outcome: "started" | "done" | "failed" | "refused";
  detail: string | null;
}

export type SecretUseDecision =
  | { ok: true; useId: number; secret: VaultSecret; sealed: SealedSecret }
  | { ok: false; reason: SecretRefusal };

const mapGrant = (row: QueryResultRow): SecretGrant => ({
  id: row.id,
  secretId: row.secret_id,
  task: row.task as TaskKind,
  runId: row.run_id,
  actions: row.actions,
  expiresAt: toIsoString(row.expires_at),
  revokedAt: row.revoked_at && toIsoString(row.revoked_at),
  reason: row.reason,
  grantedBy: row.granted_by,
  grantedAt: toIsoString(row.granted_at),
});

/** Never carries the sealed value, so that no view can return it. */
const mapSecret = (
  row: QueryResultRow,
  grants: SecretGrant[] = [],
): VaultSecret => ({
  id: row.id,
  projectId: row.project_id,
  environment: row.environment,
  name: row.name,
  kind: row.kind,
  integration: row.integration,
  origins: row.origins,
  note: row.note,
  version: row.version,
  keyId: row.key_id,
  expiresAt: row.expires_at && toIsoString(row.expires_at),
  registeredBy: row.registered_by,
  registeredAt: toIsoString(row.registered_at),
  replacedAt: row.replaced_at && toIsoString(row.replaced_at),
  replacedBy: row.replaced_by,
  grants,
});

const mapSealed = (row: QueryResultRow): SealedSecret => ({
  keyId: row.key_id,
  enc: row.enc,
  ct: row.ct,
});

const refuse = (reason: string) => new StoreError("operation-rejected", reason);

async function inTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const audit = async (
  client: PoolClient | Pool,
  secret: Pick<VaultSecret, "id" | "projectId" | "version">,
  entry: Pick<VaultUse, "actor" | "action" | "outcome"> &
    Partial<Pick<VaultUse, "grantId" | "runId" | "detail">>,
): Promise<number> => {
  const inserted = await client.query(
    `INSERT INTO vault_uses
       (project_id, secret_id, secret_version, grant_id, actor, run_id, action,
        outcome, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      secret.projectId,
      secret.id,
      secret.version,
      entry.grantId ?? null,
      entry.actor,
      entry.runId ?? null,
      entry.action,
      entry.outcome,
      entry.detail ?? null,
    ],
  );
  return Number(inserted.rows[0].id);
};

/** The value that a replacement leaves behind is gone for good. */
export async function saveVaultSecret(
  pool: Pool,
  input: Pick<
    VaultSecret,
    | "projectId"
    | "environment"
    | "name"
    | "kind"
    | "integration"
    | "origins"
    | "expiresAt"
  > & {
    /** Undefined keeps the one that a replacement finds. */
    note?: string | null;
    sealed: SealedSecret;
    replace: boolean;
    actor: string;
  },
): Promise<VaultSecret> {
  const { sealed } = input;
  return inTransaction(pool, async (client) => {
    const saved = input.replace
      ? await client.query(
          // The facts the seal authenticates stay as they were registered.
          `UPDATE vault_secrets
           SET version = version + 1, key_id = $4, enc = $5, ct = $6,
               expires_at = $7, replaced_at = now(), replaced_by = $10,
               note = CASE WHEN $8 THEN $9 ELSE note END
           WHERE project_id = $1 AND environment = $2 AND name = $3
             AND retired_at IS NULL
           RETURNING *`,
          [
            input.projectId,
            input.environment,
            input.name,
            sealed.keyId,
            sealed.enc,
            sealed.ct,
            input.expiresAt,
            input.note !== undefined,
            input.note ?? null,
            input.actor,
          ],
        )
      : await client.query(
          `INSERT INTO vault_secrets
             (id, project_id, environment, name, kind, integration, origins,
              key_id, enc, ct, expires_at, registered_by, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           ON CONFLICT DO NOTHING RETURNING *`,
          [
            randomUUID(),
            input.projectId,
            input.environment,
            input.name,
            input.kind,
            input.integration,
            JSON.stringify(input.origins),
            sealed.keyId,
            sealed.enc,
            sealed.ct,
            input.expiresAt,
            input.actor,
            input.note ?? null,
          ],
        );
    if (!saved.rows[0])
      throw refuse(
        input.replace
          ? "não existe um segredo com este nome neste ambiente"
          : "já existe um segredo com este nome, ou para esta integração, neste ambiente",
      );
    const secret = mapSecret(saved.rows[0]);
    await audit(client, secret, {
      actor: input.actor,
      action: input.replace ? "vault.replace" : "vault.register",
      outcome: "done",
    });
    return secret;
  });
}

/** Ends a secret and its grants, and erases the value. */
export async function retireVaultSecret(
  pool: Pool,
  input: { id: string; projectId: string; actor: string; reason: string },
): Promise<VaultSecret> {
  return inTransaction(pool, async (client) => {
    const retired = await client.query(
      `UPDATE vault_secrets SET retired_at = now(), enc = NULL, ct = NULL
       WHERE id::text = $1 AND project_id = $2 AND retired_at IS NULL
       RETURNING *`,
      [input.id, input.projectId],
    );
    if (!retired.rows[0]) throw refuse("não existe um segredo ativo com este id");
    await client.query(
      `UPDATE vault_grants SET revoked_at = now(), revoked_by = $2
       WHERE secret_id = $1 AND revoked_at IS NULL`,
      [retired.rows[0].id, input.actor],
    );
    const secret = mapSecret(retired.rows[0]);
    await audit(client, secret, {
      actor: input.actor,
      action: "vault.retire",
      outcome: "done",
      detail: input.reason,
    });
    return secret;
  });
}

export async function listVaultSecrets(
  pool: Pool,
  input: { projectId?: string | null } = {},
): Promise<VaultSecret[]> {
  const secrets = await pool.query(
    `SELECT * FROM vault_secrets
     WHERE retired_at IS NULL AND ($1::text IS NULL OR project_id = $1)
     ORDER BY project_id, environment, name`,
    [input.projectId ?? null],
  );
  const grants = await pool.query(
    `SELECT * FROM vault_grants WHERE secret_id = ANY($1::uuid[])
     ORDER BY granted_at DESC`,
    [secrets.rows.map(({ id }) => id)],
  );
  return secrets.rows.map((row) =>
    mapSecret(
      row,
      grants.rows.filter((grant) => grant.secret_id === row.id).map(mapGrant),
    ),
  );
}

export async function grantVaultSecret(
  pool: Pool,
  input: Pick<
    SecretGrant,
    "secretId" | "task" | "runId" | "actions" | "expiresAt" | "reason"
  > & { projectId: string; actor: string },
): Promise<SecretGrant> {
  return inTransaction(pool, async (client) => {
    const found = await client.query(
      `SELECT * FROM vault_secrets
       WHERE id::text = $1 AND project_id = $2 AND retired_at IS NULL FOR SHARE`,
      [input.secretId, input.projectId],
    );
    if (!found.rows[0]) throw refuse("não existe um segredo ativo com este id");
    const granted = await client.query(
      `INSERT INTO vault_grants
         (id, secret_id, task, run_id, actions, expires_at, reason, granted_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [
        randomUUID(),
        found.rows[0].id,
        input.task,
        input.runId,
        JSON.stringify(input.actions),
        input.expiresAt,
        input.reason,
        input.actor,
      ],
    );
    const grant = mapGrant(granted.rows[0]);
    await audit(client, mapSecret(found.rows[0]), {
      actor: input.actor,
      action: "vault.grant",
      outcome: "done",
      grantId: grant.id,
      runId: grant.runId,
      detail: `${grant.task}: ${grant.actions.join(", ")}`,
    });
    return grant;
  });
}

export async function revokeVaultGrant(
  pool: Pool,
  input: { id: string; projectId: string; actor: string; reason: string },
): Promise<SecretGrant> {
  return inTransaction(pool, async (client) => {
    const revoked = await client.query(
      `UPDATE vault_grants g SET revoked_at = now(), revoked_by = $3
       FROM vault_secrets s
       WHERE g.id::text = $1 AND s.id = g.secret_id AND s.project_id = $2
         AND g.revoked_at IS NULL
       RETURNING g.*, s.project_id, s.version`,
      [input.id, input.projectId, input.actor],
    );
    const row = revoked.rows[0];
    if (!row) throw refuse("não existe uma concessão ativa com este id");
    await audit(
      client,
      { id: row.secret_id, projectId: row.project_id, version: row.version },
      {
        actor: input.actor,
        action: "vault.revoke",
        outcome: "done",
        grantId: row.id,
        detail: input.reason,
      },
    );
    return mapGrant(row);
  });
}

/**
 * Whether the text behind a Run came from outside: the Run, one it continues
 * or one that caused it was started by GitHub.
 */
async function hasExternalText(
  client: PoolClient | Pool,
  runId: string,
): Promise<boolean> {
  const found = await client.query(
    `WITH RECURSIVE chain AS (
       SELECT id, 1 AS depth FROM runs WHERE id::text = $1
       UNION
       SELECT source.id, chain.depth + 1
       FROM chain
       JOIN runs r ON r.id = chain.id
       LEFT JOIN triggers t ON t.id = r.trigger_id
       JOIN runs source ON source.id = r.previous_run_id
         OR source.id::text = t.origin->>'sourceRunId'
       WHERE chain.depth < 200
     )
     SELECT 1 FROM chain
     JOIN runs r ON r.id = chain.id
     LEFT JOIN triggers t ON t.id = r.trigger_id
     WHERE r.issue_number IS NOT NULL OR t.origin->>'kind' = 'github'
     LIMIT 1`,
    [runId],
  );
  return found.rows.length > 0;
}

/** Active secrets that some grant lets this Run use right now. */
export async function listGrantedSecrets(
  pool: Pool,
  input: { runId: string; now: Date },
): Promise<{ secret: VaultSecret; actions: string[] }[]> {
  const found = await pool.query("SELECT * FROM runs WHERE id::text = $1", [
    input.runId,
  ]);
  const run = found.rows[0];
  if (!run) return [];
  const externalText = await hasExternalText(pool, run.id);
  const secrets = await listVaultSecrets(pool, { projectId: run.project_id });
  return secrets
    .map((secret) => ({
      secret,
      actions: [...new Set(secret.grants.flatMap((grant) => grant.actions))]
        .filter(
          (action) =>
            evaluateSecretUse({
              run: { id: run.id, task: run.task, active: true, externalText },
              secret,
              grants: secret.grants,
              action,
              // The effect is checked again when the action is requested.
              effect: "read",
              now: input.now,
            }).ok,
        )
        .sort(),
    }))
    .filter(({ actions }) => actions.length > 0);
}

/**
 * Decides one use and records it, granted or refused, before anything opens
 * the value. Returns null when the project has no such secret.
 */
export async function authorizeSecretUse(
  pool: Pool,
  input: {
    runId: string;
    runnerId: string;
    environment: string;
    /** Finds the secret by the integration, or by its own name. */
    integration: string | null;
    name: string | null;
    action: string;
    effect: "read" | "write" | "destructive";
    namedRun?: boolean;
    prohibited?: SecretRefusal | null;
    now: Date;
  },
): Promise<SecretUseDecision | null> {
  return inTransaction(pool, async (client) => {
    const runs = await client.query(
      "SELECT * FROM runs WHERE id::text = $1 FOR SHARE",
      [input.runId],
    );
    const run = runs.rows[0];
    if (!run) return null;
    const secrets = await client.query(
      `SELECT * FROM vault_secrets
       WHERE project_id = $1 AND environment = $2 AND retired_at IS NULL
         AND integration IS NOT DISTINCT FROM $3
         AND ($4::text IS NULL OR name = $4)
       FOR SHARE`,
      [run.project_id, input.environment, input.integration, input.name],
    );
    const row = secrets.rows[0];
    if (!row) return null;
    // Locked, so that a revocation either comes first or waits for the audit.
    const grants = await client.query(
      "SELECT * FROM vault_grants WHERE secret_id = $1 FOR SHARE",
      [row.id],
    );
    const secret = mapSecret(row);
    const decision = input.prohibited
      ? { ok: false as const, reason: input.prohibited, grantId: null }
      : evaluateSecretUse({
          run: {
            id: run.id,
            task: run.task,
            active:
              ["assigned", "running"].includes(run.status) &&
              run.assigned_runner === input.runnerId,
            externalText: await hasExternalText(client, run.id),
          },
          secret,
          grants: grants.rows.map(mapGrant),
          action: input.action,
          effect: input.effect,
          namedRun: input.namedRun,
          now: input.now,
        });
    const useId = await audit(client, secret, {
      actor: input.runnerId,
      runId: run.id,
      action: input.action,
      grantId: decision.grantId,
      outcome: decision.ok ? "started" : "refused",
      detail: decision.ok ? null : decision.reason,
    });
    return decision.ok
      ? { ok: true, useId, secret, sealed: mapSealed(row) }
      : { ok: false, reason: decision.reason };
  });
}

export async function finishSecretUse(
  pool: Pool,
  input: { useId: number; outcome: "done" | "failed"; detail: string | null },
): Promise<void> {
  await pool.query(
    `UPDATE vault_uses SET outcome = $2, detail = $3
     WHERE id = $1 AND outcome = 'started'`,
    [input.useId, input.outcome, input.detail],
  );
}

/** Values sealed with an older key, for the Broker to seal again. */
export async function listVaultValuesToReseal(
  pool: Pool,
  keyId: string,
): Promise<{ secret: VaultSecret; sealed: SealedSecret }[]> {
  const found = await pool.query(
    `SELECT * FROM vault_secrets
     WHERE retired_at IS NULL AND key_id <> $1 ORDER BY registered_at`,
    [keyId],
  );
  return found.rows.map((row) => ({
    secret: mapSecret(row),
    sealed: mapSealed(row),
  }));
}

/** Returns false when the value was replaced meanwhile. */
export async function resealVaultSecret(
  pool: Pool,
  input: { id: string; version: number; sealed: SealedSecret; actor: string },
): Promise<boolean> {
  return inTransaction(pool, async (client) => {
    const updated = await client.query(
      `UPDATE vault_secrets SET key_id = $3, enc = $4, ct = $5
       WHERE id = $1 AND version = $2 AND retired_at IS NULL RETURNING *`,
      [
        input.id,
        input.version,
        input.sealed.keyId,
        input.sealed.enc,
        input.sealed.ct,
      ],
    );
    if (!updated.rows[0]) return false;
    await audit(client, mapSecret(updated.rows[0]), {
      actor: input.actor,
      action: "vault.reseal",
      outcome: "done",
    });
    return true;
  });
}

export async function listVaultUses(
  pool: Pool,
  input: { projectId?: string | null; runId?: string | null; limit?: number },
): Promise<VaultUse[]> {
  const found = await pool.query(
    `SELECT u.*, s.name, s.environment
     FROM vault_uses u JOIN vault_secrets s ON s.id = u.secret_id
     WHERE ($1::text IS NULL OR u.project_id = $1)
       AND ($2::text IS NULL OR u.run_id::text = $2)
     ORDER BY u.id DESC LIMIT $3`,
    [input.projectId ?? null, input.runId ?? null, input.limit ?? 100],
  );
  return found.rows.map((row) => ({
    id: Number(row.id),
    at: toIsoString(row.at),
    projectId: row.project_id,
    secretId: row.secret_id,
    secretName: row.name,
    environment: row.environment,
    secretVersion: row.secret_version,
    grantId: row.grant_id,
    actor: row.actor,
    runId: row.run_id,
    action: row.action,
    outcome: row.outcome,
    detail: row.detail,
  }));
}
