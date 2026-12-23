import type { Pool } from "pg";
import { toIsoString } from "./run-records";

/** Readable values only: a secret one is a secret of the vault. */
export const SETTINGS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS project_variables (
    project_id text NOT NULL REFERENCES projects(id),
    name text NOT NULL,
    value text NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, name)
  );
  CREATE TABLE IF NOT EXISTS factory_setting_changes (
    id bigserial PRIMARY KEY,
    at timestamptz NOT NULL DEFAULT now(),
    name text NOT NULL,
    services jsonb NOT NULL,
    cleared boolean NOT NULL,
    actor text NOT NULL,
    surface text NOT NULL
  );
`;

export interface ProjectVariable {
  name: string;
  value: string;
  updatedBy: string;
  updatedAt: string;
}

/** Who changed a setting of IntraCode, and never to what. */
export interface FactorySettingChange {
  at: string;
  name: string;
  /** The services whose files changed. */
  services: string[];
  cleared: boolean;
  actor: string;
  surface: string;
}

export async function listProjectVariables(
  pool: Pool,
  projectId: string,
): Promise<ProjectVariable[]> {
  const found = await pool.query(
    "SELECT * FROM project_variables WHERE project_id = $1 ORDER BY name",
    [projectId],
  );
  return found.rows.map((row) => ({
    name: row.name,
    value: row.value,
    updatedBy: row.updated_by,
    updatedAt: toIsoString(row.updated_at),
  }));
}

export async function setProjectVariable(
  pool: Pool,
  input: { projectId: string; name: string; value: string; actor: string },
): Promise<void> {
  await pool.query(
    `INSERT INTO project_variables (project_id, name, value, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (project_id, name) DO UPDATE
     SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
    [input.projectId, input.name, input.value, input.actor],
  );
}

/** Whether there was one to remove. */
export async function removeProjectVariable(
  pool: Pool,
  input: { projectId: string; name: string },
): Promise<boolean> {
  const removed = await pool.query(
    "DELETE FROM project_variables WHERE project_id = $1 AND name = $2",
    [input.projectId, input.name],
  );
  return removed.rowCount === 1;
}

export async function recordFactorySettingChange(
  pool: Pool,
  change: Omit<FactorySettingChange, "at">,
): Promise<void> {
  await pool.query(
    `INSERT INTO factory_setting_changes
       (name, services, cleared, actor, surface)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      change.name,
      JSON.stringify(change.services),
      change.cleared,
      change.actor,
      change.surface,
    ],
  );
}

/** The last change of each setting. */
export async function listFactorySettingChanges(
  pool: Pool,
): Promise<FactorySettingChange[]> {
  const found = await pool.query(
    `SELECT DISTINCT ON (name) * FROM factory_setting_changes
     ORDER BY name, id DESC`,
  );
  return found.rows.map((row) => ({
    at: toIsoString(row.at),
    name: row.name,
    services: row.services,
    cleared: row.cleared,
    actor: row.actor,
    surface: row.surface,
  }));
}

/** A Runner registers once, when its process starts. */
export async function getRunnerStart(
  pool: Pool,
  runnerId: string,
): Promise<string | null> {
  const found = await pool.query(
    `SELECT max(created_at) AS at FROM events
     WHERE type = 'runner.registered' AND data->>'runnerId' = $1`,
    [runnerId],
  );
  return found.rows[0].at && toIsoString(found.rows[0].at);
}
