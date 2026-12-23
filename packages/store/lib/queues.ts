import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  QUEUE_REGIMES,
  evaluateQueueRegime,
  isPlainObject,
  type QueueRegime,
  type QueueRegimeDecision,
  type ReviewQueueTask,
  type RunStatus,
  type TaskKind,
} from "@software-factory/core";
import {
  insertOperationRecord,
  insertOperationRecordEvent,
  type OperationRecord,
  type RecordOperationInput,
} from "./operations";

export interface QueueRecord {
  projectId: string;
  task: TaskKind;
  status: RunStatus;
  count: number;
  updatedAt: string;
}

export interface QueueRegimeRecord {
  projectId: string;
  regime: QueueRegime;
  implementationPaused: boolean;
  threshold: number;
  reviewQueueLength: number;
  reviewQueueByTask: Record<ReviewQueueTask, number>;
  pausedTasks: TaskKind[];
  source: "policy" | "threshold";
  reason: string;
  updatedAt: string;
}

export interface ProjectQueueState {
  queues: QueueRecord[];
  regime: QueueRegimeRecord | null;
  decision: QueueRegimeDecision | null;
  previousRegime: QueueRegime | null;
  transitioned: boolean;
}

export interface ApplyImplementationPauseInput {
  projectId: string;
  kind: "pause-implementations" | "resume-implementations";
  mode: "paused" | "active";
  reason: string;
  operation: RecordOperationInput;
}

export interface ApplyImplementationPauseOutcome {
  projectRow: QueryResultRow;
  queueState: ProjectQueueState;
  queueRegime: QueueRegimeRecord;
  operation: OperationRecord;
}

type Executor = Pool | PoolClient;

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function rowToQueueRecord(row: QueryResultRow): QueueRecord {
  return {
    projectId: String(row.project_id),
    task: row.task as TaskKind,
    status: row.status as RunStatus,
    count: Number(row.count),
    updatedAt: toIso(row.updated_at),
  };
}

function parseReviewQueueByTask(
  value: unknown,
): Record<ReviewQueueTask, number> {
  const record = isPlainObject(value) ? value : {};
  const read = (key: ReviewQueueTask): number => {
    const raw = record[key];
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0
      ? Math.floor(raw)
      : 0;
  };
  return {
    "automated-review": read("automated-review"),
    rework: read("rework"),
    "integration-validation": read("integration-validation"),
  };
}

function rowToQueueRegimeRecord(row: QueryResultRow): QueueRegimeRecord {
  const regime = QUEUE_REGIMES.includes(row.regime as QueueRegime)
    ? (row.regime as QueueRegime)
    : "open";
  return {
    projectId: String(row.project_id),
    regime,
    implementationPaused: row.implementation_paused === true,
    threshold: Number(row.threshold),
    reviewQueueLength: Number(row.review_queue_length),
    reviewQueueByTask: parseReviewQueueByTask(row.review_queue_by_task),
    pausedTasks: Array.isArray(row.paused_tasks)
      ? (row.paused_tasks.filter(
          (task): task is TaskKind => typeof task === "string",
        ) as TaskKind[])
      : [],
    source: row.source === "policy" ? "policy" : "threshold",
    reason: typeof row.reason === "string" ? row.reason : "",
    updatedAt: toIso(row.updated_at),
  };
}

export async function queryRunQueues(
  executor: Executor,
  options: { projectId?: string } = {},
): Promise<QueueRecord[]> {
  const result = options.projectId
    ? await executor.query(
        `SELECT * FROM run_queues WHERE project_id = $1
         ORDER BY project_id, task, status`,
        [options.projectId],
      )
    : await executor.query(
        `SELECT * FROM run_queues ORDER BY project_id, task, status`,
      );
  return result.rows.map(rowToQueueRecord);
}

export async function queryQueueRegimes(
  executor: Executor,
  options: { projectId?: string } = {},
): Promise<QueueRegimeRecord[]> {
  const result = options.projectId
    ? await executor.query(
        `SELECT * FROM queue_regimes WHERE project_id = $1`,
        [options.projectId],
      )
    : await executor.query(
        `SELECT * FROM queue_regimes ORDER BY project_id`,
      );
  return result.rows.map(rowToQueueRegimeRecord);
}

/**
 * Recomputes the persisted queue projection for one project from the durable
 * Runs table, evaluates the implementation-pause regime against the project's
 * policy and persists any regime transition with an audit event. Must run
 * inside a transaction so the projection, regime and event move together.
 */
export async function refreshProjectQueueState(
  client: PoolClient,
  projectId: string,
): Promise<ProjectQueueState> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `queue-regime:${projectId}`,
  ]);
  const projectResult = await client.query(
    "SELECT policy FROM projects WHERE id = $1",
    [projectId],
  );
  if (!projectResult.rows[0]) {
    return {
      queues: [],
      regime: null,
      decision: null,
      previousRegime: null,
      transitioned: false,
    };
  }
  const policy = isPlainObject(projectResult.rows[0].policy)
    ? projectResult.rows[0].policy
    : {};
  await client.query("DELETE FROM run_queues WHERE project_id = $1", [
    projectId,
  ]);
  const queueResult = await client.query(
    `INSERT INTO run_queues (project_id, task, status, count, updated_at)
     SELECT project_id, task, status, count(*)::int, now()
     FROM runs
     WHERE project_id = $1
     GROUP BY project_id, task, status
     RETURNING *`,
    [projectId],
  );
  const queues = queueResult.rows
    .map(rowToQueueRecord)
    .sort((left, right) => {
      const projectOrder = left.projectId.localeCompare(right.projectId);
      if (projectOrder !== 0) return projectOrder;
      const taskOrder = left.task.localeCompare(right.task);
      if (taskOrder !== 0) return taskOrder;
      return left.status.localeCompare(right.status);
    });
  const decision = evaluateQueueRegime({
    policy,
    counts: queues.map((queue) => ({
      task: queue.task,
      status: queue.status,
      count: queue.count,
    })),
  });
  const existing = await client.query(
    "SELECT * FROM queue_regimes WHERE project_id = $1 FOR UPDATE",
    [projectId],
  );
  const existingRow = existing.rows[0];
  const previousRegime: QueueRegime = existingRow
    ? QUEUE_REGIMES.includes(existingRow.regime as QueueRegime)
      ? (existingRow.regime as QueueRegime)
      : "open"
    : "open";
  const saved = await client.query(
    `INSERT INTO queue_regimes
       (project_id, regime, implementation_paused, threshold, review_queue_length,
        review_queue_by_task, paused_tasks, source, reason, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, now())
     ON CONFLICT (project_id) DO UPDATE SET
       regime = EXCLUDED.regime,
       implementation_paused = EXCLUDED.implementation_paused,
       threshold = EXCLUDED.threshold,
       review_queue_length = EXCLUDED.review_queue_length,
       review_queue_by_task = EXCLUDED.review_queue_by_task,
       paused_tasks = EXCLUDED.paused_tasks,
       source = EXCLUDED.source,
       reason = EXCLUDED.reason,
       updated_at = now()
     RETURNING *`,
    [
      projectId,
      decision.regime,
      decision.implementationPaused,
      decision.threshold,
      decision.reviewQueueLength,
      JSON.stringify(decision.reviewQueueByTask),
      JSON.stringify(decision.pausedTasks),
      decision.source,
      decision.reason,
    ],
  );
  const transitioned = previousRegime !== decision.regime;
  if (transitioned) {
    const eventData = {
      projectId,
      from: previousRegime,
      to: decision.regime,
      regime: decision.regime,
      implementationPaused: decision.implementationPaused,
      threshold: decision.threshold,
      mode: decision.mode,
      reviewQueueLength: decision.reviewQueueLength,
      reviewQueueByTask: decision.reviewQueueByTask,
      pausedTasks: decision.pausedTasks,
      source: decision.source,
      reason: decision.reason,
    };
    await client.query(
      `INSERT INTO events (run_id, type, data)
       VALUES (NULL, 'queue.regime-changed', $1)`,
      [eventData],
    );
  }
  return {
    queues,
    regime: rowToQueueRegimeRecord(saved.rows[0]),
    decision,
    previousRegime: existingRow ? previousRegime : null,
    transitioned,
  };
}

/**
 * Changes the project's explicit implementation-pause mode, refreshes the
 * persisted queue regime (emitting queue.regime-changed on transitions) and
 * records the structured operation audit in the same transaction. The human
 * reason is persisted in project policy so the paused regime and every later
 * blocked admission keep the motive across restarts and surfaces.
 */
export async function applyImplementationPauseInTransaction(
  client: PoolClient,
  input: ApplyImplementationPauseInput,
): Promise<ApplyImplementationPauseOutcome | null> {
  const projectResult = await client.query(
    "SELECT * FROM projects WHERE id = $1 FOR UPDATE",
    [input.projectId],
  );
  if (!projectResult.rows[0]) return null;
  const current = projectResult.rows[0];
  const policy = isPlainObject(current.policy) ? { ...current.policy } : {};
  policy.implementationPauseMode = input.mode;
  if (input.mode === "paused") {
    policy.implementationPauseReason = input.reason;
  } else {
    delete policy.implementationPauseReason;
  }
  const updated = await client.query(
    `UPDATE projects SET policy = $2::jsonb WHERE id = $1 RETURNING *`,
    [input.projectId, JSON.stringify(policy)],
  );
  const queueState = await refreshProjectQueueState(client, input.projectId);
  if (!queueState.regime || !queueState.decision) {
    throw new Error("queue regime missing after project policy update");
  }
  const regime = queueState.regime;
  const operation = await insertOperationRecord(client, {
    ...input.operation,
    effectiveChoice: input.operation.effectiveChoice || input.kind,
    result: {
      ...input.operation.result,
      status: "accepted",
      projectId: input.projectId,
      regime: regime.regime,
      implementationPaused: regime.implementationPaused,
      mode: queueState.decision.mode,
      threshold: regime.threshold,
      reviewQueueLength: regime.reviewQueueLength,
      reviewQueueByTask: regime.reviewQueueByTask,
      pausedTasks: regime.pausedTasks,
      source: regime.source,
      reason: regime.reason,
      queueRegimeChanged: queueState.transitioned,
      previousRegime: queueState.previousRegime ?? "open",
    },
  });
  await insertOperationRecordEvent(client, operation);
  return {
    projectRow: updated.rows[0]!,
    queueState,
    queueRegime: regime,
    operation,
  };
}
