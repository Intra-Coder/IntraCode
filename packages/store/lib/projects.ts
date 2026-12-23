import type { Pool, QueryResultRow } from "pg";
import {
  type DecisionActivationConfig,
  type DecisionObservationConfig,
  isGitCommitSha,
  parseDecisionActivationConfig,
  parseDecisionObservationConfig,
  validateRetroTriggerConfig,
} from "@software-factory/core";
import {
  observeProjectBaseInTransaction,
  type ProjectBaseObservationInput,
  type ProjectBaseObservationResult,
} from "./proofs";
import { refreshProjectQueueState } from "./queues";
import { lockResourceAuthority } from "./reservations";
import { type ProjectRecord, toIsoString } from "./run-records";

export async function upsertProject(
  pool: Pool,
  project: {
    id: string;
    name: string;
    repoPath: string;
    gitRemote: string;
    baseBranch: string;
    policy?: Record<string, unknown>;
    github?: Record<string, unknown>;
  },
): Promise<ProjectRecord> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `INSERT INTO projects (id, name, repo_path, git_remote, base_branch, policy, github)
         VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::jsonb, '{}'::jsonb))
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           repo_path = EXCLUDED.repo_path,
           git_remote = EXCLUDED.git_remote,
           base_branch = EXCLUDED.base_branch,
           policy = EXCLUDED.policy,
           github = COALESCE($7::jsonb, projects.github)
         RETURNING *`,
      [
        project.id,
        project.name,
        project.repoPath,
        project.gitRemote,
        project.baseBranch,
        project.policy ?? {},
        project.github ?? null,
      ],
    );
    const record = mapProject(result.rows[0]);
    await refreshProjectQueueState(client, record.id);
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

export async function listProjects(pool: Pool): Promise<ProjectRecord[]> {
  const result = await pool.query("SELECT * FROM projects ORDER BY name");
  return result.rows.map((row) => mapProject(row));
}

export async function setProjectDecisionObservation(
  pool: Pool,
  projectId: string,
  config: DecisionObservationConfig,
): Promise<ProjectRecord | null> {
  const result = await pool.query(
    `UPDATE projects
       SET decision_observation = $2::jsonb
       WHERE id = $1
       RETURNING *`,
    [projectId, JSON.stringify(config)],
  );
  return result.rows[0] ? mapProject(result.rows[0]) : null;
}

export async function clearProjectDecisionObservation(
  pool: Pool,
  projectId: string,
): Promise<ProjectRecord | null> {
  const result = await pool.query(
    `UPDATE projects
       SET decision_observation = NULL
       WHERE id = $1
       RETURNING *`,
    [projectId],
  );
  return result.rows[0] ? mapProject(result.rows[0]) : null;
}

export async function setProjectDecisionActivation(
  pool: Pool,
  projectId: string,
  config: DecisionActivationConfig,
): Promise<ProjectRecord | null> {
  const result = await pool.query(
    `UPDATE projects
       SET decision_activation = $2::jsonb
       WHERE id = $1
       RETURNING *`,
    [projectId, JSON.stringify(config)],
  );
  return result.rows[0] ? mapProject(result.rows[0]) : null;
}

export async function clearProjectDecisionActivation(
  pool: Pool,
  projectId: string,
): Promise<ProjectRecord | null> {
  const result = await pool.query(
    `UPDATE projects
       SET decision_activation = NULL
       WHERE id = $1
       RETURNING *`,
    [projectId],
  );
  return result.rows[0] ? mapProject(result.rows[0]) : null;
}

export async function getProject(
  pool: Pool,
  id: string,
): Promise<ProjectRecord | null> {
  const result = await pool.query("SELECT * FROM projects WHERE id = $1", [id]);
  return result.rows[0] ? mapProject(result.rows[0]) : null;
}

export function mapProject(row: QueryResultRow): ProjectRecord {
  const parsedObservation = row.decision_observation
    ? parseDecisionObservationConfig(row.decision_observation)
    : null;
  const parsedActivation = row.decision_activation
    ? parseDecisionActivationConfig(row.decision_activation)
    : null;
  const parsedRetroConfig = row.retro_config
    ? validateRetroTriggerConfig(row.retro_config)
    : null;
  return {
    id: row.id,
    name: row.name,
    repoPath: row.repo_path,
    gitRemote: row.git_remote,
    baseBranch: row.base_branch,
    policy: row.policy,
    github: row.github ?? {},
    decisionObservation:
      parsedObservation?.ok === true ? parsedObservation.config : null,
    decisionActivation:
      parsedActivation?.ok === true ? parsedActivation.config : null,
    retroConfig:
      parsedRetroConfig?.ok === true ? parsedRetroConfig.value : null,
    baseSnapshot:
      typeof row.base_ref === "string" &&
      row.base_ref.length > 0 &&
      isGitCommitSha(row.base_commit)
        ? {
            ref: row.base_ref,
            commit: row.base_commit,
            observedAt: row.base_observed_at
              ? toIsoString(row.base_observed_at)
              : new Date(0).toISOString(),
          }
        : null,
    createdAt: row.created_at,
  };
}

export async function observeProjectBase(
  pool: Pool,
  input: ProjectBaseObservationInput,
): Promise<ProjectBaseObservationResult | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const result = await observeProjectBaseInTransaction(client, input);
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
