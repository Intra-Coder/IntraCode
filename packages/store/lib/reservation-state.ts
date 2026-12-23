import type { Pool, QueryResultRow } from "pg";
import {
  type CapacityReservation,
  type CapacityReservationStateFilter,
  DEFAULT_HEARTBEAT_TTL_MS,
  evaluateHeartbeatHealth,
  type HeartbeatHealth,
  isPlainObject,
  normalizeManifestReports,
  type ProgressKind,
  type ReservationStateFilter,
  resolveRunHolder,
  type RunHolder,
  type RunnerManifestReport,
  type RunnerOffer,
  type RunStatus,
  type SelectionDecision,
} from "@software-factory/core";
import {
  type CapacityReservationRecord,
  rowToCapacityReservation,
} from "./capacity";
import { rowToOffer } from "./offers";
import { refreshProjectQueueState } from "./queues";
import {
  type RunnerSaturationTransferInput,
  transferRunForRunnerSaturationInTransaction,
} from "./reassignment";
import {
  applyManifestReportsInTransaction,
  type ManifestReportApplyResult,
  reconcileAllInTransaction,
  type ReconciliationSummary,
} from "./reconciliation";
import {
  EXPIRES_IN_MS_SQL,
  lockResourceAuthority,
  type RenewalOutcome,
  renewRunInTransaction,
  type ReservationRecord,
  rowToReservation,
} from "./reservations";
import {
  rowToRun,
  type RunnerRecord,
  type RunRecord,
  toIsoTimestamp,
} from "./run-records";
import { listRunners, mapRunner } from "./runners";
import { getRun } from "./runs";
import { StoreError } from "./store-error";

export type RunnerSaturationTransferOutcome =
  | {
      status: "transferred";
      run: RunRecord;
      decision: SelectionDecision;
      selection: Record<string, unknown>;
      offer: RunnerOffer;
      capacityReservation: CapacityReservationRecord;
      fromFencingToken: number;
      toFencingToken: number;
    }
  | { status: "blocked"; decision: SelectionDecision }
  | { status: "conflict"; decision: SelectionDecision; error: string }
  | { status: "inactive" };

export interface RunnerManifestReportRecord extends RunnerManifestReport {
  runnerId: string;
}

export interface ReconciliationRunnerState {
  id: string;
  name: string;
  profile: string;
  host: string;
  lastSeen: string | null;
  present: boolean;
  health: HeartbeatHealth;
  state: "absent" | "awaiting-reconciliation" | "available";
  reconciliationRequired: boolean;
  reconciledAt: string | null;
  manifestReportedAt: string | null;
  manifestCount: number;
  manifests: RunnerManifestReport[];
}

export interface ReconciliationActiveRunState {
  runId: string;
  status: RunStatus;
  runnerId: string | null;
  fencingToken: number;
  runnerPresent: boolean;
  holder: RunHolder;
  state: "active" | "awaiting-reconciliation" | "orphaned";
  reasons: string[];
  manifest: RunnerManifestReportRecord | null;
}

export interface ReconciliationState {
  generatedAt: string;
  heartbeatTtlMs: number;
  lastCycle: (Record<string, unknown> & { at: string }) | null;
  runners: ReconciliationRunnerState[];
  activeRuns: ReconciliationActiveRunState[];
  orphanedRuns: Array<{
    runId: string;
    runnerId: string | null;
    reasons: string[];
  }>;
  pending: {
    offers: Record<string, number>;
    capacityReservations: Record<string, number>;
    sharedResources: Record<string, number>;
    manifests: { total: number; byPhase: Record<string, number> };
  };
}

export interface RunReconciliationState {
  runId: string;
  status: RunStatus;
  runnerId: string | null;
  fencingToken: number;
  runnerPresent: boolean;
  runner: {
    id: string;
    profile: string;
    present: boolean;
    health: HeartbeatHealth;
    reconciliationRequired: boolean;
    reconciledAt: string | null;
    manifestReportedAt: string | null;
  } | null;
  holder: RunHolder;
  state: "active" | "awaiting-reconciliation" | "orphaned" | "terminal";
  reasons: string[];
  manifestReports: RunnerManifestReportRecord[];
  lastReport: RunnerManifestReportRecord | null;
}

export interface RecordManifestReportsResult {
  runner: RunnerRecord;
  reportedAt: string;
  results: ManifestReportApplyResult[];
  changedRunIds: string[];
}

/**
 * Lists capacity reservations after reconciling them. Runs that
 * reconciliation moves to `blocked` are pushed to `options.blockedRunIds`
 * so the caller can finalize their run context.
 */
export async function listCapacityReservations(
  pool: Pool,
  options: {
    state?: CapacityReservationStateFilter;
    runnerId?: string;
    runId?: string;
    limit?: number;
    blockedRunIds?: string[];
    reconcile?: boolean;
  } = {},
): Promise<CapacityReservationRecord[]> {
  if (options.reconcile !== false) {
    const reconciled = await reconcile(pool, {
      trigger: "list-capacity-reservations",
    });
    options.blockedRunIds?.push(...(reconciled.blockedRuns ?? []));
  }
  const state = options.state ?? "active";
  const limit = options.limit ?? 200;
  const result = await pool.query(
    `SELECT * FROM capacity_reservations
       WHERE ($1::text IS NULL OR state = $1::text)
         AND ($2::text IS NULL OR runner_id = $2::text)
         AND ($3::text IS NULL OR run_id::text = $3::text)
       ORDER BY acquired_at DESC, id ASC
       LIMIT $4`,
    [
      state === "all" ? null : state,
      options.runnerId ?? null,
      options.runId ?? null,
      limit,
    ],
  );
  return result.rows.map(rowToCapacityReservation);
}

/**
 * Lists reservations after reconciling them. Runs that reconciliation moves
 * to `blocked` are pushed to `options.blockedRunIds` so the caller can
 * finalize their run context.
 */
export async function listSharedResourceReservations(
  pool: Pool,
  options: {
    state?: ReservationStateFilter;
    runId?: string;
    limit?: number;
    blockedRunIds?: string[];
    reconcile?: boolean;
  } = {},
): Promise<ReservationRecord[]> {
  if (options.reconcile !== false) {
    const reconciled = await reconcile(pool, {
      trigger: "list-reservations",
    });
    // `blockedRuns` already includes the Runs blocked by expired offers.
    options.blockedRunIds?.push(...(reconciled.blockedRuns ?? []));
  }
  const state = options.state ?? "active";
  const limit = options.limit ?? 200;
  const result = await pool.query(
    `SELECT *, ${EXPIRES_IN_MS_SQL} FROM shared_resource_reservations
       WHERE ($1::text IS NULL OR state = $1::text)
         AND ($2::text IS NULL OR run_id::text = $2::text)
         AND ($1::text IS DISTINCT FROM 'active' OR expires_at > now())
       ORDER BY acquired_at DESC, resource_key ASC
       LIMIT $3`,
    [state === "all" ? null : state, options.runId ?? null, limit],
  );
  return result.rows.map(rowToReservation);
}

export async function renewRunProgress(
  pool: Pool,
  runId: string,
  runnerId: string,
  progress: {
    kind: ProgressKind;
    seq: number;
    phase?: string;
    fencingToken?: unknown;
    operation?: "progress" | "event";
  },
): Promise<RenewalOutcome> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const outcome = await renewRunInTransaction(client, {
      runId,
      runnerId,
      progress,
      fencingToken: progress.fencingToken,
      operation: progress.operation ?? "progress",
    });
    await client.query("COMMIT");
    return outcome;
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

export async function confirmExecutionEventProgress(
  pool: Pool,
  runId: string,
  runnerId: string,
  event?: {
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  },
  fencingToken?: unknown,
): Promise<RenewalOutcome> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const outcome = await renewRunInTransaction(client, {
      runId,
      runnerId,
      progress: { kind: "run-event" },
      autoSeq: true,
      ...(event ? { event } : {}),
      fencingToken,
      operation: "event",
    });
    await client.query("COMMIT");
    return outcome;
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

export async function reconcile(
  pool: Pool,
  options: {
    trigger?: string;
    heartbeatTtlMs?: number;
    offerTtlMs?: number;
  } = {},
): Promise<ReconciliationSummary> {
  const trigger = options.trigger ?? "reconcile";
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const summary = await reconcileAllInTransaction(client, {
      trigger,
      heartbeatTtlMs: options.heartbeatTtlMs,
      offerTtlMs: options.offerTtlMs,
    });
    const changedRunIds = new Set<string>([
      ...(summary.blockedRuns ?? []),
      ...(summary.reconciledRuns ?? []),
      ...(summary.offerBlockedRuns ?? []),
      ...(summary.reassignedRuns ?? []),
      ...(summary.reassignmentBlockedRuns ?? []),
    ]);
    if (changedRunIds.size > 0) {
      const affected = await client.query(
        "SELECT DISTINCT project_id FROM runs WHERE id = ANY($1::uuid[])",
        [[...changedRunIds]],
      );
      for (const row of affected.rows) {
        await refreshProjectQueueState(client, String(row.project_id));
      }
    }
    await client.query("COMMIT");
    return summary;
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

export async function reconcileSharedResources(
  pool: Pool,
  options: { trigger?: string } = {},
): Promise<ReconciliationSummary> {
  return reconcile(pool, options);
}

export async function recordManifestReports(
  pool: Pool,
  runnerId: string,
  reports: readonly RunnerManifestReport[],
): Promise<RecordManifestReportsResult | null> {
  const parsed = normalizeManifestReports(reports);
  if (!parsed.ok)
    throw new StoreError("manifest-report-invalid", parsed.errors.join("; "));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('capacity-selection'))",
    );
    const existing = await client.query("SELECT 1 FROM runners WHERE id = $1", [
      runnerId,
    ]);
    if (!existing.rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }
    const applied = await applyManifestReportsInTransaction(
      client,
      runnerId,
      parsed.value,
    );
    await client.query("COMMIT");
    return {
      runner: mapRunner(applied.runnerRow),
      reportedAt: applied.runnerRow.manifest_reported_at
        ? new Date(applied.runnerRow.manifest_reported_at).toISOString()
        : new Date().toISOString(),
      results: applied.results,
      changedRunIds: applied.changedRunIds,
    };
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

export async function getReconciliationState(
  pool: Pool,
  options: { heartbeatTtlMs?: number; now?: Date } = {},
): Promise<ReconciliationState> {
  const heartbeatTtlMs = options.heartbeatTtlMs ?? DEFAULT_HEARTBEAT_TTL_MS;
  const now = options.now ?? new Date();
  const [
    runners,
    activeRunRows,
    lastCycleResult,
    offerCountRows,
    capacityCountRows,
    sharedCountRows,
  ] = await Promise.all([
    listRunners(pool),
    pool.query(
      "SELECT * FROM runs WHERE status IN ('assigned','running') ORDER BY created_at ASC, id ASC",
    ),
    pool.query(
      "SELECT created_at, data FROM events WHERE type = 'reconciliation.completed' ORDER BY created_at DESC, id DESC LIMIT 1",
    ),
    pool.query(
      "SELECT state, count(*)::int AS count FROM runner_offers GROUP BY state",
    ),
    pool.query(
      "SELECT state, count(*)::int AS count FROM capacity_reservations GROUP BY state",
    ),
    pool.query(
      "SELECT state, count(*)::int AS count FROM shared_resource_reservations GROUP BY state",
    ),
  ]);
  const activeRuns = activeRunRows.rows.map(rowToRun);
  const runIds = activeRuns.map((run) => run.id);
  let offers: RunnerOffer[] = [];
  let capacityReservations: CapacityReservation[] = [];
  if (runIds.length > 0) {
    const [offerRows, capacityRows] = await Promise.all([
      pool.query(
        "SELECT * FROM runner_offers WHERE run_id = ANY($1::uuid[]) ORDER BY offered_at DESC, id ASC",
        [runIds],
      ),
      pool.query(
        "SELECT * FROM capacity_reservations WHERE run_id = ANY($1::uuid[]) ORDER BY acquired_at DESC, id ASC",
        [runIds],
      ),
    ]);
    offers = offerRows.rows.map(rowToOffer);
    capacityReservations = capacityRows.rows.map(rowToCapacityReservation);
  }
  const runnerStates: ReconciliationRunnerState[] = runners.map((runner) => {
    const health = evaluateHeartbeatHealth(
      runner.lastSeen,
      now,
      heartbeatTtlMs,
    );
    const present = health.status === "healthy";
    const manifests = runner.manifestReports ?? [];
    return {
      id: runner.id,
      name: runner.name,
      profile: runner.profile,
      host: runner.host,
      lastSeen: runner.lastSeen,
      present,
      health,
      state: !present
        ? "absent"
        : runner.reconciliationRequired
          ? "awaiting-reconciliation"
          : "available",
      reconciliationRequired: runner.reconciliationRequired,
      reconciledAt: runner.reconciledAt,
      manifestReportedAt: runner.manifestReportedAt ?? null,
      manifestCount: manifests.length,
      manifests,
    };
  });
  const runnerById = new Map(runners.map((runner) => [runner.id, runner]));
  const reports = runners.flatMap((runner) =>
    (runner.manifestReports ?? []).map((report) => ({
      runnerId: runner.id,
      ...report,
    })),
  );
  const activeRunStates: ReconciliationActiveRunState[] = activeRuns.map(
    (run) => {
      const runner = run.assignedRunner
        ? (runnerById.get(run.assignedRunner) ?? null)
        : null;
      const health = runner
        ? evaluateHeartbeatHealth(runner.lastSeen, now, heartbeatTtlMs)
        : null;
      const runnerPresent = health?.status === "healthy";
      const runOffers = offers.filter((offer) => offer.runId === run.id);
      const runCapacity = capacityReservations.filter(
        (reservation) => reservation.runId === run.id,
      );
      const holder = resolveRunHolder({
        runId: run.id,
        status: run.status,
        assignedRunner: run.assignedRunner,
        fencingToken: run.fencingToken,
        offers: runOffers,
        capacityReservations: runCapacity,
        now,
      });
      const manifest =
        reports.find(
          (report) =>
            report.runId === run.id &&
            report.runnerId === run.assignedRunner &&
            (report.fencingToken === null
              ? run.fencingToken === 0
              : report.fencingToken === run.fencingToken),
        ) ?? null;
      const reasons: string[] = [];
      if (!run.assignedRunner) reasons.push("runner-missing");
      else if (!runner) reasons.push("runner-missing");
      else if (!runnerPresent) reasons.push("runner-absent");
      if (!holder.active) reasons.push("holder-inactive");
      if (runner?.reconciliationRequired)
        reasons.push("reconciliation-required");
      const orphaned =
        reasons.includes("runner-missing") ||
        reasons.includes("runner-absent") ||
        reasons.includes("holder-inactive");
      return {
        runId: run.id,
        status: run.status,
        runnerId: run.assignedRunner,
        fencingToken: run.fencingToken,
        runnerPresent,
        holder,
        state: orphaned
          ? "orphaned"
          : runner?.reconciliationRequired
            ? "awaiting-reconciliation"
            : "active",
        reasons,
        manifest,
      };
    },
  );
  const stateCounts = (
    rows: QueryResultRow[],
    states: readonly string[],
  ): Record<string, number> =>
    Object.fromEntries(
      states.map((state) => [
        state,
        Number(rows.find((row) => row.state === state)?.count ?? 0),
      ]),
    );
  const byPhase: Record<string, number> = {};
  for (const report of reports)
    byPhase[report.phase] = (byPhase[report.phase] ?? 0) + 1;
  const lastCycleRow = lastCycleResult.rows[0];
  return {
    generatedAt: now.toISOString(),
    heartbeatTtlMs,
    lastCycle: lastCycleRow
      ? {
          at: toIsoTimestamp(lastCycleRow.created_at),
          ...(isPlainObject(lastCycleRow.data) ? lastCycleRow.data : {}),
        }
      : null,
    runners: runnerStates,
    activeRuns: activeRunStates,
    orphanedRuns: activeRunStates
      .filter((run) => run.state === "orphaned")
      .map((run) => ({
        runId: run.runId,
        runnerId: run.runnerId,
        reasons: run.reasons,
      })),
    pending: {
      offers: stateCounts(offerCountRows.rows, [
        "offered",
        "confirmed",
        "expired",
        "released",
      ]),
      capacityReservations: stateCounts(capacityCountRows.rows, [
        "pending",
        "active",
        "expired",
        "released",
      ]),
      sharedResources: stateCounts(sharedCountRows.rows, [
        "active",
        "expired",
        "released",
      ]),
      manifests: {
        total: reports.length,
        byPhase: Object.fromEntries(
          Object.entries(byPhase).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
        ),
      },
    },
  };
}

export async function getRunReconciliation(
  pool: Pool,
  runId: string,
  options: { heartbeatTtlMs?: number; now?: Date } = {},
): Promise<RunReconciliationState | null> {
  const run = await getRun(pool, runId);
  if (!run) return null;
  const heartbeatTtlMs = options.heartbeatTtlMs ?? DEFAULT_HEARTBEAT_TTL_MS;
  const now = options.now ?? new Date();
  const [offerRows, capacityRows, runners] = await Promise.all([
    pool.query(
      "SELECT * FROM runner_offers WHERE run_id = $1 ORDER BY offered_at DESC, id ASC",
      [run.id],
    ),
    pool.query(
      "SELECT * FROM capacity_reservations WHERE run_id = $1 ORDER BY acquired_at DESC, id ASC",
      [run.id],
    ),
    listRunners(pool),
  ]);
  const offers = offerRows.rows.map(rowToOffer);
  const capacityReservations = capacityRows.rows.map(rowToCapacityReservation);
  const holder = resolveRunHolder({
    runId: run.id,
    status: run.status,
    assignedRunner: run.assignedRunner,
    fencingToken: run.fencingToken,
    offers,
    capacityReservations,
    now,
  });
  const runner = run.assignedRunner
    ? (runners.find((entry) => entry.id === run.assignedRunner) ?? null)
    : null;
  const health = runner
    ? evaluateHeartbeatHealth(runner.lastSeen, now, heartbeatTtlMs)
    : null;
  const runnerPresent = health?.status === "healthy";
  const manifestReports = runners.flatMap((entry) =>
    (entry.manifestReports ?? [])
      .filter(
        (report) =>
          report.runId === run.id &&
          (report.fencingToken === null
            ? run.fencingToken === 0
            : report.fencingToken === run.fencingToken),
      )
      .map((report) => ({ runnerId: entry.id, ...report })),
  );
  const lastReport =
    manifestReports.find((report) => report.runnerId === run.assignedRunner) ??
    manifestReports[0] ??
    null;
  const reasons: string[] = [];
  if (run.status === "assigned" || run.status === "running") {
    if (!run.assignedRunner) reasons.push("runner-missing");
    else if (!runner) reasons.push("runner-missing");
    else if (!runnerPresent) reasons.push("runner-absent");
    if (!holder.active) reasons.push("holder-inactive");
    if (runner?.reconciliationRequired) reasons.push("reconciliation-required");
  }
  const orphaned =
    reasons.includes("runner-missing") ||
    reasons.includes("runner-absent") ||
    reasons.includes("holder-inactive");
  return {
    runId: run.id,
    status: run.status,
    runnerId: run.assignedRunner,
    fencingToken: run.fencingToken,
    runnerPresent,
    runner: runner
      ? {
          id: runner.id,
          profile: runner.profile,
          present: runnerPresent,
          health: health!,
          reconciliationRequired: runner.reconciliationRequired,
          reconciledAt: runner.reconciledAt,
          manifestReportedAt: runner.manifestReportedAt ?? null,
        }
      : null,
    holder,
    state:
      run.status !== "assigned" && run.status !== "running"
        ? "terminal"
        : orphaned
          ? "orphaned"
          : runner?.reconciliationRequired
            ? "awaiting-reconciliation"
            : "active",
    reasons,
    manifestReports,
    lastReport,
  };
}

export async function transferRunForRunnerSaturation(
  pool: Pool,
  input: RunnerSaturationTransferInput,
): Promise<RunnerSaturationTransferOutcome> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('capacity-selection'))",
    );
    const outcome = await transferRunForRunnerSaturationInTransaction(
      client,
      input,
    );
    if (outcome.status === "transferred") {
      await client.query("COMMIT");
    } else {
      // Conflict/inactive outcomes must not persist partial releases or
      // reconciliation side effects; the old holder keeps its authority.
      await client.query("ROLLBACK");
    }
    if (outcome.status === "transferred") {
      return {
        status: "transferred",
        run: rowToRun(outcome.runRow),
        decision: outcome.decision,
        selection: outcome.selection,
        offer: rowToOffer(outcome.offerRow),
        capacityReservation: rowToCapacityReservation(outcome.capacityRow),
        fromFencingToken: outcome.fromFencingToken,
        toFencingToken: outcome.toFencingToken,
      };
    }
    return outcome;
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
