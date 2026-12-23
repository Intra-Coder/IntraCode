import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  DEFAULT_PROJECT_MAX_CONCURRENT_RUNS,
  eligibleModels,
  evaluateCapacity,
  parseRunnerHeartbeat,
  selectRunnerForRun,
  validateSelectionPolicy,
  type CapacityReservation,
  type RunnerSelectionCandidate,
  type RunnerSnapshot,
} from "../index";

const now = new Date("2026-12-17T12:00:00.000Z");

const baseSnapshot: RunnerSnapshot = {
  id: "runner-a",
  name: "Runner A",
  kind: "dedicated",
  host: "host-1",
  workspaceRoot: "/srv/runner-a",
  totalDiskMb: 100_000,
  freeDiskMb: 30_000,
  totalMemoryMb: 16_384,
  availableMemoryMb: 8_192,
  swapUsedMb: 10,
  cpuCount: 8,
  load1: 1,
  load5: 1,
  load15: 1,
  activeRuns: 0,
  measuredAt: "2026-12-17T11:59:55.000Z",
};

type CandidateOverrides = Omit<
  Partial<RunnerSelectionCandidate>,
  "snapshot"
> & { snapshot?: Partial<RunnerSnapshot> };

function candidate(
  overrides: CandidateOverrides = {},
): RunnerSelectionCandidate {
  const { snapshot, ...rest } = overrides;
  return {
    id: "runner-a",
    name: "Runner A",
    kind: "dedicated",
    profile: "standard",
    host: "host-1",
    workspaceRoot: "/srv/runner-a",
    capabilities: { tasks: ["explore"] },
    measurementLimits: [],
    margins: { ...DEFAULT_CAPACITY_POLICY },
    snapshot: { ...baseSnapshot, id: "runner-a", ...snapshot },
    lastSeen: "2026-12-17T11:59:55.000Z",
    requiresReconciliation: false,
    activeReservations: [],
    ...rest,
  };
}

function reservation(
  overrides: Partial<CapacityReservation> = {},
): CapacityReservation {
  return {
    id: "reservation-1",
    runId: "run-1",
    runnerId: "runner-a",
    projectId: "project-1",
    task: "explore",
    diskMb: 3_000,
    memoryMb: 500,
    cpuCores: 1,
    state: "active",
    acquiredAt: "2026-12-17T11:59:00.000Z",
    expiresAt: "2026-12-17T12:01:00.000Z",
    version: 1,
    ttlMs: 60_000,
    expiredAt: null,
    releasedAt: null,
    fencingToken: 1,
    ...overrides,
  };
}

const run = {
  projectId: "project-1",
  task: "explore" as const,
  requirements: { diskMb: 1_000, memoryMb: 100, cpuCores: 0.5 },
};

describe("capacity admission formula", () => {
  test("subtracts pending capacity reservations from disk, memory and CPU", () => {
    const snapshot: RunnerSnapshot = {
      ...baseSnapshot,
      freeDiskMb: 10_000,
      availableMemoryMb: 4_000,
      cpuCount: 4,
      load1: 0,
    };
    const request = { diskMb: 1_000, memoryMb: 500, cpuCores: 0.5 };
    const baseline = evaluateCapacity(snapshot, DEFAULT_CAPACITY_POLICY, request);
    expect(baseline.allowed).toBe(true);

    const diskPending = evaluateCapacity(
      snapshot,
      DEFAULT_CAPACITY_POLICY,
      request,
      {
        pendingReservations: [{ diskMb: 2_000, memoryMb: 100, cpuCores: 0.1 }],
      },
    );
    expect(diskPending.allowed).toBe(false);
    expect(diskPending.reasons.join(" ")).toContain("insufficient disk");
    expect(diskPending.reasons.join(" ")).not.toContain("invalid capacity");
    expect(diskPending.freeDiskAfterMb).toBeLessThan(0);

    const memoryPending = evaluateCapacity(
      snapshot,
      DEFAULT_CAPACITY_POLICY,
      request,
      {
        pendingReservations: [{ diskMb: 100, memoryMb: 2_000, cpuCores: 0.1 }],
      },
    );
    expect(memoryPending.allowed).toBe(false);
    expect(memoryPending.reasons.join(" ")).toContain("insufficient memory");

    const cpuPending = evaluateCapacity(
      snapshot,
      DEFAULT_CAPACITY_POLICY,
      { diskMb: 100, memoryMb: 100, cpuCores: 0.5 },
      {
        pendingReservations: [{ diskMb: 100, memoryMb: 100, cpuCores: 4.5 }],
      },
    );
    expect(cpuPending.allowed).toBe(false);
    expect(cpuPending.reasons.join(" ")).toContain("cpu pressure");
  });

  test("counts pending reservations toward runner concurrency", () => {
    const result = evaluateCapacity(
      baseSnapshot,
      { ...DEFAULT_CAPACITY_POLICY, maxConcurrentRuns: 1 },
      { diskMb: 100, memoryMb: 100, cpuCores: 0.1 },
      {
        pendingReservations: [{ diskMb: 100, memoryMb: 100, cpuCores: 0.1 }],
      },
    );
    expect(result.allowed).toBe(false);
    expect(result.reasons.join(" ")).toContain("max concurrency (1/1)");
  });

  test("enforces project concurrency independently of runner capacity", () => {
    const blocked = evaluateCapacity(
      baseSnapshot,
      DEFAULT_CAPACITY_POLICY,
      { diskMb: 100, memoryMb: 100, cpuCores: 0.1 },
      { projectActiveRuns: 2, projectMaxConcurrentRuns: 2 },
    );
    expect(blocked.allowed).toBe(false);
    expect(blocked.reasons.join(" ")).toContain(
      "project concurrency limit reached (2/2)",
    );
    const allowed = evaluateCapacity(
      baseSnapshot,
      DEFAULT_CAPACITY_POLICY,
      { diskMb: 100, memoryMb: 100, cpuCores: 0.1 },
      { projectActiveRuns: 1, projectMaxConcurrentRuns: 2 },
    );
    expect(allowed.allowed).toBe(true);
  });
});

describe("deterministic runner selection", () => {
  test("filters by task compatibility, policy, heartbeat health and reconciliation", () => {
    const result = selectRunnerForRun({
      run,
      now,
      policy: {
        allowedRunnerKinds: ["dedicated"],
        allowedRunnerProfiles: ["standard"],
        maxConcurrentRuns: 2,
      },
      candidates: [
        candidate({ id: "good", name: "Good" }),
        candidate({
          id: "wrong-task",
          capabilities: { tasks: ["implement"] },
        }),
        candidate({ id: "wrong-kind", kind: "temporary" }),
        candidate({ id: "wrong-profile", profile: "custom" }),
        candidate({
          id: "stale",
          lastSeen: "2026-12-17T11:59:44.000Z",
        }),
        candidate({ id: "absent", lastSeen: null }),
        candidate({ id: "unreconciled", requiresReconciliation: true }),
      ],
    });
    expect(result.selectedRunnerId).toBe("good");
    const evaluation = (id: string) =>
      result.evaluations.find((entry) => entry.runnerId === id)!;
    expect(evaluation("good").eligible).toBe(true);
    expect(evaluation("good").selected).toBe(true);
    expect(evaluation("wrong-task").eligible).toBe(false);
    expect(evaluation("wrong-task").reasons.join(" ")).toContain(
      "task explore not supported",
    );
    expect(evaluation("wrong-kind").reasons.join(" ")).toContain(
      "runner kind not allowed by policy",
    );
    expect(evaluation("wrong-profile").reasons.join(" ")).toContain(
      "runner profile not allowed by policy",
    );
    expect(evaluation("stale").reasons.join(" ")).toContain("heartbeat stale");
    expect(evaluation("absent").reasons.join(" ")).toContain("heartbeat stale");
    expect(evaluation("unreconciled").reasons.join(" ")).toContain(
      "reconciliation required",
    );
  });

  test("a project can require a Sandbox, and older Runners do not have one", () => {
    const select = (allowedSandboxes?: string[]) =>
      selectRunnerForRun({
        run,
        policy: allowedSandboxes ? { allowedSandboxes } : {},
        now,
        candidates: [
          candidate({
            id: "sandboxed",
            capabilities: { tasks: ["explore"], sandbox: "docker" },
          }),
          candidate({ id: "older", capabilities: { tasks: ["explore"] } }),
        ],
      }).evaluations.filter(({ eligible }) => eligible).length;
    expect(select()).toBe(2);
    expect(select(["docker"])).toBe(1);
    expect(select(["native"])).toBe(1);
  });

  test("prefers the preferred profile, then higher available capacity, then recency and id", () => {
    const preferred = selectRunnerForRun({
      run,
      now,
      policy: { preferredRunnerProfiles: ["gpu"] },
      candidates: [
        candidate({
          id: "runner-general",
          profile: "general",
          snapshot: { freeDiskMb: 80_000, availableMemoryMb: 12_000 },
        }),
        candidate({
          id: "runner-gpu",
          profile: "gpu",
          snapshot: { freeDiskMb: 20_000, availableMemoryMb: 4_000 },
        }),
      ],
    });
    expect(preferred.selectedRunnerId).toBe("runner-gpu");

    const headroom = selectRunnerForRun({
      run,
      now,
      policy: {},
      candidates: [
        candidate({
          id: "runner-small",
          snapshot: { freeDiskMb: 20_000, availableMemoryMb: 4_000 },
        }),
        candidate({
          id: "runner-large",
          snapshot: { freeDiskMb: 80_000, availableMemoryMb: 12_000 },
        }),
      ],
    });
    expect(headroom.selectedRunnerId).toBe("runner-large");

    const recency = selectRunnerForRun({
      run,
      now,
      policy: {},
      candidates: [
        candidate({
          id: "runner-a",
          lastSeen: "2026-12-17T11:59:50.000Z",
        }),
        candidate({
          id: "runner-b",
          lastSeen: "2026-12-17T11:59:58.000Z",
        }),
      ],
    });
    expect(recency.selectedRunnerId).toBe("runner-b");

    const stable = selectRunnerForRun({
      run,
      now,
      policy: {},
      candidates: [candidate({ id: "runner-b" }), candidate({ id: "runner-a" })],
    });
    expect(stable.selectedRunnerId).toBe("runner-a");
    expect(stable.evaluations.map((entry) => entry.runnerId)).toEqual([
      "runner-a",
      "runner-b",
    ]);
  });

  test("applies pending capacity reservations and skips runners without capacity", () => {
    const result = selectRunnerForRun({
      run,
      now,
      policy: {},
      candidates: [
        candidate({
          id: "runner-busy",
          snapshot: { freeDiskMb: 10_000 },
          activeReservations: [
            reservation({ id: "res-busy", diskMb: 3_000, cpuCores: 0.5 }),
          ],
        }),
        candidate({
          id: "runner-free",
          snapshot: { freeDiskMb: 10_000 },
        }),
      ],
    });
    expect(result.selectedRunnerId).toBe("runner-free");
    const busy = result.evaluations.find(
      (entry) => entry.runnerId === "runner-busy",
    )!;
    expect(busy.eligible).toBe(false);
    expect(busy.reasons.join(" ")).toContain("insufficient disk");
  });

  test("does not double subtract a reservation already reflected in measured active runs", () => {
    const result = selectRunnerForRun({
      run,
      now,
      policy: {},
      candidates: [
        candidate({
          id: "runner-active",
          snapshot: { freeDiskMb: 10_000, activeRuns: 1 },
          activeReservations: [
            reservation({ id: "res-active", diskMb: 3_000, cpuCores: 0.5 }),
          ],
        }),
      ],
    });
    expect(result.selectedRunnerId).toBe("runner-active");
  });

  test("counts pending offer reservations even when activeRuns matches the reservation count", () => {
    const pendingResult = selectRunnerForRun({
      run,
      now,
      policy: {},
      candidates: [
        candidate({
          id: "runner-offered",
          snapshot: { freeDiskMb: 10_000, activeRuns: 1 },
          activeReservations: [
            reservation({
              id: "res-offered",
              state: "pending",
              diskMb: 3_000,
              cpuCores: 0.5,
            }),
          ],
        }),
      ],
    });
    expect(pendingResult.selectedRunnerId).toBeNull();
    expect(pendingResult.capacityRejected).toBe(true);
    expect(pendingResult.reasons.join(" ")).toContain("insufficient disk");

    const pendingProject = selectRunnerForRun({
      run,
      now,
      policy: { maxConcurrentRuns: 1 },
      candidates: [
        candidate({
          id: "runner-offered-project",
          activeReservations: [
            reservation({
              id: "res-offered-project",
              state: "pending",
              projectId: "project-1",
            }),
          ],
        }),
      ],
    });
    expect(pendingProject.selectedRunnerId).toBeNull();
    expect(pendingProject.capacityRejected).toBe(false);
    expect(pendingProject.reasons.join(" ")).toContain(
      "project concurrency limit reached (1/1)",
    );
  });

  test("counts distinct project Runs across pending and active reservations", () => {
    const sharedRun = "shared-run-1";
    const result = selectRunnerForRun({
      run,
      now,
      policy: { maxConcurrentRuns: 1 },
      candidates: [
        candidate({
          id: "runner-a",
          activeReservations: [
            reservation({
              id: "res-pending",
              runId: sharedRun,
              state: "pending",
              projectId: "project-1",
            }),
            reservation({
              id: "res-active",
              runId: "shared-run-2",
              state: "active",
              projectId: "project-1",
            }),
          ],
        }),
      ],
    });
    // Two distinct Runs in the project reach the limit of 1.
    expect(result.reasons.join(" ")).toContain(
      "project concurrency limit reached (2/1)",
    );
    const sameRun = selectRunnerForRun({
      run,
      now,
      policy: { maxConcurrentRuns: 2 },
      candidates: [
        candidate({
          id: "runner-a",
          activeReservations: [
            reservation({
              id: "res-pending",
              runId: sharedRun,
              state: "pending",
              projectId: "project-1",
            }),
            reservation({
              id: "res-active-same-run",
              runId: sharedRun,
              state: "active",
              projectId: "project-1",
            }),
          ],
        }),
      ],
    });
    expect(sameRun.selectedRunnerId).toBe("runner-a");
  });

  test("ignores expired capacity reservations so freed capacity is reusable", () => {
    const result = selectRunnerForRun({
      run,
      now,
      policy: {},
      candidates: [
        candidate({
          id: "runner-expired",
          snapshot: { freeDiskMb: 10_000 },
          activeReservations: [
            reservation({
              id: "res-expired",
              expiresAt: "2026-12-17T11:59:59.000Z",
              diskMb: 3_000,
              cpuCores: 0.5,
            }),
          ],
        }),
      ],
    });
    expect(result.selectedRunnerId).toBe("runner-expired");
  });

  test("reports project concurrency refusal without treating it as host capacity", () => {
    const result = selectRunnerForRun({
      run,
      now,
      policy: { maxConcurrentRuns: 1 },
      candidates: [
        candidate({
          id: "runner-a",
          activeReservations: [
            reservation({ id: "res-a", projectId: "project-1" }),
          ],
        }),
        candidate({ id: "runner-b", activeReservations: [] }),
      ],
    });
    expect(result.selectedRunnerId).toBeNull();
    expect(result.capacityRejected).toBe(false);
    expect(result.reasons.join(" ")).toContain(
      "project concurrency limit reached (1/1)",
    );
  });

  test("flags capacity refusal when no eligible runner can fit the request", () => {
    const result = selectRunnerForRun({
      run: {
        ...run,
        requirements: { diskMb: 1e12, memoryMb: 100, cpuCores: 0.5 },
      },
      now,
      policy: {},
      candidates: [candidate({ id: "runner-a" })],
    });
    expect(result.selectedRunnerId).toBeNull();
    expect(result.capacityRejected).toBe(true);
    expect(result.reasons.join(" ")).toContain("insufficient disk");
  });
});

describe("selection policy validation", () => {
  test("accepts valid selection policy and exposes default project concurrency", () => {
    expect(DEFAULT_PROJECT_MAX_CONCURRENT_RUNS).toBe(4);
    expect(
      validateSelectionPolicy({
        allowedRunnerKinds: ["dedicated", "personal"],
        allowedRunnerProfiles: ["standard"],
        preferredRunnerProfiles: ["gpu"],
        maxConcurrentRuns: 2,
      }),
    ).toEqual([]);
    expect(validateSelectionPolicy({})).toEqual([]);
  });

  test("rejects invalid selection policy fields", () => {
    const errors = validateSelectionPolicy({
      allowedRunnerKinds: ["shared"],
      allowedRunnerProfiles: [""],
      preferredRunnerProfiles: "gpu",
      maxConcurrentRuns: 0,
    });
    const joined = errors.join(" | ");
    expect(joined).toContain("allowedRunnerKinds");
    expect(joined).toContain("allowedRunnerProfiles");
    expect(joined).toContain("preferredRunnerProfiles");
    expect(joined).toContain("maxConcurrentRuns");
  });

  test("model eligibility accepts selection policy keys but rejects invalid ones", () => {
    const name = "opencode-go/deepseek-v4.1-flash";
    const base = { autonomy: 0, allowedModels: [`${name}#low`] };
    expect(
      eligibleModels("economy", [name], {
        ...base,
        allowedRunnerKinds: ["dedicated"],
        allowedRunnerProfiles: ["standard"],
        preferredRunnerProfiles: ["standard"],
        maxConcurrentRuns: 2,
      }),
    ).toHaveLength(1);
    expect(
      eligibleModels("economy", [name], { ...base, maxConcurrentRuns: 0 }),
    ).toHaveLength(0);
  });

  test("heartbeat accepts an explicit reconciliation report", () => {
    const base = {
      id: "runner-a",
      name: "Runner A",
      kind: "personal",
      host: "host-1",
      workspaceRoot: "/srv/runner-a",
      totalDiskMb: 100_000,
      freeDiskMb: 30_000,
      totalMemoryMb: 16_384,
      availableMemoryMb: 8_192,
      cpuCount: 8,
      load1: 1,
      load5: 1,
      load15: 1,
      activeRuns: 0,
      measuredAt: "2026-12-17T12:00:00.000Z",
    };
    const parsed = parseRunnerHeartbeat({ ...base, reconciled: true });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.reconciled).toBe(true);
    const plain = parseRunnerHeartbeat(base);
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect(plain.value.reconciled).toBeUndefined();
  });
});
