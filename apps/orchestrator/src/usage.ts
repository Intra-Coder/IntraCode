import {
  TASK_KINDS,
  aggregateAttemptUsage,
  parseUsageSpec,
  recalibrateUsageEstimate,
  summarizeAttemptUsage,
  type AttemptUsageAggregation,
  type AttemptUsageSample,
  type AttemptUsageSummary,
  type SelectionCostObservation,
  type TaskKind,
  type UsageEstimate,
} from "@software-factory/core";
import type { AttemptUsageRecord } from "@software-factory/store";

export function usageRecordToSample(
  record: AttemptUsageRecord,
): AttemptUsageSample {
  return {
    runId: record.runId,
    attempt: record.attempt,
    projectId: record.projectId,
    missionId: record.missionId,
    task: record.task,
    spec: record.spec,
    harness: record.harness,
    provider: record.provider,
    model: record.model,
    effort: record.effort,
    tokens: { ...record.tokens },
    costUsd: record.costUsd,
    durationMs: record.durationMs,
    outcome: record.outcome,
    failureCause: record.failureCause,
    reportedAt: record.reportedAt,
  };
}

export function usageRecordsToSamples(
  records: readonly AttemptUsageRecord[],
): AttemptUsageSample[] {
  return (Array.isArray(records) ? records : []).map(usageRecordToSample);
}

export function summarizeUsageRecords(
  records: readonly AttemptUsageRecord[],
): AttemptUsageSummary {
  return summarizeAttemptUsage(usageRecordsToSamples(records));
}

export function aggregateUsageRecords(
  records: readonly AttemptUsageRecord[],
): AttemptUsageAggregation {
  return aggregateAttemptUsage(usageRecordsToSamples(records));
}

export function selectionCostObservationsFromUsage(
  records: readonly AttemptUsageRecord[],
): SelectionCostObservation[] {
  return (Array.isArray(records) ? records : [])
    .filter(
      (record) =>
        typeof record.costUsd === "number" &&
        Number.isFinite(record.costUsd) &&
        record.costUsd >= 0,
    )
    .map((record) => ({
      id: `${record.runId}:${record.attempt}`,
      runId: record.runId,
      attempt: record.attempt,
      missionId: record.missionId,
      spec: record.spec,
      harness: record.harness,
      provider: record.provider,
      model: record.model,
      ...(record.effort ? { effort: record.effort } : {}),
      costUsd: record.costUsd,
      durationMs: record.durationMs,
      observedAt: record.reportedAt,
      outcome: record.outcome,
      failureCause: record.failureCause,
      successful: record.outcome === "succeeded",
    }));
}

function allowedModelSpecs(policy: Record<string, unknown>): string[] {
  const allowed = Array.isArray(policy.allowedModels)
    ? policy.allowedModels
    : [];
  const specs: string[] = [];
  for (const entry of allowed) {
    if (typeof entry !== "string") continue;
    const parsed = parseUsageSpec(entry);
    if (parsed && !specs.includes(parsed.spec)) specs.push(parsed.spec);
  }
  return specs;
}

export function buildUsageEstimates(input: {
  projectId: string;
  policy: Record<string, unknown>;
  task?: string | null;
  spec?: string | null;
  records: readonly AttemptUsageRecord[];
}): UsageEstimate[] {
  const records = Array.isArray(input.records) ? input.records : [];
  const history = usageRecordsToSamples(records);
  const tasks: string[] = input.task
    ? [input.task]
    : [...TASK_KINDS];
  const policySpecs = allowedModelSpecs(input.policy);
  const estimates: UsageEstimate[] = [];
  for (const task of tasks) {
    let specs: string[];
    if (input.spec) {
      specs = [input.spec];
    } else {
      const observed = records
        .filter((record) => record.task === task)
        .map((record) => record.spec)
        .sort();
      specs = [...new Set([...policySpecs, ...observed])];
    }
    for (const spec of specs) {
      estimates.push(
        recalibrateUsageEstimate({
          projectId: input.projectId,
          task: task as TaskKind,
          spec,
          history,
        }),
      );
    }
  }
  return estimates;
}
