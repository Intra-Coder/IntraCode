import type { RunTrouble } from "@software-factory/core";
import type { Pool } from "pg";

/**
 * What went wrong in the Runs of a project, whether or not they delivered.
 * Only codes are read: error text, prompts and reports stay out.
 */
export async function listRunTroubles(
  pool: Pool,
  input: { projectId: string; since: string; until: string },
): Promise<{ troubles: RunTrouble[]; runsByTask: Record<string, number> }> {
  const values = [input.projectId, input.since, input.until];
  const [troubles, totals] = await Promise.all([
    pool.query(
      `WITH period AS (
         SELECT * FROM runs
         WHERE project_id = $1 AND created_at >= $2 AND created_at <= $3
       )
       SELECT r.id::text AS run_id, r.task, 'attempt-failed' AS kind,
              COALESCE(u.failure_cause, u.outcome) AS cause, u.cost_usd
       FROM period r JOIN attempt_usage u ON u.run_id = r.id
       WHERE u.outcome <> 'succeeded'
       UNION ALL
       SELECT r.id::text, r.task, 'run-' || r.status,
              CASE WHEN r.result ->> 'reason' ~ '^[a-z][a-z0-9-]{0,63}$'
                THEN r.result ->> 'reason'
                ELSE COALESCE(r.result #>> '{failure,cause}', 'unclassified') END,
              NULL
       FROM period r WHERE r.status IN ('failed', 'blocked')
       UNION ALL
       SELECT r.id::text, r.task, 'review-rejected', 'review-rejected', NULL
       FROM period r JOIN run_reviews v ON v.source_run_id = r.id
       WHERE v.verdict = 'findings'`,
      values,
    ),
    pool.query(
      `SELECT task, count(*)::int AS runs FROM runs
       WHERE project_id = $1 AND created_at >= $2 AND created_at <= $3
       GROUP BY task`,
      values,
    ),
  ]);
  return {
    troubles: troubles.rows.map((row) => ({
      runId: row.run_id,
      task: row.task,
      kind: row.kind,
      cause: row.cause,
      costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
    })),
    runsByTask: Object.fromEntries(
      totals.rows.map(({ task, runs }) => [task, runs]),
    ),
  };
}
