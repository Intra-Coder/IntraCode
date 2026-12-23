import { createHash } from "node:crypto";

export const TROUBLE_KINDS = [
  "attempt-failed",
  "run-failed",
  "run-blocked",
  "review-rejected",
] as const;
export type TroubleKind = (typeof TROUBLE_KINDS)[number];

/** Something that went wrong in one Run, from persisted state. */
export interface RunTrouble {
  runId: string;
  task: string;
  kind: TroubleKind;
  /** A code such as `rate-limit`, never the text of an error. */
  cause: string;
  /** Spent on it, or null when nobody reported a cost. */
  costUsd: number | null;
}

/** The same trouble in several Runs of one Task. */
export interface Recurrence {
  task: string;
  kind: TroubleKind;
  cause: string;
  runIds: string[];
  occurrences: number;
  /** Runs of the Task in the same period, with and without the trouble. */
  runsInPeriod: number;
  rate: number;
  costUsd: number;
}

/** Twice can be chance; a change needs more than that to be proposed. */
export const RECURRENCE_MINIMUM_RUNS = 3;

const FORMULA =
  "runs of a task with the same trouble kind and cause / runs of the task in the period";
/** Identifies how the rate is computed, like the other metric definitions. */
export const RECURRENCE_DEFINITION = {
  id: "run-recurrence",
  version: 1,
  hash: createHash("sha256").update(FORMULA).digest("hex"),
} as const;

/** Groups trouble that repeats, the most frequent first and then the dearest. */
export function findRecurrences(input: {
  troubles: readonly RunTrouble[];
  runsByTask: Readonly<Record<string, number>>;
}): Recurrence[] {
  const groups = new Map<string, RunTrouble[]>();
  for (const trouble of input.troubles) {
    const key = JSON.stringify([trouble.task, trouble.kind, trouble.cause]);
    groups.set(key, [...(groups.get(key) ?? []), trouble]);
  }
  return [...groups.values()]
    .map((entries): Recurrence => {
      const { task, kind, cause } = entries[0]!;
      const runIds = [...new Set(entries.map(({ runId }) => runId))].sort();
      const runsInPeriod = Math.max(
        input.runsByTask[task] ?? 0,
        runIds.length,
      );
      return {
        task,
        kind,
        cause,
        runIds,
        occurrences: entries.length,
        runsInPeriod,
        rate: runIds.length / runsInPeriod,
        costUsd: entries.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0),
      };
    })
    .filter(({ runIds }) => runIds.length >= RECURRENCE_MINIMUM_RUNS)
    .sort(
      (left, right) =>
        right.runIds.length - left.runIds.length ||
        right.costUsd - left.costUsd ||
        (left.cause < right.cause ? -1 : 1),
    );
}
