import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  evaluateCapacity,
  evaluateCapacityStage,
  selectRunnerForRun,
  type RunnerSelectionCandidate,
  type RunnerSnapshot,
} from "../index";

const healthy: RunnerSnapshot = {
  id: "runner-a",
  name: "Runner A",
  kind: "dedicated",
  host: "host-1",
  workspaceRoot: "/srv/runner-a",
  totalDiskMb: 100_000,
  freeDiskMb: 30_000,
  totalMemoryMb: 16_384,
  availableMemoryMb: 8_192,
  swapUsedMb: 0,
  cpuCount: 4,
  load1: 0.5,
  load5: 0.5,
  load15: 0.5,
  activeRuns: 0,
  measuredAt: "2026-12-17T12:00:00.000Z",
};

describe("capacity stages", () => {
  test("CPU pressure deterministically reduces effective concurrency and margins", () => {
    const assessment = evaluateCapacityStage({
      snapshot: { ...healthy, load1: 5.2 },
      policy: DEFAULT_CAPACITY_POLICY,
    });
    expect(assessment.stage).toBe("pressure");
    expect(assessment.baseStage).toBe("pressure");
    expect(assessment.blocked).toBe(false);
    expect(assessment.reasons.join(" | ")).toContain("cpu pressure");
    expect(assessment.values.load1).toBe(5.2);
    expect(assessment.values.maxLoadPerCpu).toBe(
      DEFAULT_CAPACITY_POLICY.maxLoadPerCpu,
    );
    expect(assessment.effectiveMaxConcurrentRuns).toBe(2);
    expect(assessment.effectiveMargins.minFreeDiskMb).toBeGreaterThan(
      DEFAULT_CAPACITY_POLICY.minFreeDiskMb,
    );
    expect(assessment.effectiveMargins.maxLoadPerCpu).toBeLessThan(
      DEFAULT_CAPACITY_POLICY.maxLoadPerCpu,
    );
  });

  test("memory and disk pressure reduce effective concurrency", () => {
    const memory = evaluateCapacityStage({
      snapshot: { ...healthy, availableMemoryMb: 1_500 },
      policy: DEFAULT_CAPACITY_POLICY,
    });
    expect(memory.stage).toBe("pressure");
    expect(memory.reasons.join(" | ")).toContain("memory pressure");
    expect(memory.values.availableMemoryMb).toBe(1_500);
    expect(memory.effectiveMaxConcurrentRuns).toBe(2);

    const disk = evaluateCapacityStage({
      snapshot: { ...healthy, freeDiskMb: 2_000 },
      policy: DEFAULT_CAPACITY_POLICY,
    });
    expect(disk.stage).toBe("pressure");
    expect(disk.reasons.join(" | ")).toContain("disk pressure");
    expect(disk.values.freeDiskMb).toBe(2_000);
    expect(disk.effectiveMaxConcurrentRuns).toBe(2);
  });

  test("attention and critical adjust concurrency and missing signals stay critical", () => {
    const attention = evaluateCapacityStage({
      snapshot: { ...healthy, load1: 4.2 },
      policy: DEFAULT_CAPACITY_POLICY,
    });
    expect(attention.stage).toBe("attention");
    expect(attention.effectiveMaxConcurrentRuns).toBe(3);
    expect(attention.reasons.join(" | ")).toContain("cpu attention");

    const critical = evaluateCapacityStage({
      snapshot: { ...healthy, load1: 8 },
      policy: DEFAULT_CAPACITY_POLICY,
    });
    expect(critical.stage).toBe("critical");
    expect(critical.effectiveMaxConcurrentRuns).toBe(1);
    expect(critical.effectiveMargins.minFreeDiskMb).toBe(
      DEFAULT_CAPACITY_POLICY.minFreeDiskMb * 2,
    );

    const { availableMemoryMb: _memory, ...withoutMemory } = healthy;
    const missing = evaluateCapacityStage({
      snapshot: withoutMemory as RunnerSnapshot,
      policy: DEFAULT_CAPACITY_POLICY,
    });
    expect(missing.stage).toBe("critical");
    expect(missing.reasons.join(" | ")).toContain(
      "signal not measured: memory",
    );
    expect(missing.effectiveMaxConcurrentRuns).toBe(1);
  });

  test("dependency failure enters emergency and records the dependency reason and values", () => {
    const assessment = evaluateCapacityStage({
      snapshot: {
        ...healthy,
        dependencies: [
          { name: "postgresql", status: "unavailable", detail: "in recovery" },
        ],
      },
      policy: DEFAULT_CAPACITY_POLICY,
    });
    expect(assessment.stage).toBe("emergency");
    expect(assessment.blocked).toBe(true);
    expect(assessment.effectiveMaxConcurrentRuns).toBe(0);
    expect(assessment.reasons.join(" | ")).toContain(
      "dependency unavailable: postgresql",
    );
    expect(assessment.reasons.join(" | ")).toContain("in recovery");
    expect(assessment.values.dependencies).toEqual([
      { name: "postgresql", status: "unavailable", detail: "in recovery" },
    ]);
    expect(assessment.transitioned).toBe(true);

    const degraded = evaluateCapacityStage({
      snapshot: {
        ...healthy,
        dependencies: [
          { name: "postgresql", status: "degraded", detail: "recovering" },
        ],
      },
      policy: DEFAULT_CAPACITY_POLICY,
    });
    expect(degraded.stage).toBe("emergency");
    expect(degraded.blocked).toBe(true);

    const degradedWithoutDetail = evaluateCapacityStage({
      snapshot: {
        ...healthy,
        dependencies: [{ name: "postgresql", status: "degraded" }],
      },
      policy: DEFAULT_CAPACITY_POLICY,
    });
    expect(degradedWithoutDetail.stage).toBe("emergency");
    expect(degradedWithoutDetail.reasons.join(" | ")).toContain(
      "dependency degraded: postgresql",
    );
  });

  test("recovery requires explicit verification before returning to normal", () => {
    const recovered = evaluateCapacityStage({
      snapshot: healthy,
      policy: DEFAULT_CAPACITY_POLICY,
      previousStage: "emergency",
    });
    expect(recovered.stage).toBe("recovery");
    expect(recovered.baseStage).toBe("normal");
    expect(recovered.blocked).toBe(false);
    expect(recovered.recoveryRequired).toBe(true);
    expect(recovered.verificationAccepted).toBe(false);
    expect(recovered.effectiveMaxConcurrentRuns).toBe(1);
    expect(recovered.reasons.join(" | ")).toContain(
      "recovery requires verification",
    );

    const unverified = evaluateCapacityStage({
      snapshot: healthy,
      policy: DEFAULT_CAPACITY_POLICY,
      previousStage: "recovery",
    });
    expect(unverified.stage).toBe("recovery");
    expect(unverified.transitioned).toBe(false);
    expect(unverified.verificationAccepted).toBe(false);

    const verified = evaluateCapacityStage({
      snapshot: healthy,
      policy: DEFAULT_CAPACITY_POLICY,
      previousStage: "recovery",
      recoveryVerified: true,
    });
    expect(verified.stage).toBe("normal");
    expect(verified.transitioned).toBe(true);
    expect(verified.recoveryRequired).toBe(false);
    expect(verified.verificationAccepted).toBe(true);
    expect(verified.effectiveMaxConcurrentRuns).toBe(4);
    expect(verified.reasons.join(" | ")).toContain("recovery verified");

    const premature = evaluateCapacityStage({
      snapshot: { ...healthy, load1: 5.2 },
      policy: DEFAULT_CAPACITY_POLICY,
      previousStage: "recovery",
      recoveryVerified: true,
    });
    expect(premature.stage).toBe("recovery");
    expect(premature.verificationAccepted).toBe(false);
    expect(premature.reasons.join(" | ")).toContain("cpu pressure");
  });

  test("admission uses effective concurrency and blocks new tasks in emergency", () => {
    const request = { diskMb: 1, memoryMb: 1, cpuCores: 0.1 };
    const pressure = evaluateCapacity(
      { ...healthy, load1: 5.2, activeRuns: 2 },
      DEFAULT_CAPACITY_POLICY,
      request,
    );
    expect(pressure.stage).toBe("pressure");
    expect(pressure.allowed).toBe(false);
    expect(pressure.effectiveMaxConcurrentRuns).toBe(2);
    expect(pressure.reasons.join(" | ")).toContain(
      "runner at max concurrency (2/2)",
    );

    const emergency = evaluateCapacity(
      {
        ...healthy,
        dependencies: [
          { name: "postgresql", status: "unavailable", detail: "in recovery" },
        ],
      },
      DEFAULT_CAPACITY_POLICY,
      request,
    );
    expect(emergency.stage).toBe("emergency");
    expect(emergency.allowed).toBe(false);
    expect(emergency.effectiveMaxConcurrentRuns).toBe(0);
    expect(emergency.stageReasons.join(" | ")).toContain(
      "dependency unavailable: postgresql",
    );
    expect(emergency.reasons.join(" | ")).toContain(
      "capacity stage emergency",
    );

    const recovery = evaluateCapacity(
      healthy,
      DEFAULT_CAPACITY_POLICY,
      request,
      { previousStage: "recovery" },
    );
    expect(recovery.stage).toBe("recovery");
    expect(recovery.effectiveMaxConcurrentRuns).toBe(1);
    expect(recovery.allowed).toBe(true);
  });

  test("runner selection uses persisted stage and excludes emergency runners", () => {
    const now = new Date("2026-12-17T12:00:00.000Z");
    const candidate = (
      overrides: Partial<RunnerSelectionCandidate> = {},
    ): RunnerSelectionCandidate => ({
      id: "runner-a",
      name: "Runner A",
      kind: "dedicated",
      profile: "standard",
      host: "host-1",
      workspaceRoot: "/srv/runner-a",
      capabilities: { tasks: ["explore"] },
      measurementLimits: [],
      margins: { ...DEFAULT_CAPACITY_POLICY },
      snapshot: { ...healthy, id: "runner-a", measuredAt: now.toISOString() },
      lastSeen: now.toISOString(),
      requiresReconciliation: false,
      activeReservations: [],
      ...overrides,
    });
    const run = {
      projectId: "project-1",
      task: "explore" as const,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    };

    const recovery = selectRunnerForRun({
      run,
      now,
      candidates: [
        candidate({
          id: "runner-recovery",
          stage: "recovery",
          snapshot: {
            ...healthy,
            id: "runner-recovery",
            activeRuns: 1,
            measuredAt: now.toISOString(),
          },
        }),
        candidate({
          id: "runner-emergency",
          stage: "emergency",
          snapshot: {
            ...healthy,
            id: "runner-emergency",
            dependencies: [
              {
                name: "postgresql",
                status: "unavailable",
                detail: "in recovery",
              },
            ],
            measuredAt: now.toISOString(),
          },
        }),
      ],
    });
    expect(recovery.selectedRunnerId).toBeNull();
    const recoveryEval = recovery.evaluations.find(
      (entry) => entry.runnerId === "runner-recovery",
    )!;
    expect(recoveryEval.assessment?.stage).toBe("recovery");
    expect(recoveryEval.reasons.join(" | ")).toContain(
      "runner at max concurrency (1/1)",
    );
    const emergencyEval = recovery.evaluations.find(
      (entry) => entry.runnerId === "runner-emergency",
    )!;
    expect(emergencyEval.assessment?.stage).toBe("emergency");
    expect(emergencyEval.reasons.join(" | ")).toContain(
      "capacity stage emergency",
    );
  });
});
