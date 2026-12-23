import {
  MEMORY_PRESSURE_LEVELS,
  RUNNER_SIGNALS,
  type MemoryPressureLevel,
  type RunnerSignal,
  type RunnerSnapshot,
} from "./types";

function finiteAtLeast(value: unknown, minimum: number): value is number {
  return (
    typeof value === "number" && Number.isFinite(value) && value >= minimum
  );
}

function signalMeasured(
  snapshot: RunnerSnapshot,
  signal: RunnerSignal,
): boolean {
  switch (signal) {
    case "cpu":
      return finiteAtLeast(snapshot.cpuCount, 0) && snapshot.cpuCount > 0;
    case "load":
      return [snapshot.load1, snapshot.load5, snapshot.load15].every((value) =>
        finiteAtLeast(value, 0),
      );
    case "memory":
      return finiteAtLeast(snapshot.availableMemoryMb, 0);
    case "memoryPressure":
      return (
        typeof snapshot.memoryPressure === "string" &&
        MEMORY_PRESSURE_LEVELS.includes(
          snapshot.memoryPressure as MemoryPressureLevel,
        )
      );
    case "swap":
      return finiteAtLeast(snapshot.swapUsedMb, 0);
    case "disk":
      return (
        finiteAtLeast(snapshot.totalDiskMb, 0) &&
        finiteAtLeast(snapshot.freeDiskMb, 0)
      );
    case "diskTrend":
      return (
        typeof snapshot.diskTrendMbPerHour === "number" &&
        Number.isFinite(snapshot.diskTrendMbPerHour)
      );
    case "network":
      return (
        finiteAtLeast(snapshot.networkRxBytes, 0) &&
        finiteAtLeast(snapshot.networkTxBytes, 0)
      );
    case "power":
      return (
        typeof snapshot.power === "object" &&
        snapshot.power !== null &&
        ["ac", "battery", "unknown"].includes(snapshot.power.source)
      );
    case "temperature":
      return (
        typeof snapshot.temperatureCelsius === "number" &&
        Number.isFinite(snapshot.temperatureCelsius)
      );
    case "dependencies":
      return (
        Array.isArray(snapshot.dependencies) &&
        snapshot.dependencies.every(
          (dependency) =>
            typeof dependency?.name === "string" &&
            dependency.name.trim() !== "" &&
            ["ok", "degraded", "unavailable"].includes(dependency.status),
        )
      );
    case "processes":
      return (
        typeof snapshot.activeProcesses === "number" &&
        Number.isInteger(snapshot.activeProcesses) &&
        snapshot.activeProcesses >= 0
      );
  }
}

/**
 * Signals that cannot be trusted for admission: explicitly declared as
 * unmeasured by the Runner/registration or absent from the measurement.
 * Absence is never interpreted as unlimited capacity.
 */
export function unavailableSignals(
  snapshot: RunnerSnapshot,
  declared: RunnerSignal[] = [],
): RunnerSignal[] {
  const unavailable = new Set<RunnerSignal>([
    ...declared,
    ...(snapshot.unmeasuredSignals ?? []),
  ]);
  for (const signal of RUNNER_SIGNALS) {
    if (!signalMeasured(snapshot, signal)) unavailable.add(signal);
  }
  return RUNNER_SIGNALS.filter((signal) => unavailable.has(signal));
}
