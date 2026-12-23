import { createHash } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import {
  MANIFEST_PHASES,
  isPlainObject,
  manifestReportShowsUnpersistedWork,
  parseCodeDeliveryArtifact,
  parseReviewArtifact,
  planManifestReconciliation,
  planOfferReconciliation,
  resolveReassignmentPolicy,
  summarizeReview,
  type ManifestPhase,
  type RunnerManifestReport,
  type RunnerOffer,
  type RunStatus,
} from "@software-factory/core";
import { releaseRunCapacityReservations } from "./capacity";
import { recordRunFailureClassification } from "./failures";
import {
  parseStoredDecomposition,
  recordDecompositionResult,
  validateStoredCodeDelivery,
} from "./contracts";
import { prepareReworkDecision } from "./reworks";
import { validateStoredReviewForRun } from "./reviews";
import { expireStaleOffersInTransaction, rowToOffer } from "./offers";
import {
  blockRunForReassignment,
  reconcileOrphanReassignmentsInTransaction,
} from "./reassignment";
import {
  getDbNow,
  lockResourceAuthority,
  releaseOfferedOfferForRun,
  releaseRunReservations,
  reconcileCapacityInTransaction,
  reconcileSharedResourcesInTransaction,
  type ReconcileSummary,
} from "./reservations";
import { recordTerminalRunProofs } from "./proofs";
import { applyReviewAndReworkOutcomesInTransaction } from "./outcomes";
import { refreshProjectQueueState } from "./queues";

export interface ReconciliationSummary extends ReconcileSummary {
  expiredOffers: number;
  expiredSharedResources: number;
  expiredCapacity: number;
  releasedSharedResources: number;
  releasedCapacity: number;
  offerBlockedRuns: string[];
  reassignedRuns: string[];
  reassignmentBlockedRuns: string[];
  changed: boolean;
}

function toIsoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function reportsSignature(reports: readonly RunnerManifestReport[]): string {
  const canonical = [...reports].sort((left, right) =>
    left.runId < right.runId ? -1 : left.runId > right.runId ? 1 : 0,
  );
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function phaseCounts(
  reports: readonly RunnerManifestReport[],
): Record<ManifestPhase, number> {
  const counts = Object.fromEntries(
    MANIFEST_PHASES.map((phase) => [phase, 0]),
  ) as Record<ManifestPhase, number>;
  for (const report of reports) counts[report.phase] += 1;
  return counts;
}

async function insertIdempotentEvent(
  client: PoolClient,
  input: {
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  },
): Promise<void> {
  if (input.idempotencyKey) {
    await client.query(
      `INSERT INTO events (run_id, type, data, idempotency_key)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [input.runId, input.type, input.data, input.idempotencyKey],
    );
    return;
  }
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [input.runId, input.type, input.data],
  );
}

/**
 * Blocks an active Run whose current-epoch Offer is missing or no longer
 * authorizes execution. The Run is reconciled preserving any local work;
 * capacity/shared reservations are released and no cleanup is claimed.
 */
export async function blockRunForOfferLostAuthority(
  client: PoolClient,
  input: {
    runId: string;
    runnerId: string | null;
    offerId: string | null;
    offerState: string | null;
    reason: string;
    error: string;
  },
): Promise<boolean> {
  const result = {
    reason: input.reason,
    reconciled: true,
    reconciliation: {
      offerId: input.offerId,
      offerState: input.offerState,
      reason: input.reason,
    },
  };
  const updated = await client.query(
    `UPDATE runs
     SET status = 'blocked',
         error = $2,
         result = COALESCE(result, '{}'::jsonb) || $3::jsonb,
         finished_at = COALESCE(finished_at, now())
     WHERE id = $1::uuid AND status IN ('assigned', 'running')
     RETURNING *`,
    [input.runId, input.error, JSON.stringify(result)],
  );
  if (!updated.rows[0]) return false;
  const runnerId = updated.rows[0].assigned_runner ?? input.runnerId;
  const classified = await recordRunFailureClassification(
    client,
    updated.rows[0],
  );
  const persistedResult = classified?.result ?? result;
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.blocked', $2)",
    [
      input.runId,
      {
        runnerId,
        error: input.error,
        result: persistedResult,
      },
    ],
  );
  await insertIdempotentEvent(client, {
    runId: input.runId,
    type: "run.reconciled",
    data: {
      runId: input.runId,
      runnerId,
      status: "blocked",
      reason: input.reason,
      offerId: input.offerId,
      offerState: input.offerState,
      trigger: "offer-reconciliation",
      error: input.error,
    },
    idempotencyKey: `run-reconciled:${input.runId}:blocked:${input.reason}:${input.offerId ?? "none"}`,
  });
  await applyReviewAndReworkOutcomesInTransaction(client, updated.rows[0], {
    status: "blocked",
    result: persistedResult,
    failure: classified?.classification ?? null,
  });
  await releaseRunReservations(client, input.runId, "reconciled");
  await releaseRunCapacityReservations(client, input.runId, "reconciled");
  await releaseOfferedOfferForRun(client, input.runId, "reconciled");
  await refreshProjectQueueState(
    client,
    String(updated.rows[0].project_id),
  );
  return true;
}

export async function reconcileOffersInTransaction(
  client: PoolClient,
  now: string,
): Promise<Array<{ runId: string; reason: string }>> {
  const runsResult = await client.query(
    `SELECT id, status, assigned_runner, fencing_token
     FROM runs
     WHERE status IN ('assigned', 'running')
     ORDER BY created_at, id
     FOR UPDATE`,
  );
  if (!runsResult.rows.length) return [];
  const runIds = runsResult.rows.map((row) => row.id);
  const offersResult = await client.query(
    `SELECT * FROM runner_offers
     WHERE run_id = ANY($1::uuid[])
     ORDER BY offered_at, id
     FOR UPDATE`,
    [runIds],
  );
  const offers = offersResult.rows.map(rowToOffer) as RunnerOffer[];
  const plan = planOfferReconciliation({
    runs: runsResult.rows.map((row) => ({
      id: row.id,
      status: row.status as RunStatus,
      assignedRunner: row.assigned_runner ?? null,
      fencingToken: Number(row.fencing_token ?? 0),
    })),
    offers,
    now,
  });
  const blocked: Array<{ runId: string; reason: string }> = [];
  for (const entry of plan) {
    const changed = await blockRunForOfferLostAuthority(client, {
      runId: entry.runId,
      runnerId: entry.runnerId,
      offerId: entry.offerId,
      offerState: entry.offerState,
      reason: entry.reason,
      error: entry.error,
    });
    if (changed) blocked.push({ runId: entry.runId, reason: entry.reason });
  }
  return blocked;
}

export interface ManifestReportApplyResult {
  runId: string;
  action: "ignore" | "noop" | "close" | "complete";
  reason: string;
  status?: string;
  changed: boolean;
}

/**
 * Reconciles active Runs from the local facts reported by a Runner. Only
 * fixed metadata is persisted and emitted; local claims of success are only
 * accepted when PostgreSQL already holds both verified required artifacts.
 */
export async function applyManifestReportsInTransaction(
  client: PoolClient,
  runnerId: string,
  reports: readonly RunnerManifestReport[],
): Promise<{
  runnerRow: QueryResultRow;
  results: ManifestReportApplyResult[];
  changedRunIds: string[];
  previousSignature: string | null;
}> {
  const runnerResult = await client.query(
    "SELECT * FROM runners WHERE id = $1 FOR UPDATE",
    [runnerId],
  );
  const existingRunner = runnerResult.rows[0];
  if (!existingRunner) throw new Error("runner not found");
  const previous = Array.isArray(existingRunner.manifest_reports)
    ? (existingRunner.manifest_reports as RunnerManifestReport[])
    : [];
  const previousSignature =
    existingRunner.manifest_reported_at === null
      ? null
      : reportsSignature(previous);
  const signature = reportsSignature(reports);
  const dbNow = await getDbNow(client);

  const sortedReports = [...reports].sort((left, right) =>
    left.runId < right.runId ? -1 : left.runId > right.runId ? 1 : 0,
  );
  const results: ManifestReportApplyResult[] = [];
  const changedRunIds: string[] = [];
  for (const report of sortedReports) {
    const runResult = await client.query(
      "SELECT * FROM runs WHERE id::text = $1 FOR UPDATE",
      [report.runId],
    );
    const row = runResult.rows[0];
    if (!row) {
      results.push({
        runId: report.runId,
        action: "ignore",
        reason: "run-not-found",
        changed: false,
      });
      continue;
    }
    const status = row.status as RunStatus;
    const active = status === "assigned" || status === "running";
    let hasPersistedDelivery = false;
    if (active) {
      const artifacts = await client.query(
        `SELECT count(*)::int AS count FROM artifacts
         WHERE run_id = $1
           AND kind IN ('report', 'run-summary')
           AND content IS NOT NULL
           AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
        [row.id],
      );
      hasPersistedDelivery = artifacts.rows[0]?.count === 2;
    }
    if (
      active &&
      !hasPersistedDelivery &&
      manifestReportShowsUnpersistedWork(report)
    ) {
      const projectResult = await client.query(
        "SELECT policy FROM projects WHERE id = $1",
        [row.project_id],
      );
      const policy =
        projectResult.rows[0]?.policy &&
        typeof projectResult.rows[0].policy === "object" &&
        !Array.isArray(projectResult.rows[0].policy)
          ? (projectResult.rows[0].policy as Record<string, unknown>)
          : {};
      const currentRunner =
        row.assigned_runner === runnerId &&
        (report.fencingToken === null
          ? Number(row.fencing_token ?? 0) === 0
          : report.fencingToken === Number(row.fencing_token ?? 0));
      if (currentRunner && resolveReassignmentPolicy(policy).enabled) {
        const changed = await blockRunForReassignment(client, {
          runId: row.id,
          runnerId: row.assigned_runner ?? null,
          fencingToken: Number(row.fencing_token ?? 0),
          reason: "unpersisted-work",
          error:
            "reassignment blocked: unpersisted local work; preserved for recovery",
          trigger: "runner-report",
          periodEnd: report.updatedAt ?? undefined,
        });
        if (changed) {
          changedRunIds.push(row.id);
          results.push({
            runId: report.runId,
            action: "close",
            reason: "unpersisted-work",
            status: "blocked",
            changed: true,
          });
          continue;
        }
      }
    }
    const decision = planManifestReconciliation({
      run: {
        id: row.id,
        status,
        assignedRunner: row.assigned_runner ?? null,
        fencingToken: Number(row.fencing_token ?? 0),
        hasPersistedDelivery,
      },
      report: { ...report, runnerId },
    });
    if (decision.action === "ignore" || decision.action === "noop") {
      results.push({
        runId: report.runId,
        action: decision.action,
        reason: decision.reason,
        changed: false,
      });
      continue;
    }
    const existingResult = isPlainObject(row.result) ? row.result : {};
    const mergedDecisionResult: Record<string, unknown> = {
      ...existingResult,
      ...decision.result,
    };
    let effectiveStatus: RunStatus = decision.status;
    let effectiveError: string | null | undefined =
      decision.action === "close" ? decision.error : null;
    let effectiveResult = mergedDecisionResult;
    let effectiveAction: ManifestReportApplyResult["action"] = decision.action;
    let effectiveReason: string = decision.reason;
    let reviewValidation: Awaited<
      ReturnType<typeof validateStoredReviewForRun>
    > | null = null;
    let reworkDecision: Awaited<
      ReturnType<typeof prepareReworkDecision>
    > | null = null;
    let parsedDecomposition: Parameters<
      typeof recordDecompositionResult
    >[2] | null = null;
    if (decision.status === "succeeded") {
      const validationResult = { ...mergedDecisionResult };
      if (!isPlainObject(validationResult.codeDelivery)) {
        const deliveryArtifact = await client.query(
          `SELECT content FROM artifacts
           WHERE run_id = $1 AND kind = 'code-delivery'
             AND content IS NOT NULL
             AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
          [row.id],
        );
        if (typeof deliveryArtifact.rows[0]?.content === "string") {
          const parsedDelivery = parseCodeDeliveryArtifact(
            deliveryArtifact.rows[0].content,
          );
          if (parsedDelivery.ok)
            validationResult.codeDelivery = parsedDelivery.summary;
        }
      }
      if (
        row.task === "automated-review" &&
        !isPlainObject(validationResult.review)
      ) {
        const reviewArtifact = await client.query(
          `SELECT content FROM artifacts
           WHERE run_id = $1 AND kind = 'review'
             AND content IS NOT NULL
             AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
          [row.id],
        );
        if (typeof reviewArtifact.rows[0]?.content === "string") {
          const parsedReview = parseReviewArtifact(
            reviewArtifact.rows[0].content,
          );
          if (parsedReview.ok) {
            validationResult.review = summarizeReview(parsedReview.review);
            validationResult.commitSha =
              parsedReview.review.evaluatedCommit;
          }
        }
      }
      let contractValid = true;
      let contractError: string | null = null;
      let contractReason: string = decision.reason;
      try {
        await validateStoredCodeDelivery(client, row, validationResult);
      } catch (error) {
        contractValid = false;
        contractError =
          error instanceof Error ? error.message : String(error);
        contractReason = "invalid-delivery";
      }
      if (contractValid && row.task === "decompose") {
        const parsed = await parseStoredDecomposition(client, String(row.id));
        if (!parsed.ok) {
          contractValid = false;
          contractError = `invalid decomposition artifact: ${parsed.error}`;
          contractReason = "invalid-decomposition";
        } else {
          parsedDecomposition = parsed.artifact;
        }
      }
      if (contractValid && row.task === "automated-review") {
        reviewValidation = await validateStoredReviewForRun(
          client,
          row,
          validationResult,
        );
        if (!reviewValidation.ok) {
          effectiveStatus = "failed";
          effectiveError = `invalid review artifact: ${reviewValidation.reasons.join(", ")}`;
          effectiveResult = {
            ...validationResult,
            reason: "review-invalid",
            reconciliation: {
              ...(isPlainObject(validationResult.reconciliation)
                ? validationResult.reconciliation
                : {}),
              reason: "review-invalid",
            },
            reviewRejection: reviewValidation.reasons,
          };
          effectiveAction = "close";
          effectiveReason = "review-invalid";
        } else {
          reworkDecision = await prepareReworkDecision(
            client,
            row,
            reviewValidation,
          );
          if (reworkDecision.action === "exhausted") {
            effectiveStatus = "blocked";
            effectiveError = "rework limit exhausted for human decision";
            effectiveResult = {
              ...validationResult,
              reason: "rework-limit-exhausted",
              reconciliation: {
                ...(isPlainObject(validationResult.reconciliation)
                  ? validationResult.reconciliation
                  : {}),
                reason: "rework-limit-exhausted",
              },
              rework: {
                status: "exhausted",
                attempt: reworkDecision.attempt,
                maxAttempts: reworkDecision.maxAttempts,
              },
            };
            effectiveAction = "close";
            effectiveReason = "rework-limit-exhausted";
          }
        }
      }
      if (!contractValid) {
        effectiveStatus = "failed";
        effectiveError = contractError ?? "invalid delivery contract";
        effectiveResult = {
          ...mergedDecisionResult,
          reason: contractReason,
          reconciliation: {
            ...(isPlainObject(mergedDecisionResult.reconciliation)
              ? mergedDecisionResult.reconciliation
              : {}),
            reason: contractReason,
          },
        };
        effectiveAction = "close";
        effectiveReason = contractReason;
      } else if (effectiveStatus === "succeeded") {
        effectiveResult = validationResult;
      }
    }
    const updated = await client.query(
      `UPDATE runs
       SET status = $2,
           error = COALESCE($3, error),
           result = COALESCE(result, '{}'::jsonb) || $4::jsonb,
           finished_at = COALESCE(finished_at, now())
       WHERE id = $1
         AND status IN ('assigned', 'running')
         AND assigned_runner = $5
         AND fencing_token = $6::bigint
       RETURNING *`,
      [
        row.id,
        effectiveStatus,
        effectiveAction === "close" ? effectiveError : null,
        JSON.stringify(effectiveResult),
        runnerId,
        Number(row.fencing_token ?? 0),
      ],
    );
    if (!updated.rows[0]) {
      results.push({
        runId: report.runId,
        action: effectiveAction,
        reason: effectiveReason,
        status: effectiveStatus,
        changed: false,
      });
      continue;
    }
    const error = effectiveAction === "close" ? effectiveError ?? null : null;
    const classified = await recordRunFailureClassification(
      client,
      updated.rows[0],
      { periodEnd: report.updatedAt ?? undefined },
    );
    const persistedResult = classified?.result ?? effectiveResult;
    await insertIdempotentEvent(client, {
      runId: row.id,
      type: `run.${effectiveStatus}`,
      data: {
        runnerId,
        error,
        result: persistedResult,
      },
      idempotencyKey: `run-reconciled-transition:${row.id}:${effectiveStatus}:${Number(row.fencing_token ?? 0)}:${effectiveReason}`,
    });
    if (
      effectiveStatus === "succeeded" &&
      row.task === "decompose" &&
      parsedDecomposition
    ) {
      await recordDecompositionResult(client, row, parsedDecomposition);
    }
    if (effectiveStatus === "succeeded")
      await recordTerminalRunProofs(client, updated.rows[0]);
    await applyReviewAndReworkOutcomesInTransaction(client, updated.rows[0], {
      status: effectiveStatus,
      result: persistedResult,
      reviewValidation,
      reworkDecision,
      failure: classified?.classification ?? null,
    });
    await refreshProjectQueueState(client, String(row.project_id));
    await insertIdempotentEvent(client, {
      runId: row.id,
      type: "run.reconciled",
      data: {
        runId: row.id,
        runnerId,
        status: effectiveStatus,
        reason: effectiveReason,
        phase: report.phase,
        fencingToken: Number(row.fencing_token ?? 0),
        trigger: "runner-report",
        persistedDelivery: hasPersistedDelivery,
        ...(error ? { error } : {}),
      },
      idempotencyKey: `run-reconciled:${row.id}:${effectiveStatus}:${effectiveReason}:${Number(row.fencing_token ?? 0)}:${report.phase}`,
    });
    await releaseRunReservations(client, row.id, "reconciled");
    await releaseRunCapacityReservations(client, row.id, "reconciled");
    await releaseOfferedOfferForRun(client, row.id, "reconciled");
    changedRunIds.push(row.id);
    results.push({
      runId: row.id,
      action: effectiveAction,
      reason: effectiveReason,
      status: effectiveStatus,
      changed: true,
    });
  }

  const updatedRunner = await client.query(
    `UPDATE runners
     SET manifest_reports = $2::jsonb,
         manifest_reported_at = now(),
         reconciliation_required = CASE
           WHEN reconciliation_required THEN false
           ELSE reconciliation_required
         END,
         reconciled_at = CASE
           WHEN reconciliation_required THEN now()
           ELSE reconciled_at
         END
     WHERE id = $1
     RETURNING *`,
    [runnerId, JSON.stringify(reports)],
  );
  const runnerRow = updatedRunner.rows[0] as QueryResultRow;
  const wasRequired = existingRunner.reconciliation_required === true;
  if (wasRequired) {
    await insertIdempotentEvent(client, {
      runId: null,
      type: "runner.reconciled",
      data: {
        runnerId,
        reconciledAt: toIsoTimestamp(runnerRow.reconciled_at),
        reason: "manifest-report",
        reports: reports.length,
      },
      idempotencyKey: `runner-reconciled:${runnerId}:${signature}`,
    });
  }
  if (previousSignature !== signature || changedRunIds.length > 0) {
    await insertIdempotentEvent(client, {
      runId: null,
      type: "runner.manifests-reported",
      data: {
        runnerId,
        reportedAt: toIsoTimestamp(runnerRow.manifest_reported_at),
        count: reports.length,
        runIds: sortedReports.map((entry) => entry.runId),
        phases: phaseCounts(reports),
      },
      idempotencyKey: `runner-manifests:${runnerId}:${signature}`,
    });
    await insertIdempotentEvent(client, {
      runId: null,
      type: "reconciliation.completed",
      data: {
        trigger: "runner-report",
        runnerId,
        reportedAt: toIsoTimestamp(runnerRow.manifest_reported_at),
        reportCount: reports.length,
        phases: phaseCounts(reports),
        changed: changedRunIds.length > 0,
        reconciledRuns: [...changedRunIds].sort(),
        actions: results
          .filter((entry) => entry.changed)
          .map((entry) => ({
            runId: entry.runId,
            action: entry.action,
            reason: entry.reason,
            ...(entry.status ? { status: entry.status } : {}),
          })),
      },
      idempotencyKey: `reconcile-cycle:runner-report:${runnerId}:${signature}`,
    });
  }
  return { runnerRow, results, changedRunIds, previousSignature };
}

export async function reconcileAllInTransaction(
  client: PoolClient,
  input: {
    trigger: string;
    heartbeatTtlMs?: number;
    offerTtlMs?: number;
  },
): Promise<ReconciliationSummary> {
  await lockResourceAuthority(client);
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('capacity-selection'))",
  );
  const expiredOffers = await expireStaleOffersInTransaction(client);
  const dbNow = await getDbNow(client);
  const orphan = await reconcileOrphanReassignmentsInTransaction(client, {
    trigger: input.trigger,
    heartbeatTtlMs: input.heartbeatTtlMs,
    offerTtlMs: input.offerTtlMs,
    now: dbNow,
  });
  const shared = await reconcileSharedResourcesInTransaction(client);
  const offerBlocked = await reconcileOffersInTransaction(client, dbNow);
  const capacity = await reconcileCapacityInTransaction(client, {
    now: dbNow,
  });
  const blockedRuns = [
    ...new Set([
      ...shared.blockedRuns,
      ...offerBlocked.map((entry) => entry.runId),
      ...capacity.blockedRuns,
      ...orphan.reassignmentBlockedRuns,
    ]),
  ];
  const reconciledRuns = [
    ...new Set([
      ...shared.reconciledRuns,
      ...offerBlocked.map((entry) => entry.runId),
      ...capacity.blockedRuns,
      ...orphan.reassignmentBlockedRuns,
      ...orphan.reassignedRuns,
    ]),
  ];
  const changed =
    expiredOffers.length > 0 ||
    shared.expired > 0 ||
    shared.released > 0 ||
    shared.blockedRuns.length > 0 ||
    offerBlocked.length > 0 ||
    capacity.expired > 0 ||
    capacity.released > 0 ||
    capacity.blockedRuns.length > 0 ||
    orphan.reassignedRuns.length > 0 ||
    orphan.reassignmentBlockedRuns.length > 0;
  if (changed) {
    await insertIdempotentEvent(client, {
      runId: null,
      type: "reconciliation.completed",
      data: {
        trigger: input.trigger,
        changed: true,
        expiredOffers: expiredOffers.length,
        expiredSharedResources: shared.expired,
        expiredCapacity: capacity.expired,
        blockedRuns,
        releasedSharedResources: shared.released,
        releasedCapacity: capacity.released,
        reconciledRuns,
        offerBlockedRuns: offerBlocked.map((entry) => entry.runId),
        reassignedRuns: orphan.reassignedRuns,
        reassignmentBlockedRuns: orphan.reassignmentBlockedRuns,
      },
    });
  }
  return {
    expired: shared.expired,
    blockedRuns,
    released: shared.released,
    reconciledRuns,
    expiredOffers: expiredOffers.length,
    expiredSharedResources: shared.expired,
    expiredCapacity: capacity.expired,
    releasedSharedResources: shared.released,
    releasedCapacity: capacity.released,
    offerBlockedRuns: offerBlocked.map((entry) => entry.runId),
    reassignedRuns: orphan.reassignedRuns,
    reassignmentBlockedRuns: orphan.reassignmentBlockedRuns,
    changed,
  };
}
