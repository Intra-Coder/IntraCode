import type { Pool } from "pg";
import {
  buildRunLineage,
  buildTriggerOrigin,
  classifyTicket,
  type CleanBaseProof,
  evaluateFencingToken,
  fencingRejectionMessage,
  type FencingRejectionReason,
  normalizeSharedResources,
  RUN_CONTEXT_KIND,
  type RunRequirements,
  type TaskKind,
  type TicketClassification,
  validateVisualCaptureContract,
  type VisualCaptureContract,
} from "@software-factory/core";
import { recordRunFailureClassification } from "./failures";
import { type FencingOperation, recordFencingRejection } from "./fencing";
import {
  evaluateIntakePause,
  insertIntakePauseEventsInTransaction,
} from "./intake";
import { jsonbOrNull, projectFactsFromRow } from "./lineage";
import { isUuidValue } from "./operations";
import { refreshProjectQueueState } from "./queues";
import {
  hasCapacityAuthority,
  hasResourceAuthority,
  rowToRun,
  type RunRecord,
} from "./run-records";
import { StoreError } from "./store-error";

export type FencedWriteAuthorization =
  | { ok: true; run: RunRecord; fencingToken: number }
  | { ok: false; status: 404; error: string }
  | {
      ok: false;
      status: 400 | 409;
      error: string;
      reason: FencingRejectionReason;
      currentFencingToken: number;
      currentRunnerId: string | null;
    };

export async function createRun(
  pool: Pool,
  input: {
    id?: string;
    projectId: string;
    task: TaskKind;
    ticketRef: string;
    prompt: string;
    priority?: number;
    requirements: RunRequirements;
    modelTier?: "economy" | "standard" | "premium";
    sliceId?: string | null;
    missionId?: string | null;
    classification?: TicketClassification;
    visualCaptureContract?: VisualCaptureContract | null;
  },
): Promise<RunRecord> {
  const id =
    typeof input.id === "string" && input.id.trim().length > 0
      ? input.id.trim()
      : crypto.randomUUID();
  const classification =
    input.classification ??
    classifyTicket({ title: input.ticketRef, body: input.prompt });
  const modelTier = input.modelTier ?? classification.recommendedModelTier;
  let requirements: RunRequirements = input.requirements;
  if (input.requirements.sharedResources !== undefined) {
    const normalized = normalizeSharedResources(
      input.requirements.sharedResources,
    );
    if (normalized.errors.length) throw new Error(normalized.errors.join("; "));
    requirements = {
      ...input.requirements,
      sharedResources: normalized.keys,
    };
  }
  const missionId = input.missionId ?? null;
  let visualCaptureContract: VisualCaptureContract | null = null;
  if (
    input.visualCaptureContract !== undefined &&
    input.visualCaptureContract !== null
  ) {
    const validated = validateVisualCaptureContract(
      input.visualCaptureContract,
    );
    if (!validated.ok)
      throw new StoreError("invalid-capture-contract", validated.error);
    visualCaptureContract = validated.contract;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const projectResult = await client.query(
      "SELECT * FROM projects WHERE id = $1",
      [input.projectId],
    );
    if (!projectResult.rows[0])
      throw new StoreError("project-not-found", "project not found");
    const projectFacts = projectFactsFromRow(projectResult.rows[0]);
    if (missionId) {
      const mission = await client.query(
        "SELECT id, project_id FROM missions WHERE id = $1",
        [missionId],
      );
      if (!mission.rows[0])
        throw new StoreError("mission-not-found", "mission not found");
      if (mission.rows[0].project_id !== input.projectId)
        throw new StoreError(
          "mission-project-mismatch",
          "mission belongs to another project",
        );
    }
    const origin = buildTriggerOrigin({
      kind: "automation",
      source: "direct-run-create",
      actorId: "api",
      surface: "api",
      task: input.task,
    });
    const runLineage = buildRunLineage({
      runId: id,
      task: input.task,
      origin,
      lineageKind: "trigger",
      project: projectFacts,
    });
    const pause = await evaluateIntakePause(
      client,
      input.projectId,
      input.task,
    );
    const result = await client.query(
      `INSERT INTO runs
          (id, project_id, task, ticket_ref, prompt, status, error, result, selection, finished_at,
           priority, requirements, model_tier, classification, slice_id, mission_id, origin, lineage,
           project_name, project_base_branch, project_policy, base_ref, base_commit,
           visual_capture_contract)
         SELECT $1, p.id, $3, $4, $5,
           CASE WHEN $12::boolean THEN 'blocked' ELSE 'queued' END,
           $13, $14::jsonb, $15::jsonb,
           CASE WHEN $12::boolean THEN now() ELSE NULL END,
           $6, $7, $8, $9::jsonb, $10, $11, $16::jsonb, $17::jsonb,
           p.name, p.base_branch, p.policy, 'refs/remotes/origin/' || p.base_branch, NULL,
           $18::jsonb
         FROM projects p WHERE p.id = $2
         RETURNING *`,
      [
        id,
        input.projectId,
        input.task,
        input.ticketRef,
        input.prompt,
        input.priority ?? 50,
        requirements,
        modelTier,
        classification,
        input.sliceId ?? null,
        missionId,
        pause !== null,
        pause?.error ?? null,
        pause ? JSON.stringify(pause.result) : null,
        pause ? JSON.stringify(pause.selectionRecord) : null,
        jsonbOrNull(origin),
        jsonbOrNull(runLineage),
        visualCaptureContract ? JSON.stringify(visualCaptureContract) : null,
      ],
    );
    if (!result.rows[0]) {
      await client.query("ROLLBACK");
      throw new StoreError("project-not-found", "project not found");
    }
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        id,
        "run.created",
        {
          task: input.task,
          ticketRef: input.ticketRef,
          requirements,
          modelTier,
          sliceId: input.sliceId ?? null,
          ...(missionId ? { missionId } : {}),
          classification,
          status: pause ? "blocked" : "queued",
          origin,
          lineage: runLineage,
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        id,
        "run.classified",
        {
          runId: id,
          classification,
          modelTier,
        },
      ],
    );
    if (missionId) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          id,
          "run.mission-linked",
          {
            runId: id,
            projectId: input.projectId,
            missionId,
            source: "create",
          },
        ],
      );
    }
    if (pause) {
      await insertIntakePauseEventsInTransaction(client, {
        runId: id,
        projectId: input.projectId,
        task: input.task,
        pause,
      });
      const classified = await recordRunFailureClassification(
        client,
        result.rows[0],
      );
      if (classified) result.rows[0].result = classified.result;
    }
    await refreshProjectQueueState(client, String(result.rows[0].project_id));
    await client.query("COMMIT");
    return rowToRun(result.rows[0]);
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

export async function getRun(
  pool: Pool,
  id: string,
): Promise<RunRecord | null> {
  if (!isUuidValue(id)) return null;
  const result = await pool.query("SELECT * FROM runs WHERE id = $1", [
    id.trim(),
  ]);
  return result.rows[0] ? rowToRun(result.rows[0]) : null;
}

export async function listRuns(
  pool: Pool,
  options: number | { limit?: number; missionId?: string } = {},
): Promise<RunRecord[]> {
  const rawLimit =
    typeof options === "number" ? options : (options.limit ?? 50);
  const limit = Number.isFinite(rawLimit)
    ? Math.max(0, Math.floor(rawLimit))
    : 50;
  const missionId = typeof options === "number" ? undefined : options.missionId;
  const result = missionId
    ? await pool.query(
        "SELECT * FROM runs WHERE mission_id = $1 ORDER BY created_at DESC LIMIT $2",
        [missionId, limit],
      )
    : await pool.query("SELECT * FROM runs ORDER BY created_at DESC LIMIT $1", [
        limit,
      ]);
  return result.rows.map(rowToRun);
}

/** Tasks whose prompt a person or a Spec wrote; IntraCode writes the others. */
const TITLED_TASKS: readonly TaskKind[] = ["implement", "explore", "decompose"];
const MAX_TITLE = 120;

/**
 * What each work is called: the first line that somebody wrote about it. Every
 * Run of the same work shares it, including reviews and corrections.
 */
export async function listWorkTitles(
  pool: Pool,
  works: readonly { projectId: string; ticketRef: string }[],
): Promise<{ projectId: string; ticketRef: string; title: string }[]> {
  if (works.length === 0) return [];
  const found = await pool.query(
    `SELECT DISTINCT ON (r.project_id, r.ticket_ref)
       r.project_id, r.ticket_ref, left(r.prompt, 1000) AS opening
     FROM runs r
     JOIN unnest($1::text[], $2::text[]) AS w(project_id, ticket_ref)
       ON w.project_id = r.project_id AND w.ticket_ref = r.ticket_ref
     WHERE r.task = ANY($3) AND trim(r.prompt) <> ''
     ORDER BY r.project_id, r.ticket_ref, r.created_at`,
    [
      works.map(({ projectId }) => projectId),
      works.map(({ ticketRef }) => ticketRef),
      TITLED_TASKS,
    ],
  );
  return found.rows.flatMap(({ project_id, ticket_ref, opening }) => {
    const line = String(opening)
      .trim()
      .split("\n")[0]!
      .replace(/^#+\s*/, "")
      .trim();
    if (!line) return [];
    const title =
      line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1).trimEnd()}…` : line;
    return [{ projectId: project_id, ticketRef: ticket_ref, title }];
  });
}

/** Predecessors of a Run, from the immediate one to the oldest. */
export async function listRunAncestors(
  pool: Pool,
  runId: string,
): Promise<RunRecord[]> {
  const result = await pool.query(
    `WITH RECURSIVE lineage AS (
         SELECT previous_run_id AS id, 1 AS depth
         FROM runs WHERE id::text = $1
         UNION
         SELECT r.previous_run_id, l.depth + 1
         FROM runs r JOIN lineage l ON r.id = l.id
         WHERE l.depth < 200
       )
       SELECT r.* FROM lineage l JOIN runs r ON r.id = l.id
       ORDER BY l.depth`,
    [runId],
  );
  return result.rows.map(rowToRun);
}

/**
 * Persists the clean base proof of an active Run for its current holder.
 * Returns false when the assignment changed meanwhile.
 */
export async function recordCleanBaseProof(
  pool: Pool,
  runId: string,
  proof: CleanBaseProof,
): Promise<boolean> {
  const result = await pool.query(
    `WITH updated AS (
         UPDATE runs
         SET result = COALESCE(result, '{}'::jsonb)
                      || jsonb_build_object('cleanBase', $2::jsonb)
         WHERE id = $1::uuid AND assigned_runner = $3
           AND fencing_token = $4::bigint
           AND status IN ('assigned', 'running')
         RETURNING id
       ), event AS (
         INSERT INTO events (run_id, type, data, idempotency_key)
         SELECT id, 'clean-base.verified', $2::jsonb, $5 FROM updated
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
       )
       SELECT id FROM updated`,
    [
      runId,
      JSON.stringify(proof),
      proof.runnerId,
      proof.fencingToken,
      `clean-base:${runId}:${proof.fencingToken}:${proof.baseCommit}`,
    ],
  );
  return result.rows.length > 0;
}

export async function verifyFencingToken(
  pool: Pool,
  runId: string,
  presentedToken: unknown,
  options: { operation: FencingOperation; runnerId?: string | null },
): Promise<FencedWriteAuthorization> {
  const result = await pool.query("SELECT * FROM runs WHERE id::text = $1", [
    runId,
  ]);
  if (!result.rows[0])
    return { ok: false, status: 404, error: "run not found" };
  const run = rowToRun(result.rows[0]);
  const decision = evaluateFencingToken({
    currentToken: run.fencingToken,
    presentedToken,
  });
  if (!decision.accepted) {
    await recordFencingRejection(pool, {
      runId: run.id,
      operation: options.operation,
      runnerId: options.runnerId ?? null,
      presentedToken: decision.presentedToken,
      reason: decision.reason,
      currentToken: run.fencingToken,
      currentRunnerId: run.assignedRunner,
    });
    return {
      ok: false,
      status: decision.reason === "missing-token" ? 400 : 409,
      error: fencingRejectionMessage(decision.reason),
      reason: decision.reason,
      currentFencingToken: run.fencingToken,
      currentRunnerId: run.assignedRunner,
    };
  }
  if (
    options.runnerId !== undefined &&
    options.runnerId !== null &&
    run.assignedRunner !== options.runnerId
  ) {
    await recordFencingRejection(pool, {
      runId: run.id,
      operation: options.operation,
      runnerId: options.runnerId,
      presentedToken: decision.fencingToken,
      reason: "holder-mismatch",
      currentToken: run.fencingToken,
      currentRunnerId: run.assignedRunner,
    });
    return {
      ok: false,
      status: 409,
      error: fencingRejectionMessage("holder-mismatch"),
      reason: "holder-mismatch",
      currentFencingToken: run.fencingToken,
      currentRunnerId: run.assignedRunner,
    };
  }
  return { ok: true, run, fencingToken: decision.fencingToken };
}

export async function listActiveRunsForRunner(
  pool: Pool,
  runnerId: string,
): Promise<RunRecord[]> {
  const result = await pool.query(
    `SELECT * FROM runs
       WHERE assigned_runner = $1 AND status IN ('assigned','running')
       ORDER BY created_at ASC`,
    [runnerId],
  );
  return result.rows.map(rowToRun);
}

export async function listTerminalRunsWithoutContext(
  pool: Pool,
  limit = 10,
): Promise<RunRecord[]> {
  const result = await pool.query(
    `SELECT r.* FROM runs r
       WHERE r.status IN ('succeeded','failed','blocked','cancelled','expired')
         AND NOT EXISTS (
           SELECT 1 FROM artifacts a
           WHERE a.run_id = r.id AND a.kind = $2
         )
         AND NOT EXISTS (
           SELECT 1 FROM events e
           WHERE e.run_id = r.id
             AND e.type IN (
               'context.packaged',
               'context.finalized',
               'context.packaging_failed'
             )
         )
       ORDER BY r.created_at ASC, r.id ASC
       LIMIT $1`,
    [limit, RUN_CONTEXT_KIND],
  );
  return result.rows.map(rowToRun);
}

export async function rehydrationSummary(pool: Pool): Promise<{
  runs: number;
  activeRuns: number;
  attempts: number;
  artifacts: number;
  events: number;
  projects: number;
  runners: number;
}> {
  const result = await pool.query(`
      SELECT
        (SELECT count(*)::int FROM runs) AS runs,
        (SELECT count(*)::int FROM runs
          WHERE status IN ('assigned','running')) AS active_runs,
        (SELECT coalesce(sum(cardinality(attempts)), 0)::int FROM runs) AS attempts,
        (SELECT count(*)::int FROM artifacts) AS artifacts,
        (SELECT count(*)::int FROM events) AS events,
        (SELECT count(*)::int FROM projects) AS projects,
        (SELECT count(*)::int FROM runners) AS runners
    `);
  const row = result.rows[0]!;
  return {
    runs: row.runs,
    activeRuns: row.active_runs,
    attempts: row.attempts,
    artifacts: row.artifacts,
    events: row.events,
    projects: row.projects,
    runners: row.runners,
  };
}

export async function updateRunSelection(
  pool: Pool,
  id: string,
  selection: Record<string, unknown>,
  options: { runnerId: string; fencingToken: number },
): Promise<RunRecord | null> {
  if (
    typeof options?.runnerId !== "string" ||
    !options.runnerId.trim() ||
    typeof options?.fencingToken !== "number" ||
    !Number.isSafeInteger(options.fencingToken)
  )
    return null;
  const result = await pool.query(
    `UPDATE runs r
       SET selection = $2::jsonb
       WHERE r.id = $1::uuid
         AND r.assigned_runner = $3
         AND r.fencing_token = $4::bigint
         AND r.status IN ('assigned', 'running')
         AND ${hasResourceAuthority("r")}
         AND ${hasCapacityAuthority("r")}
       RETURNING r.*`,
    [id, JSON.stringify(selection), options.runnerId, options.fencingToken],
  );
  return result.rows[0] ? rowToRun(result.rows[0]) : null;
}

export async function getRunRow(pool: Pool, runId: string): Promise<RunRecord> {
  const runResult = await pool.query("SELECT * FROM runs WHERE id=$1", [runId]);
  if (!runResult.rows[0])
    throw new StoreError("run-not-found", "run not found");
  return rowToRun(runResult.rows[0]);
}

export async function recover(pool: Pool, runId: string, kind: string) {
  const result = await pool.query(
    `SELECT content,checksum FROM artifacts WHERE run_id=$1 AND kind=$2
       AND content IS NOT NULL AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')`,
    [runId, kind],
  );
  return result.rows[0];
}
