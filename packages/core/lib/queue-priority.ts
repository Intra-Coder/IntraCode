import {
  ACTIVE_RUN_STATUSES,
  type RunStatus,
  type TaskKind,
} from "./types";

export const QUEUE_REGIMES = ["open", "paused"] as const;
export type QueueRegime = (typeof QUEUE_REGIMES)[number];

/**
 * Tasks that drain the review and integration pipeline. Their active Runs form
 * the review/integration queue compared against the configured threshold.
 */
export const REVIEW_INTEGRATION_QUEUE_TASKS = [
  "automated-review",
  "rework",
  "integration-validation",
] as const;
export type ReviewQueueTask = (typeof REVIEW_INTEGRATION_QUEUE_TASKS)[number];

/**
 * New implementation work paused when the review/integration queue is above
 * the threshold. Rework is explicitly not paused: it drains review findings.
 */
export const IMPLEMENTATION_PAUSE_TASKS = ["implement", "ratchet"] as const;
export type ImplementationPauseTask =
  (typeof IMPLEMENTATION_PAUSE_TASKS)[number];

export const IMPLEMENTATION_PAUSE_MODES = [
  "auto",
  "paused",
  "active",
] as const;
export type ImplementationPauseMode =
  (typeof IMPLEMENTATION_PAUSE_MODES)[number];

export const DEFAULT_REVIEW_QUEUE_THRESHOLD = 2;

export interface QueueCountEntry {
  task: TaskKind;
  status: RunStatus;
  count: number;
}

export interface QueueRegimeDecision {
  regime: QueueRegime;
  implementationPaused: boolean;
  threshold: number;
  mode: ImplementationPauseMode;
  reviewQueueLength: number;
  reviewQueueByTask: Record<ReviewQueueTask, number>;
  pausedTasks: TaskKind[];
  source: "policy" | "threshold";
  reason: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPauseMode(value: unknown): value is ImplementationPauseMode {
  return (
    typeof value === "string" &&
    IMPLEMENTATION_PAUSE_MODES.includes(value as ImplementationPauseMode)
  );
}

export function validateQueuePriorityPolicy(
  policy: Record<string, unknown>,
): string[] {
  if (!isPlainObject(policy)) return ["project policy must be an object"];
  const errors: string[] = [];
  if ("reviewQueueThreshold" in policy) {
    const value = policy.reviewQueueThreshold;
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 0
    ) {
      errors.push("reviewQueueThreshold must be a non-negative integer");
    }
  }
  if ("implementationPauseMode" in policy) {
    if (!isPauseMode(policy.implementationPauseMode)) {
      errors.push(
        `implementationPauseMode must be one of ${IMPLEMENTATION_PAUSE_MODES.join(", ")}`,
      );
    }
  }
  if (
    "implementationPauseReason" in policy &&
    policy.implementationPauseReason !== undefined
  ) {
    const reason = policy.implementationPauseReason;
    if (typeof reason !== "string" || reason.trim().length === 0) {
      errors.push("implementationPauseReason must be a non-empty string");
    }
  }
  return errors;
}

export function resolveReviewQueueThreshold(
  policy: Record<string, unknown>,
): number {
  const value = policy.reviewQueueThreshold;
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value
    : DEFAULT_REVIEW_QUEUE_THRESHOLD;
}

export function resolveImplementationPauseMode(
  policy: Record<string, unknown>,
): ImplementationPauseMode {
  return isPauseMode(policy.implementationPauseMode)
    ? policy.implementationPauseMode
    : "auto";
}

export function evaluateQueueRegime(input: {
  policy: Record<string, unknown>;
  counts: readonly QueueCountEntry[];
}): QueueRegimeDecision {
  const threshold = resolveReviewQueueThreshold(input.policy);
  const mode = resolveImplementationPauseMode(input.policy);
  const reviewQueueByTask = Object.fromEntries(
    REVIEW_INTEGRATION_QUEUE_TASKS.map((task) => [task, 0]),
  ) as Record<ReviewQueueTask, number>;
  for (const entry of input.counts) {
    if (
      !(REVIEW_INTEGRATION_QUEUE_TASKS as readonly string[]).includes(
        entry.task,
      )
    )
      continue;
    if (!ACTIVE_RUN_STATUSES.includes(entry.status)) continue;
    const count =
      typeof entry.count === "number" &&
      Number.isFinite(entry.count) &&
      entry.count > 0
        ? Math.floor(entry.count)
        : 0;
    reviewQueueByTask[entry.task as ReviewQueueTask] += count;
  }
  const reviewQueueLength = REVIEW_INTEGRATION_QUEUE_TASKS.reduce(
    (total, task) => total + reviewQueueByTask[task],
    0,
  );
  let implementationPaused: boolean;
  let source: "policy" | "threshold";
  let reason: string;
  if (mode === "paused") {
    implementationPaused = true;
    source = "policy";
    const explicitReason =
      typeof input.policy.implementationPauseReason === "string"
        ? input.policy.implementationPauseReason.trim()
        : "";
    reason = explicitReason
      ? `implementation pause explicitly enabled by policy: ${explicitReason}`
      : "implementation pause explicitly enabled by policy";
  } else if (mode === "active") {
    implementationPaused = false;
    source = "policy";
    reason = "implementation pause explicitly disabled by policy";
  } else {
    implementationPaused = reviewQueueLength > threshold;
    source = "threshold";
    reason = implementationPaused
      ? `review/integration queue ${reviewQueueLength} exceeds threshold ${threshold}`
      : `review/integration queue ${reviewQueueLength} at or below threshold ${threshold}`;
  }
  return {
    regime: implementationPaused ? "paused" : "open",
    implementationPaused,
    threshold,
    mode,
    reviewQueueLength,
    reviewQueueByTask,
    pausedTasks: implementationPaused ? [...IMPLEMENTATION_PAUSE_TASKS] : [],
    source,
    reason,
  };
}

export function isTaskBlockedByQueueRegime(
  task: TaskKind,
  decision: QueueRegimeDecision,
): boolean {
  return (
    decision.implementationPaused &&
    (IMPLEMENTATION_PAUSE_TASKS as readonly TaskKind[]).includes(task)
  );
}
