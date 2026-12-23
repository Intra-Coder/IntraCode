import type { ReviewFinding } from "@software-factory/core";
import type { Pool, PoolClient } from "pg";
import { refreshProjectQueueState } from "./queues";
import {
  lockResourceAuthority,
  releaseOfferedOfferForRun,
  releaseRunReservations,
} from "./reservations";
import { validateStoredReviewForRun } from "./reviews";
import {
  prepareReworkDecision,
  recordPreparedReworkDecisionInTransaction,
  type RunReworkRecord,
} from "./reworks";
import { rowToRun, type RunDispatch, type RunRecord } from "./run-records";
import { releaseRunCapacityReservations } from "./capacity";
import { StoreError } from "./store-error";

async function changeRun<T>(
  pool: Pool,
  input: { runId: unknown; projectId: string },
  change: (client: PoolClient, run: RunRecord) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Same order as the claim, so that a Run is never offered halfway.
    await lockResourceAuthority(client);
    const found = await client.query(
      "SELECT * FROM runs WHERE id::text = $1 AND project_id = $2 FOR UPDATE",
      [String(input.runId), input.projectId],
    );
    if (!found.rows[0])
      throw new StoreError("run-not-found", "run not found in this project");
    const result = await change(client, rowToRun(found.rows[0]));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const addRunEvent = (
  client: PoolClient,
  runId: string,
  type: string,
  data: Record<string, unknown>,
) =>
  client.query("INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)", [
    runId,
    type,
    { runId, ...data },
  ]);

/**
 * Ends a Run on a person's decision. The Runner of a started Run loses its
 * authority, stops the Harness and cleans up by the usual proofs; until then
 * the shared resources stay reserved, because its processes may still use them.
 */
export function cancelRun(
  pool: Pool,
  input: { runId: unknown; projectId: string; reason: string },
): Promise<{ run: RunRecord; previousStatus: RunRecord["status"] }> {
  return changeRun(pool, input, async (client, run) => {
    if (!["queued", "assigned", "running"].includes(run.status))
      throw new StoreError(
        "run-not-cancellable",
        `run already ended as ${run.status}`,
      );
    const updated = await client.query(
      `UPDATE runs
          SET status = 'cancelled', error = $2, finished_at = now(),
              result = COALESCE(result, '{}'::jsonb) || '{"reason":"cancelled-by-person"}'::jsonb
        WHERE id = $1 RETURNING *`,
      [run.id, `cancelled: ${input.reason}`],
    );
    await addRunEvent(client, run.id, "run.cancelled", {
      previousStatus: run.status,
      runnerId: run.assignedRunner,
      reason: input.reason,
    });
    await releaseOfferedOfferForRun(client, run.id, "run-cancelled");
    await releaseRunCapacityReservations(client, run.id, "run-cancelled");
    if (run.status !== "running")
      await releaseRunReservations(client, run.id, "run-cancelled");
    await refreshProjectQueueState(client, run.projectId);
    return { run: rowToRun(updated.rows[0]), previousStatus: run.status };
  });
}

/** Fixes, changes or (with null) frees the Runner or model of a queued Run. */
export function redirectRun(
  pool: Pool,
  input: {
    runId: unknown;
    projectId: string;
    runnerId?: string | null;
    model?: string | null;
  },
): Promise<RunDispatch> {
  return changeRun(pool, input, async (client, run) => {
    if (run.status !== "queued")
      throw new StoreError(
        "run-not-queued",
        `only a queued run can be redirected; this one is ${run.status}`,
      );
    if (input.runnerId) {
      const runner = await client.query("SELECT 1 FROM runners WHERE id = $1", [
        input.runnerId,
      ]);
      if (!runner.rows[0])
        throw new StoreError("runner-not-found", "runner not found");
    }
    const dispatch = Object.fromEntries(
      Object.entries({
        ...run.dispatch,
        ...(input.runnerId !== undefined ? { runnerId: input.runnerId } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
      }).filter(([, value]) => value),
    ) as RunDispatch;
    await client.query(
      "UPDATE runs SET dispatch = $2::jsonb, selection = NULL WHERE id = $1",
      [run.id, JSON.stringify(dispatch)],
    );
    await addRunEvent(client, run.id, "run.redirected", {
      from: run.dispatch ?? {},
      to: dispatch,
    });
    return dispatch;
  });
}

/**
 * Turns a person's feedback into a Rework of the same delivery and the same PR.
 * It builds on the automated review of that delivery, which already proves the
 * commit, the base and the branch the Rework must start from.
 */
export function requestRework(
  pool: Pool,
  input: {
    runId: unknown;
    projectId: string;
    findings: ReviewFinding[];
  },
): Promise<RunReworkRecord> {
  return changeRun(pool, input, async (client, run) => {
    const reviews = await client.query(
      `SELECT r.* FROM run_reviews rr JOIN runs r ON r.id = rr.review_run_id
        WHERE rr.source_run_id = $1 AND r.status = 'succeeded'
        ORDER BY r.finished_at DESC LIMIT 1 FOR UPDATE OF r`,
      [run.id],
    );
    const review = reviews.rows[0];
    if (!review)
      throw new StoreError(
        "rework-not-available",
        "the delivery has no finished automated review to rework from",
      );
    const existing = await client.query(
      "SELECT rework_run_id FROM run_reworks WHERE review_run_id = $1",
      [review.id],
    );
    if (existing.rows[0])
      throw new StoreError(
        "rework-not-available",
        `this delivery already has a rework${existing.rows[0].rework_run_id ? `: ${existing.rows[0].rework_run_id}` : ""}; send feedback on the latest delivery`,
      );
    const integrated = await client.query(
      "SELECT 1 FROM run_integrations WHERE run_id = $1",
      [run.id],
    );
    if (integrated.rows[0])
      throw new StoreError(
        "rework-not-available",
        "the delivery is already integrated; create a new Trigger",
      );
    const validation = await validateStoredReviewForRun(
      client,
      review,
      review.result,
    );
    if (!validation.ok)
      throw new StoreError(
        "rework-not-available",
        `the review of this delivery is no longer valid: ${validation.reasons.join(", ")}`,
      );
    const decision = await prepareReworkDecision(client, review, {
      ...validation,
      artifact: {
        ...validation.artifact,
        verdict: "findings",
        findings: [...validation.artifact.findings, ...input.findings],
      },
    });
    if (decision.action !== "schedule")
      throw new StoreError(
        "rework-not-available",
        decision.action === "exhausted"
          ? `the rework limit of ${decision.maxAttempts} was reached`
          : "the source run of this review no longer exists",
      );
    const rework = await recordPreparedReworkDecisionInTransaction(
      client,
      decision,
    );
    await addRunEvent(client, run.id, "rework.requested", {
      reworkRunId: rework!.reworkRunId,
      reviewRunId: rework!.reviewRunId,
      findingsCount: input.findings.length,
    });
    await refreshProjectQueueState(client, run.projectId);
    return rework!;
  });
}
