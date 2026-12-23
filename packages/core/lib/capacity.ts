import {
  RUNNER_SIGNALS,
  type CapacityAdmissionOptions,
  type CapacityAssessment,
  type CapacityPolicy,
  type CapacityRequest,
  type RunnerSignal,
  type RunnerSnapshot,
} from "./types";
import { unavailableSignals } from "./signals";
import { evaluateCapacityStage } from "./stages";

export { unavailableSignals } from "./signals";

export const DEFAULT_CAPACITY_POLICY: CapacityPolicy = {
  minFreeDiskMb: 5 * 1024,
  minFreeMemoryMb: 1024,
  maxLoadPerCpu: 1.2,
  maxConcurrentRuns: 4,
  diskReserveMb: 2 * 1024,
  memoryReserveMb: 512,
};

const REQUIRED_SIGNALS: readonly RunnerSignal[] = [
  "cpu",
  "load",
  "memory",
  "disk",
];

export function evaluateCapacity(
  snapshot: RunnerSnapshot,
  policy: CapacityPolicy,
  request: CapacityRequest,
  options: CapacityAdmissionOptions = {},
): CapacityAssessment {
  const unavailable = unavailableSignals(snapshot);
  const requiredUnavailable = REQUIRED_SIGNALS.filter((signal) =>
    unavailable.includes(signal),
  );
  const measurementAvailable = (signal: RunnerSignal) =>
    !requiredUnavailable.includes(signal);

  const pendingReservations = options.pendingReservations ?? [];
  const pendingDiskMb = pendingReservations.reduce(
    (total, pending) =>
      total + (Number.isFinite(pending.diskMb) ? pending.diskMb : 0),
    0,
  );
  const pendingMemoryMb = pendingReservations.reduce(
    (total, pending) =>
      total + (Number.isFinite(pending.memoryMb) ? pending.memoryMb : 0),
    0,
  );
  const pendingCpuCores = pendingReservations.reduce(
    (total, pending) =>
      total + (Number.isFinite(pending.cpuCores) ? pending.cpuCores : 0),
    0,
  );
  const invalidPending =
    pendingReservations.length > 0 &&
    !pendingReservations.every((pending) =>
      [pending.diskMb, pending.memoryMb, pending.cpuCores].every(
        (value) => Number.isFinite(value) && value > 0,
      ),
    );

  const freeDiskMb = measurementAvailable("disk")
    ? (snapshot.freeDiskMb ?? 0)
    : 0;
  const freeMemoryMb = measurementAvailable("memory")
    ? (snapshot.availableMemoryMb ?? 0)
    : 0;
  const cpuCount = measurementAvailable("cpu") ? (snapshot.cpuCount ?? 0) : 0;
  const load1 = measurementAvailable("load") ? (snapshot.load1 ?? 0) : 0;
  const loadUsable = cpuCount > 0 && measurementAvailable("load");
  const effectiveActiveRuns = snapshot.activeRuns + pendingReservations.length;

  const projectedSnapshot: RunnerSnapshot = {
    ...snapshot,
    ...(measurementAvailable("disk")
      ? { freeDiskMb: freeDiskMb - pendingDiskMb - request.diskMb }
      : {}),
    ...(measurementAvailable("memory")
      ? { availableMemoryMb: freeMemoryMb - pendingMemoryMb - request.memoryMb }
      : {}),
    ...(loadUsable
      ? { load1: load1 + pendingCpuCores + request.cpuCores }
      : {}),
    activeRuns: effectiveActiveRuns,
  };
  const stageAssessment = evaluateCapacityStage({
    snapshot: projectedSnapshot,
    policy,
    previousStage: options.previousStage,
    recoveryVerified: options.recoveryVerified,
  });
  const stage = stageAssessment.stage;
  const effectivePolicy = stageAssessment.effectiveMargins;

  const freeDiskBeforeMb =
    freeDiskMb -
    pendingDiskMb -
    effectivePolicy.diskReserveMb -
    effectivePolicy.minFreeDiskMb;
  const freeMemoryBeforeMb =
    freeMemoryMb -
    pendingMemoryMb -
    effectivePolicy.memoryReserveMb -
    effectivePolicy.minFreeMemoryMb;
  const loadPerCpuBefore = loadUsable
    ? (load1 + pendingCpuCores) / cpuCount
    : Infinity;

  const freeDiskAfterMb = freeDiskBeforeMb - request.diskMb;
  const freeMemoryAfterMb = freeMemoryBeforeMb - request.memoryMb;
  const loadPerCpuAfter = loadUsable
    ? (load1 + pendingCpuCores + request.cpuCores) / cpuCount
    : Infinity;

  const reasons: string[] = [];
  const measurements = [
    snapshot.totalDiskMb,
    snapshot.freeDiskMb,
    snapshot.totalMemoryMb,
    snapshot.availableMemoryMb,
    snapshot.swapUsedMb,
    snapshot.load5,
    snapshot.load15,
  ];
  const invalidSnapshot =
    !Number.isInteger(snapshot.activeRuns) ||
    snapshot.activeRuns < 0 ||
    (snapshot.cpuCount !== undefined &&
      !(Number.isFinite(snapshot.cpuCount) && snapshot.cpuCount > 0)) ||
    measurements.some(
      (value) =>
        value !== undefined &&
        !(typeof value === "number" && Number.isFinite(value) && value >= 0),
    );
  if (
    ![
      request.diskMb,
      request.memoryMb,
      request.cpuCores,
    ].every((n) => Number.isFinite(n) && n > 0) ||
    invalidSnapshot ||
    invalidPending
  ) {
    reasons.push("invalid capacity inputs");
  }
  for (const signal of requiredUnavailable) {
    reasons.push(`signal not measured: ${signal}`);
  }
  if (stage === "emergency") {
    reasons.push(
      `capacity stage emergency: ${stageAssessment.reasons.join("; ")}`,
    );
  } else if (effectiveActiveRuns >= effectivePolicy.maxConcurrentRuns) {
    reasons.push(
      `runner at max concurrency (${effectiveActiveRuns}/${effectivePolicy.maxConcurrentRuns})`,
    );
  }
  if (
    typeof options.projectMaxConcurrentRuns === "number" &&
    Number.isFinite(options.projectMaxConcurrentRuns) &&
    options.projectMaxConcurrentRuns >= 1 &&
    (options.projectActiveRuns ?? 0) >= options.projectMaxConcurrentRuns
  ) {
    reasons.push(
      `project concurrency limit reached (${options.projectActiveRuns ?? 0}/${options.projectMaxConcurrentRuns})`,
    );
  }
  if (measurementAvailable("disk") && freeDiskAfterMb < 0) {
    reasons.push(
      `insufficient disk: need ${request.diskMb + pendingDiskMb + effectivePolicy.diskReserveMb + effectivePolicy.minFreeDiskMb} MiB free`,
    );
  }
  if (measurementAvailable("memory") && freeMemoryAfterMb < 0) {
    reasons.push(
      `insufficient memory: need ${request.memoryMb + pendingMemoryMb + effectivePolicy.memoryReserveMb + effectivePolicy.minFreeMemoryMb} MiB available`,
    );
  }
  if (
    measurementAvailable("cpu") &&
    measurementAvailable("load") &&
    loadPerCpuAfter > effectivePolicy.maxLoadPerCpu
  ) {
    reasons.push(
      `cpu pressure: projected load ${loadPerCpuAfter.toFixed(2)}/cpu exceeds ${effectivePolicy.maxLoadPerCpu}`,
    );
  }

  return {
    allowed: reasons.length === 0,
    stage,
    reasons,
    freeDiskAfterMb,
    freeMemoryAfterMb,
    loadPerCpuAfter,
    unavailableSignals: unavailable,
    effectiveMaxConcurrentRuns: stageAssessment.effectiveMaxConcurrentRuns,
    effectivePolicy,
    stageReasons: stageAssessment.reasons,
    stageValues: stageAssessment.values,
  };
}

export interface AdmissionBatchResult {
  accepted: number[];
  rejected: Array<{ index: number; reasons: string[] }>;
}

/**
 * Admits a batch in order while reserving projected capacity.
 * This prevents N individually small requests from collectively exhausting a host.
 */
export function admitBatch(
  snapshot: RunnerSnapshot,
  policy: CapacityPolicy,
  requests: CapacityRequest[],
): AdmissionBatchResult {
  const accepted: number[] = [];
  const rejected: Array<{ index: number; reasons: string[] }> = [];
  let remainingDiskMb = snapshot.freeDiskMb ?? 0;
  let remainingMemoryMb = snapshot.availableMemoryMb ?? 0;
  let remainingLoad = snapshot.load1 ?? 0;
  let activeRuns = snapshot.activeRuns;
  const unmeasured = new Set<RunnerSignal>([
    ...unavailableSignals(snapshot),
    ...(snapshot.unmeasuredSignals ?? []),
  ]);

  requests.forEach((request, index) => {
    const current: RunnerSnapshot = {
      ...snapshot,
      freeDiskMb: remainingDiskMb,
      availableMemoryMb: remainingMemoryMb,
      load1: remainingLoad,
      activeRuns,
      unmeasuredSignals: RUNNER_SIGNALS.filter((signal) =>
        unmeasured.has(signal),
      ),
    };
    const result = evaluateCapacity(current, policy, request);
    if (result.allowed) {
      accepted.push(index);
      remainingDiskMb -= request.diskMb;
      remainingMemoryMb -= request.memoryMb;
      remainingLoad += request.cpuCores;
      activeRuns += 1;
    } else {
      rejected.push({ index, reasons: result.reasons });
    }
  });

  return { accepted, rejected };
}
