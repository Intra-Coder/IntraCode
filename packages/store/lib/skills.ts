import type { Pool } from "pg";
import { loadDeliveryFlowInputFromPool } from "./metrics";
import { toIsoString } from "./run-records";

/** What happened to the Runs that could load one version of a skill. */
export interface SkillUsage {
  projectId: string;
  id: string;
  version: string;
  checksum: string;
  runs: number;
  succeeded: number;
  accepted: number;
  lastUsedAt: string;
}

/**
 * Reads the evidence that each Run left when its Harness was prepared. It says
 * which Runs had the skill, not that the skill caused their result.
 */
export async function listSkillUsage(
  pool: Pool,
  input: { projectId?: string | null },
): Promise<SkillUsage[]> {
  const flow = await loadDeliveryFlowInputFromPool(pool, {
    projectId: input.projectId ?? undefined,
  });
  const accepted = flow.runs
    .filter(({ acceptanceState }) =>
      ["delivery-accepted", "delivery-published"].includes(
        acceptanceState ?? "",
      ),
    )
    .map(({ runId }) => runId);
  const found = await pool.query(
    `SELECT used.project_id, used.id, used.version, used.checksum,
            count(*)::int AS runs,
            count(*) FILTER (WHERE used.status = 'succeeded')::int AS succeeded,
            count(*) FILTER (WHERE used.run_id = ANY($2::text[]))::int AS accepted,
            max(used.at) AS last_used_at
     FROM (
       SELECT DISTINCT ON (r.id, skill->>'id')
              r.id::text AS run_id, r.project_id, r.status, e.created_at AS at,
              skill->>'id' AS id, skill->>'version' AS version,
              skill->>'checksum' AS checksum
       FROM events e
       JOIN runs r ON r.id = e.run_id
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(e.data->'skills') = 'array'
              THEN e.data->'skills' ELSE '[]'::jsonb END) AS skill
       WHERE e.type = 'harness.prepared' AND ($1::text IS NULL OR r.project_id = $1)
       ORDER BY r.id, skill->>'id', e.created_at DESC
     ) AS used
     GROUP BY used.project_id, used.id, used.version, used.checksum
     ORDER BY used.project_id, used.id, last_used_at DESC`,
    [input.projectId ?? null, accepted],
  );
  return found.rows.map((row) => ({
    projectId: row.project_id,
    id: row.id,
    version: row.version,
    checksum: row.checksum,
    runs: row.runs,
    succeeded: row.succeeded,
    accepted: row.accepted,
    lastUsedAt: toIsoString(row.last_used_at),
  }));
}
