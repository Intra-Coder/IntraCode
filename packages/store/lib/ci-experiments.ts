import type {
  CiExperimentVerdict,
  CiMetric,
  CiSample,
} from "@software-factory/core";
import { randomUUID } from "node:crypto";
import type { Pool, QueryResultRow } from "pg";
import { toIsoString } from "./run-records";
import { StoreError } from "./store-error";

export const CI_EXPERIMENT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS ci_experiments (
    id uuid PRIMARY KEY,
    project_id text NOT NULL REFERENCES projects(id),
    pipeline text NOT NULL,
    metric text NOT NULL,
    hypothesis text NOT NULL,
    baseline jsonb NOT NULL,
    candidate jsonb,
    commit_sha text,
    verdict jsonb,
    revert_run_id uuid,
    opened_by text NOT NULL,
    opened_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ci_experiments_open_idx
    ON ci_experiments(project_id, pipeline) WHERE closed_at IS NULL;
`;

export interface CiExperiment {
  id: string;
  projectId: string;
  pipeline: string;
  metric: CiMetric;
  hypothesis: string;
  baseline: CiSample[];
  candidate: CiSample[] | null;
  /** The one change under test. */
  commit: string | null;
  verdict: CiExperimentVerdict | null;
  revertRunId: string | null;
  openedBy: string;
  openedAt: string;
  closedAt: string | null;
}

const mapExperiment = (row: QueryResultRow): CiExperiment => ({
  id: row.id,
  projectId: row.project_id,
  pipeline: row.pipeline,
  metric: row.metric,
  hypothesis: row.hypothesis,
  baseline: row.baseline,
  candidate: row.candidate,
  commit: row.commit_sha,
  verdict: row.verdict,
  revertRunId: row.revert_run_id,
  openedBy: row.opened_by,
  openedAt: toIsoString(row.opened_at),
  closedAt: row.closed_at && toIsoString(row.closed_at),
});

/** Two open experiments on one pipeline would hide each other's effect. */
export async function openCiExperiment(
  pool: Pool,
  input: Pick<
    CiExperiment,
    "projectId" | "pipeline" | "metric" | "hypothesis" | "baseline" | "openedBy"
  >,
): Promise<CiExperiment> {
  const opened = await pool.query(
    `INSERT INTO ci_experiments
       (id, project_id, pipeline, metric, hypothesis, baseline, opened_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT DO NOTHING RETURNING *`,
    [
      randomUUID(),
      input.projectId,
      input.pipeline,
      input.metric,
      input.hypothesis,
      JSON.stringify(input.baseline),
      input.openedBy,
    ],
  );
  if (!opened.rows[0])
    throw new StoreError(
      "operation-rejected",
      `${input.pipeline} already has an open experiment; close it first`,
    );
  return mapExperiment(opened.rows[0]);
}

export async function getOpenCiExperiment(
  pool: Pool,
  input: { projectId: string; id: string },
): Promise<CiExperiment> {
  const found = await pool.query(
    `SELECT * FROM ci_experiments
     WHERE id::text = $1 AND project_id = $2 AND closed_at IS NULL`,
    [input.id, input.projectId],
  );
  if (!found.rows[0])
    throw new StoreError(
      "operation-rejected",
      "there is no open experiment with this id",
    );
  return mapExperiment(found.rows[0]);
}

/** The comparison is written once and never edited. */
export async function closeCiExperiment(
  pool: Pool,
  input: {
    id: string;
    candidate: CiSample[];
    commit: string;
    verdict: CiExperimentVerdict;
    revertRunId: string | null;
  },
): Promise<CiExperiment> {
  const closed = await pool.query(
    `UPDATE ci_experiments
     SET candidate = $2, commit_sha = $3, verdict = $4, revert_run_id = $5,
         closed_at = now()
     WHERE id = $1 AND closed_at IS NULL RETURNING *`,
    [
      input.id,
      JSON.stringify(input.candidate),
      input.commit,
      JSON.stringify(input.verdict),
      input.revertRunId,
    ],
  );
  if (!closed.rows[0])
    throw new StoreError("operation-rejected", "the experiment was closed");
  return mapExperiment(closed.rows[0]);
}

export async function listCiExperiments(
  pool: Pool,
  input: { projectId?: string | null },
): Promise<CiExperiment[]> {
  const found = await pool.query(
    `SELECT * FROM ci_experiments
     WHERE $1::text IS NULL OR project_id = $1
     ORDER BY opened_at DESC LIMIT 100`,
    [input.projectId ?? null],
  );
  return found.rows.map(mapExperiment);
}
