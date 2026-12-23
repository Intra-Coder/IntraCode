import type { Pool, PoolClient } from "pg";
import {
  capacityReservationLostError,
  DEFAULT_HEARTBEAT_TTL_MS,
  DEFAULT_OFFER_TTL_MS,
  evaluateCapacity,
  evaluateHeartbeatHealth,
  evaluateOfferConfirmation,
  evaluateQueueRegime,
  evaluateRunResourceAuthority,
  type FencingRejectionReason,
  isCapacityReservationActive,
  isCapacityReservationExpired,
  isMaintenanceTask,
  isPlainObject,
  isTaskBlockedByQueueRegime,
  normalizeSharedResources,
  type OfferStateFilter,
  pendingCapacityReservations,
  type QueueRegimeDecision,
  reservationLostError,
  resolveAdmissionRequest,
  resolveCapacityReservationTtlMs,
  resolveImplementationPauseMode,
  resolveProjectMaxConcurrentRuns,
  resolveResourceTtlMs,
  type RunFailureClassification,
  type RunnerOffer,
  type RunnerSelectionCandidate,
  selectRunnerForRun,
  sharedResourceScope,
  validateResourceKeysForRun,
} from "@software-factory/core";
import {
  type CapacityReservationRecord,
  expireStaleCapacityReservations,
  releaseRunCapacityReservations,
  releaseTerminalCapacityReservations,
  rowToCapacityReservation,
} from "./capacity";
import { recordRunFailureClassification } from "./failures";
import { recordFencingRejection } from "./fencing";
import { loadMaintenanceAdmission } from "./maintenance";
import { expireStaleOffersInTransaction, rowToOffer } from "./offers";
import { applyReviewAndReworkOutcomesInTransaction } from "./outcomes";
import { mapProject } from "./projects";
import { queryQueueRegimes, refreshProjectQueueState } from "./queues";
import { syncRatchetDebtItemLifecycleInTransaction } from "./ratchet";
import {
  acquireForClaimInTransaction,
  blockRunForCapacityLostAuthority,
  blockRunForConflict,
  blockRunForLostAuthority,
  blockRunWithoutResources,
  expireStaleReservations,
  getDbNow,
  lockResourceAuthority,
  reconcileCapacityInTransaction,
  reconcileLostRuns,
  releaseOfferedOfferForRun,
  releaseRunReservations,
  rowToReservation,
} from "./reservations";
import { rowToConsumptionSample, snapshotForRunner } from "./rows";
import {
  rowToRun,
  type RunDispatch,
  type RunnerRecord,
  type RunRecord,
} from "./run-records";
import { mapRunner } from "./runners";
import { admitQueuedWork, type QueuedWork } from "./work-graph";

export interface ClaimedRunOffer {
  run: RunRecord;
  offer: RunnerOffer;
}

export type ConfirmOfferOutcome =
  | {
      status: "confirmed";
      run: RunRecord;
      offer: RunnerOffer;
      capacityReservation: CapacityReservationRecord | null;
    }
  | {
      status: "already-confirmed";
      run: RunRecord;
      offer: RunnerOffer;
      capacityReservation: CapacityReservationRecord | null;
    }
  | {
      status:
        | "not-found"
        | "expired"
        | "released"
        | "runner-mismatch"
        | "run-mismatch"
        | "not-offered"
        | "inactive"
        | "capacity"
        | "shared-resource";
      error: string;
      reasons?: string[];
      reason?: FencingRejectionReason;
      currentFencingToken?: number;
      currentRunnerId?: string | null;
    };

type QueuedCandidate = QueuedWork & {
  requirements: unknown;
  dispatch: RunDispatch | null;
};

const SKIP_CANDIDATE = Symbol("skip-candidate");

/**
 * Records why a queued Run is still waiting. Runners poll continuously, so the
 * reason is persisted only when it changes; measured values do not count.
 */
async function recordWaitingRun(
  client: PoolClient,
  runId: string,
  selection: Record<string, unknown>,
  reason = "no-eligible-runner",
): Promise<void> {
  const reasons = Array.isArray(selection.reasons)
    ? selection.reasons.map(String)
    : [];
  const signature = reasons
    .map((reason) => reason.replace(/\d+(?:\.\d+)?/g, "#"))
    .sort()
    .join("|");
  const updated = await client.query(
    `UPDATE runs
     SET selection = $2::jsonb
     WHERE id = $1::uuid AND status = 'queued'
       AND selection->'waiting'->>'signature' IS DISTINCT FROM $3
     RETURNING project_id, task`,
    [
      runId,
      JSON.stringify({
        ...selection,
        waiting: { reason, signature },
      }),
      signature,
    ],
  );
  const row = updated.rows[0];
  if (!row) return;
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      runId,
      `queue.${reason}`,
      { runId, projectId: row.project_id, task: row.task, reasons },
    ],
  );
}

/**
 * Admits, blocks or passes over one queued Run inside the claim transaction.
 * Returning an offer or `null` means the transaction was already committed.
 */
async function claimQueuedCandidate(
  client: PoolClient,
  context: {
    runId: string;
    runnerId: string;
    now: Date;
    heartbeatTtlMs: number;
    offerTtlMs: number;
    mappedRunners: RunnerRecord[];
    reservationsByRunner: Map<string, CapacityReservationRecord[]>;
    blockedRunIds: Set<string>;
    commit: () => Promise<void>;
  },
): Promise<
  | ClaimedRunOffer
  | null
  | typeof SKIP_CANDIDATE
  | { waiting: Record<string, unknown> }
> {
  const {
    runId,
    runnerId,
    now,
    heartbeatTtlMs,
    offerTtlMs,
    mappedRunners,
    reservationsByRunner,
    blockedRunIds,
    commit,
  } = context;
  const result = await client.query(
    `SELECT * FROM runs
       WHERE id = $1::uuid AND status = 'queued'
       FOR UPDATE SKIP LOCKED`,
    [runId],
  );
  if (!result.rows[0]) return SKIP_CANDIDATE;
  const run = rowToRun(result.rows[0]);
  const projectResult = await client.query(
    "SELECT * FROM projects WHERE id = $1",
    [run.projectId],
  );
  const project = projectResult.rows[0]
    ? mapProject(projectResult.rows[0])
    : null;
  if (isMaintenanceTask(run.task)) {
    const decision = await loadMaintenanceAdmission(client, {
      projectId: run.projectId,
      task: run.task,
    });
    if (!decision.allowed) {
      const error =
        decision.message ?? "maintenance limit prevents run admission";
      const result = {
        reason: decision.reason,
        maintenance: decision,
      };
      const blocked = await client.query(
        `UPDATE runs
           SET status = 'blocked',
               error = $2,
               result = $3::jsonb,
               finished_at = now()
           WHERE id = $1 AND status = 'queued'
           RETURNING *`,
        [run.id, error, JSON.stringify(result)],
      );
      if (blocked.rows[0]) {
        await client.query(
          "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
          [
            run.id,
            "maintenance.blocked",
            {
              runId: run.id,
              projectId: run.projectId,
              task: run.task,
              reason: decision.reason,
              error,
              budget: decision.budget,
              capacity: decision.capacity,
            },
          ],
        );
        await client.query(
          "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
          [
            run.id,
            "run.blocked",
            {
              runnerId: null,
              error,
              result,
            },
          ],
        );
        await syncRatchetDebtItemLifecycleInTransaction(client, {
          runId: run.id,
          task: run.task,
          status: "blocked",
          reason: decision.reason,
        });
      }
      await commit();
      if (blocked.rows[0]) blockedRunIds.add(run.id);
      return null;
    }
  }
  const emergencyRunners = mappedRunners.filter(
    (runner) =>
      runner.stage === "emergency" &&
      evaluateHeartbeatHealth(runner.lastSeen, now, heartbeatTtlMs).status ===
        "healthy",
  );
  if (emergencyRunners.length > 0) {
    const reasons = emergencyRunners.flatMap((runner) =>
      runner.stageReasons.length > 0
        ? runner.stageReasons.map((reason) => `${runner.id}: ${reason}`)
        : [`${runner.id}: capacity stage emergency`],
    );
    const error = `capacity emergency: ${reasons.join("; ")}`;
    const emergency = {
      stage: "emergency",
      reasons,
      runners: emergencyRunners.map((runner) => ({
        runnerId: runner.id,
        reasons: runner.stageReasons,
        values: runner.stageValues,
      })),
    };
    const selectionRecord = {
      selectedRunnerId: null,
      selectedRunnerName: null,
      selectedProfile: null,
      selectedFitRank: null,
      selectedHeadroom: null,
      evaluations: [],
      reasons,
      capacityRejected: false,
      emergency,
      evaluatedAt: now.toISOString(),
    };
    const blocked = await client.query(
      `UPDATE runs
         SET status = 'blocked',
             error = $2,
             result = $3::jsonb,
             selection = $4::jsonb,
             finished_at = now()
         WHERE id = $1 AND status = 'queued'
         RETURNING *`,
      [
        run.id,
        error,
        JSON.stringify({ reason: "emergency", emergency }),
        JSON.stringify(selectionRecord),
      ],
    );
    if (blocked.rows[0]) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          run.id,
          "capacity.denied",
          {
            runId: run.id,
            projectId: run.projectId,
            task: run.task,
            reason: "emergency",
            stage: "emergency",
            reasons,
            runners: emergency.runners,
            evaluations: [],
          },
        ],
      );
      const classified = await recordRunFailureClassification(
        client,
        blocked.rows[0],
      );
      if (classified) blocked.rows[0].result = classified.result;
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          run.id,
          "run.blocked",
          {
            runnerId: null,
            error,
            result: blocked.rows[0].result,
          },
        ],
      );
      await applyReviewAndReworkOutcomesInTransaction(client, blocked.rows[0], {
        status: "blocked",
        result: isPlainObject(blocked.rows[0].result)
          ? blocked.rows[0].result
          : undefined,
        failure: classified?.classification ?? null,
      });
      await syncRatchetDebtItemLifecycleInTransaction(client, {
        runId: run.id,
        task: run.task,
        status: "blocked",
        reason: "emergency",
      });
    }
    if (blocked.rows[0]) {
      await refreshProjectQueueState(client, run.projectId);
    }
    await commit();
    if (blocked.rows[0]) blockedRunIds.add(run.id);
    return null;
  }
  const storedRegimes = await queryQueueRegimes(client, {
    projectId: run.projectId,
  });
  const storedRegime = storedRegimes[0] ?? null;
  const decision: QueueRegimeDecision = storedRegime
    ? {
        regime: storedRegime.regime,
        implementationPaused: storedRegime.implementationPaused,
        threshold: storedRegime.threshold,
        mode: resolveImplementationPauseMode(project?.policy ?? {}),
        reviewQueueLength: storedRegime.reviewQueueLength,
        reviewQueueByTask: storedRegime.reviewQueueByTask,
        pausedTasks: storedRegime.pausedTasks,
        source: storedRegime.source,
        reason: storedRegime.reason,
      }
    : evaluateQueueRegime({
        policy: project?.policy ?? {},
        counts: [],
      });
  if (isTaskBlockedByQueueRegime(run.task, decision)) {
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
      task: run.task,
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
      evaluatedAt: now.toISOString(),
    };
    const result = {
      reason: "implementation-paused",
      queuePriority,
    };
    const blocked = await client.query(
      `UPDATE runs
         SET status = 'blocked',
             error = $2,
             result = $3::jsonb,
             selection = $4::jsonb,
             finished_at = now()
         WHERE id = $1 AND status = 'queued'
         RETURNING *`,
      [run.id, error, JSON.stringify(result), JSON.stringify(selectionRecord)],
    );
    if (blocked.rows[0]) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          run.id,
          "queue.implementation-blocked",
          {
            runId: run.id,
            projectId: run.projectId,
            task: run.task,
            reason: "implementation-paused",
            queueReason: decision.reason,
            regime: decision.regime,
            threshold: decision.threshold,
            reviewQueueLength: decision.reviewQueueLength,
            reviewQueueByTask: decision.reviewQueueByTask,
            pausedTasks: decision.pausedTasks,
            source: decision.source,
          },
        ],
      );
      const classified = await recordRunFailureClassification(
        client,
        blocked.rows[0],
      );
      if (classified) blocked.rows[0].result = classified.result;
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          run.id,
          "run.blocked",
          {
            runnerId: null,
            error,
            result: blocked.rows[0].result,
          },
        ],
      );
      await applyReviewAndReworkOutcomesInTransaction(client, blocked.rows[0], {
        status: "blocked",
        result: isPlainObject(blocked.rows[0].result)
          ? blocked.rows[0].result
          : undefined,
        failure: classified?.classification ?? null,
      });
      await syncRatchetDebtItemLifecycleInTransaction(client, {
        runId: run.id,
        task: run.task,
        status: "blocked",
        reason: "implementation-paused",
      });
      await refreshProjectQueueState(client, run.projectId);
    }
    await commit();
    if (blocked.rows[0]) blockedRunIds.add(run.id);
    return null;
  }
  const observationRows = await client.query(
    `SELECT obs.run_id, obs.project_id, obs.task, obs.disk_mb, obs.memory_mb,
              obs.cpu_cores, obs.observed_at, r.requirements
       FROM capacity_observations obs
       JOIN runs r ON r.id = obs.run_id
       WHERE obs.project_id = $1 AND obs.task = $2
       ORDER BY obs.observed_at DESC, obs.run_id DESC
       LIMIT 20`,
    [run.projectId, run.task],
  );
  const history = observationRows.rows.map(rowToConsumptionSample);
  const candidates: RunnerSelectionCandidate[] = mappedRunners.map(
    (runner) => ({
      id: runner.id,
      name: runner.name,
      kind: runner.kind,
      profile: runner.profile,
      host: runner.host,
      workspaceRoot: runner.workspaceRoot,
      capabilities: runner.capabilities,
      measurementLimits: runner.measurementLimits,
      margins: runner.margins,
      snapshot: snapshotForRunner(runner),
      lastSeen: runner.lastSeen,
      requiresReconciliation: runner.reconciliationRequired,
      stage: runner.stage,
      activeReservations: reservationsByRunner.get(runner.id) ?? [],
    }),
  );
  const target = run.dispatch?.runnerId;
  const selection = selectRunnerForRun({
    run: {
      projectId: run.projectId,
      task: run.task,
      requirements: run.requirements,
    },
    candidates: target
      ? candidates.filter((candidate) => candidate.id === target)
      : candidates,
    policy: project?.policy ?? {},
    now,
    heartbeatTtlMs,
    history,
  });
  const selectionRecord: Record<string, unknown> = {
    selectedRunnerId: selection.selectedRunnerId,
    selectedRunnerName: selection.selectedRunnerName,
    selectedProfile: selection.selectedProfile,
    selectedFitRank: selection.selectedFitRank,
    selectedHeadroom: selection.selectedHeadroom,
    evaluations: selection.evaluations,
    reasons: target
      ? [`directed to runner ${target}`, ...selection.reasons]
      : selection.reasons,
    estimate: selection.estimate,
    capacityRejected: selection.capacityRejected,
    evaluatedAt: now.toISOString(),
    ...(selection.selectedRunnerId
      ? {
          reserved: {
            diskMb: selection.estimate.estimated.diskMb,
            memoryMb: selection.estimate.estimated.memoryMb,
            cpuCores: selection.estimate.estimated.cpuCores,
          },
        }
      : {}),
  };
  if (selection.selectedRunnerId) {
    // The best Runner for this Run claims it on its own poll.
    if (selection.selectedRunnerId !== runnerId) return SKIP_CANDIDATE;
    const updated = await client.query(
      `UPDATE runs
         SET status = 'assigned', assigned_runner = $2, started_at = NULL,
             selection = $3::jsonb, fencing_token = fencing_token + 1
         WHERE id = $1 AND status = 'queued'
         RETURNING *`,
      [run.id, runnerId, JSON.stringify(selectionRecord)],
    );
    if (!updated.rows[0]) {
      await commit();
      return null;
    }
    const assignedRun = rowToRun(updated.rows[0]);
    const fencingToken = assignedRun.fencingToken;
    const offerResult = await client.query(
      `INSERT INTO runner_offers
           (id, run_id, runner_id, project_id, task, state, lease_ms, offered_at, expires_at, fencing_token)
         VALUES (gen_random_uuid(), $1::uuid, $2, $3, $4, 'offered', $5::double precision,
                 now(), now() + ($5::double precision * interval '1 millisecond'), $6::bigint)
         RETURNING *`,
      [run.id, runnerId, run.projectId, run.task, offerTtlMs, fencingToken],
    );
    const offerRow = offerResult.rows[0];
    const capacityTtlMs = resolveCapacityReservationTtlMs(
      project?.policy ?? {},
    );
    const reserved = await client.query(
      `INSERT INTO capacity_reservations
           (id, run_id, runner_id, project_id, task, disk_mb, memory_mb, cpu_cores, state, expires_at, version, ttl_ms, fencing_token)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 'pending',
                 now() + ($8::double precision * interval '1 millisecond'), 1, $8::double precision, $9::bigint)
         RETURNING *`,
      [
        run.id,
        runnerId,
        run.projectId,
        run.task,
        selection.estimate.estimated.diskMb,
        selection.estimate.estimated.memoryMb,
        selection.estimate.estimated.cpuCores,
        capacityTtlMs,
        fencingToken,
      ],
    );
    const reservationRow = reserved.rows[0];
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        run.id,
        "runner.selected",
        {
          runId: run.id,
          runnerId: selection.selectedRunnerId,
          profile: selection.selectedProfile,
          task: run.task,
          projectId: run.projectId,
          fitRank: selection.selectedFitRank,
          headroom: selection.selectedHeadroom,
          estimate: selection.estimate,
          fencingToken,
          candidates: selection.evaluations.map((evaluation) => ({
            runnerId: evaluation.runnerId,
            profile: evaluation.profile,
            eligible: evaluation.eligible,
            selected: evaluation.selected,
            reasons: evaluation.reasons,
          })),
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        run.id,
        "offer.created",
        {
          offerId: offerRow.id,
          runId: run.id,
          runnerId,
          projectId: run.projectId,
          task: run.task,
          leaseMs: offerRow.lease_ms,
          offeredAt: offerRow.offered_at,
          expiresAt: offerRow.expires_at,
          diskMb: reservationRow.disk_mb,
          memoryMb: reservationRow.memory_mb,
          cpuCores: reservationRow.cpu_cores,
          fencingToken,
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        run.id,
        "capacity.reserved",
        {
          reservationId: reservationRow.id,
          offerId: offerRow.id,
          runId: run.id,
          runnerId,
          projectId: run.projectId,
          task: run.task,
          diskMb: reservationRow.disk_mb,
          memoryMb: reservationRow.memory_mb,
          cpuCores: reservationRow.cpu_cores,
          state: "pending",
          expiresAt: reservationRow.expires_at,
          version: reservationRow.version,
          ttlMs: reservationRow.ttl_ms,
          fencingToken,
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [run.id, "run.assigned", { runnerId, fencingToken }],
    );
    await refreshProjectQueueState(client, run.projectId);
    if (!project) {
      await blockRunWithoutResources(client, {
        runId: run.id,
        runnerId,
        error: "missing project",
      });
      await releaseRunCapacityReservations(client, run.id, "run-blocked");
      await commit();
      blockedRunIds.add(run.id);
      return null;
    }
    const declared = normalizeSharedResources(
      run.requirements?.sharedResources,
    ).keys;
    let acquiredBlockedOwners: string[] = [];
    if (declared.length) {
      const runnerResult = await client.query(
        "SELECT host FROM runners WHERE id = $1",
        [runnerId],
      );
      const runnerHost = runnerResult.rows[0]?.host ?? null;
      const validationErrors = validateResourceKeysForRun(declared, {
        projectId: run.projectId,
        host: runnerHost,
        requireHost: true,
      });
      if (validationErrors.length) {
        await blockRunWithoutResources(client, {
          runId: run.id,
          runnerId,
          error: validationErrors.join("; "),
          result: {
            reason: "shared-resource-scope",
            errors: validationErrors,
          },
        });
        await releaseRunCapacityReservations(client, run.id, "run-blocked");
        await commit();
        blockedRunIds.add(run.id);
        return null;
      }
      const ttlMsByKey = Object.fromEntries(
        declared.map((key) => [
          key,
          resolveResourceTtlMs(project?.policy ?? {}, sharedResourceScope(key)),
        ]),
      );
      const acquisition = await acquireForClaimInTransaction(client, {
        runId: run.id,
        runnerId,
        keys: declared,
        ttlMsByKey,
        fencingToken,
      });
      acquiredBlockedOwners = acquisition.blockedOwners ?? [];
      if ("conflicts" in acquisition) {
        await blockRunForConflict(client, {
          runId: run.id,
          runnerId,
          conflicts: acquisition.conflicts,
        });
        await releaseRunCapacityReservations(client, run.id, "run-blocked");
        await commit();
        blockedRunIds.add(run.id);
        for (const ownerId of acquiredBlockedOwners) blockedRunIds.add(ownerId);
        return null;
      }
      if ("reconciled" in acquisition) {
        await releaseRunCapacityReservations(client, run.id, "run-blocked");
        await commit();
        blockedRunIds.add(run.id);
        for (const ownerId of acquiredBlockedOwners) blockedRunIds.add(ownerId);
        return null;
      }
    }
    await commit();
    for (const ownerId of acquiredBlockedOwners) blockedRunIds.add(ownerId);
    return {
      run: assignedRun,
      offer: rowToOffer(offerRow),
    };
  }
  const requestingEvaluation = selection.evaluations.find(
    (evaluation) => evaluation.runnerId === runnerId,
  );
  const requesterRejectedByCapacity =
    requestingEvaluation?.assessment?.allowed === false;
  if (selection.capacityRejected && requesterRejectedByCapacity) {
    const error = `no runner capacity: ${selection.reasons.join("; ")}`;
    const blocked = await client.query(
      `UPDATE runs
         SET status = 'blocked',
             error = $2,
             result = $3::jsonb,
             selection = $4::jsonb,
             finished_at = now()
         WHERE id = $1 AND status = 'queued'
         RETURNING *`,
      [
        run.id,
        error,
        JSON.stringify({
          reason: "capacity",
          selection: selectionRecord,
        }),
        JSON.stringify(selectionRecord),
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        run.id,
        "capacity.denied",
        {
          runId: run.id,
          projectId: run.projectId,
          task: run.task,
          reasons: selection.reasons,
          estimate: selection.estimate,
          evaluations: selection.evaluations,
        },
      ],
    );
    let classification: RunFailureClassification | null = null;
    if (blocked.rows[0]) {
      const classified = await recordRunFailureClassification(
        client,
        blocked.rows[0],
      );
      if (classified) {
        classification = classified.classification;
        blocked.rows[0].result = classified.result;
      }
    }
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        run.id,
        "run.blocked",
        {
          runnerId: null,
          error,
          result: blocked.rows[0]?.result,
        },
      ],
    );
    if (blocked.rows[0]) {
      await applyReviewAndReworkOutcomesInTransaction(client, blocked.rows[0], {
        status: "blocked",
        result: isPlainObject(blocked.rows[0].result)
          ? blocked.rows[0].result
          : undefined,
        failure: classification,
      });
      await refreshProjectQueueState(client, run.projectId);
    }
    await commit();
    if (blocked.rows[0]) blockedRunIds.add(run.id);
    return null;
  }
  await recordWaitingRun(client, run.id, selectionRecord);
  return { waiting: selectionRecord };
}

export async function claimNextRun(
  pool: Pool,
  runnerId: string,
  options: {
    heartbeatTtlMs?: number;
    now?: Date;
    offerTtlMs?: number;
    onBlocked?: (runId: string) => void | Promise<void>;
  } = {},
): Promise<ClaimedRunOffer | null> {
  const blockedRunIds = new Set<string>();
  const heartbeatTtlMs = options.heartbeatTtlMs ?? DEFAULT_HEARTBEAT_TTL_MS;
  const now = options.now ?? new Date();
  const offerTtlMs =
    typeof options.offerTtlMs === "number" &&
    Number.isFinite(options.offerTtlMs) &&
    options.offerTtlMs > 0
      ? options.offerTtlMs
      : DEFAULT_OFFER_TTL_MS;
  const client = await pool.connect();
  let committed = false;
  const commit = async () => {
    await client.query("COMMIT");
    committed = true;
  };
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('capacity-selection'))",
    );
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      runnerId,
    ]);
    await expireStaleOffersInTransaction(client);
    const dbNow = await getDbNow(client);
    const capacity = await reconcileCapacityInTransaction(client, {
      now: dbNow,
    });
    for (const runId of capacity.blockedRuns) blockedRunIds.add(runId);
    const pending = await client.query(
      `SELECT * FROM runs
         WHERE assigned_runner = $1 AND status IN ('assigned', 'running')
         ORDER BY created_at, id
         LIMIT 1
         FOR UPDATE`,
      [runnerId],
    );
    if (pending.rows.length) {
      const run = rowToRun(pending.rows[0]);
      const declared = normalizeSharedResources(
        run.requirements.sharedResources,
      ).keys;
      if (declared.length) {
        await expireStaleReservations(client, { runId: run.id });
        const rows = await client.query(
          `SELECT * FROM shared_resource_reservations
             WHERE run_id = $1::uuid
             ORDER BY resource_key, id
             FOR UPDATE`,
          [run.id],
        );
        const authority = evaluateRunResourceAuthority(
          declared,
          rows.rows.map(rowToReservation),
          { runId: run.id, now: dbNow },
        );
        if (!authority.authorized) {
          await reconcileLostRuns(client, { runIds: [run.id], now: dbNow });
          await releaseTerminalCapacityReservations(client);
          await commit();
          blockedRunIds.add(run.id);
          return null;
        }
      }
      await expireStaleCapacityReservations(client, { runId: run.id });
      const capacityRows = await client.query(
        `SELECT * FROM capacity_reservations
           WHERE run_id = $1::uuid
           ORDER BY acquired_at DESC, id DESC
           FOR UPDATE`,
        [run.id],
      );
      const latestCapacity = capacityRows.rows[0]
        ? rowToCapacityReservation(capacityRows.rows[0])
        : null;
      const capacityAuthorized =
        !!latestCapacity &&
        (run.status === "assigned"
          ? (latestCapacity.state === "pending" ||
              latestCapacity.state === "active") &&
            !isCapacityReservationExpired(latestCapacity, dbNow)
          : isCapacityReservationActive(latestCapacity, dbNow));
      if (!capacityAuthorized) {
        const expired =
          !!latestCapacity &&
          (latestCapacity.state === "expired" ||
            ((latestCapacity.state === "pending" ||
              latestCapacity.state === "active") &&
              isCapacityReservationExpired(latestCapacity, dbNow)));
        const reason = expired
          ? ("capacity-reservation-expired" as const)
          : ("capacity-reservation-missing" as const);
        await blockRunForCapacityLostAuthority(client, {
          runId: run.id,
          runnerId,
          reservationId: latestCapacity?.id ?? null,
          reason,
          error: capacityReservationLostError(reason),
        });
        await releaseTerminalCapacityReservations(client);
        await commit();
        blockedRunIds.add(run.id);
        return null;
      }
      if (run.status === "assigned") {
        const existingOffer = await client.query(
          `SELECT * FROM runner_offers
             WHERE run_id = $1::uuid AND runner_id = $2 AND state = 'offered'
             ORDER BY offered_at DESC, id
             LIMIT 1
             FOR UPDATE`,
          [run.id, runnerId],
        );
        if (existingOffer.rows[0]) {
          await commit();
          return {
            run,
            offer: rowToOffer(existingOffer.rows[0]),
          };
        }
      }
      await commit();
      return null;
    }
    const runnerRows = await client.query("SELECT * FROM runners ORDER BY id");
    const mappedRunners = runnerRows.rows.map((row) => mapRunner(row));
    const reservationRows = await client.query(
      "SELECT * FROM capacity_reservations WHERE state IN ('pending', 'active') AND expires_at > now() ORDER BY acquired_at, id",
    );
    const reservations = reservationRows.rows.map(rowToCapacityReservation);
    const reservationsByRunner = new Map<string, CapacityReservationRecord[]>();
    for (const reservation of reservations) {
      const list = reservationsByRunner.get(reservation.runnerId) ?? [];
      list.push(reservation);
      reservationsByRunner.set(reservation.runnerId, list);
    }
    // A Run without an eligible Runner keeps its place but does not hold back
    // the Runs behind it. Runs that ask for the same thing share the verdict.
    const queued = await client.query(
      `SELECT id, project_id, task, requirements, slice_id, issue_repository,
              issue_number, priority, created_at, dispatch
         FROM runs
         WHERE status = 'queued'
         ORDER BY priority DESC, created_at ASC`,
    );
    const waitingByDemand = new Map<string, Record<string, unknown>>();
    const work = await admitQueuedWork(client, queued.rows as QueuedCandidate[]);
    for (const candidate of work.ordered) {
      const held = work.waiting.get(candidate.id);
      if (held) {
        await recordWaitingRun(
          client,
          candidate.id,
          { selectedRunnerId: null, reasons: held.details },
          held.reason,
        );
        continue;
      }
      const demand = JSON.stringify([
        candidate.project_id,
        candidate.task,
        candidate.requirements,
        candidate.dispatch,
      ]);
      const waiting = waitingByDemand.get(demand);
      if (waiting) {
        await recordWaitingRun(client, String(candidate.id), waiting);
        continue;
      }
      const outcome = await claimQueuedCandidate(client, {
        runId: String(candidate.id),
        runnerId,
        now,
        heartbeatTtlMs,
        offerTtlMs,
        mappedRunners,
        reservationsByRunner,
        blockedRunIds,
        commit,
      });
      if (outcome === SKIP_CANDIDATE) continue;
      if (outcome !== null && "waiting" in outcome) {
        waitingByDemand.set(demand, outcome.waiting);
        continue;
      }
      return outcome;
    }
    await commit();
    return null;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed after a successful COMMIT.
    }
    throw error;
  } finally {
    client.release();
    // The callback reads the committed state and may need a pool client.
    if (committed && options.onBlocked) {
      for (const runId of blockedRunIds) {
        try {
          await options.onBlocked(runId);
        } catch {
          // Packaging failures are recorded by the caller; claiming still fails closed.
        }
      }
    }
  }
}

export async function confirmOffer(
  pool: Pool,
  offerId: string,
  runnerId: string,
  options: {
    runId?: string;
    heartbeatTtlMs?: number;
    now?: Date;
  } = {},
): Promise<ConfirmOfferOutcome> {
  const heartbeatTtlMs = options.heartbeatTtlMs ?? DEFAULT_HEARTBEAT_TTL_MS;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('capacity-selection'))",
    );
    await expireStaleOffersInTransaction(client);
    const offerResult = await client.query(
      "SELECT * FROM runner_offers WHERE id::text = $1 FOR UPDATE",
      [offerId],
    );
    if (!offerResult.rows[0]) {
      await client.query("COMMIT");
      return { status: "not-found", error: "offer not found" };
    }
    const offer = rowToOffer(offerResult.rows[0]);
    const dbNow = await getDbNow(client);
    const now = options.now ?? new Date(dbNow);
    const decision = evaluateOfferConfirmation(offer, {
      runnerId,
      runId: options.runId,
      now,
    });
    if (!decision.allowed) {
      await client.query("COMMIT");
      const error =
        decision.reason === "expired"
          ? "offer expired"
          : decision.reason === "runner-mismatch"
            ? "offer belongs to another runner"
            : decision.reason === "run-mismatch"
              ? "offer belongs to another run"
              : decision.reason === "released"
                ? "offer was released"
                : decision.reason === "not-offered"
                  ? "offer is not pending"
                  : "offer cannot be confirmed";
      return { status: decision.reason, error };
    }
    const runResult = await client.query(
      "SELECT * FROM runs WHERE id = $1 FOR UPDATE",
      [offer.runId],
    );
    const runRow = runResult.rows[0];
    if (!runRow) {
      await client.query("COMMIT");
      return { status: "not-found", error: "run not found" };
    }
    const run = rowToRun(runRow);
    if (offer.fencingToken !== run.fencingToken) {
      await recordFencingRejection(client, {
        runId: run.id,
        operation: "confirm",
        runnerId,
        presentedToken: offer.fencingToken,
        reason: "stale-token",
        currentToken: run.fencingToken,
        currentRunnerId: run.assignedRunner,
      });
      await client.query("COMMIT");
      return {
        status: "inactive",
        error: "offer fencing token is stale",
        reason: "stale-token",
        currentFencingToken: run.fencingToken,
        currentRunnerId: run.assignedRunner,
      };
    }
    const reservationFor = async () => {
      const rows = await client.query(
        `SELECT * FROM capacity_reservations
           WHERE run_id = $1
             AND state IN ('pending', 'active')
           ORDER BY acquired_at DESC, id
           LIMIT 1`,
        [runRow.id],
      );
      return rows.rows[0] ? rowToCapacityReservation(rows.rows[0]) : null;
    };
    if (decision.alreadyConfirmed) {
      if (
        runRow.assigned_runner !== runnerId ||
        !["assigned", "running"].includes(runRow.status)
      ) {
        await client.query("COMMIT");
        return {
          status: "inactive",
          error: "offer is no longer active for this run",
        };
      }
      await expireStaleCapacityReservations(client, { runId: runRow.id });
      const capacityReservation = await reservationFor();
      if (
        !capacityReservation ||
        capacityReservation.state !== "active" ||
        !isCapacityReservationActive(capacityReservation, dbNow)
      ) {
        await client.query("COMMIT");
        return {
          status: "inactive",
          error: "capacity reservation expired or inactive",
        };
      }
      await client.query("COMMIT");
      return {
        status: "already-confirmed",
        run,
        offer,
        capacityReservation,
      } satisfies ConfirmOfferOutcome;
    }
    if (runRow.status !== "assigned" || runRow.assigned_runner !== runnerId) {
      await releaseOfferedOfferForRun(client, runRow.id, "run-inactive");
      await releaseRunCapacityReservations(client, runRow.id, "run-inactive");
      await client.query("COMMIT");
      return {
        status: "inactive",
        error: "offer is no longer active for this run",
      };
    }

    const declaredSharedResources = normalizeSharedResources(
      runRow.requirements?.sharedResources,
    ).keys;
    if (declaredSharedResources.length) {
      await expireStaleReservations(client, { runId: runRow.id });
      const sharedRows = await client.query(
        `SELECT * FROM shared_resource_reservations
           WHERE run_id = $1::uuid
           ORDER BY resource_key, id
           FOR UPDATE`,
        [runRow.id],
      );
      const sharedReservations = sharedRows.rows.map(rowToReservation);
      const sharedAuthority = evaluateRunResourceAuthority(
        declaredSharedResources,
        sharedReservations,
        { runId: runRow.id, now: dbNow },
      );
      if (!sharedAuthority.authorized) {
        const expiredSeen = sharedReservations.some(
          (row) =>
            row.state === "expired" &&
            declaredSharedResources.includes(row.resourceKey),
        );
        const reason = expiredSeen
          ? ("reservation-expired" as const)
          : ("reservation-missing" as const);
        const keys = [...declaredSharedResources].sort();
        const error = reservationLostError(keys, reason);
        await blockRunForLostAuthority(client, {
          runId: runRow.id,
          runnerId,
          keys,
          reason,
        });
        await client.query("COMMIT");
        return { status: "shared-resource", error, reasons: [reason] };
      }
    }

    const projectResult = await client.query(
      "SELECT * FROM projects WHERE id = $1",
      [runRow.project_id],
    );
    const runnerResult = await client.query(
      "SELECT * FROM runners WHERE id = $1",
      [runnerId],
    );
    const reservationRows = await client.query(
      "SELECT * FROM capacity_reservations WHERE state IN ('pending', 'active') AND expires_at > now() ORDER BY acquired_at, id",
    );
    const project = projectResult.rows[0]
      ? mapProject(projectResult.rows[0])
      : null;
    const runner = runnerResult.rows[0]
      ? mapRunner(runnerResult.rows[0])
      : null;
    const allReservations = reservationRows.rows.map(rowToCapacityReservation);
    const otherReservations = allReservations.filter(
      (reservation) => reservation.runId !== runRow.id,
    );
    const runnerReservations = otherReservations.filter(
      (reservation) => reservation.runnerId === runnerId,
    );
    const reasons: string[] = [];
    await expireStaleCapacityReservations(client, { runId: runRow.id });
    const pendingCapacityResult = await client.query(
      `SELECT * FROM capacity_reservations
         WHERE run_id = $1::uuid AND state = 'pending'
         ORDER BY acquired_at DESC, id DESC
         LIMIT 1
         FOR UPDATE`,
      [runRow.id],
    );
    if (!pendingCapacityResult.rows[0])
      reasons.push("capacity reservation unavailable");
    if (!runner) reasons.push("runner missing");
    if (
      runner &&
      evaluateHeartbeatHealth(runner.lastSeen, now, heartbeatTtlMs).status !==
        "healthy"
    )
      reasons.push("heartbeat stale");
    if (runner?.reconciliationRequired) reasons.push("reconciliation required");
    if (runner && !runner.capabilities.tasks.includes(runRow.task))
      reasons.push(`task ${runRow.task} not supported`);
    if (runner) {
      const snapshot = snapshotForRunner(runner);
      const policy = project?.policy ?? {};
      const maxConcurrentRuns = resolveProjectMaxConcurrentRuns(policy);
      const maintenanceRun = isMaintenanceTask(runRow.task);
      const projectActiveRunIds = new Set(
        maintenanceRun
          ? []
          : otherReservations
              .filter(
                (reservation) =>
                  reservation.projectId === runRow.project_id &&
                  !isMaintenanceTask(reservation.task),
              )
              .map((reservation) => reservation.runId),
      );
      const admissionRequest = resolveAdmissionRequest(
        runRow.requirements,
        runRow.selection,
      );
      const assessment = evaluateCapacity(
        snapshot,
        runner.margins,
        admissionRequest,
        {
          pendingReservations: pendingCapacityReservations(
            runnerReservations,
            snapshot.activeRuns ?? 0,
            dbNow,
          ),
          ...(maintenanceRun
            ? {}
            : {
                projectActiveRuns: projectActiveRunIds.size,
                projectMaxConcurrentRuns: maxConcurrentRuns,
              }),
          previousStage: runner.stage,
        },
      );
      if (!assessment.allowed) reasons.push(...assessment.reasons);
    }
    if (reasons.length > 0) {
      const error = `offer capacity unavailable: ${reasons.join("; ")}`;
      await releaseRunCapacityReservations(
        client,
        runRow.id,
        "offer-capacity-denied",
      );
      await releaseRunReservations(client, runRow.id, "offer-capacity-denied");
      await releaseOfferedOfferForRun(
        client,
        runRow.id,
        "offer-capacity-denied",
      );
      await client.query(
        `UPDATE runs
           SET status = 'queued', assigned_runner = NULL, started_at = NULL
           WHERE id = $1 AND status = 'assigned'`,
        [runRow.id],
      );
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.requeued', $2)",
        [
          runRow.id,
          {
            reason: "offer-capacity-denied",
            offerId: offer.id,
            previousRunnerId: runnerId,
          },
        ],
      );
      await client.query("COMMIT");
      return { status: "capacity", error, reasons };
    }

    const confirmedOfferResult = await client.query(
      `UPDATE runner_offers
         SET state = 'confirmed', confirmed_at = now()
         WHERE id = $1 AND state = 'offered'
         RETURNING *`,
      [offer.id],
    );
    const confirmedOffer = rowToOffer(confirmedOfferResult.rows[0]);
    const capacityTtlMs = resolveCapacityReservationTtlMs(
      project?.policy ?? {},
    );
    const reservationRow = (
      await client.query(
        `UPDATE capacity_reservations
           SET state = 'active',
               expires_at = now() + ($2::double precision * interval '1 millisecond'),
               ttl_ms = $2::double precision,
               version = 1
           WHERE run_id = $1 AND state = 'pending' AND expires_at > now()
           RETURNING *`,
        [runRow.id, capacityTtlMs],
      )
    ).rows[0];
    if (!reservationRow) {
      const error = "offer capacity reservation expired or missing";
      await releaseRunCapacityReservations(
        client,
        runRow.id,
        "offer-capacity-denied",
      );
      await releaseRunReservations(client, runRow.id, "offer-capacity-denied");
      await releaseOfferedOfferForRun(
        client,
        runRow.id,
        "offer-capacity-denied",
      );
      await client.query(
        `UPDATE runs
           SET status = 'queued', assigned_runner = NULL, started_at = NULL
           WHERE id = $1 AND status = 'assigned'`,
        [runRow.id],
      );
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.requeued', $2)",
        [
          runRow.id,
          {
            reason: "offer-capacity-denied",
            offerId: offer.id,
            previousRunnerId: runnerId,
          },
        ],
      );
      await client.query("COMMIT");
      return {
        status: "capacity",
        error,
        reasons: ["capacity reservation unavailable"],
      };
    }
    const runningRunResult = await client.query(
      `UPDATE runs
         SET status = 'running',
             assigned_runner = $2,
             started_at = COALESCE(started_at, now())
         WHERE id = $1 AND status = 'assigned'
         RETURNING *`,
      [runRow.id, runnerId],
    );
    const runningRun = rowToRun(runningRunResult.rows[0]);
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runRow.id,
        "offer.confirmed",
        {
          offerId: confirmedOffer.id,
          runId: runRow.id,
          runnerId,
          projectId: confirmedOffer.projectId,
          task: confirmedOffer.task,
          leaseMs: confirmedOffer.leaseMs,
          offeredAt: confirmedOffer.offeredAt,
          expiresAt: confirmedOffer.expiresAt,
          confirmedAt: confirmedOffer.confirmedAt,
          reservationId: reservationRow.id,
          fencingToken: confirmedOffer.fencingToken,
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runRow.id,
        "capacity.activated",
        {
          reservationId: reservationRow.id,
          offerId: confirmedOffer.id,
          runId: runRow.id,
          runnerId,
          projectId: reservationRow.project_id,
          task: reservationRow.task,
          diskMb: reservationRow.disk_mb,
          memoryMb: reservationRow.memory_mb,
          cpuCores: reservationRow.cpu_cores,
          state: "active",
          expiresAt: reservationRow.expires_at,
          version: reservationRow.version,
          ttlMs: reservationRow.ttl_ms,
          confirmedAt: confirmedOffer.confirmedAt,
          fencingToken: confirmedOffer.fencingToken,
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runRow.id,
        "run.running",
        {
          runnerId,
          offerId: confirmedOffer.id,
          fencingToken: confirmedOffer.fencingToken,
        },
      ],
    );
    await client.query("COMMIT");
    return {
      status: "confirmed",
      run: runningRun,
      offer: confirmedOffer,
      capacityReservation: rowToCapacityReservation(reservationRow),
    } satisfies ConfirmOfferOutcome;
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

export async function expireOffers(pool: Pool): Promise<RunnerOffer[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('capacity-selection'))",
    );
    const expired = await expireStaleOffersInTransaction(client);
    await releaseTerminalCapacityReservations(client);
    await client.query("COMMIT");
    return expired;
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

export async function listOffers(
  pool: Pool,
  options: {
    state?: OfferStateFilter;
    runId?: string;
    runnerId?: string;
    limit?: number;
    expire?: boolean;
  } = {},
): Promise<RunnerOffer[]> {
  if (options.expire !== false) await expireOffers(pool);
  const state = options.state ?? "all";
  const limit = options.limit ?? 200;
  const result = await pool.query(
    `SELECT * FROM runner_offers
       WHERE ($1::text IS NULL OR state = $1::text)
         AND ($2::uuid IS NULL OR run_id = $2::uuid)
         AND ($3::text IS NULL OR runner_id = $3::text)
       ORDER BY offered_at DESC, id ASC
       LIMIT $4`,
    [
      state === "all" ? null : state,
      options.runId ?? null,
      options.runnerId ?? null,
      limit,
    ],
  );
  return result.rows.map(rowToOffer);
}
