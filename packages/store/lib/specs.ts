import type {
  DecompositionArtifact,
  RunStatus,
  SpecDocument,
} from "@software-factory/core";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { toIsoString } from "./run-records";
import { StoreError } from "./store-error";

/** One message of a person and, when its Run answered, a version of the Spec. */
export interface SpecTurn {
  version: number;
  message: string;
  actor: string;
  runId: string | null;
  runStatus: RunStatus | null;
  reply: string | null;
  /** Null until the Run succeeds with a valid Spec. */
  document: SpecDocument | null;
  createdAt: string;
}

export interface SpecRecord {
  id: string;
  projectId: string;
  title: string;
  approvedVersion: number | null;
  /** The version in force: the approved one, or else the last answer. */
  currentVersion: number | null;
  approvedBy: string | null;
  issue: { repository: string; number: number } | null;
  missionId: string | null;
  createdAt: string;
  turns: SpecTurn[];
}

type Db = Pool | PoolClient;

const FINISHED = ["succeeded", "failed", "blocked", "cancelled"];

export const SPEC_SCHEMA = `
    CREATE TABLE IF NOT EXISTS specs (
      id uuid PRIMARY KEY,
      project_id text NOT NULL REFERENCES projects(id),
      title text NOT NULL,
      approved_version integer,
      approved_by text,
      issue_repository text,
      issue_number integer,
      mission_id text REFERENCES missions(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS specs_project_idx ON specs(project_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS spec_turns (
      spec_id uuid NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
      version integer NOT NULL,
      message text NOT NULL,
      actor text NOT NULL,
      run_id uuid UNIQUE REFERENCES runs(id) ON DELETE SET NULL,
      reply text,
      document jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (spec_id, version)
    );
`;

async function load(db: Db, rows: QueryResultRow[]) {
  const turns = await db.query(
    `SELECT t.*, r.status AS run_status FROM spec_turns t
     LEFT JOIN runs r ON r.id = t.run_id
     WHERE t.spec_id = ANY($1::uuid[]) ORDER BY t.version`,
    [rows.map(({ id }) => id)],
  );
  return rows.map((row): SpecRecord => {
    const own = turns.rows.filter((turn) => turn.spec_id === row.id);
    return {
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      approvedVersion: row.approved_version,
      currentVersion:
        row.approved_version ??
        own.filter(({ document }) => document !== null).at(-1)?.version ??
        null,
      approvedBy: row.approved_by,
      issue:
        row.issue_number === null
          ? null
          : { repository: row.issue_repository, number: row.issue_number },
      missionId: row.mission_id,
      createdAt: toIsoString(row.created_at),
      turns: own.map((turn) => ({
        version: turn.version,
        message: turn.message,
        actor: turn.actor,
        runId: turn.run_id,
        runStatus: turn.run_status,
        reply: turn.reply,
        document: turn.document,
        createdAt: toIsoString(turn.created_at),
      })),
    };
  });
}

export async function listSpecs(
  pool: Pool,
  filter: { projectId?: string } = {},
): Promise<SpecRecord[]> {
  const found = await pool.query(
    `SELECT * FROM specs WHERE $1::text IS NULL OR project_id = $1
     ORDER BY created_at DESC LIMIT 100`,
    [filter.projectId ?? null],
  );
  return load(pool, found.rows);
}

export async function getSpec(
  pool: Pool,
  id: unknown,
): Promise<SpecRecord | null> {
  const found = await pool.query("SELECT * FROM specs WHERE id::text = $1", [
    String(id),
  ]);
  return (await load(pool, found.rows))[0] ?? null;
}

async function changeSpec<T>(
  pool: Pool,
  input: { specId: string; projectId: string },
  change: (client: PoolClient, spec: SpecRecord) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT * FROM specs WHERE id::text = $1 AND project_id = $2 FOR UPDATE",
      [input.specId, input.projectId],
    );
    const [spec] = await load(client, found.rows);
    if (!spec)
      throw new StoreError("spec-not-found", "spec not found in this project");
    const result = await change(client, spec);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function createSpec(
  pool: Pool,
  input: { projectId: string; title: string },
): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query(
    "INSERT INTO specs (id, project_id, title) VALUES ($1, $2, $3)",
    [id, input.projectId, input.title],
  );
  return id;
}

/**
 * Reserves the next version for a message. Only one message is answered at a
 * time, and an approved Spec no longer changes.
 */
export async function addSpecTurn(
  pool: Pool,
  input: { specId: string; projectId: string; message: string; actor: string },
): Promise<number> {
  return changeSpec(pool, input, async (client, spec) => {
    if (spec.approvedVersion !== null)
      throw new StoreError(
        "spec-conflict",
        `version ${spec.approvedVersion} is approved; start another spec`,
      );
    const last = spec.turns.at(-1);
    if (last?.runStatus && !FINISHED.includes(last.runStatus))
      throw new StoreError(
        "spec-conflict",
        "the architect is still answering the previous message",
      );
    const version = (last?.version ?? 0) + 1;
    await client.query(
      `INSERT INTO spec_turns (spec_id, version, message, actor)
       VALUES ($1, $2, $3, $4)`,
      [spec.id, version, input.message, input.actor],
    );
    return version;
  });
}

export async function setSpecTurnRun(
  pool: Pool,
  input: { specId: string; version: number; runId: string },
): Promise<void> {
  await pool.query(
    "UPDATE spec_turns SET run_id = $3 WHERE spec_id = $1 AND version = $2",
    [input.specId, input.version, input.runId],
  );
}

/** Keeps the answer of a planning Run, in the transaction that ends the Run. */
export async function recordSpecAnswer(
  db: { query(sql: string, params: unknown[]): Promise<unknown> },
  runId: string,
  artifact: DecompositionArtifact,
): Promise<void> {
  await db.query(
    "UPDATE spec_turns SET reply = $2, document = $3 WHERE run_id = $1",
    [
      runId,
      artifact.reply ?? null,
      artifact.spec ? JSON.stringify(artifact.spec) : null,
    ],
  );
}

/** Fixes the version that may be published and dispatched. Repeatable. */
export async function approveSpec(
  pool: Pool,
  input: { specId: string; projectId: string; version: number; actor: string },
): Promise<SpecRecord> {
  return changeSpec(pool, input, async (client, spec) => {
    const turn = spec.turns.find(({ version }) => version === input.version);
    if (!turn?.document)
      throw new StoreError(
        "spec-conflict",
        `version ${input.version} has no answer from the architect`,
      );
    if (turn.document.questions.length > 0)
      throw new StoreError(
        "spec-conflict",
        `version ${input.version} still has ${turn.document.questions.length} open question(s)`,
      );
    if (spec.approvedVersion === null) {
      await client.query(
        "UPDATE specs SET approved_version = $2, approved_by = $3 WHERE id = $1",
        [spec.id, input.version, input.actor],
      );
      return {
        ...spec,
        approvedVersion: input.version,
        approvedBy: input.actor,
      };
    }
    if (spec.approvedVersion !== input.version)
      throw new StoreError(
        "spec-conflict",
        `version ${spec.approvedVersion} is already approved`,
      );
    return spec;
  });
}

/** Links the Issue, and the slices of the approved version, to the Spec. */
export async function setSpecIssue(
  pool: Pool,
  input: { specId: string; repository: string; number: number },
): Promise<void> {
  await pool.query(
    `WITH spec AS (
       UPDATE specs SET issue_repository = $2, issue_number = $3
       WHERE id = $1 RETURNING id, approved_version
     )
     UPDATE decomposition_slices s SET repository = $2, issue_number = $3
     FROM spec JOIN spec_turns t
       ON t.spec_id = spec.id AND t.version = spec.approved_version
     WHERE s.run_id = t.run_id`,
    [input.specId, input.repository, input.number],
  );
}

export async function setSpecMission(
  pool: Pool,
  input: { specId: string; missionId: string },
): Promise<void> {
  await pool.query("UPDATE specs SET mission_id = $2 WHERE id = $1", [
    input.specId,
    input.missionId,
  ]);
}
