import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  DEFAULT_HEARTBEAT_TTL_MS,
  admitBatch,
  evaluateCapacity,
  evaluateHeartbeatHealth,
  parseRunnerHeartbeat,
  parseRunnerRegistration,
  unavailableSignals,
  type RunnerRegistration,
  type RunnerSnapshot,
} from "../index";

const baseRegistration = {
  id: "runner-ext",
  name: "External Runner",
  kind: "temporary",
  profile: "external-ci",
  host: "build-01",
  workspaceRoot: "/srv/factory/runtime",
  capabilities: { tasks: ["explore", "decompose"] },
  measurementLimits: ["memory", "swap"],
  margins: {
    minFreeDiskMb: 2048,
    minFreeMemoryMb: 512,
    maxLoadPerCpu: 1,
    maxConcurrentRuns: 2,
    diskReserveMb: 1024,
    memoryReserveMb: 256,
  },
};

describe("runner registration", () => {
  test("accepts kind, profile, capabilities, measurement limits and margins", () => {
    const result = parseRunnerRegistration(baseRegistration);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(baseRegistration as RunnerRegistration);
  });

  test("defaults margins and measurement limits when omitted", () => {
    const { margins: _margins, measurementLimits: _limits, ...minimal } =
      baseRegistration;
    const result = parseRunnerRegistration(minimal);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.margins).toEqual(DEFAULT_CAPACITY_POLICY);
    expect(result.value.measurementLimits).toEqual([]);
  });

  test("rejects unsupported kind, tasks, signals and invalid margins", () => {
    const result = parseRunnerRegistration({
      ...baseRegistration,
      kind: "shared",
      capabilities: { tasks: ["explore", "deploy"] },
      measurementLimits: ["memory", "gpu"],
      margins: { ...baseRegistration.margins, maxConcurrentRuns: 0, diskReserveMb: -1, unknown: 1 },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" | ")).toContain("kind must be one of");
    expect(result.errors.join(" | ")).toContain("unsupported task: deploy");
    expect(result.errors.join(" | ")).toContain("unsupported signal: gpu");
    expect(result.errors.join(" | ")).toContain("maxConcurrentRuns");
    expect(result.errors.join(" | ")).toContain("diskReserveMb");
    expect(result.errors.join(" | ")).toContain("unsupported key: unknown");
  });
});

describe("heartbeat health", () => {
  const now = new Date("2026-12-17T12:00:00.000Z");

  test("is healthy within the heartbeat ttl", () => {
    expect(
      evaluateHeartbeatHealth("2026-12-17T11:59:55.000Z", now, 15_000),
    ).toEqual({ status: "healthy", ageMs: 5_000, ttlMs: 15_000 });
  });

  test("becomes stale after the heartbeat ttl", () => {
    expect(
      evaluateHeartbeatHealth("2026-12-17T11:59:44.000Z", now, 15_000),
    ).toEqual({ status: "stale", ageMs: 16_000, ttlMs: 15_000 });
  });

  test("treats a runner without heartbeat as stale", () => {
    expect(evaluateHeartbeatHealth(null, now)).toEqual({
      status: "stale",
      ageMs: null,
      ttlMs: DEFAULT_HEARTBEAT_TTL_MS,
    });
    expect(evaluateHeartbeatHealth("not-a-date", now)).toEqual({
      status: "stale",
      ageMs: null,
      ttlMs: DEFAULT_HEARTBEAT_TTL_MS,
    });
  });
});

const baseHeartbeat = {
  id: "runner-ext",
  name: "External Runner",
  kind: "temporary",
  host: "build-01",
  workspaceRoot: "/srv/factory/runtime",
  totalDiskMb: 10_000,
  freeDiskMb: 8_000,
  totalMemoryMb: 8_192,
  availableMemoryMb: 4_096,
  swapUsedMb: 10,
  swapTotalMb: 1_024,
  cpuCount: 4,
  load1: 0.2,
  load5: 0.4,
  load15: 0.5,
  activeRuns: 1,
  measuredAt: "2026-12-17T12:00:00.000Z",
  stage: "attention",
  pending: 1,
  cpuUsagePercent: 35,
  memoryPressure: "normal",
  diskTrendMbPerHour: -120,
  networkRxBytes: 1_000,
  networkTxBytes: 2_000,
  power: { source: "ac" },
  temperatureCelsius: 42,
  dependencies: [{ name: "git", status: "ok" }],
  activeProcesses: 120,
  unmeasuredSignals: ["temperature"],
  pendingResources: {
    totalCount: 1,
    ownedCount: 1,
    unknownCount: 0,
    approximateBytes: 10,
    oldestAgeSeconds: 5,
    byKind: [],
    generatedAt: "2026-12-17T12:00:00.000Z",
  },
};

describe("heartbeat contract", () => {
  test("accepts expanded metrics, stage, active runs, pending resources, timestamp and unmeasured signals", () => {
    const result = parseRunnerHeartbeat(baseHeartbeat);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(baseHeartbeat as never);
  });

  test("requires identity, active runs and measured timestamp", () => {
    const result = parseRunnerHeartbeat({
      id: "",
      workspaceRoot: "",
      measuredAt: "not-a-date",
      activeRuns: -1,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const joined = result.errors.join(" | ");
    expect(joined).toContain("id is required");
    expect(joined).toContain("workspaceRoot is required");
    expect(joined).toContain("measuredAt");
    expect(joined).toContain("activeRuns");
  });

  test("rejects unknown declared unmeasured signals", () => {
    const result = parseRunnerHeartbeat({
      ...baseHeartbeat,
      unmeasuredSignals: ["memory", "gpu"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join(" | ")).toContain("unsupported signal: gpu");
  });

  test("drops malformed optional metrics instead of fabricating them", () => {
    const result = parseRunnerHeartbeat({
      ...baseHeartbeat,
      cpuUsagePercent: 300,
      memoryPressure: "melted",
      networkRxBytes: -1,
      power: { source: "solar" },
      temperatureCelsius: "hot",
      dependencies: [{ name: "git", status: "ok" }, { name: "", status: "ok" }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.cpuUsagePercent).toBeUndefined();
    expect(result.value.memoryPressure).toBeUndefined();
    expect(result.value.networkRxBytes).toBeUndefined();
    expect(result.value.power).toBeUndefined();
    expect(result.value.temperatureCelsius).toBeUndefined();
    expect(result.value.dependencies).toEqual([{ name: "git", status: "ok" }]);
  });

  test("drops a pending-resource summary whose byKind entry is malformed", () => {
    const validKind = {
      kind: "worktree" as const,
      count: 1,
      ownedCount: 1,
      unknownCount: 0,
      approximateBytes: 42,
      oldestAgeSeconds: 3,
    };
    const malformed = parseRunnerHeartbeat({
      ...baseHeartbeat,
      pendingResources: {
        ...baseHeartbeat.pendingResources,
        byKind: [null],
      },
    });
    expect(malformed.ok).toBe(true);
    if (!malformed.ok) return;
    expect(malformed.value.pendingResources).toBeUndefined();

    const invalidKind = parseRunnerHeartbeat({
      ...baseHeartbeat,
      pendingResources: {
        ...baseHeartbeat.pendingResources,
        byKind: [{ ...validKind, kind: "unknown-kind" }],
      },
    });
    expect(invalidKind.ok).toBe(true);
    if (!invalidKind.ok) return;
    expect(invalidKind.value.pendingResources).toBeUndefined();

    const valid = parseRunnerHeartbeat({
      ...baseHeartbeat,
      pendingResources: {
        ...baseHeartbeat.pendingResources,
        byKind: [validKind],
      },
    });
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(valid.value.pendingResources?.byKind).toEqual([validKind]);
  });

  test("accepts an explicit recovery verification report", () => {
    const result = parseRunnerHeartbeat({
      ...baseHeartbeat,
      recoveryVerified: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.recoveryVerified).toBe(true);
    const plain = parseRunnerHeartbeat(baseHeartbeat);
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect(plain.value.recoveryVerified).toBeUndefined();
  });

  test("accepts unmeasured baseline signals without fabricating values", () => {
    const {
      availableMemoryMb: _availableMemoryMb,
      swapUsedMb: _swapUsedMb,
      ...heartbeat
    } = baseHeartbeat;
    const result = parseRunnerHeartbeat({
      ...heartbeat,
      unmeasuredSignals: ["memory", "swap"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.availableMemoryMb).toBeUndefined();
    expect(result.value.swapUsedMb).toBeUndefined();
    expect(result.value.unmeasuredSignals).toEqual(["memory", "swap"]);
  });
});

const fullyMeasured: RunnerSnapshot = {
  id: "runner-ext",
  name: "External Runner",
  kind: "dedicated",
  host: "build-01",
  workspaceRoot: "/srv/factory/runtime",
  totalDiskMb: 100_000,
  freeDiskMb: 30_000,
  totalMemoryMb: 16_384,
  availableMemoryMb: 8_192,
  swapUsedMb: 100,
  swapTotalMb: 2_048,
  cpuCount: 8,
  load1: 1,
  load5: 1,
  load15: 1,
  activeRuns: 0,
  measuredAt: "2026-12-17T12:00:00.000Z",
  cpuUsagePercent: 20,
  memoryPressure: "normal",
  diskTrendMbPerHour: -10,
  networkRxBytes: 100,
  networkTxBytes: 200,
  power: { source: "ac", batteryPercent: 90, charging: true },
  temperatureCelsius: 40,
  dependencies: [{ name: "git", status: "ok" }],
  activeProcesses: 100,
};

describe("missing signal policy", () => {
  test("lists declared and absent signals in canonical order", () => {
    expect(unavailableSignals(fullyMeasured)).toEqual([]);
    const {
      temperatureCelsius: _temperature,
      networkRxBytes: _rx,
      networkTxBytes: _tx,
      ...partial
    } = fullyMeasured;
    expect(unavailableSignals(partial, ["memory"])).toEqual([
      "memory",
      "network",
      "temperature",
    ]);
  });

  test("denies admission when a required signal is declared unmeasured", () => {
    const result = evaluateCapacity(
      { ...fullyMeasured, unmeasuredSignals: ["memory"] },
      DEFAULT_CAPACITY_POLICY,
      { diskMb: 1_000, memoryMb: 100, cpuCores: 1 },
    );
    expect(result.allowed).toBe(false);
    expect(result.reasons.join(" ")).toContain("signal not measured: memory");
    expect(result.unavailableSignals).toContain("memory");
    expect(result.stage).toBe("critical");
  });

  test("denies admission when a required measurement is absent instead of treating it as infinite", () => {
    const {
      availableMemoryMb: _availableMemoryMb,
      ...withoutMemory
    } = fullyMeasured;
    const result = evaluateCapacity(
      withoutMemory as RunnerSnapshot,
      DEFAULT_CAPACITY_POLICY,
      { diskMb: 1_000, memoryMb: 100, cpuCores: 1 },
    );
    expect(result.allowed).toBe(false);
    expect(result.reasons.join(" ")).toContain("signal not measured: memory");
    expect(result.stage).toBe("critical");
  });

  test("batch admission never treats an unmeasured required signal as unlimited capacity", () => {
    const result = admitBatch(
      { ...fullyMeasured, unmeasuredSignals: ["disk"] },
      DEFAULT_CAPACITY_POLICY,
      [{ diskMb: 1_000, memoryMb: 100, cpuCores: 1 }],
    );
    expect(result.accepted).toEqual([]);
    expect(result.rejected[0]?.reasons.join(" ")).toContain(
      "signal not measured: disk",
    );
  });
});
