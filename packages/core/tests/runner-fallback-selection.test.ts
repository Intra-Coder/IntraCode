import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  classifyTicket,
  selectRunnerFallbackExecution,
  type RunnerSelectionCandidate,
  type RunnerSnapshot,
} from "../index";

const now = new Date("2026-12-18T18:00:00.000Z");

const baseSnapshot: RunnerSnapshot = {
  id: "runner-b",
  name: "Runner B",
  kind: "dedicated",
  host: "host-b",
  workspaceRoot: "/srv/runner-b",
  totalDiskMb: 100_000,
  freeDiskMb: 60_000,
  totalMemoryMb: 32_768,
  availableMemoryMb: 16_384,
  swapUsedMb: 0,
  cpuCount: 8,
  load1: 1,
  load5: 1,
  load15: 1,
  activeRuns: 0,
  measuredAt: "2026-12-18T17:59:55.000Z",
};

function candidate(
  overrides: Omit<Partial<RunnerSelectionCandidate>, "snapshot"> & {
    snapshot?: Partial<RunnerSnapshot>;
  } = {},
): RunnerSelectionCandidate {
  const { snapshot, ...rest } = overrides;
  const id = overrides.id ?? "runner-b";
  return {
    id,
    name: id,
    kind: "dedicated",
    profile: "standard",
    host: `host-${id}`,
    workspaceRoot: `/srv/${id}`,
    capabilities: { tasks: ["explore"] },
    measurementLimits: [],
    margins: { ...DEFAULT_CAPACITY_POLICY },
    snapshot: {
      ...baseSnapshot,
      id,
      name: id,
      host: `host-${id}`,
      workspaceRoot: `/srv/${id}`,
      ...snapshot,
    },
    lastSeen: "2026-12-18T17:59:55.000Z",
    requiresReconciliation: false,
    activeReservations: [],
    ...rest,
  };
}

const classification = classifyTicket({
  title: "Corrigir texto do README",
  body: "Ajuste simples de redação",
});

const baseSelection = {
  task: "explore" as const,
  catalog: ["alpha/model-one", "alpha/model-two"],
  classification,
  modelTier: "economy" as const,
  explicitModelTier: false,
  attempted: ["alpha/model-one#low"],
  policy: {
    autonomy: 0,
    allowedModels: ["alpha/model-one#low", "alpha/model-two#low"],
    allowedRunnerProfiles: ["standard"],
    forbiddenModels: ["alpha/model-two"],
    maxAttempts: 3,
  },
};

const fallback = {
  cause: "runner-saturation" as const,
  previous: {
    runnerId: "runner-a",
    harness: "opencode",
    provider: "alpha",
    model: "model-one",
    effort: "low" as const,
    spec: "alpha/model-one#low",
  },
};

function input(candidates: RunnerSelectionCandidate[]) {
  return {
    run: {
      projectId: "project-1",
      task: "explore" as const,
      requirements: { diskMb: 100, memoryMb: 100, cpuCores: 0.1 },
    },
    candidates,
    policy: baseSelection.policy,
    now,
    excludedRunnerId: "runner-a",
    selection: baseSelection,
    fallback,
  };
}

describe("runner saturation fallback selection", () => {
  test("deterministically chooses another eligible Runner preserving model, effort and policy", () => {
    const result = selectRunnerFallbackExecution(
      input([
        candidate({ id: "runner-a" }),
        candidate({ id: "runner-b" }),
        candidate({ id: "runner-c" }),
        candidate({
          id: "runner-stale",
          lastSeen: "2026-12-18T17:50:00.000Z",
        }),
        candidate({
          id: "runner-tight",
          snapshot: { freeDiskMb: 100 },
        }),
        candidate({ id: "runner-wrong-profile", profile: "custom" }),
      ]),
    );

    expect(result.decision.choice).not.toBeNull();
    expect(result.decision.choice?.runnerId).toBe("runner-b");
    expect(result.decision.choice?.spec).toBe("alpha/model-one#low");
    expect(result.decision.choice?.provider).toBe("alpha");
    expect(result.decision.choice?.model).toBe("model-one");
    expect(result.decision.choice?.effort).toBe("low");
    expect(result.decision.fallback).toMatchObject({
      cause: "runner-saturation",
      outcome: "selected",
      changedDimensions: ["runner"],
      blockedReason: null,
    });
    expect(
      result.decision.alternatives.map((entry) => ({
        runnerId: entry.runnerId,
        selected: entry.selected,
      })),
    ).toEqual([
      { runnerId: "runner-b", selected: true },
      { runnerId: "runner-c", selected: false },
    ]);
    expect(result.decision.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "fallback cause runner-saturation must change one of runner",
    );
    expect(result.decision.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "heartbeat stale",
    );
    expect(result.decision.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "insufficient disk",
    );
    expect(result.decision.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "runner profile not allowed by policy",
    );
    expect(result.decision.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "forbidden by policy",
    );
    const alternativeC = result.decision.alternatives.find(
      (entry) => entry.runnerId === "runner-c",
    );
    expect(alternativeC).toBeDefined();
    expect(alternativeC!.reasons.join(" ")).toContain("runner runner-c");
    expect(alternativeC!.reasons.join(" ")).not.toContain(
      "runner runner-b selected",
    );
  });

  test("blocks cleanly when no other Runner is eligible", () => {
    const result = selectRunnerFallbackExecution(
      input([
        candidate({ id: "runner-a" }),
        candidate({
          id: "runner-stale",
          lastSeen: "2026-12-18T17:50:00.000Z",
        }),
        candidate({
          id: "runner-tight",
          snapshot: { freeDiskMb: 100 },
        }),
      ]),
    );

    expect(result.decision.choice).toBeNull();
    expect(result.decision.alternatives).toEqual([]);
    expect(result.decision.fallback).toMatchObject({
      cause: "runner-saturation",
      outcome: "blocked",
      blockedReason: "no-eligible-alternative",
    });
    const reasons = result.decision.reasons.join(" ");
    expect(reasons).toContain(
      "fallback cause runner-saturation must change one of runner",
    );
    expect(reasons).toContain("heartbeat stale");
    expect(reasons).toContain("insufficient disk");
  });
});
