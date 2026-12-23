import type {
  CapacityEstimate,
  CapacityRequest,
  ConsumptionObservation,
  ConsumptionSample,
  TaskKind,
  ValidationResult,
} from "./types";

export const ESTIMATE_HISTORY_WINDOW = 5;
export const MIN_RECALIBRATED_REQUEST = 0.001;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function positiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function roundTo(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

function requestValid(request: unknown, allowZero: boolean): request is CapacityRequest {
  if (!isPlainObject(request)) return false;
  const check = allowZero ? finiteNonNegative : positiveFinite;
  return (
    check(request.diskMb) &&
    check(request.memoryMb) &&
    check(request.cpuCores)
  );
}

export function isCapacityRequest(value: unknown): value is CapacityRequest {
  return requestValid(value, false);
}

/**
 * Resolves the demand used for local Runner admission and Orchestrator
 * revalidation. The recalibrated estimate persisted in `runs.selection` is
 * authoritative when well-formed; otherwise the declared requirements remain.
 */
export function resolveAdmissionRequest(
  requested: CapacityRequest,
  selection: unknown,
): CapacityRequest {
  if (!isPlainObject(selection)) return requested;
  const estimate = selection.estimate;
  if (!isPlainObject(estimate)) return requested;
  const estimated = estimate.estimated;
  if (!isCapacityRequest(estimated)) return requested;
  return {
    diskMb: estimated.diskMb,
    memoryMb: estimated.memoryMb,
    cpuCores: estimated.cpuCores,
  };
}

function validSample(value: unknown): value is ConsumptionSample {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.runId === "string" &&
    value.runId.length > 0 &&
    typeof value.projectId === "string" &&
    typeof value.task === "string" &&
    typeof value.observedAt === "string" &&
    Number.isFinite(Date.parse(value.observedAt)) &&
    requestValid(value.requested, false) &&
    requestValid(value.observed, true)
  );
}

function compareSamplesNewestFirst(
  left: ConsumptionSample,
  right: ConsumptionSample,
): number {
  const time = Date.parse(right.observedAt) - Date.parse(left.observedAt);
  if (Number.isFinite(time) && time !== 0) return time;
  if (left.runId === right.runId) return 0;
  return left.runId < right.runId ? 1 : -1;
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function dimensionRatio(
  history: readonly ConsumptionSample[],
  key: keyof CapacityRequest,
): number {
  return median(
    history.map((sample) => sample.observed[key] / sample.requested[key]),
  );
}

function boundedEstimate(requested: number, factor: number): number {
  return Math.max(
    MIN_RECALIBRATED_REQUEST,
    roundTo(requested * factor, 3),
  );
}

/**
 * Recalibrates a Run's declared capacity request using the median observed
 * ratio per dimension from the most recent finished Runs of the same project
 * and Task. The result is deterministic for a given history and never alters
 * the Runner's policy margins, which remain applied by evaluateCapacity.
 */
export function recalibrateCapacityEstimate(input: {
  projectId: string;
  task: TaskKind;
  requested: CapacityRequest;
  history?: readonly ConsumptionSample[];
  windowSize?: number;
}): CapacityEstimate {
  const windowSize =
    typeof input.windowSize === "number" &&
    Number.isSafeInteger(input.windowSize) &&
    input.windowSize >= 1
      ? input.windowSize
      : ESTIMATE_HISTORY_WINDOW;
  const matching = (input.history ?? [])
    .filter(
      (sample): sample is ConsumptionSample =>
        validSample(sample) &&
        sample.projectId === input.projectId &&
        sample.task === input.task,
    )
    .sort(compareSamplesNewestFirst)
    .slice(0, windowSize);
  const requested: CapacityRequest = {
    diskMb: input.requested.diskMb,
    memoryMb: input.requested.memoryMb,
    cpuCores: input.requested.cpuCores,
  };
  if (!requestValid(input.requested, false)) {
    return {
      requested,
      estimated: requested,
      factors: { diskMb: 1, memoryMb: 1, cpuCores: 1 },
      sampleCount: 0,
      source: "request",
      history: [],
    };
  }
  if (matching.length === 0) {
    return {
      requested,
      estimated: requested,
      factors: { diskMb: 1, memoryMb: 1, cpuCores: 1 },
      sampleCount: 0,
      source: "request",
      history: [],
    };
  }
  const diskFactor = dimensionRatio(matching, "diskMb");
  const memoryFactor = dimensionRatio(matching, "memoryMb");
  const cpuFactor = dimensionRatio(matching, "cpuCores");
  return {
    requested,
    estimated: {
      diskMb: boundedEstimate(requested.diskMb, diskFactor),
      memoryMb: boundedEstimate(requested.memoryMb, memoryFactor),
      cpuCores: boundedEstimate(requested.cpuCores, cpuFactor),
    },
    factors: {
      diskMb: roundTo(diskFactor, 4),
      memoryMb: roundTo(memoryFactor, 4),
      cpuCores: roundTo(cpuFactor, 4),
    },
    sampleCount: matching.length,
    source: "history",
    history: matching,
  };
}

export function parseConsumptionObservation(
  raw: unknown,
): ValidationResult<ConsumptionObservation> {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      errors: ["consumption observation must be an object"],
    };
  }
  const errors: string[] = [];
  for (const key of ["diskMb", "memoryMb", "cpuCores"] as const) {
    if (!finiteNonNegative(raw[key])) {
      errors.push(
        `consumption.${key} must be a non-negative finite number`,
      );
    }
  }
  let measuredAt: string | undefined;
  if (raw.measuredAt !== undefined) {
    if (typeof raw.measuredAt !== "string") {
      errors.push("consumption.measuredAt must be an ISO timestamp");
    } else {
      const date = new Date(raw.measuredAt);
      if (!Number.isFinite(date.getTime())) {
        errors.push("consumption.measuredAt must be an ISO timestamp");
      } else {
        measuredAt = date.toISOString();
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      diskMb: raw.diskMb as number,
      memoryMb: raw.memoryMb as number,
      cpuCores: raw.cpuCores as number,
      ...(measuredAt ? { measuredAt } : {}),
    },
  };
}
