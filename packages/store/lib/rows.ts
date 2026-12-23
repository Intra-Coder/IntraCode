import type { QueryResultRow } from "pg";
import type {
  ConsumptionSample,
  RunnerKind,
  RunnerSnapshot,
  TaskKind,
} from "@software-factory/core";

export interface RunnerSnapshotSource {
  id: string;
  name: string;
  kind: RunnerKind;
  host: string;
  workspaceRoot: string;
  metrics?: RunnerSnapshot | null;
}

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** Shared runner snapshot normalization for selection and reassignment. */
export function snapshotForRunner(runner: RunnerSnapshotSource): RunnerSnapshot {
  const metrics = runner.metrics ?? ({} as RunnerSnapshot);
  return {
    ...metrics,
    id: runner.id,
    name: runner.name,
    kind: runner.kind,
    host: runner.host,
    workspaceRoot: runner.workspaceRoot,
    activeRuns:
      typeof metrics.activeRuns === "number" &&
      Number.isInteger(metrics.activeRuns) &&
      metrics.activeRuns >= 0
        ? metrics.activeRuns
        : 0,
    measuredAt:
      typeof metrics.measuredAt === "string"
        ? metrics.measuredAt
        : new Date(0).toISOString(),
  };
}

/** Shared capacity observation row mapper for admission recalibration. */
export function rowToConsumptionSample(
  row: QueryResultRow,
): ConsumptionSample {
  const requirements =
    row.requirements && typeof row.requirements === "object"
      ? (row.requirements as Record<string, unknown>)
      : {};
  return {
    runId: row.run_id,
    projectId: row.project_id,
    task: row.task as TaskKind,
    requested: {
      diskMb: Number(requirements.diskMb),
      memoryMb: Number(requirements.memoryMb),
      cpuCores: Number(requirements.cpuCores),
    },
    observed: {
      diskMb: Number(row.disk_mb),
      memoryMb: Number(row.memory_mb),
      cpuCores: Number(row.cpu_cores),
    },
    observedAt: toIso(row.observed_at),
  };
}
