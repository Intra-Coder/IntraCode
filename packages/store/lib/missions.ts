import type { Pool, QueryResultRow } from "pg";
import { isPlainObject, validateMissionInput } from "@software-factory/core";
import { toIsoString } from "./run-records";
import { StoreError } from "./store-error";

export interface MissionRecord {
  id: string;
  projectId: string;
  name: string;
  scope: Record<string, unknown>;
  createdAt: string;
}

function mapMission(row: QueryResultRow): MissionRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    scope: isPlainObject(row.scope) ? row.scope : {},
    createdAt: toIsoString(row.created_at),
  };
}

export async function createMission(
  pool: Pool,
  input: {
    id?: string | null;
    projectId: string;
    name: string;
    scope?: Record<string, unknown>;
  },
): Promise<MissionRecord> {
  const validation = validateMissionInput(input);
  if (!validation.ok)
    throw new StoreError("mission-invalid", validation.errors.join("; "));
  const draft = validation.value;
  const id = draft.id ?? crypto.randomUUID();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const project = await client.query("SELECT 1 FROM projects WHERE id = $1", [
      draft.projectId,
    ]);
    if (!project.rows[0])
      throw new StoreError("project-not-found", "project not found");
    const existing = await client.query(
      "SELECT 1 FROM missions WHERE id = $1",
      [id],
    );
    if (existing.rows[0])
      throw new StoreError("mission-exists", "mission already exists");
    const result = await client.query(
      `INSERT INTO missions (id, project_id, name, scope)
         VALUES ($1, $2, $3, $4::jsonb)
         RETURNING *`,
      [id, draft.projectId, draft.name, draft.scope],
    );
    const mission = mapMission(result.rows[0]);
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES (NULL, 'mission.created', $1)",
      [
        {
          missionId: mission.id,
          projectId: mission.projectId,
          name: mission.name,
          scopeKeys: Object.keys(mission.scope).sort(),
        },
      ],
    );
    await client.query("COMMIT");
    return mission;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    if (
      typeof error === "object" &&
      error !== null &&
      (error as { code?: string }).code === "23505"
    ) {
      throw new StoreError("mission-exists", "mission already exists");
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function listMissions(
  pool: Pool,
  options: { projectId?: string } = {},
): Promise<MissionRecord[]> {
  const result = options.projectId
    ? await pool.query(
        "SELECT * FROM missions WHERE project_id = $1 ORDER BY created_at DESC, id ASC",
        [options.projectId],
      )
    : await pool.query(
        "SELECT * FROM missions ORDER BY created_at DESC, id ASC",
      );
  return result.rows.map((row) => mapMission(row));
}

export async function getMission(
  pool: Pool,
  id: string,
): Promise<MissionRecord | null> {
  const result = await pool.query("SELECT * FROM missions WHERE id = $1", [id]);
  return result.rows[0] ? mapMission(result.rows[0]) : null;
}
