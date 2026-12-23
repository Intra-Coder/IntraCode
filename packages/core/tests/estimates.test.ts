import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  ESTIMATE_HISTORY_WINDOW,
  parseConsumptionObservation,
  recalibrateCapacityEstimate,
  resolveAdmissionRequest,
  selectRunnerForRun,
  type CapacityRequest,
  type ConsumptionSample,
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

function sample(
  overrides: Partial<ConsumptionSample> = {},
): ConsumptionSample {
  return {
    runId: "run-history-1",
    projectId: "project-1",
    task: "explore",
    requested: { diskMb: 100, memoryMb: 10, cpuCores: 0.1 },
    observed: { diskMb: 200, memoryMb: 20, cpuCores: 0.2 },
    observedAt: "2026-12-17T11:00:00.000Z",
    ...overrides,
  };
}

function candidate(
  overrides: Partial<RunnerSelectionCandidate> = {},
): RunnerSelectionCandidate {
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
    snapshot: { ...baseSnapshot },
    lastSeen: "2026-12-17T11:59:55.000Z",
    requiresReconciliation: false,
    activeReservations: [],
    ...overrides,
  };
}

const requested: CapacityRequest = {
  diskMb: 100,
  memoryMb: 10,
  cpuCores: 0.1,
};

describe("capacity estimate recalibration", () => {
  test("uses the declared request when there is no observed history", () => {
    const estimate = recalibrateCapacityEstimate({
      projectId: "project-1",
      task: "explore",
      requested,
      history: [],
    });
    expect(estimate.source).toBe("request");
    expect(estimate.sampleCount).toBe(0);
    expect(estimate.history).toEqual([]);
    expect(estimate.factors).toEqual({
      diskMb: 1,
      memoryMb: 1,
      cpuCores: 1,
    });
    expect(estimate.estimated).toEqual(requested);
    expect(estimate.requested).toEqual(requested);
  });

  test("recalibrates with the median ratio of the most recent matching observations", () => {
    expect(ESTIMATE_HISTORY_WINDOW).toBe(5);
    const history: ConsumptionSample[] = [
      sample({
        runId: "oldest",
        observedAt: "2026-12-17T10:00:00.000Z",
        observed: { diskMb: 900, memoryMb: 90, cpuCores: 0.9 },
      }),
      sample({
        runId: "r2",
        observedAt: "2026-12-17T10:02:00.000Z",
        observed: { diskMb: 100, memoryMb: 10, cpuCores: 0.1 },
      }),
      sample({
        runId: "r3",
        observedAt: "2026-12-17T10:03:00.000Z",
        observed: { diskMb: 200, memoryMb: 20, cpuCores: 0.2 },
      }),
      sample({
        runId: "r4",
        observedAt: "2026-12-17T10:04:00.000Z",
        observed: { diskMb: 300, memoryMb: 30, cpuCores: 0.3 },
      }),
      sample({
        runId: "r5",
        observedAt: "2026-12-17T10:05:00.000Z",
        observed: { diskMb: 400, memoryMb: 40, cpuCores: 0.4 },
      }),
      sample({
        runId: "r6",
        observedAt: "2026-12-17T10:06:00.000Z",
        observed: { diskMb: 500, memoryMb: 50, cpuCores: 0.5 },
      }),
      sample({
        runId: "other-project",
        projectId: "project-2",
        observedAt: "2026-12-17T11:30:00.000Z",
        observed: { diskMb: 9_999, memoryMb: 9_999, cpuCores: 9 },
      }),
      sample({
        runId: "other-task",
        task: "implement",
        observedAt: "2026-12-17T11:31:00.000Z",
        observed: { diskMb: 9_999, memoryMb: 9_999, cpuCores: 9 },
      }),
      sample({
        runId: "invalid-sample",
        observedAt: "2026-12-17T11:32:00.000Z",
        observed: { diskMb: Number.NaN, memoryMb: 1, cpuCores: 1 },
      }),
    ];

    const estimate = recalibrateCapacityEstimate({
      projectId: "project-1",
      task: "explore",
      requested,
      history,
    });

    expect(estimate.source).toBe("history");
    expect(estimate.sampleCount).toBe(5);
    expect(estimate.history.map((entry) => entry.runId)).toEqual([
      "r6",
      "r5",
      "r4",
      "r3",
      "r2",
    ]);
    // Median ratios: disk [1,2,3,4,5] -> 3, memory 3, cpu 3.
    expect(estimate.factors).toEqual({
      diskMb: 3,
      memoryMb: 3,
      cpuCores: 3,
    });
    expect(estimate.estimated).toEqual({
      diskMb: 300,
      memoryMb: 30,
      cpuCores: 0.3,
    });
    expect(estimate.history[0]?.requested).toEqual(requested);
    expect(estimate.history[0]?.observed).toEqual({
      diskMb: 500,
      memoryMb: 50,
      cpuCores: 0.5,
    });
  });

  test("uses the median of even-sized ratio windows deterministically", () => {
    const history = [
      sample({
        runId: "a",
        observedAt: "2026-12-17T10:01:00.000Z",
        observed: { diskMb: 100, memoryMb: 40, cpuCores: 0.1 },
      }),
      sample({
        runId: "b",
        observedAt: "2026-12-17T10:02:00.000Z",
        observed: { diskMb: 300, memoryMb: 20, cpuCores: 0.3 },
      }),
    ];
    const estimate = recalibrateCapacityEstimate({
      projectId: "project-1",
      task: "explore",
      requested,
      history,
    });
    expect(estimate.factors).toEqual({
      diskMb: 2,
      memoryMb: 3,
      cpuCores: 2,
    });
    expect(estimate.estimated).toEqual({
      diskMb: 200,
      memoryMb: 30,
      cpuCores: 0.2,
    });
  });

  test("keeps recalibrated values positive even when observed usage rounds to zero", () => {
    const estimate = recalibrateCapacityEstimate({
      projectId: "project-1",
      task: "explore",
      requested,
      history: [
        sample({
          observed: { diskMb: 0, memoryMb: 0, cpuCores: 0 },
        }),
      ],
    });
    expect(estimate.estimated.diskMb).toBeGreaterThan(0);
    expect(estimate.estimated.memoryMb).toBeGreaterThan(0);
    expect(estimate.estimated.cpuCores).toBeGreaterThan(0);
  });
});

describe("admission with recalibrated estimates", () => {
  const run = {
    projectId: "project-1",
    task: "explore" as const,
    requirements: requested,
  };

  test("raises admission demand after high real consumption and exposes estimate and history", () => {
    const tight = candidate({
      id: "runner-tight",
      snapshot: {
        ...baseSnapshot,
        id: "runner-tight",
        freeDiskMb: 7_168 + 150,
      },
    });
    const baseline = selectRunnerForRun({
      run,
      now,
      policy: {},
      candidates: [tight],
    });
    expect(baseline.selectedRunnerId).toBe("runner-tight");
    expect(baseline.estimate.source).toBe("request");
    expect(baseline.estimate.history).toEqual([]);

    const history = [
      sample({
        runId: "real-1",
        observed: { diskMb: 500, memoryMb: 20, cpuCores: 0.5 },
      }),
      sample({
        runId: "real-2",
        observedAt: "2026-12-17T11:10:00.000Z",
        observed: { diskMb: 600, memoryMb: 30, cpuCores: 0.6 },
      }),
    ];
    const recalibrated = selectRunnerForRun({
      run,
      now,
      policy: {},
      candidates: [tight],
      history,
    });
    expect(recalibrated.selectedRunnerId).toBeNull();
    expect(recalibrated.capacityRejected).toBe(true);
    expect(recalibrated.estimate.source).toBe("history");
    expect(recalibrated.estimate.history.map((entry) => entry.runId)).toEqual([
      "real-2",
      "real-1",
    ]);
    // Median factors: disk 5.5, memory 2.5, cpu 5.5.
    expect(recalibrated.estimate.estimated).toEqual({
      diskMb: 550,
      memoryMb: 25,
      cpuCores: 0.55,
    });
    expect(recalibrated.reasons.join(" ")).toContain("insufficient disk");
  });

  test("admits with lower historical consumption while still enforcing policy margins", () => {
    const history = [
      sample({
        runId: "small-1",
        requested: { diskMb: 2_000, memoryMb: 1_000, cpuCores: 1 },
        observed: { diskMb: 400, memoryMb: 100, cpuCores: 0.1 },
      }),
    ];
    const lowRun = {
      projectId: "project-1",
      task: "explore" as const,
      requirements: {
        diskMb: 2_000,
        memoryMb: 1_000,
        cpuCores: 1,
      },
    };
    // 7,168 MiB margins + 500 MiB usable: 2,000 MiB request would fail, but
    // the recalibrated 400 MiB estimate fits.
    const fitted = selectRunnerForRun({
      run: lowRun,
      now,
      policy: {},
      candidates: [
        candidate({
          id: "runner-fit",
          snapshot: {
            ...baseSnapshot,
            id: "runner-fit",
            freeDiskMb: 7_168 + 500,
            availableMemoryMb: 1_024 + 512 + 200,
          },
        }),
      ],
      history,
    });
    expect(fitted.estimate.estimated.diskMb).toBe(400);
    expect(fitted.selectedRunnerId).toBe("runner-fit");

    // The same tiny estimate still cannot cross policy minimum margins.
    const marginBlocked = selectRunnerForRun({
      run: lowRun,
      now,
      policy: {},
      candidates: [
        candidate({
          id: "runner-margin",
          snapshot: {
            ...baseSnapshot,
            id: "runner-margin",
            freeDiskMb: 7_168 + 100,
            availableMemoryMb: 1_024 + 512 + 200,
          },
        }),
      ],
      history,
    });
    expect(marginBlocked.estimate.estimated.diskMb).toBe(400);
    expect(marginBlocked.selectedRunnerId).toBeNull();
    expect(marginBlocked.reasons.join(" ")).toContain("insufficient disk");
  });

  test("ignores history for another project or task", () => {
    const result = selectRunnerForRun({
      run,
      now,
      policy: {},
      candidates: [candidate()],
      history: [
        sample({
          projectId: "project-2",
          observed: { diskMb: 9_999, memoryMb: 9_999, cpuCores: 9 },
        }),
        sample({
          task: "implement",
          observed: { diskMb: 9_999, memoryMb: 9_999, cpuCores: 9 },
        }),
      ],
    });
    expect(result.estimate.source).toBe("request");
    expect(result.estimate.sampleCount).toBe(0);
    expect(result.estimate.estimated).toEqual(requested);
    expect(result.selectedRunnerId).toBe("runner-a");
  });
});

describe("admission request resolution", () => {
  test("uses the persisted recalibrated estimate when valid", () => {
    const request = resolveAdmissionRequest(
      { diskMb: 1_000, memoryMb: 500, cpuCores: 1 },
      {
        estimate: {
          estimated: { diskMb: 64, memoryMb: 128, cpuCores: 0.5 },
        },
      },
    );
    expect(request).toEqual({ diskMb: 64, memoryMb: 128, cpuCores: 0.5 });
  });

  test("falls back to the declared requirements for missing or malformed estimates", () => {
    const requirements = { diskMb: 1_000, memoryMb: 500, cpuCores: 1 };
    for (const selection of [
      null,
      undefined,
      {},
      { estimate: null },
      { estimate: { estimated: null } },
      { estimate: { estimated: { diskMb: 0, memoryMb: 1, cpuCores: 1 } } },
      { estimate: { estimated: { diskMb: 1, memoryMb: Number.NaN, cpuCores: 1 } } },
      { estimate: { estimated: { diskMb: 1, memoryMb: 1, cpuCores: "1" } } },
    ]) {
      expect(resolveAdmissionRequest(requirements, selection)).toEqual(
        requirements,
      );
    }
  });
});

describe("consumption observation parsing", () => {
  test("accepts observed disk, memory and CPU and normalizes measuredAt", () => {
    const parsed = parseConsumptionObservation({
      diskMb: 128.5,
      memoryMb: 64,
      cpuCores: 0.75,
      measuredAt: "2026-12-17T12:00:00-03:00",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.diskMb).toBe(128.5);
    expect(parsed.value.memoryMb).toBe(64);
    expect(parsed.value.cpuCores).toBe(0.75);
    expect(parsed.value.measuredAt).toBe("2026-12-17T15:00:00.000Z");
  });

  test("rejects invalid consumption values", () => {
    for (const raw of [
      null,
      {},
      { diskMb: -1, memoryMb: 1, cpuCores: 1 },
      { diskMb: 1, memoryMb: Number.NaN, cpuCores: 1 },
      { diskMb: 1, memoryMb: 1, cpuCores: "1" },
      { diskMb: 1, memoryMb: 1, cpuCores: 1, measuredAt: "not-a-date" },
    ]) {
      const parsed = parseConsumptionObservation(raw);
      expect(parsed.ok).toBe(false);
    }
  });
});
