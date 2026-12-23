import type { Pool } from "pg";
import { listOutstandingCapacityReservations } from "./capacity";
import { queryFailureMetrics } from "./failures";
import { listProofs } from "./integration-records";
import {
  getDeliveryFlowMetrics,
  getReliabilityMetrics,
} from "./metric-records";
import { listProjects, mapProject } from "./projects";
import type { ProofRecord } from "./proofs";
import { listRunPublications } from "./publications";
import {
  type ApplyImplementationPauseInput,
  applyImplementationPauseInTransaction,
  type ApplyImplementationPauseOutcome,
  queryQueueRegimes,
  queryRunQueues,
  type QueueRecord,
  type QueueRegimeRecord,
  refreshProjectQueueState,
} from "./queues";
import { listCapacityReservations } from "./reservation-state";
import { listOffers } from "./run-claim";
import { listEvents } from "./run-events";
import type { ProjectRecord } from "./run-records";
import { listRunners } from "./runners";
import { listRuns } from "./runs";
import { StoreError } from "./store-error";
import { listTriggers } from "./triggers";

export async function ping(pool: Pool): Promise<boolean> {
  await pool.query("SELECT 1");
  return true;
}

export async function applyImplementationPauseOperation(
  pool: Pool,
  input: ApplyImplementationPauseInput,
): Promise<ApplyImplementationPauseOutcome & { project: ProjectRecord }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const outcome = await applyImplementationPauseInTransaction(client, input);
    if (!outcome) {
      throw new StoreError("project-not-found", "project not found");
    }
    const project = mapProject(outcome.projectRow);
    await client.query("COMMIT");
    return { ...outcome, project };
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

export async function listRunQueues(
  pool: Pool,
  options: { projectId?: string } = {},
): Promise<QueueRecord[]> {
  return queryRunQueues(pool, options);
}

export async function listQueueRegimes(
  pool: Pool,
  options: { projectId?: string } = {},
): Promise<QueueRegimeRecord[]> {
  return queryQueueRegimes(pool, options);
}

export async function getQueueRegime(
  pool: Pool,
  projectId: string,
): Promise<QueueRegimeRecord | null> {
  const regimes = await queryQueueRegimes(pool, { projectId });
  return regimes[0] ?? null;
}

export async function syncRunQueues(
  pool: Pool,
  projectId?: string,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const projects = projectId
      ? await client.query("SELECT id FROM projects WHERE id = $1", [projectId])
      : await client.query("SELECT id FROM projects ORDER BY id");
    for (const row of projects.rows) {
      await refreshProjectQueueState(client, String(row.id));
    }
    await client.query("COMMIT");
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

export async function getStatusSummary(
  pool: Pool,
): Promise<Record<string, unknown>> {
  await syncRunQueues(pool);
  const activeCapacityReservations = await listCapacityReservations(pool, {
    state: "active",
    limit: 500,
    reconcile: false,
  });
  const outstandingCapacityReservations =
    await listOutstandingCapacityReservations(pool, { limit: 1000 });
  const [
    runners,
    runs,
    projects,
    recentRuns,
    offers,
    recentTriggers,
    triggerEvents,
    publications,
    failureMetrics,
    proofs,
    flowMetrics,
    reliabilityMetrics,
    queues,
    queueRegimes,
  ] = await Promise.all([
    listRunners(pool),
    pool.query(
      "SELECT status, count(*)::int AS count FROM runs GROUP BY status",
    ),
    listProjects(pool),
    listRuns(pool, 20),
    listOffers(pool, { state: "all", limit: 20, expire: false }),
    listTriggers(pool, { limit: 20 }),
    listEvents(pool, {
      types: [
        "trigger.accepted",
        "trigger.deduplicated",
        "trigger.ignored",
        "trigger.rejected",
      ],
      limit: 20,
    }),
    listRunPublications(pool),
    queryFailureMetrics(pool),
    listProofs(pool),
    getDeliveryFlowMetrics(pool),
    getReliabilityMetrics(pool),
    listRunQueues(pool),
    listQueueRegimes(pool),
  ]);
  const publicationsByRunId = new Map(
    publications.map((publication) => [publication.runId, publication]),
  );
  const proofsByRunId = new Map<string, ProofRecord[]>();
  for (const proof of proofs) {
    const entries = proofsByRunId.get(proof.runId) ?? [];
    entries.push(proof);
    proofsByRunId.set(proof.runId, entries);
  }
  return {
    runners: runners.map((runner) => {
      const outstanding = outstandingCapacityReservations.filter(
        (reservation) => reservation.runnerId === runner.id,
      );
      return {
        ...runner,
        capacityReservations: outstanding,
        pendingCapacityReservations: outstanding.length,
      };
    }),
    projects,
    runsByStatus: Object.fromEntries(
      runs.rows.map((row) => [row.status, row.count]),
    ),
    capacityReservations: activeCapacityReservations,
    recentRuns: recentRuns.map((run) => {
      const publication = publicationsByRunId.get(run.id);
      const runProofs = proofsByRunId.get(run.id) ?? [];
      return {
        ...run,
        ...(publication ? { publication } : {}),
        proofs: runProofs,
      };
    }),
    offers,
    recentTriggers,
    triggerEvents,
    failureMetrics,
    proofs,
    flowMetrics,
    reliabilityMetrics,
    queues,
    queueRegimes,
    generatedAt: new Date().toISOString(),
  };
}
