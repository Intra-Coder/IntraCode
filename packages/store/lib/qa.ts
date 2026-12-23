import type {
  QaIntention,
  QaPlan,
  QaRegression,
  QaReport,
  QaVerdict,
} from "@software-factory/core";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { toIsoString } from "./run-records";
import { StoreError } from "./store-error";

export const QA_SCHEMA = `
  CREATE TABLE IF NOT EXISTS qa_assessments (
    id uuid PRIMARY KEY,
    project_id text NOT NULL REFERENCES projects(id),
    source_run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
    spec_id uuid REFERENCES specs(id) ON DELETE SET NULL,
    retest_of uuid REFERENCES qa_assessments(id) ON DELETE SET NULL,
    address text,
    commit_sha text,
    criteria jsonb NOT NULL,
    plan jsonb NOT NULL,
    hypothesis boolean NOT NULL,
    status text NOT NULL DEFAULT 'running',
    verdict text,
    outcome jsonb,
    issue_number integer,
    rework_run_id uuid,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
  );
  CREATE INDEX IF NOT EXISTS qa_assessments_project_idx
    ON qa_assessments(project_id, created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS qa_assessments_retest_idx
    ON qa_assessments(retest_of) WHERE retest_of IS NOT NULL;
  CREATE TABLE IF NOT EXISTS qa_executions (
    run_id uuid PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
    assessment_id uuid NOT NULL REFERENCES qa_assessments(id) ON DELETE CASCADE,
    intention_id text,
    audits boolean NOT NULL DEFAULT false,
    report jsonb
  );
  CREATE INDEX IF NOT EXISTS qa_executions_assessment_idx
    ON qa_executions(assessment_id);
  CREATE TABLE IF NOT EXISTS qa_files (
    run_id uuid NOT NULL REFERENCES qa_executions(run_id) ON DELETE CASCADE,
    name text NOT NULL,
    content_type text NOT NULL,
    content bytea NOT NULL,
    PRIMARY KEY (run_id, name)
  );
  CREATE TABLE IF NOT EXISTS qa_regressions (
    id uuid PRIMARY KEY,
    project_id text NOT NULL REFERENCES projects(id),
    assessment_id uuid REFERENCES qa_assessments(id) ON DELETE SET NULL,
    intention jsonb NOT NULL,
    steps jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS qa_regressions_intention_idx
    ON qa_regressions(project_id, (intention->>'id'));
`;

/** The answer about one intention, kept once the assessment ends. */
export interface QaOutcome {
  reasons: string[];
  intentions: {
    id: string;
    verdict: QaVerdict;
    cause: string | null;
    reasons: string[];
  }[];
}

export interface QaExecution {
  runId: string;
  /** Null when the Run proposes the intentions. */
  intentionId: string | null;
  audits: boolean;
  runStatus: string;
  report: QaReport | null;
  files: { name: string; contentType: string }[];
}

export interface QaAssessment {
  id: string;
  projectId: string;
  sourceRunId: string | null;
  specId: string | null;
  retestOf: string | null;
  address: string | null;
  commitSha: string | null;
  criteria: string[];
  plan: QaPlan;
  /** Nobody confirmed the intentions yet. */
  hypothesis: boolean;
  status: "running" | "finished" | "stopped";
  verdict: QaVerdict | null;
  outcome: QaOutcome | null;
  issueNumber: number | null;
  reworkRunId: string | null;
  createdBy: string;
  createdAt: string;
  finishedAt: string | null;
  executions: QaExecution[];
}

type Db = Pool | PoolClient;

async function load(db: Db, rows: QueryResultRow[]): Promise<QaAssessment[]> {
  const executions = await db.query(
    `SELECT e.*, r.status AS run_status, COALESCE((
       SELECT jsonb_agg(jsonb_build_object('name', f.name, 'contentType', f.content_type) ORDER BY f.name)
       FROM qa_files f WHERE f.run_id = e.run_id), '[]') AS files
     FROM qa_executions e JOIN runs r ON r.id = e.run_id
     WHERE e.assessment_id = ANY($1::uuid[]) ORDER BY r.created_at, r.id`,
    [rows.map(({ id }) => id)],
  );
  return rows.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    sourceRunId: row.source_run_id,
    specId: row.spec_id,
    retestOf: row.retest_of,
    address: row.address,
    commitSha: row.commit_sha,
    criteria: row.criteria,
    plan: row.plan,
    hypothesis: row.hypothesis,
    status: row.status,
    verdict: row.verdict,
    outcome: row.outcome,
    issueNumber: row.issue_number,
    reworkRunId: row.rework_run_id,
    createdBy: row.created_by,
    createdAt: toIsoString(row.created_at),
    finishedAt: row.finished_at && toIsoString(row.finished_at),
    executions: executions.rows
      .filter((execution) => execution.assessment_id === row.id)
      .map((execution) => ({
        runId: execution.run_id,
        intentionId: execution.intention_id,
        audits: execution.audits,
        runStatus: execution.run_status,
        report: execution.report,
        files: execution.files,
      })),
  }));
}

export async function listQaAssessments(
  pool: Pool,
  filter: {
    projectId?: string;
    status?: "running" | "finished";
    hypothesis?: true;
  } = {},
): Promise<QaAssessment[]> {
  const found = await pool.query(
    `SELECT * FROM qa_assessments
     WHERE ($1::text IS NULL OR project_id = $1) AND ($2::text IS NULL OR status = $2)
       AND (NOT $3::boolean OR hypothesis)
     ORDER BY created_at DESC LIMIT 100`,
    [
      filter.projectId ?? null,
      filter.status ?? null,
      filter.hypothesis ?? false,
    ],
  );
  return load(pool, found.rows);
}

/**
 * Finds an assessment by its id, by one of its Runs, or the latest one that
 * was not stopped about what a Run delivered.
 */
export async function getQaAssessment(
  pool: Pool,
  key:
    | { id: unknown }
    | { runId: string }
    | { reworkRunId: string }
    | { deliveredBy: string },
): Promise<QaAssessment | null> {
  const [where, value] =
    "id" in key
      ? ["id::text = $1", String(key.id)]
      : "runId" in key
        ? [
            "id = (SELECT assessment_id FROM qa_executions WHERE run_id::text = $1)",
            key.runId,
          ]
        : "reworkRunId" in key
          ? ["rework_run_id::text = $1", key.reworkRunId]
          : [
              "source_run_id::text = $1 AND status <> 'stopped'",
              key.deliveredBy,
            ];
  const found = await pool.query(
    `SELECT * FROM qa_assessments WHERE ${where} ORDER BY created_at DESC LIMIT 1`,
    [value],
  );
  return (await load(pool, found.rows))[0] ?? null;
}

/** Returns null when this assessment was already retested. */
export async function createQaAssessment(
  pool: Pool,
  input: Pick<
    QaAssessment,
    | "projectId"
    | "sourceRunId"
    | "specId"
    | "retestOf"
    | "address"
    | "commitSha"
    | "criteria"
    | "plan"
    | "hypothesis"
    | "createdBy"
  >,
): Promise<string | null> {
  const id = crypto.randomUUID();
  const created = await pool.query(
    `INSERT INTO qa_assessments
       (id, project_id, source_run_id, spec_id, retest_of, address, commit_sha, criteria, plan, hypothesis, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (retest_of) WHERE retest_of IS NOT NULL DO NOTHING`,
    [
      id,
      input.projectId,
      input.sourceRunId,
      input.specId,
      input.retestOf,
      input.address,
      input.commitSha,
      JSON.stringify(input.criteria),
      JSON.stringify(input.plan),
      input.hypothesis,
      input.createdBy,
    ],
  );
  return created.rowCount === 1 ? id : null;
}

export async function addQaExecution(
  pool: Pool,
  input: {
    assessmentId: string;
    runId: string;
    intentionId: string | null;
    audits: boolean;
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO qa_executions (run_id, assessment_id, intention_id, audits)
     VALUES ($1, $2, $3, $4)`,
    [input.runId, input.assessmentId, input.intentionId, input.audits],
  );
}

/** Keeps what a Run observed, while it still has authority. Repeatable. */
export async function saveQaReport(
  pool: Pool,
  input: {
    runId: string;
    runnerId: string;
    fencingToken: number;
    report: QaReport;
    files: { name: string; contentType: string; content: Uint8Array }[];
  },
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const owned = await client.query(
      `SELECT 1 FROM runs WHERE id = $1 AND assigned_runner = $2 AND fencing_token = $3
         AND status IN ('assigned', 'running') FOR UPDATE`,
      [input.runId, input.runnerId, input.fencingToken],
    );
    const updated = owned.rows[0]
      ? await client.query(
          "UPDATE qa_executions SET report = $2 WHERE run_id = $1",
          [input.runId, JSON.stringify(input.report)],
        )
      : null;
    if (!updated?.rowCount)
      throw new StoreError("qa-rejected", "this Run may not report to the QA");
    await client.query("DELETE FROM qa_files WHERE run_id = $1", [input.runId]);
    for (const file of input.files)
      await client.query(
        "INSERT INTO qa_files (run_id, name, content_type, content) VALUES ($1, $2, $3, $4)",
        [input.runId, file.name, file.contentType, Buffer.from(file.content)],
      );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getQaFile(
  pool: Pool,
  input: { runId: string; name: string },
): Promise<{ contentType: string; content: Uint8Array<ArrayBuffer> } | null> {
  const found = await pool.query(
    "SELECT content_type, content FROM qa_files WHERE run_id::text = $1 AND name = $2",
    [input.runId, input.name],
  );
  const row = found.rows[0];
  return row
    ? { contentType: row.content_type, content: new Uint8Array(row.content) }
    : null;
}

/** Only a running assessment can stop. A finished one may be judged again. */
export async function updateQaAssessment(
  pool: Pool,
  id: string,
  change: {
    plan?: QaPlan;
    hypothesis?: false;
    end?: { verdict: QaVerdict; outcome: QaOutcome };
    stop?: true;
    issueNumber?: number;
    reworkRunId?: string;
  },
): Promise<boolean> {
  const status = change.end ? "finished" : change.stop ? "stopped" : null;
  const updated = await pool.query(
    `UPDATE qa_assessments SET
       plan = COALESCE($2::jsonb, plan),
       hypothesis = COALESCE($3, hypothesis),
       status = COALESCE($4, status),
       verdict = COALESCE($5, verdict),
       outcome = COALESCE($6::jsonb, outcome),
       issue_number = COALESCE($7, issue_number),
       rework_run_id = COALESCE($8::uuid, rework_run_id),
       finished_at = CASE WHEN $4::text IS NULL THEN finished_at ELSE now() END
     WHERE id = $1 AND status <> 'stopped' AND ($4 IS DISTINCT FROM 'stopped' OR status = 'running')`,
    [
      id,
      change.plan ? JSON.stringify(change.plan) : null,
      change.hypothesis ?? null,
      status,
      change.end?.verdict ?? null,
      change.end ? JSON.stringify(change.end.outcome) : null,
      change.issueNumber ?? null,
      change.reworkRunId ?? null,
    ],
  );
  return updated.rowCount === 1;
}

/** Keeps the path of a fixed defect. The latest path that works replaces it. */
export async function saveQaRegression(
  pool: Pool,
  input: {
    projectId: string;
    assessmentId: string;
    intention: QaIntention;
    steps: unknown[];
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO qa_regressions (id, project_id, assessment_id, intention, steps)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (project_id, (intention->>'id')) DO UPDATE
       SET intention = excluded.intention, steps = excluded.steps,
           assessment_id = excluded.assessment_id`,
    [
      crypto.randomUUID(),
      input.projectId,
      input.assessmentId,
      JSON.stringify(input.intention),
      JSON.stringify(input.steps),
    ],
  );
}

export async function listQaRegressions(
  pool: Pool,
  projectId: string,
): Promise<QaRegression[]> {
  const found = await pool.query(
    "SELECT id, intention, steps FROM qa_regressions WHERE project_id = $1 ORDER BY created_at",
    [projectId],
  );
  return found.rows.map(({ id, intention, steps }) => ({
    id,
    intention,
    steps,
  }));
}
