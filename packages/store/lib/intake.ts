import type { PoolClient } from "pg";
import {
  IMPLEMENTATION_PAUSE_TASKS,
  isTaskBlockedByQueueRegime,
  type QueueRegimeDecision,
  type TaskKind,
} from "@software-factory/core";
import { refreshProjectQueueState } from "./queues";

export interface IntakePause {
  decision: QueueRegimeDecision;
  error: string;
  queuePriority: Record<string, unknown>;
  selectionRecord: Record<string, unknown>;
  result: Record<string, unknown>;
}

/**
 * Admission-time enforcement of the persisted review/integration queue regime.
 * REFRESHES the projection and regime in the current transaction before the
 * Run row is created so Implement/Ratchet are born blocked with a recorded
 * reason instead of accumulating as queued work while no Runner claims.
 */
export async function evaluateIntakePause(
  client: PoolClient,
  projectId: string,
  task: TaskKind,
): Promise<IntakePause | null> {
  if (!(IMPLEMENTATION_PAUSE_TASKS as readonly string[]).includes(task))
    return null;
  const state = await refreshProjectQueueState(client, projectId);
  if (!state.decision) return null;
  if (!isTaskBlockedByQueueRegime(task, state.decision)) return null;
  const decision = state.decision;
  const error = `implementation paused: ${decision.reason}`;
  const queuePriority = {
    regime: decision.regime,
    implementationPaused: decision.implementationPaused,
    threshold: decision.threshold,
    mode: decision.mode,
    reviewQueueLength: decision.reviewQueueLength,
    reviewQueueByTask: decision.reviewQueueByTask,
    pausedTasks: decision.pausedTasks,
    source: decision.source,
    reason: decision.reason,
    task,
  };
  const selectionRecord = {
    selectedRunnerId: null,
    selectedRunnerName: null,
    selectedProfile: null,
    selectedFitRank: null,
    selectedHeadroom: null,
    evaluations: [],
    reasons: [decision.reason],
    capacityRejected: false,
    queuePriority,
    evaluatedAt: new Date().toISOString(),
  };
  return {
    decision,
    error,
    queuePriority,
    selectionRecord,
    result: {
      reason: "implementation-paused",
      queuePriority,
    },
  };
}

export async function insertIntakePauseEventsInTransaction(
  client: PoolClient,
  input: {
    runId: string;
    projectId: string;
    task: TaskKind;
    pause: IntakePause;
  },
): Promise<void> {
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      input.runId,
      "queue.implementation-blocked",
      {
        runId: input.runId,
        projectId: input.projectId,
        task: input.task,
        reason: "implementation-paused",
        queueReason: input.pause.decision.reason,
        regime: input.pause.decision.regime,
        threshold: input.pause.decision.threshold,
        reviewQueueLength: input.pause.decision.reviewQueueLength,
        reviewQueueByTask: input.pause.decision.reviewQueueByTask,
        pausedTasks: input.pause.decision.pausedTasks,
        source: input.pause.decision.source,
      },
    ],
  );
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      input.runId,
      "run.blocked",
      {
        runnerId: null,
        error: input.pause.error,
        result: input.pause.result,
      },
    ],
  );
}
