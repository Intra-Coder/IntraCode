import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  MAINTENANCE_BLOCK_REASONS,
  MAINTENANCE_TASKS,
  buildMaintenanceLimitState,
  evaluateMaintenanceAdmission,
  evaluateMaintenanceLimits,
  formatMaintenanceBlockedRunLine,
  formatMaintenanceLimitLine,
  isMaintenanceTask,
  maintenanceBudgetFacts,
  maintenanceCapacityFacts,
  selectRunnerForRun,
  validateMaintenanceLimitsInput,
  type CapacityReservation,
  type RunnerSelectionCandidate,
} from "../index";

describe("maintenance dedicated limits domain", () => {
  test("classifies Retro and Ratchet as maintenance tasks", () => {
    expect(MAINTENANCE_TASKS).toEqual(["retro", "ratchet"]);
    expect(isMaintenanceTask("retro")).toBe(true);
    expect(isMaintenanceTask("ratchet")).toBe(true);
    for (const task of [
      "explore",
      "decompose",
      "implement",
      "automated-review",
      "rework",
      "integration-validation",
    ]) {
      expect(isMaintenanceTask(task)).toBe(false);
    }
    expect(isMaintenanceTask("unknown")).toBe(false);
    expect(isMaintenanceTask(null)).toBe(false);
  });

  test("validates dedicated budget and capacity limits without secrets", () => {
    const full = validateMaintenanceLimitsInput({
      projectId: " exemplo ",
      budgetUsd: 1.23456789,
      maxConcurrentRuns: 2,
    });
    expect(full.ok).toBe(true);
    if (full.ok) {
      expect(full.value).toEqual({
        projectId: "exemplo",
        budgetUsd: 1.234568,
        maxConcurrentRuns: 2,
      });
    }

    const partial = validateMaintenanceLimitsInput({
      projectId: "exemplo",
      maxConcurrentRuns: 0,
    });
    expect(partial.ok).toBe(true);
    if (partial.ok) {
      expect(partial.value).toEqual({
        projectId: "exemplo",
        maxConcurrentRuns: 0,
      });
    }

    const invalid = validateMaintenanceLimitsInput({
      projectId: "has space",
      budgetUsd: -1,
      maxConcurrentRuns: 1.5,
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      const message = invalid.errors.join("; ");
      expect(message).toContain("projectId");
      expect(message).toContain("budgetUsd");
      expect(message).toContain("maxConcurrentRuns");
    }

    const empty = validateMaintenanceLimitsInput({ projectId: "exemplo" });
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.errors.join("; ")).toContain(
        "budgetUsd or maxConcurrentRuns",
      );
    }

    const nonFinite = validateMaintenanceLimitsInput({
      projectId: "exemplo",
      budgetUsd: Number.POSITIVE_INFINITY,
    });
    expect(nonFinite.ok).toBe(false);

    const secret = validateMaintenanceLimitsInput(
      { projectId: "exemplo", budgetUsd: 1 },
      ["exemplo"],
    );
    expect(secret.ok).toBe(false);
  });

  test("builds budget and capacity facts independently from the main operation", () => {
    expect(
      maintenanceBudgetFacts("exemplo", { limitUsd: 1, reservedUsd: 0.25 }),
    ).toEqual({
      configured: true,
      projectId: "exemplo",
      scope: "maintenance",
      scopeId: "exemplo",
      limitUsd: 1,
      reservedUsd: 0.25,
      remainingUsd: 0.75,
    });
    expect(maintenanceBudgetFacts("exemplo", null)).toEqual({
      configured: false,
      projectId: "exemplo",
      scope: "maintenance",
      scopeId: "exemplo",
      limitUsd: null,
      reservedUsd: 0,
      remainingUsd: null,
    });
    expect(
      maintenanceCapacityFacts("exemplo", { maxConcurrentRuns: 2 }, 1),
    ).toEqual({
      configured: true,
      projectId: "exemplo",
      maxConcurrentRuns: 2,
      activeRuns: 1,
      remainingRuns: 1,
    });
    expect(maintenanceCapacityFacts("exemplo", null, 0)).toEqual({
      configured: false,
      projectId: "exemplo",
      maxConcurrentRuns: null,
      activeRuns: 0,
      remainingRuns: null,
    });
  });

  test("admits maintenance only inside configured budget and capacity", () => {
    expect(MAINTENANCE_BLOCK_REASONS).toEqual([
      "maintenance-budget-exhausted",
      "maintenance-budget-insufficient",
      "maintenance-capacity-exhausted",
      "maintenance-budget-unconfigured",
      "maintenance-capacity-unconfigured",
    ]);

    const nonMaintenance = evaluateMaintenanceAdmission({
      task: "explore",
      projectId: "exemplo",
    });
    expect(nonMaintenance).toMatchObject({
      task: "explore",
      maintenance: false,
      allowed: true,
      reason: "allowed",
      message: null,
    });

    const allowed = evaluateMaintenanceAdmission({
      task: "retro",
      projectId: "exemplo",
      budget: { limitUsd: 1, reservedUsd: 0.25 },
      capacity: { maxConcurrentRuns: 2 },
      activeMaintenanceRuns: 1,
    });
    expect(allowed).toMatchObject({
      task: "retro",
      maintenance: true,
      allowed: true,
      reason: "allowed",
      message: null,
    });
    expect(allowed.budget).toMatchObject({
      configured: true,
      limitUsd: 1,
      reservedUsd: 0.25,
      remainingUsd: 0.75,
    });
    expect(allowed.capacity).toMatchObject({
      configured: true,
      maxConcurrentRuns: 2,
      activeRuns: 1,
      remainingRuns: 1,
    });

    const unconfiguredBudget = evaluateMaintenanceAdmission({
      task: "ratchet",
      projectId: "exemplo",
      budget: null,
      capacity: { maxConcurrentRuns: 1 },
      activeMaintenanceRuns: 0,
    });
    expect(unconfiguredBudget.allowed).toBe(false);
    expect(unconfiguredBudget.reason).toBe(
      "maintenance-budget-unconfigured",
    );
    expect(unconfiguredBudget.message).toContain("exemplo");

    const exhaustedBudget = evaluateMaintenanceAdmission({
      task: "retro",
      projectId: "exemplo",
      budget: { limitUsd: 1, reservedUsd: 1 },
      capacity: { maxConcurrentRuns: 2 },
      activeMaintenanceRuns: 0,
    });
    expect(exhaustedBudget.allowed).toBe(false);
    expect(exhaustedBudget.reason).toBe("maintenance-budget-exhausted");
    expect(exhaustedBudget.message).toContain("maintenance budget exhausted");
    expect(exhaustedBudget.message).toContain("exemplo");

    const zeroBudget = evaluateMaintenanceAdmission({
      task: "retro",
      projectId: "exemplo",
      budget: { limitUsd: 0, reservedUsd: 0 },
      capacity: { maxConcurrentRuns: 2 },
      activeMaintenanceRuns: 0,
    });
    expect(zeroBudget.allowed).toBe(false);
    expect(zeroBudget.reason).toBe("maintenance-budget-exhausted");

    const unconfiguredCapacity = evaluateMaintenanceAdmission({
      task: "retro",
      projectId: "exemplo",
      budget: { limitUsd: 1, reservedUsd: 0 },
      capacity: null,
      activeMaintenanceRuns: 0,
    });
    expect(unconfiguredCapacity.allowed).toBe(false);
    expect(unconfiguredCapacity.reason).toBe(
      "maintenance-capacity-unconfigured",
    );

    const exhaustedCapacity = evaluateMaintenanceAdmission({
      task: "ratchet",
      projectId: "exemplo",
      budget: { limitUsd: 1, reservedUsd: 0 },
      capacity: { maxConcurrentRuns: 1 },
      activeMaintenanceRuns: 1,
    });
    expect(exhaustedCapacity.allowed).toBe(false);
    expect(exhaustedCapacity.reason).toBe("maintenance-capacity-exhausted");
    expect(exhaustedCapacity.message).toContain(
      "maintenance capacity exhausted",
    );
    expect(exhaustedCapacity.message).toContain("1/1");

    const zeroCapacity = evaluateMaintenanceAdmission({
      task: "ratchet",
      projectId: "exemplo",
      budget: { limitUsd: 1, reservedUsd: 0 },
      capacity: { maxConcurrentRuns: 0 },
      activeMaintenanceRuns: 0,
    });
    expect(zeroCapacity.allowed).toBe(false);
    expect(zeroCapacity.reason).toBe("maintenance-capacity-exhausted");

    const both = evaluateMaintenanceLimits({
      projectId: "exemplo",
      budget: { limitUsd: 1, reservedUsd: 1 },
      capacity: { maxConcurrentRuns: 1 },
      activeMaintenanceRuns: 1,
    });
    expect(both.allowed).toBe(false);
    expect(both.reason).toBe("maintenance-budget-exhausted");
    expect(
      buildMaintenanceLimitState({
        projectId: "exemplo",
        budget: { limitUsd: 1, reservedUsd: 0.1 },
        capacity: { maxConcurrentRuns: 1 },
        activeMaintenanceRuns: 0,
      }),
    ).toMatchObject({
      projectId: "exemplo",
      allowed: true,
      reason: "allowed",
    });
  });

  test("main operation and maintenance project concurrency do not block each other in runner selection", () => {
    const now = new Date("2026-12-18T18:00:00.000Z");
    const reservation = (
      overrides: Partial<CapacityReservation>,
    ): CapacityReservation => ({
      id: "reservation-1",
      runId: "run-other",
      runnerId: "runner-a",
      projectId: "project-1",
      task: "explore",
      diskMb: 100,
      memoryMb: 100,
      cpuCores: 0.1,
      state: "active",
      acquiredAt: "2026-12-18T17:59:00.000Z",
      expiresAt: "2026-12-18T18:02:00.000Z",
      version: 1,
      ttlMs: 60_000,
      expiredAt: null,
      releasedAt: null,
      fencingToken: 1,
      ...overrides,
    });
    const candidate = (
      activeReservations: CapacityReservation[],
    ): RunnerSelectionCandidate => ({
      id: "runner-a",
      name: "Runner A",
      kind: "dedicated",
      profile: "standard",
      host: "host-1",
      workspaceRoot: "/srv/runner-a",
      capabilities: { tasks: ["explore", "retro"] },
      measurementLimits: [],
      margins: { ...DEFAULT_CAPACITY_POLICY, maxConcurrentRuns: 4 },
      snapshot: {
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
        cpuCount: 8,
        load1: 0,
        load5: 0,
        load15: 0,
        activeRuns: 0,
        measuredAt: "2026-12-18T17:59:55.000Z",
      },
      lastSeen: "2026-12-18T17:59:55.000Z",
      requiresReconciliation: false,
      activeReservations,
    });
    const policy = { maxConcurrentRuns: 1 };

    const mainSelection = selectRunnerForRun({
      run: {
        projectId: "project-1",
        task: "explore",
        requirements: { diskMb: 100, memoryMb: 100, cpuCores: 0.1 },
      },
      candidates: [
        candidate([reservation({ task: "retro", runId: "run-maintenance" })]),
      ],
      policy,
      now,
    });
    expect(mainSelection.selectedRunnerId).toBe("runner-a");
    expect(mainSelection.reasons).not.toContain(
      "project concurrency limit reached (1/1)",
    );

    const maintenanceSelection = selectRunnerForRun({
      run: {
        projectId: "project-1",
        task: "retro",
        requirements: { diskMb: 100, memoryMb: 100, cpuCores: 0.1 },
      },
      candidates: [
        candidate([reservation({ task: "explore", runId: "run-main" })]),
      ],
      policy,
      now,
    });
    expect(maintenanceSelection.selectedRunnerId).toBe("runner-a");
    expect(maintenanceSelection.reasons).not.toContain(
      "project concurrency limit reached (1/1)",
    );
  });

  test("formats dedicated limits and blocked runs for CLI and API", () => {
    const line = formatMaintenanceLimitLine({
      projectId: "exemplo",
      allowed: false,
      reason: "maintenance-capacity-exhausted",
      message: "maintenance capacity exhausted for project:exemplo (1/1)",
      budget: maintenanceBudgetFacts("exemplo", {
        limitUsd: 1,
        reservedUsd: 0.25,
      }),
      capacity: maintenanceCapacityFacts(
        "exemplo",
        { maxConcurrentRuns: 1 },
        1,
      ),
    });
    expect(line).toContain("exemplo");
    expect(line).toContain("$1");
    expect(line).toContain("$0.25");
    expect(line).toContain("1/1");
    expect(line).toContain("maintenance-capacity-exhausted");

    const blocked = formatMaintenanceBlockedRunLine({
      id: "11111111-1111-4111-8111-111111111111",
      projectId: "exemplo",
      task: "ratchet",
      ticketRef: "RATCHET-1",
      status: "blocked",
      reason: "maintenance-budget-exhausted",
      error: "maintenance budget exhausted for project:exemplo",
    });
    expect(blocked).toContain("11111111");
    expect(blocked).toContain("ratchet");
    expect(blocked).toContain("maintenance-budget-exhausted");
  });
});
