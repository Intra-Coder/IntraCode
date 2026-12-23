import { describe, expect, test } from "bun:test";
import {
  DEFAULT_REVIEW_QUEUE_THRESHOLD,
  IMPLEMENTATION_PAUSE_MODES,
  IMPLEMENTATION_PAUSE_TASKS,
  REVIEW_INTEGRATION_QUEUE_TASKS,
  evaluateQueueRegime,
  isTaskBlockedByQueueRegime,
  validateQueuePriorityPolicy,
  type QueueCountEntry,
} from "../index";

function counts(
  overrides: Partial<Record<string, number>> = {},
): QueueCountEntry[] {
  const countsByKey: Record<string, number> = {
    "automated-review:queued": 0,
    "automated-review:assigned": 0,
    "automated-review:running": 0,
    "rework:queued": 0,
    "integration-validation:queued": 0,
    "implement:queued": 0,
    "explore:queued": 0,
    ...overrides,
  };
  const entries: QueueCountEntry[] = [];
  for (const [key, count] of Object.entries(countsByKey)) {
    const [task, status] = key.split(":") as [QueueCountEntry["task"], QueueCountEntry["status"]];
    entries.push({ task, status, count });
  }
  return entries;
}

describe("queue priority policy", () => {
  test("exposes review/integration queue tasks and paused write tasks", () => {
    expect([...REVIEW_INTEGRATION_QUEUE_TASKS]).toEqual([
      "automated-review",
      "rework",
      "integration-validation",
    ]);
    expect([...IMPLEMENTATION_PAUSE_TASKS]).toEqual(["implement", "ratchet"]);
    expect([...IMPLEMENTATION_PAUSE_MODES]).toEqual([
      "auto",
      "paused",
      "active",
    ]);
    expect(DEFAULT_REVIEW_QUEUE_THRESHOLD).toBe(2);
  });

  test("validates reviewQueueThreshold and implementationPauseMode", () => {
    expect(validateQueuePriorityPolicy({})).toEqual([]);
    expect(
      validateQueuePriorityPolicy({
        reviewQueueThreshold: 0,
        implementationPauseMode: "paused",
      }),
    ).toEqual([]);
    expect(
      validateQueuePriorityPolicy({ reviewQueueThreshold: -1 }).join(" "),
    ).toContain("reviewQueueThreshold");
    expect(
      validateQueuePriorityPolicy({ reviewQueueThreshold: 1.5 }).join(" "),
    ).toContain("reviewQueueThreshold");
    expect(
      validateQueuePriorityPolicy({ implementationPauseMode: "on" }).join(" "),
    ).toContain("implementationPauseMode");
  });

  test("pauses Implement and equivalent write tasks when the review queue exceeds the policy threshold", () => {
    const decision = evaluateQueueRegime({
      policy: { reviewQueueThreshold: 2 },
      counts: counts({
        "automated-review:queued": 1,
        "automated-review:assigned": 1,
        "automated-review:running": 1,
        "rework:queued": 1,
        "integration-validation:queued": 1,
        "implement:queued": 9,
        "explore:queued": 7,
      }),
    });
    expect(decision.regime).toBe("paused");
    expect(decision.implementationPaused).toBe(true);
    expect(decision.threshold).toBe(2);
    expect(decision.reviewQueueLength).toBe(5);
    expect(decision.reviewQueueByTask).toEqual({
      "automated-review": 3,
      rework: 1,
      "integration-validation": 1,
    });
    expect(decision.pausedTasks).toEqual(["implement", "ratchet"]);
    expect(decision.source).toBe("threshold");
    expect(isTaskBlockedByQueueRegime("implement", decision)).toBe(true);
    expect(isTaskBlockedByQueueRegime("ratchet", decision)).toBe(true);
    expect(isTaskBlockedByQueueRegime("automated-review", decision)).toBe(
      false,
    );
    expect(isTaskBlockedByQueueRegime("rework", decision)).toBe(false);
    expect(isTaskBlockedByQueueRegime("integration-validation", decision)).toBe(
      false,
    );
    expect(isTaskBlockedByQueueRegime("explore", decision)).toBe(false);
  });

  test("keeps Implement open at or below the threshold and ignores terminal or non-review queues", () => {
    const atThreshold = evaluateQueueRegime({
      policy: { reviewQueueThreshold: 2 },
      counts: counts({
        "automated-review:queued": 1,
        "rework:assigned": 1,
        "automated-review:succeeded": 10,
        "rework:failed": 10,
        "integration-validation:blocked": 10,
        "implement:queued": 5,
      }),
    });
    expect(atThreshold.regime).toBe("open");
    expect(atThreshold.implementationPaused).toBe(false);
    expect(atThreshold.reviewQueueLength).toBe(2);
    expect(atThreshold.pausedTasks).toEqual([]);
    expect(atThreshold.reason).toContain("at or below threshold 2");
    expect(isTaskBlockedByQueueRegime("implement", atThreshold)).toBe(false);

    const defaultThreshold = evaluateQueueRegime({
      policy: {},
      counts: counts({
        "automated-review:queued": DEFAULT_REVIEW_QUEUE_THRESHOLD,
        "integration-validation:running": 1,
      }),
    });
    expect(defaultThreshold.threshold).toBe(DEFAULT_REVIEW_QUEUE_THRESHOLD);
    expect(defaultThreshold.regime).toBe("paused");
  });

  test("allows explicit policy pause and resume independently of the queue length", () => {
    const paused = evaluateQueueRegime({
      policy: { reviewQueueThreshold: 10, implementationPauseMode: "paused" },
      counts: counts({}),
    });
    expect(paused.regime).toBe("paused");
    expect(paused.implementationPaused).toBe(true);
    expect(paused.source).toBe("policy");
    expect(paused.reviewQueueLength).toBe(0);
    expect(paused.reason).toContain("explicitly enabled");

    const resumed = evaluateQueueRegime({
      policy: { reviewQueueThreshold: 0, implementationPauseMode: "active" },
      counts: counts({
        "automated-review:queued": 10,
        "rework:queued": 10,
      }),
    });
    expect(resumed.regime).toBe("open");
    expect(resumed.implementationPaused).toBe(false);
    expect(resumed.source).toBe("policy");
    expect(resumed.reviewQueueLength).toBe(20);
    expect(resumed.reason).toContain("explicitly disabled");
  });

  test("carries the explicit pause reason from policy into the regime reason", () => {
    const paused = evaluateQueueRegime({
      policy: {
        reviewQueueThreshold: 10,
        implementationPauseMode: "paused",
        implementationPauseReason: "drain review queue",
      },
      counts: counts({}),
    });
    expect(paused.regime).toBe("paused");
    expect(paused.source).toBe("policy");
    expect(paused.reason).toContain("drain review queue");
    expect(validateQueuePriorityPolicy({ implementationPauseReason: "drain review queue" })).toEqual([]);
    expect(
      validateQueuePriorityPolicy({ implementationPauseReason: "" }).join(" "),
    ).toContain("implementationPauseReason");
    expect(
      validateQueuePriorityPolicy({ implementationPauseReason: 42 }).join(" "),
    ).toContain("implementationPauseReason");
  });
});
