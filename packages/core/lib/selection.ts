import {
  RUNNER_KINDS,
  RUNNER_SIGNALS,
  type CapacityPolicy,
  type CapacityRequest,
  type CapacityReservation,
  type ConsumptionSample,
  type RunnerKind,
  type RunnerSelectionCandidate,
  type RunnerSelectionEvaluation,
  type RunnerSelectionResult,
  type RunnerSelectionRun,
  type RunnerSignal,
  type RunnerSnapshot,
} from "./types";
import { evaluateCapacity } from "./capacity";
import { isCapacityReservationExpired } from "./capacity-reservations";
import { recalibrateCapacityEstimate } from "./estimates";
import { isMaintenanceTask } from "./maintenance";
import {
  DEFAULT_HEARTBEAT_TTL_MS,
  evaluateHeartbeatHealth,
} from "./runner";

export const DEFAULT_PROJECT_MAX_CONCURRENT_RUNS = 4;

export function resolveProjectMaxConcurrentRuns(
  policy: Record<string, unknown>,
): number {
  return typeof policy.maxConcurrentRuns === "number" &&
    Number.isSafeInteger(policy.maxConcurrentRuns) &&
    policy.maxConcurrentRuns >= 1
    ? policy.maxConcurrentRuns
    : DEFAULT_PROJECT_MAX_CONCURRENT_RUNS;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRunnerKind(value: unknown): value is RunnerKind {
  return (
    typeof value === "string" &&
    RUNNER_KINDS.includes(value as RunnerKind)
  );
}

export function validateSelectionPolicy(
  policy: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  if (!isPlainObject(policy)) {
    return ["project policy must be an object"];
  }
  if ("allowedRunnerKinds" in policy) {
    const value = policy.allowedRunnerKinds;
    if (!Array.isArray(value) || !value.every(isRunnerKind)) {
      errors.push(
        `allowedRunnerKinds must be an array of ${RUNNER_KINDS.join(", ")}`,
      );
    }
  }
  for (const key of [
    "allowedRunnerProfiles",
    "preferredRunnerProfiles",
    "allowedSandboxes",
  ]) {
    if (!(key in policy)) continue;
    const value = policy[key];
    if (
      !Array.isArray(value) ||
      !value.every(
        (item) => typeof item === "string" && item.trim().length > 0,
      )
    ) {
      errors.push(`${key} must be an array of non-empty names`);
    }
  }
  if ("maxConcurrentRuns" in policy) {
    const value = policy.maxConcurrentRuns;
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 1
    ) {
      errors.push("maxConcurrentRuns must be a positive integer");
    }
  }
  return errors;
}

interface NormalizedSelectionPolicy {
  allowedKinds: RunnerKind[] | null;
  allowedProfiles: string[] | null;
  allowedSandboxes: string[] | null;
  preferredProfiles: string[];
  maxConcurrentRuns: number;
}

function normalizeSelectionPolicy(
  policy: Record<string, unknown>,
): NormalizedSelectionPolicy {
  const allowedKinds =
    Array.isArray(policy.allowedRunnerKinds) &&
    policy.allowedRunnerKinds.every(isRunnerKind)
      ? (policy.allowedRunnerKinds as RunnerKind[])
      : null;
  const profileList = (value: unknown): string[] | null =>
    Array.isArray(value) &&
    value.every(
      (item) => typeof item === "string" && item.trim().length > 0,
    )
      ? (value as string[]).map((item) => item.trim())
      : null;
  const allowedProfiles = profileList(policy.allowedRunnerProfiles);
  const preferredProfiles = profileList(policy.preferredRunnerProfiles) ?? [];
  const maxConcurrentRuns = resolveProjectMaxConcurrentRuns(policy);
  return {
    allowedKinds,
    allowedProfiles,
    allowedSandboxes: profileList(policy.allowedSandboxes),
    preferredProfiles,
    maxConcurrentRuns,
  };
}

/**
 * Reservations whose requested capacity is not yet reflected in the Runner's
 * measured active runs. Pending offer reservations never appear as active
 * processes and always consume capacity. For confirmed active reservations,
 * the oldest `activeRuns` are treated as already represented by the snapshot's
 * current consumption.
 */
export function pendingCapacityReservations(
  reservations: readonly CapacityReservation[],
  activeRuns: number,
  now: Date | string = new Date(),
): CapacityRequest[] {
  const live = reservations.filter(
    (reservation) =>
      (reservation.state === "active" || reservation.state === "pending") &&
      !isCapacityReservationExpired(reservation, now),
  );
  const byAge = (
    left: CapacityReservation,
    right: CapacityReservation,
  ): number => {
    const time = Date.parse(left.acquiredAt) - Date.parse(right.acquiredAt);
    if (Number.isFinite(time) && time !== 0) return time;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  };
  const active = live
    .filter((reservation) => reservation.state === "active")
    .slice()
    .sort(byAge);
  const pending = live
    .filter((reservation) => reservation.state === "pending")
    .slice()
    .sort(byAge);
  const reflected = Number.isInteger(activeRuns)
    ? Math.max(0, Math.min(activeRuns, active.length))
    : 0;
  return [...active.slice(reflected), ...pending].map((reservation) => ({
    diskMb: reservation.diskMb,
    memoryMb: reservation.memoryMb,
    cpuCores: reservation.cpuCores,
  }));
}

function headroomFor(
  snapshot: RunnerSnapshot,
  margins: CapacityPolicy,
  request: CapacityRequest,
  pending: CapacityRequest[],
  freeDiskAfterMb: number,
  freeMemoryAfterMb: number,
): number {
  const pendingCpu = pending.reduce(
    (total, item) => total + item.cpuCores,
    0,
  );
  const diskBudget = margins.diskReserveMb + margins.minFreeDiskMb;
  const memoryBudget = margins.memoryReserveMb + margins.minFreeMemoryMb;
  const cpuBudget = margins.maxLoadPerCpu * (snapshot.cpuCount ?? 0);
  const cpuRemaining =
    cpuBudget - (snapshot.load1 ?? 0) - pendingCpu - request.cpuCores;
  const effectiveActive = (snapshot.activeRuns ?? 0) + pending.length;
  const concurrencyRemaining = Math.max(
    0,
    margins.maxConcurrentRuns - effectiveActive - 1,
  );
  const ratios = [
    freeDiskAfterMb / Math.max(diskBudget, 1),
    freeMemoryAfterMb / Math.max(memoryBudget, 1),
    cpuRemaining / Math.max(cpuBudget, 1e-9),
    concurrencyRemaining / Math.max(margins.maxConcurrentRuns, 1),
  ];
  const value = Math.min(...ratios);
  return Number.isFinite(value) ? Number(value.toFixed(6)) : 0;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function uniqueReasons(evaluations: RunnerSelectionEvaluation[]): string[] {
  const seen = new Set<string>();
  const reasons: string[] = [];
  for (const evaluation of evaluations) {
    for (const reason of evaluation.reasons) {
      if (seen.has(reason)) continue;
      seen.add(reason);
      reasons.push(reason);
    }
  }
  return reasons;
}

export function selectRunnerForRun(input: {
  run: RunnerSelectionRun;
  candidates: readonly RunnerSelectionCandidate[];
  policy?: Record<string, unknown>;
  now?: Date;
  heartbeatTtlMs?: number;
  history?: readonly ConsumptionSample[];
}): RunnerSelectionResult {
  const now = input.now ?? new Date();
  const heartbeatTtlMs = input.heartbeatTtlMs ?? DEFAULT_HEARTBEAT_TTL_MS;
  const policy = input.policy ?? {};
  const policyErrors = validateSelectionPolicy(policy);
  const normalized = normalizeSelectionPolicy(policy);
  const candidates = [...input.candidates].sort((left, right) =>
    compareText(left.id, right.id),
  );
  const estimate = recalibrateCapacityEstimate({
    projectId: input.run.projectId,
    task: input.run.task,
    requested: input.run.requirements,
    history: input.history ?? [],
  });

  if (policyErrors.length > 0) {
    const reason = `invalid project policy: ${policyErrors.join("; ")}`;
    const evaluations: RunnerSelectionEvaluation[] = candidates.map(
      (candidate) => ({
        runnerId: candidate.id,
        runnerName: candidate.name,
        profile: candidate.profile,
        kind: candidate.kind,
        eligible: false,
        selected: false,
        reasons: [reason],
        fitRank: null,
        headroom: null,
        assessment: null,
      }),
    );
    return {
      selectedRunnerId: null,
      selectedRunnerName: null,
      selectedProfile: null,
      selectedFitRank: null,
      selectedHeadroom: null,
      evaluations,
      reasons: [reason],
      estimate,
      capacityRejected: false,
    };
  }

  const maintenanceRun = isMaintenanceTask(input.run.task);
  const projectActiveRunIds = new Set<string>();
  if (!maintenanceRun) {
    for (const candidate of candidates) {
      for (const reservation of candidate.activeReservations ?? []) {
        if (
          typeof reservation.task === "string" &&
          isMaintenanceTask(reservation.task)
        )
          continue;
        if (
          (reservation.state === "active" ||
            reservation.state === "pending") &&
          !isCapacityReservationExpired(reservation, now) &&
          reservation.projectId === input.run.projectId
        )
          projectActiveRunIds.add(reservation.runId);
      }
    }
  }
  const projectActiveRuns = projectActiveRunIds.size;

  const evaluationByRunner = new Map<
    string,
    {
      evaluation: RunnerSelectionEvaluation;
      lastSeenMs: number;
    }
  >();
  let hostCapacityFailureSeen = false;

  for (const candidate of candidates) {
    const reasons: string[] = [];
    if (!candidate.capabilities.tasks.includes(input.run.task))
      reasons.push(`task ${input.run.task} not supported`);
    if (
      normalized.allowedKinds &&
      !normalized.allowedKinds.includes(candidate.kind)
    )
      reasons.push("runner kind not allowed by policy");
    if (
      normalized.allowedProfiles &&
      !normalized.allowedProfiles.includes(candidate.profile)
    )
      reasons.push("runner profile not allowed by policy");
    if (
      normalized.allowedSandboxes &&
      !normalized.allowedSandboxes.includes(
        candidate.capabilities.sandbox ?? "native",
      )
    )
      reasons.push("runner sandbox not allowed by policy");
    const health = evaluateHeartbeatHealth(
      candidate.lastSeen,
      now,
      heartbeatTtlMs,
    );
    if (health.status !== "healthy") reasons.push(`heartbeat ${health.status}`);
    if (candidate.requiresReconciliation)
      reasons.push("reconciliation required");

    const lastSeenMs = candidate.lastSeen
      ? Date.parse(candidate.lastSeen)
      : Number.NEGATIVE_INFINITY;
    if (reasons.length > 0) {
      evaluationByRunner.set(candidate.id, {
        evaluation: {
          runnerId: candidate.id,
          runnerName: candidate.name,
          profile: candidate.profile,
          kind: candidate.kind,
          eligible: false,
          selected: false,
          reasons,
          fitRank: null,
          headroom: null,
          assessment: null,
        },
        lastSeenMs,
      });
      continue;
    }

    const declaredSignals = new Set<RunnerSignal>([
      ...(candidate.snapshot.unmeasuredSignals ?? []),
      ...candidate.measurementLimits,
    ]);
    const snapshot: RunnerSnapshot = {
      ...candidate.snapshot,
      id: candidate.id,
      name: candidate.name,
      kind: candidate.kind,
      host: candidate.host,
      workspaceRoot: candidate.workspaceRoot,
      unmeasuredSignals: RUNNER_SIGNALS.filter((signal) =>
        declaredSignals.has(signal),
      ),
    };
    const pending = pendingCapacityReservations(
      candidate.activeReservations ?? [],
      snapshot.activeRuns ?? 0,
      now,
    );
    const assessment = evaluateCapacity(
      snapshot,
      candidate.margins,
      estimate.estimated,
      {
        pendingReservations: pending,
        ...(maintenanceRun
          ? {}
          : {
              projectActiveRuns,
              projectMaxConcurrentRuns: normalized.maxConcurrentRuns,
            }),
        previousStage: candidate.stage,
      },
    );
    if (!assessment.allowed) {
      if (
        assessment.reasons.some(
          (reason) =>
            !reason.startsWith("project concurrency limit reached"),
        )
      )
        hostCapacityFailureSeen = true;
      evaluationByRunner.set(candidate.id, {
        evaluation: {
          runnerId: candidate.id,
          runnerName: candidate.name,
          profile: candidate.profile,
          kind: candidate.kind,
          eligible: false,
          selected: false,
          reasons: assessment.reasons,
          fitRank: null,
          headroom: null,
          assessment,
        },
        lastSeenMs,
      });
      continue;
    }
    const preferredIndex = normalized.preferredProfiles.indexOf(
      candidate.profile,
    );
    const fitRank =
      preferredIndex >= 0
        ? preferredIndex
        : normalized.preferredProfiles.length;
    const headroom = headroomFor(
      snapshot,
      assessment.effectivePolicy,
      estimate.estimated,
      pending,
      assessment.freeDiskAfterMb,
      assessment.freeMemoryAfterMb,
    );
    evaluationByRunner.set(candidate.id, {
      evaluation: {
        runnerId: candidate.id,
        runnerName: candidate.name,
        profile: candidate.profile,
        kind: candidate.kind,
        eligible: true,
        selected: false,
        reasons: [],
        fitRank,
        headroom,
        assessment,
      },
      lastSeenMs,
    });
  }

  const eligible = [...evaluationByRunner.values()]
    .filter((entry) => entry.evaluation.eligible)
    .sort((left, right) => {
      const fit =
        (left.evaluation.fitRank ?? 0) - (right.evaluation.fitRank ?? 0);
      if (fit !== 0) return fit;
      const capacity =
        (right.evaluation.headroom ?? 0) - (left.evaluation.headroom ?? 0);
      if (capacity !== 0) return capacity;
      if (left.lastSeenMs !== right.lastSeenMs)
        return right.lastSeenMs - left.lastSeenMs;
      return compareText(left.evaluation.runnerId, right.evaluation.runnerId);
    });
  const winner = eligible[0];
  if (winner) winner.evaluation.selected = true;

  const evaluations = [...evaluationByRunner.values()]
    .map((entry) => entry.evaluation)
    .sort((left, right) => compareText(left.runnerId, right.runnerId));
  return {
    selectedRunnerId: winner?.evaluation.runnerId ?? null,
    selectedRunnerName: winner?.evaluation.runnerName ?? null,
    selectedProfile: winner?.evaluation.profile ?? null,
    selectedFitRank: winner?.evaluation.fitRank ?? null,
    selectedHeadroom: winner?.evaluation.headroom ?? null,
    evaluations,
    reasons: winner ? [] : uniqueReasons(evaluations),
    estimate,
    capacityRejected: winner ? false : hostCapacityFailureSeen,
  };
}
