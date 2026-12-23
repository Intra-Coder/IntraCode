import { describe, expect, test } from "bun:test";
import {
  eligibleModels,
  evaluateOrphanReassignment,
  manifestReportShowsUnpersistedWork,
  resolveReassignmentPolicy,
  validateReassignmentPolicy,
  type RunnerManifestReport,
} from "../index";

const report = (
  overrides: Partial<RunnerManifestReport> = {},
): RunnerManifestReport => ({
  runId: "run-1",
  phase: "running",
  synced: false,
  fencingToken: 1,
  outcomeStatus: null,
  runtimeAvailable: false,
  worktreePresent: false,
  deliveryPersisted: false,
  recoveryChecksum: null,
  updatedAt: "2026-12-18T12:00:00.000Z",
  ...overrides,
});

const activeRun = (
  overrides: Partial<{
    status: "queued" | "assigned" | "running" | "blocked";
    assignedRunner: string | null;
    fencingToken: number;
    reassignmentsCount: number;
  }> = {},
) => ({
  id: "run-1",
  status: overrides.status ?? "running",
  assignedRunner:
    overrides.assignedRunner === undefined
      ? "runner-a"
      : overrides.assignedRunner,
  fencingToken: overrides.fencingToken ?? 1,
  reassignmentsCount: overrides.reassignmentsCount ?? 0,
});

describe("reassignment policy", () => {
  test("is disabled by default and accepts an explicit bounded policy", () => {
    expect(resolveReassignmentPolicy({})).toEqual({
      enabled: false,
      maxReassignments: null,
    });
    expect(
      validateReassignmentPolicy({ reassignment: { enabled: true } }),
    ).toEqual([]);
    expect(
      resolveReassignmentPolicy({
        reassignment: { enabled: true, maxReassignments: 2 },
      }),
    ).toEqual({ enabled: true, maxReassignments: 2 });
    expect(
      validateReassignmentPolicy({
        reassignment: { enabled: true, maxReassignments: 2 },
      }),
    ).toEqual([]);
  });

  test("rejects malformed policy values", () => {
    expect(
      validateReassignmentPolicy({ reassignment: true }),
    ).not.toEqual([]);
    expect(
      validateReassignmentPolicy({ reassignment: { enabled: "yes" } }),
    ).not.toEqual([]);
    expect(
      validateReassignmentPolicy({
        reassignment: { enabled: true, maxReassignments: 0 },
      }),
    ).not.toEqual([]);
    expect(
      validateReassignmentPolicy({
        reassignment: { enabled: true, maxReassignments: 1.5 },
      }),
    ).not.toEqual([]);
    expect(
      validateReassignmentPolicy({
        reassignment: { enabled: true, unknown: true },
      }),
    ).not.toEqual([]);
    expect(
      resolveReassignmentPolicy({
        reassignment: { enabled: "yes", maxReassignments: -1 },
      }),
    ).toEqual({ enabled: false, maxReassignments: null });
  });

  test("model eligibility accepts valid reassignment policy and rejects invalid values", () => {
    const allowedModels = [
      "opencode-go/deepseek-v4.1-flash-fast#low",
    ];
    expect(
      eligibleModels(
        "economy",
        ["opencode-go/deepseek-v4.1-flash-fast"],
        {
          autonomy: 0,
          allowedModels,
          reassignment: { enabled: true, maxReassignments: 2 },
        },
      ),
    ).toHaveLength(1);
    expect(
      eligibleModels(
        "economy",
        ["opencode-go/deepseek-v4.1-flash-fast"],
        {
          autonomy: 0,
          allowedModels,
          reassignment: { enabled: "yes" },
        },
      ),
    ).toHaveLength(0);
  });

  test("model eligibility accepts retention and allowForcePush policy and validates them", () => {
    const allowedModels = ["opencode-go/deepseek-v4.1-flash-fast#low"];
    const available = ["opencode-go/deepseek-v4.1-flash-fast"];
    expect(
      eligibleModels("economy", available, {
        autonomy: 0,
        allowedModels,
        retention: { ttlSeconds: { artifact: 120, "recovery-copy": 60 } },
        allowForcePush: true,
      }),
    ).toHaveLength(1);
    expect(
      eligibleModels("economy", available, {
        autonomy: 0,
        allowedModels,
        retention: { ttlSeconds: { artifact: -1 } },
      }),
    ).toHaveLength(0);
    expect(
      eligibleModels("economy", available, {
        autonomy: 0,
        allowedModels,
        allowForcePush: "yes",
      }),
    ).toHaveLength(0);
  });
});

describe("orphan run reassignment planning", () => {
  test("reassigns a lost-holder run from persisted context when policy permits", () => {
    const decision = evaluateOrphanReassignment({
      run: activeRun(),
      policy: { reassignment: { enabled: true } },
      holderLostReason: "runner-absent",
      context: { available: true, checksum: "a".repeat(64) },
    });
    expect(decision).toEqual({
      action: "reassign",
      reason: "runner-absent",
      contextChecksum: "a".repeat(64),
      previousRunnerId: "runner-a",
      previousFencingToken: 1,
    });
  });

  test("does not reassign without policy permission or without a lost holder", () => {
    expect(
      evaluateOrphanReassignment({
        run: activeRun(),
        policy: {},
        holderLostReason: "runner-absent",
        context: { available: true, checksum: "a".repeat(64) },
      }),
    ).toEqual({ action: "skip", reason: "policy-disabled" });
    expect(
      evaluateOrphanReassignment({
        run: activeRun(),
        policy: { reassignment: { enabled: true } },
        holderLostReason: null,
        context: { available: true, checksum: "a".repeat(64) },
      }),
    ).toEqual({ action: "skip", reason: "holder-not-lost" });
    expect(
      evaluateOrphanReassignment({
        run: activeRun({ status: "queued" }),
        policy: { reassignment: { enabled: true } },
        holderLostReason: "runner-absent",
        context: { available: true, checksum: "a".repeat(64) },
      }),
    ).toEqual({ action: "skip", reason: "run-not-active" });
  });

  test("blocks for recovery when the persisted context is unavailable", () => {
    const decision = evaluateOrphanReassignment({
      run: activeRun(),
      policy: { reassignment: { enabled: true } },
      holderLostReason: "runner-absent",
      context: { available: false, reason: "corrupt" },
    });
    expect(decision).toMatchObject({
      action: "block",
      reason: "context-unavailable",
      contextReason: "corrupt",
    });
    if (decision.action !== "block") throw new Error("expected block");
    expect(decision.error).toContain("reassignment blocked");
    expect(decision.error).not.toContain("corrupt; secret");
  });

  test("blocks for recovery when reconciled local proofs show unpersisted work", () => {
    const decision = evaluateOrphanReassignment({
      run: activeRun(),
      policy: { reassignment: { enabled: true } },
      holderLostReason: "runner-absent",
      context: { available: true, checksum: "b".repeat(64) },
      manifestReport: report({
        worktreePresent: true,
        runtimeAvailable: true,
        deliveryPersisted: false,
      }),
    });
    expect(decision).toMatchObject({
      action: "block",
      reason: "unpersisted-work",
    });
    if (decision.action !== "block") throw new Error("expected block");
    expect(decision.error).toContain("preserved for recovery");
  });

  test("allows reassignment when the old holder report proves no local worktree", () => {
    const decision = evaluateOrphanReassignment({
      run: activeRun(),
      policy: { reassignment: { enabled: true } },
      holderLostReason: "runner-absent",
      context: { available: true, checksum: "c".repeat(64) },
      manifestReport: report({
        runtimeAvailable: false,
        worktreePresent: false,
        deliveryPersisted: false,
      }),
    });
    expect(decision.action).toBe("reassign");
  });

  test("respects the configured reassignment limit", () => {
    const decision = evaluateOrphanReassignment({
      run: activeRun({ reassignmentsCount: 2 }),
      policy: { reassignment: { enabled: true, maxReassignments: 2 } },
      holderLostReason: "capacity-reservation-expired",
      context: { available: true, checksum: "d".repeat(64) },
    });
    expect(decision).toMatchObject({
      action: "block",
      reason: "reassignment-limit",
    });
  });

  test("never reassigns an active run whose delivery is already persisted", () => {
    const decision = evaluateOrphanReassignment({
      run: activeRun(),
      policy: { reassignment: { enabled: true } },
      holderLostReason: "runner-absent",
      context: { available: true, checksum: "e".repeat(64) },
      hasPersistedDelivery: true,
    });
    expect(decision).toEqual({
      action: "skip",
      reason: "delivery-persisted",
    });
  });
});

describe("manifest proofs of unpersisted work", () => {
  test("flags present worktrees, recovery copies, local outcomes and non-persisted phases", () => {
    expect(manifestReportShowsUnpersistedWork(null)).toBeFalse();
    expect(manifestReportShowsUnpersistedWork(report())).toBeFalse();
    expect(
      manifestReportShowsUnpersistedWork(report({ worktreePresent: true })),
    ).toBeTrue();
    expect(
      manifestReportShowsUnpersistedWork(
        report({ recoveryChecksum: "f".repeat(64) }),
      ),
    ).toBeTrue();
    expect(
      manifestReportShowsUnpersistedWork(
        report({ outcomeStatus: "succeeded" }),
      ),
    ).toBeTrue();
    for (const phase of [
      "delivered",
      "cleanup-deferred",
      "cleaned",
      "failed",
    ] as const) {
      expect(
        manifestReportShowsUnpersistedWork(report({ phase })),
      ).toBeTrue();
    }
    expect(
      manifestReportShowsUnpersistedWork(
        report({ phase: "allocated", runtimeAvailable: true }),
      ),
    ).toBeFalse();
  });
});
