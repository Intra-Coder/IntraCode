import {
  CAPACITY_STAGES,
  MEMORY_PRESSURE_LEVELS,
  RESOURCE_KINDS,
  RUNNER_KINDS,
  RUNNER_SIGNALS,
  TASK_KINDS,
  type CapacityPolicy,
  type CapacityStage,
  type HeartbeatHealth,
  type MemoryPressureLevel,
  type PendingResourceSummary,
  type ResourceKind,
  type ResourceKindSummary,
  type RunnerCapabilities,
  type RunnerDependencyStatus,
  type RunnerHeartbeat,
  type RunnerKind,
  type RunnerPowerStatus,
  type RunnerRegistration,
  type RunnerSignal,
  type RunnerSnapshot,
  type TaskKind,
  type ValidationResult,
} from "./types";
import { DEFAULT_CAPACITY_POLICY } from "./capacity";

const MARGIN_KEYS: ReadonlyArray<keyof CapacityPolicy> = [
  "minFreeDiskMb",
  "minFreeMemoryMb",
  "maxLoadPerCpu",
  "maxConcurrentRuns",
  "diskReserveMb",
  "memoryReserveMb",
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRunnerSignal(value: unknown): value is RunnerSignal {
  return (
    typeof value === "string" &&
    RUNNER_SIGNALS.includes(value as RunnerSignal)
  );
}

function normalizedSignals(
  value: unknown,
  field: string,
  errors: string[],
): RunnerSignal[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    errors.push(`${field} must be an array of signals`);
    return [];
  }
  const selected = new Set<RunnerSignal>();
  for (const item of value) {
    if (!isRunnerSignal(item)) {
      errors.push(`${field} contains unsupported signal: ${String(item)}`);
      continue;
    }
    selected.add(item);
  }
  return RUNNER_SIGNALS.filter((signal) => selected.has(signal));
}

function parseMargins(
  value: unknown,
  errors: string[],
): CapacityPolicy {
  if (value === undefined) return { ...DEFAULT_CAPACITY_POLICY };
  if (!isPlainObject(value)) {
    errors.push("margins must be an object");
    return { ...DEFAULT_CAPACITY_POLICY };
  }
  for (const key of Object.keys(value)) {
    if (!MARGIN_KEYS.includes(key as keyof CapacityPolicy)) {
      errors.push(`margins contains unsupported key: ${key}`);
    }
  }
  const merged: Record<string, number> = { ...DEFAULT_CAPACITY_POLICY };
  for (const key of MARGIN_KEYS) {
    const provided = value[key];
    if (provided === undefined) continue;
    if (
      typeof provided !== "number" ||
      !Number.isFinite(provided) ||
      provided < 0
    ) {
      errors.push(`margins.${key} must be a non-negative finite number`);
      continue;
    }
    if (key === "maxLoadPerCpu" && provided <= 0) {
      errors.push("margins.maxLoadPerCpu must be positive");
      continue;
    }
    if (key === "maxConcurrentRuns" && (!Number.isInteger(provided) || provided < 1)) {
      errors.push("margins.maxConcurrentRuns must be a positive integer");
      continue;
    }
    merged[key] = provided;
  }
  return merged as unknown as CapacityPolicy;
}

export const DEFAULT_HEARTBEAT_TTL_MS = 15_000;

export function evaluateHeartbeatHealth(
  lastSeen: string | number | Date | null | undefined,
  now: Date = new Date(),
  ttlMs: number = DEFAULT_HEARTBEAT_TTL_MS,
): HeartbeatHealth {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error("heartbeat ttlMs must be a positive number");
  }
  if (lastSeen === null || lastSeen === undefined) {
    return { status: "stale", ageMs: null, ttlMs };
  }
  const date = lastSeen instanceof Date ? lastSeen : new Date(lastSeen);
  const timestamp = date.getTime();
  if (!Number.isFinite(timestamp)) {
    return { status: "stale", ageMs: null, ttlMs };
  }
  const ageMs = Math.max(0, now.getTime() - timestamp);
  return {
    status: ageMs <= ttlMs ? "healthy" : "stale",
    ageMs,
    ttlMs,
  };
}

function finiteNumber(value: unknown, minimum?: number): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    (minimum === undefined || value >= minimum)
  );
}

function validCacheBudget(value: unknown): {
  totalBytes: number;
  budgetBytes: number;
  excessBytes: number;
  overBudget: boolean;
  excessCount: number;
} | null {
  if (!isPlainObject(value)) return null;
  const keys = ["totalBytes", "budgetBytes", "excessBytes", "excessCount"] as const;
  for (const key of keys) {
    if (typeof value[key] !== "number" || !Number.isFinite(value[key]))
      return null;
  }
  if (typeof value.overBudget !== "boolean") return null;
  return {
    totalBytes: value.totalBytes as number,
    budgetBytes: value.budgetBytes as number,
    excessBytes: value.excessBytes as number,
    overBudget: value.overBudget,
    excessCount: value.excessCount as number,
  };
}

function validKindSummary(value: unknown): value is ResourceKindSummary {
  if (!isPlainObject(value)) return false;
  if (
    typeof value.kind !== "string" ||
    !RESOURCE_KINDS.includes(value.kind as ResourceKind)
  )
    return false;
  for (const field of [
    "count",
    "ownedCount",
    "unknownCount",
    "approximateBytes",
  ] as const) {
    if (typeof value[field] !== "number" || !Number.isFinite(value[field]))
      return false;
  }
  if (
    value.oldestAgeSeconds !== null &&
    (typeof value.oldestAgeSeconds !== "number" ||
      !Number.isFinite(value.oldestAgeSeconds) ||
      value.oldestAgeSeconds < 0)
  )
    return false;
  return true;
}

function validPendingResources(
  value: unknown,
): PendingResourceSummary | null {
  if (!isPlainObject(value)) return null;
  if (
    typeof value.totalCount !== "number" ||
    !Number.isFinite(value.totalCount) ||
    typeof value.ownedCount !== "number" ||
    !Number.isFinite(value.ownedCount) ||
    typeof value.unknownCount !== "number" ||
    !Number.isFinite(value.unknownCount) ||
    typeof value.approximateBytes !== "number" ||
    !Number.isFinite(value.approximateBytes) ||
    (value.oldestAgeSeconds !== null &&
      (typeof value.oldestAgeSeconds !== "number" ||
        !Number.isFinite(value.oldestAgeSeconds) ||
        value.oldestAgeSeconds < 0)) ||
    !Array.isArray(value.byKind) ||
    !value.byKind.every(validKindSummary) ||
    typeof value.generatedAt !== "string"
  )
    return null;
  const summary = { ...value } as unknown as PendingResourceSummary;
  if (summary.cacheBudget !== undefined) {
    const cacheBudget = validCacheBudget(summary.cacheBudget);
    if (cacheBudget) summary.cacheBudget = cacheBudget;
    else delete summary.cacheBudget;
  }
  return summary;
}

function normalizePower(value: unknown): RunnerPowerStatus | null {
  if (!isPlainObject(value)) return null;
  if (!["ac", "battery", "unknown"].includes(value.source as string)) return null;
  const status: RunnerPowerStatus = {
    source: value.source as RunnerPowerStatus["source"],
  };
  if (finiteNumber(value.batteryPercent, 0) && value.batteryPercent <= 100)
    status.batteryPercent = value.batteryPercent;
  if (typeof value.charging === "boolean") status.charging = value.charging;
  return status;
}

function normalizeDependencies(
  value: unknown,
): RunnerDependencyStatus[] | null {
  if (!Array.isArray(value)) return null;
  const dependencies: RunnerDependencyStatus[] = [];
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    if (
      typeof item.name !== "string" ||
      item.name.trim() === "" ||
      !["ok", "degraded", "unavailable"].includes(item.status as string)
    )
      continue;
    const entry: RunnerDependencyStatus = {
      name: item.name.trim(),
      status: item.status as RunnerDependencyStatus["status"],
    };
    if (typeof item.detail === "string" && item.detail.trim() !== "")
      entry.detail = item.detail;
    dependencies.push(entry);
  }
  return dependencies;
}

export function parseRunnerHeartbeat(
  raw: unknown,
): ValidationResult<RunnerHeartbeat> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ["runner heartbeat must be an object"] };
  }
  const id =
    typeof raw.id === "string" && raw.id.trim() !== "" ? raw.id.trim() : null;
  if (!id) errors.push("id is required");
  const workspaceRoot =
    typeof raw.workspaceRoot === "string" && raw.workspaceRoot.trim() !== ""
      ? raw.workspaceRoot.trim()
      : null;
  if (!workspaceRoot) errors.push("workspaceRoot is required");

  let measuredAt: string | null = null;
  if (typeof raw.measuredAt === "string") {
    const date = new Date(raw.measuredAt);
    if (Number.isFinite(date.getTime())) measuredAt = date.toISOString();
  }
  if (!measuredAt) errors.push("measuredAt must be an ISO timestamp");

  if (
    typeof raw.activeRuns !== "number" ||
    !Number.isInteger(raw.activeRuns) ||
    raw.activeRuns < 0
  ) {
    errors.push("activeRuns must be a non-negative integer");
  }

  const unmeasuredSignals = normalizedSignals(
    raw.unmeasuredSignals,
    "unmeasuredSignals",
    errors,
  );

  if (errors.length > 0 || !id || !workspaceRoot || !measuredAt) {
    return { ok: false, errors: errors.length ? errors : ["invalid heartbeat"] };
  }

  const kind: RunnerKind =
    typeof raw.kind === "string" && RUNNER_KINDS.includes(raw.kind as RunnerKind)
      ? (raw.kind as RunnerKind)
      : "personal";
  const name =
    typeof raw.name === "string" && raw.name.trim() !== ""
      ? raw.name.trim()
      : id;
  const host =
    typeof raw.host === "string" && raw.host.trim() !== ""
      ? raw.host.trim()
      : "unknown";

  const snapshot: RunnerHeartbeat = {
    id,
    name,
    kind,
    host,
    workspaceRoot,
    activeRuns: raw.activeRuns as number,
    measuredAt,
  };

  const optionalMetrics = [
    "totalDiskMb",
    "freeDiskMb",
    "totalMemoryMb",
    "availableMemoryMb",
    "swapUsedMb",
    "swapTotalMb",
    "load1",
    "load5",
    "load15",
  ] as const;
  for (const field of optionalMetrics) {
    const value = raw[field];
    if (finiteNumber(value, 0)) snapshot[field] = value;
  }
  if (finiteNumber(raw.cpuCount, 0) && raw.cpuCount > 0)
    snapshot.cpuCount = raw.cpuCount;

  if (typeof raw.stage === "string" && CAPACITY_STAGES.includes(raw.stage as CapacityStage))
    snapshot.stage = raw.stage as CapacityStage;
  if (finiteNumber(raw.pending, 0)) snapshot.pending = raw.pending;
  const pendingResources = validPendingResources(raw.pendingResources);
  if (pendingResources) snapshot.pendingResources = pendingResources;
  if (finiteNumber(raw.cpuUsagePercent, 0) && raw.cpuUsagePercent <= 100)
    snapshot.cpuUsagePercent = raw.cpuUsagePercent;
  if (
    typeof raw.memoryPressure === "string" &&
    MEMORY_PRESSURE_LEVELS.includes(raw.memoryPressure as MemoryPressureLevel)
  )
    snapshot.memoryPressure = raw.memoryPressure as MemoryPressureLevel;
  if (finiteNumber(raw.diskTrendMbPerHour))
    snapshot.diskTrendMbPerHour = raw.diskTrendMbPerHour;
  if (finiteNumber(raw.networkRxBytes, 0))
    snapshot.networkRxBytes = raw.networkRxBytes;
  if (finiteNumber(raw.networkTxBytes, 0))
    snapshot.networkTxBytes = raw.networkTxBytes;
  const power = normalizePower(raw.power);
  if (power) snapshot.power = power;
  if (finiteNumber(raw.temperatureCelsius))
    snapshot.temperatureCelsius = raw.temperatureCelsius;
  const dependencies = normalizeDependencies(raw.dependencies);
  if (dependencies) snapshot.dependencies = dependencies;
  if (
    typeof raw.activeProcesses === "number" &&
    Number.isInteger(raw.activeProcesses) &&
    raw.activeProcesses >= 0
  )
    snapshot.activeProcesses = raw.activeProcesses;
  if (unmeasuredSignals.length > 0) snapshot.unmeasuredSignals = unmeasuredSignals;
  if (typeof raw.reconciled === "boolean") snapshot.reconciled = raw.reconciled;
  if (typeof raw.recoveryVerified === "boolean")
    snapshot.recoveryVerified = raw.recoveryVerified;

  return { ok: true, value: snapshot };
}

export function parseRunnerRegistration(
  raw: unknown,
): ValidationResult<RunnerRegistration> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ["runner registration must be an object"] };
  }
  const text = (field: string): string => {
    const value = raw[field];
    if (typeof value !== "string" || value.trim() === "") {
      errors.push(`${field} is required`);
      return "";
    }
    return value.trim();
  };

  const id = text("id");
  const name = text("name");
  const profile = text("profile");
  const host = text("host");
  const workspaceRoot = text("workspaceRoot");

  const kind = raw.kind;
  if (typeof kind !== "string" || !RUNNER_KINDS.includes(kind as RunnerKind)) {
    errors.push(`kind must be one of ${RUNNER_KINDS.join(", ")}`);
  }

  let capabilities: RunnerCapabilities = { tasks: [] };
  if (!isPlainObject(raw.capabilities)) {
    errors.push("capabilities must be an object");
  } else if (!Array.isArray(raw.capabilities.tasks)) {
    errors.push("capabilities.tasks must be an array of tasks");
  } else if (raw.capabilities.tasks.length === 0) {
    errors.push("capabilities.tasks must declare at least one task");
  } else {
    const tasks: TaskKind[] = [];
    for (const task of raw.capabilities.tasks) {
      if (typeof task !== "string" || !TASK_KINDS.includes(task as TaskKind)) {
        errors.push(`capabilities.tasks contains unsupported task: ${String(task)}`);
        continue;
      }
      if (!tasks.includes(task as TaskKind)) tasks.push(task as TaskKind);
    }
    const { sandbox } = raw.capabilities;
    if (
      sandbox !== undefined &&
      (typeof sandbox !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(sandbox))
    )
      errors.push("capabilities.sandbox must be a short lowercase name");
    capabilities = {
      tasks,
      ...(typeof sandbox === "string" ? { sandbox } : {}),
    };
  }

  const measurementLimits = normalizedSignals(
    raw.measurementLimits,
    "measurementLimits",
    errors,
  );
  const margins = parseMargins(raw.margins, errors);

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      id,
      name,
      kind: kind as RunnerKind,
      profile,
      host,
      workspaceRoot,
      capabilities,
      measurementLimits,
      margins,
    },
  };
}
