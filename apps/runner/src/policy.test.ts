import { describe, expect, test } from "bun:test";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEFAULT_CLEANUP_POLICY,
  type CleanupPolicy,
  type DeliveryProof,
  type ResourceEntry,
} from "@software-factory/core";
import type { RunnerClient } from "./client";
import { cleanupRunResources } from "./cleanup";
import { createInventoryTracker, scanInventory } from "./inventory";
import {
  cleanupIntervalMsFromEnv,
  cleanupPolicyFromEnv,
  diskPressureActive,
} from "./policy";
import { baseManifest, writePersistedEvidence } from "./test-fixtures";
import { pathResource, writeManifest, type RunManifest } from "./runtime";
import { sweepRunResources } from "./sweep";

const persisted: DeliveryProof = {
  artifactPersisted: true,
  changesPresent: false,
  commitPersisted: false,
  bundlePersisted: false,
};

const basePolicy: CleanupPolicy = {
  ...DEFAULT_CLEANUP_POLICY,
  ttlSeconds: { ...DEFAULT_CLEANUP_POLICY.ttlSeconds, "temp-dir": 60 },
  cacheBudgetBytes: 1024 * 1024,
};

function fixture() {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "sf-policy-")));
  const runtimeRoot = path.join(base, "runtime");
  const runId = crypto.randomUUID();
  const runRoot = path.join(runtimeRoot, "runs", runId);
  mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
  return { base, runtimeRoot, runId, runRoot };
}

function manifestFor(
  runtimeRoot: string,
  runId: string,
  resources: ResourceEntry[],
  options: { projectId?: string; synced?: boolean } = {},
): RunManifest {
  const runRoot = path.join(runtimeRoot, "runs", runId);
  mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
  return writeManifest(
    baseManifest(runtimeRoot, runId, {
      projectId: options.projectId ?? "fixture",
      phase: "delivered",
      synced: options.synced,
      artifacts: writePersistedEvidence(runRoot),
      resources,
    }),
  );
}

describe("runner cleanup policy", () => {
  test("loads TTL per kind, cache budget and disk pressure threshold from env", () => {
    const policy = cleanupPolicyFromEnv({
      FACTORY_TTL_TEMP_DIR_SECONDS: "30",
      FACTORY_TTL_CACHE_SECONDS: "45",
      FACTORY_CACHE_BUDGET_MB: "2",
      FACTORY_CACHE_BUDGETS_MB: JSON.stringify({ fixture: 0.5 }),
      FACTORY_CLEANUP_DISK_PRESSURE_MB: "123",
    });
    expect(policy.ttlSeconds["temp-dir"]).toBe(30);
    expect(policy.ttlSeconds.cache).toBe(45);
    expect(policy.ttlSeconds.worktree).toBe(
      DEFAULT_CLEANUP_POLICY.ttlSeconds.worktree,
    );
    expect(policy.cacheBudgetBytes).toBe(2 * 1024 * 1024);
    expect(policy.cacheBudgetBytesByProject).toEqual({
      fixture: Math.floor(0.5 * 1024 * 1024),
    });
    expect(policy.diskPressureFreeMb).toBe(123);
    expect(cleanupIntervalMsFromEnv({ FACTORY_CLEANUP_INTERVAL_MS: "250" })).toBe(
      250,
    );
    expect(cleanupIntervalMsFromEnv({})).toBe(60_000);

    const fallback = cleanupPolicyFromEnv({
      FACTORY_TTL_CACHE_SECONDS: "-5",
      FACTORY_TTL_TEMP_DIR_SECONDS: "nope",
      FACTORY_CACHE_BUDGET_MB: "abc",
      FACTORY_CACHE_BUDGETS_MB: "not-json",
      FACTORY_CLEANUP_DISK_PRESSURE_MB: "-1",
    });
    expect(fallback.ttlSeconds.cache).toBe(
      DEFAULT_CLEANUP_POLICY.ttlSeconds.cache,
    );
    expect(fallback.ttlSeconds["temp-dir"]).toBe(
      DEFAULT_CLEANUP_POLICY.ttlSeconds["temp-dir"],
    );
    expect(fallback.cacheBudgetBytes).toBe(
      DEFAULT_CLEANUP_POLICY.cacheBudgetBytes,
    );
    expect(fallback.cacheBudgetBytesByProject).toBeUndefined();
    expect(fallback.diskPressureFreeMb).toBe(
      DEFAULT_CLEANUP_POLICY.diskPressureFreeMb,
    );

    expect(
      diskPressureActive(
        { freeDiskMb: 9_000, stage: "normal" },
        { ...DEFAULT_CLEANUP_POLICY, diskPressureFreeMb: 8_000 },
      ),
    ).toBe(false);
    expect(
      diskPressureActive(
        { freeDiskMb: 7_000, stage: "normal" },
        { ...DEFAULT_CLEANUP_POLICY, diskPressureFreeMb: 8_000 },
      ),
    ).toBe(true);
    expect(
      diskPressureActive(
        { freeDiskMb: 9_000, stage: "pressure" },
        { ...DEFAULT_CLEANUP_POLICY, diskPressureFreeMb: 100 },
      ),
    ).toBe(true);
  });

  test("periodic cleanup removes only expired resources after final proofs", async () => {
    const f = fixture();
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const old = "2026-12-17T11:58:00.000Z";
      const recent = "2026-12-17T11:59:30.000Z";
      mkdirSync(path.join(f.runRoot, "tmp"));
      mkdirSync(path.join(f.runRoot, "tmp-fresh"));
      writeFileSync(path.join(f.runRoot, "tmp-fresh", "recent"), "fresh");
      mkdirSync(path.join(f.runRoot, "cache"), { recursive: true });
      mkdirSync(path.join(f.runRoot, "cache", "vitest"));
      writeFileSync(path.join(f.runRoot, "cache", "vitest", "data"), "cache");
      const m = manifestFor(f.runtimeRoot, f.runId, [
        pathResource("temp-dir", f.runId, f.runRoot, "tmp", old),
        pathResource("temp-dir", f.runId, f.runRoot, "tmp-fresh", recent),
        pathResource("cache", f.runId, f.runRoot, "cache/vitest", old),
      ]);
      const policy: CleanupPolicy = {
        ...DEFAULT_CLEANUP_POLICY,
        ttlSeconds: {
          ...DEFAULT_CLEANUP_POLICY.ttlSeconds,
          "temp-dir": 60,
          cache: 3_600,
        },
        cacheBudgetBytes: 1024,
        cacheBudgetBytesByProject: { fixture: 2_000 },
      };
      const record = await cleanupRunResources(
        m,
        f.runtimeRoot,
        persisted,
        undefined,
        { trigger: "periodic", policy, now },
      );
      expect(existsSync(path.join(f.runRoot, "tmp"))).toBeFalse();
      expect(existsSync(path.join(f.runRoot, "tmp-fresh"))).toBeTrue();
      expect(existsSync(path.join(f.runRoot, "cache", "vitest"))).toBeTrue();
      expect(record.trigger).toBe("periodic");
      expect(record.outcome).toBe("deferred");
      expect(
        record.resources.find((resource) => resource.id === "temp-dir:tmp")
          ?.outcome,
      ).toBe("removed");
      expect(
        record.resources.find((resource) => resource.id === "temp-dir:tmp-fresh")
          ?.outcome,
      ).toBe("deferred");
      expect(
        record.resources
          .find((resource) => resource.id === "temp-dir:tmp-fresh")
          ?.reasons.join(" "),
      ).toContain("not expired");
      expect(
        record.resources.find((resource) => resource.id === "cache:cache/vitest")
          ?.reasons.join(" "),
      ).toContain("within budget and has not expired");

      const noProof = fixture();
      try {
        mkdirSync(path.join(noProof.runRoot, "tmp"));
        const unproven = manifestFor(noProof.runtimeRoot, noProof.runId, [
          pathResource("temp-dir", noProof.runId, noProof.runRoot, "tmp", old),
        ]);
        const blocked = await cleanupRunResources(
          unproven,
          noProof.runtimeRoot,
          { ...persisted, artifactPersisted: false },
          undefined,
          { trigger: "periodic", policy, now },
        );
        expect(existsSync(path.join(noProof.runRoot, "tmp"))).toBeTrue();
        expect(blocked.resources[0]?.outcome).toBe("deferred");
        expect(blocked.resources[0]?.reasons.join(" ")).toContain(
          "no verified artifact",
        );
      } finally {
        rmSync(noProof.base, { recursive: true, force: true });
      }
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  });
});

function pendingManifest(
  runtimeRoot: string,
  runId: string,
  resources: ResourceEntry[],
  options: { projectId?: string; deliveryProof?: DeliveryProof | null } = {},
): RunManifest {
  const runRoot = path.join(runtimeRoot, "runs", runId);
  mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
  return writeManifest(
    baseManifest(runtimeRoot, runId, {
      projectId: options.projectId ?? "fixture",
      phase: "cleanup-deferred",
      synced: true,
      artifacts: writePersistedEvidence(runRoot),
      deliveryProof:
        options.deliveryProof === undefined ? persisted : options.deliveryProof,
      resources,
    }),
  );
}

function cacheResource(
  runId: string,
  runRoot: string,
  relativePath: string,
  createdAt: string,
): ResourceEntry {
  return pathResource("cache", runId, runRoot, relativePath, createdAt);
}

function fakeEventClient() {
  const events: Array<{ url: string; body: Record<string, unknown> }> = [];
  const client = {
    async get() {
      throw new Error("unexpected GET in sweep");
    },
    async post(url: string, body: Record<string, unknown>) {
      events.push({ url, body });
    },
  } as RunnerClient;
  return { client, events };
}

describe("resource inventory cache budget", () => {
  test("marks excess cache as pending and includes budget in the summary", () => {
    const f = fixture();
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const runRoot = path.join(f.runtimeRoot, "runs", f.runId);
      mkdirSync(path.join(runRoot, "cache", "vitest"), { recursive: true });
      writeFileSync(
        path.join(runRoot, "cache", "vitest", "data"),
        "x".repeat(600),
      );
      pendingManifest(
        f.runtimeRoot,
        f.runId,
        [cacheResource(f.runId, runRoot, "cache/vitest", now.toISOString())],
        { deliveryProof: persisted },
      );
      const policy: CleanupPolicy = {
        ...DEFAULT_CLEANUP_POLICY,
        ttlSeconds: { ...DEFAULT_CLEANUP_POLICY.ttlSeconds, cache: 3_600 },
        cacheBudgetBytes: 100,
      };
      const scan = scanInventory(f.runtimeRoot, now, undefined, policy);
      const cache = scan.owned.find((resource) => resource.kind === "cache");
      expect(cache).toBeDefined();
      expect(cache?.reasons?.join(" ")).toContain("exceeds budget");
      expect(scan.summary.byKind.find((kind) => kind.kind === "cache")).toMatchObject({
        count: 1,
        ownedCount: 1,
        approximateBytes: 600,
      });
      expect(scan.summary.cacheBudget).toEqual({
        totalBytes: 600,
        budgetBytes: 100,
        excessBytes: 500,
        overBudget: true,
        excessCount: 1,
      });

      const tracker = createInventoryTracker(
        f.runtimeRoot,
        undefined,
        policy,
      );
      expect(tracker.refreshIfChanged(now).summary.cacheBudget?.overBudget).toBeTrue();
      expect(
        scanInventory(f.runtimeRoot, now).summary.cacheBudget,
      ).toBeUndefined();
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  });
});

describe("periodic and disk-pressure cleanup sweep", () => {
  test("periodic sweep cleans oldest excess cache, keeps within-budget cache pending and is idempotent", async () => {
    const f = fixture();
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const created = "2026-12-17T11:59:00.000Z";
      const olderId = crypto.randomUUID();
      const newerId = crypto.randomUUID();
      const olderRoot = path.join(f.runtimeRoot, "runs", olderId);
      mkdirSync(path.join(olderRoot, "cache", "vitest"), { recursive: true });
      writeFileSync(
        path.join(olderRoot, "cache", "vitest", "data"),
        "a".repeat(600),
      );
      pendingManifest(f.runtimeRoot, olderId, [
        cacheResource(olderId, olderRoot, "cache/vitest", created),
      ]);
      const newerRoot = path.join(f.runtimeRoot, "runs", newerId);
      mkdirSync(path.join(newerRoot, "cache", "vitest"), { recursive: true });
      writeFileSync(
        path.join(newerRoot, "cache", "vitest", "data"),
        "b".repeat(600),
      );
      pendingManifest(f.runtimeRoot, newerId, [
        cacheResource(
          newerId,
          newerRoot,
          "cache/vitest",
          "2026-12-17T11:59:30.000Z",
        ),
      ]);
      const unknownDir = path.join(f.runtimeRoot, "runs", crypto.randomUUID());
      mkdirSync(unknownDir, { recursive: true });
      writeFileSync(path.join(unknownDir, "legacy"), "intact");

      const policy: CleanupPolicy = {
        ...DEFAULT_CLEANUP_POLICY,
        ttlSeconds: { ...DEFAULT_CLEANUP_POLICY.ttlSeconds, cache: 3_600 },
        cacheBudgetBytes: 1_000,
      };
      const fake = fakeEventClient();
      const first = await sweepRunResources({
        runtimeRoot: f.runtimeRoot,
        policy,
        trigger: "periodic",
        now,
        client: fake.client,
      });
      expect(first.cacheBudget.excessIds).toEqual([
        `${olderId}:cache:cache/vitest`,
      ]);
      expect(existsSync(path.join(olderRoot, "cache", "vitest"))).toBeFalse();
      expect(existsSync(path.join(newerRoot, "cache", "vitest"))).toBeTrue();
      expect(existsSync(path.join(unknownDir, "legacy"))).toBeTrue();

      const older = readManifestFile(olderRoot);
      expect(older.cleanup?.outcome).toBe("completed");
      expect(older.cleanup?.trigger).toBe("periodic");
      expect(older.cleanup?.removed[0]?.kind).toBe("cache");
      const newer = readManifestFile(newerRoot);
      expect(newer.cleanup?.outcome).toBe("deferred");
      expect(newer.cleanup?.deferred[0]?.reasons.join(" ")).toContain(
        "within budget and has not expired",
      );
      expect(fake.events.map((event) => event.body.type).sort()).toEqual([
        "cleanup.completed",
        "cleanup.deferred",
      ]);

      const second = await sweepRunResources({
        runtimeRoot: f.runtimeRoot,
        policy,
        trigger: "periodic",
        now,
        client: fake.client,
      });
      expect(second.changed).toEqual([]);
      expect(second.cacheBudget.excessIds).toEqual([]);
      expect(fake.events).toHaveLength(2);
      expect(readManifestFile(olderRoot).cleanup).toEqual(older.cleanup);
      expect(readManifestFile(newerRoot).cleanup).toEqual(newer.cleanup);
      expect(existsSync(path.join(newerRoot, "cache", "vitest"))).toBeTrue();
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("excess cache with active consumer stays pending and cleans after it closes", async () => {
    const f = fixture();
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const runRoot = path.join(f.runRoot, "cache", "vitest");
      // Reuse fixture's run directory for a cache-only manifest.
      const cacheDir = path.join(f.runRoot, "cache", "vitest");
      mkdirSync(cacheDir, { recursive: true });
      const data = path.join(cacheDir, "data");
      writeFileSync(data, "c".repeat(600));
      pendingManifest(f.runtimeRoot, f.runId, [
        cacheResource(f.runId, f.runRoot, "cache/vitest", now.toISOString()),
      ]);
      const policy: CleanupPolicy = {
        ...DEFAULT_CLEANUP_POLICY,
        ttlSeconds: { ...DEFAULT_CLEANUP_POLICY.ttlSeconds, cache: 3_600 },
        cacheBudgetBytes: 100,
      };
      const fd = openSync(data, "r");
      try {
        const deferred = await sweepRunResources({
          runtimeRoot: f.runtimeRoot,
          policy,
          trigger: "periodic",
          now,
        });
        expect(deferred.changed).toEqual([f.runId]);
        expect(existsSync(runRoot)).toBeTrue();
        const manifest = readManifestFile(f.runRoot);
        expect(manifest.cleanup?.outcome).toBe("deferred");
        expect(manifest.cleanup?.deferred[0]?.reasons.join(" ")).toContain(
          "active consumer",
        );
        const pending = scanInventory(f.runtimeRoot, now, undefined, policy);
        expect(pending.summary.cacheBudget?.overBudget).toBeTrue();
        expect(pending.summary.cacheBudget?.excessCount).toBe(1);
        expect(
          pending.summary.byKind.find((kind) => kind.kind === "cache")
            ?.ownedCount,
        ).toBe(1);
      } finally {
        closeSync(fd);
      }
      const cleaned = await sweepRunResources({
        runtimeRoot: f.runtimeRoot,
        policy,
        trigger: "periodic",
        now,
      });
      expect(cleaned.changed).toEqual([f.runId]);
      expect(existsSync(runRoot)).toBeFalse();
      const after = scanInventory(f.runtimeRoot, now, undefined, policy);
      expect(after.summary.cacheBudget?.overBudget).toBeFalse();
      expect(
        after.summary.byKind.find((kind) => kind.kind === "cache"),
      ).toBeUndefined();
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("retries cleanup event delivery after crash without duplicating terminal outcomes", async () => {
    const f = fixture();
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const old = "2026-12-17T11:58:00.000Z";
      const runId = crypto.randomUUID();
      const runRoot = path.join(f.runtimeRoot, "runs", runId);
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      const completedOutcome = {
        id: "temp-dir:tmp",
        kind: "temp-dir" as const,
        path: path.join(runRoot, "tmp"),
        outcome: "removed" as const,
        reasons: ["ownership proven; delivery persisted; no active consumers"],
        freedBytes: 0,
        recordedAt: old,
      };
      pendingManifest(f.runtimeRoot, runId, [
        pathResource("temp-dir", runId, runRoot, "tmp", old),
      ]);
      const persistedManifest = readManifestFile(runRoot);
      persistedManifest.cleanup = {
        outcome: "completed",
        trigger: "periodic",
        evaluatedAt: old,
        reasons: ["delivery persisted; owned resources cleared"],
        freedBytes: 0,
        resources: [completedOutcome],
        removed: [completedOutcome],
        preserved: [],
        deferred: [],
        worktreeRemoved: true,
      };
      writeManifest(persistedManifest);
      const fake = fakeEventClient();
      const first = await sweepRunResources({
        runtimeRoot: f.runtimeRoot,
        policy: basePolicy,
        trigger: "periodic",
        now,
        client: fake.client,
      });
      expect(first.changed).toEqual([]);
      expect(fake.events).toHaveLength(1);
      expect(fake.events[0]?.body.type).toBe("cleanup.completed");
      expect(readManifestFile(runRoot).cleanupEventSignature).toBeString();
      const second = await sweepRunResources({
        runtimeRoot: f.runtimeRoot,
        policy: basePolicy,
        trigger: "periodic",
        now,
        client: fake.client,
      });
      expect(second.changed).toEqual([]);
      expect(fake.events).toHaveLength(1);
      expect(readManifestFile(runRoot).cleanup).toEqual(
        persistedManifest.cleanup,
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("disk-pressure sweep applies the same ownership, consumer and persistence proofs", async () => {
    const f = fixture();
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const old = "2026-12-17T11:58:00.000Z";
      const recent = "2026-12-17T11:59:50.000Z";
      const policy: CleanupPolicy = {
        ...DEFAULT_CLEANUP_POLICY,
        ttlSeconds: {
          ...DEFAULT_CLEANUP_POLICY.ttlSeconds,
          "temp-dir": 60,
          cache: 60,
        },
        cacheBudgetBytes: 1024 * 1024,
      };
      const eligibleId = crypto.randomUUID();
      const eligibleRoot = path.join(f.runtimeRoot, "runs", eligibleId);
      mkdirSync(path.join(eligibleRoot, "tmp"), { recursive: true });
      pendingManifest(f.runtimeRoot, eligibleId, [
        pathResource("temp-dir", eligibleId, eligibleRoot, "tmp", old),
      ]);
      const noProofId = crypto.randomUUID();
      const noProofRoot = path.join(f.runtimeRoot, "runs", noProofId);
      mkdirSync(path.join(noProofRoot, "tmp"), { recursive: true });
      pendingManifest(
        f.runtimeRoot,
        noProofId,
        [pathResource("temp-dir", noProofId, noProofRoot, "tmp", old)],
        { deliveryProof: null },
      );
      const busyId = crypto.randomUUID();
      const busyRoot = path.join(f.runtimeRoot, "runs", busyId);
      const busyCache = path.join(busyRoot, "cache", "vitest");
      mkdirSync(busyCache, { recursive: true });
      const busyData = path.join(busyCache, "data");
      writeFileSync(busyData, "busy");
      pendingManifest(f.runtimeRoot, busyId, [
        cacheResource(busyId, busyRoot, "cache/vitest", old),
      ]);
      const freshId = crypto.randomUUID();
      const freshRoot = path.join(f.runtimeRoot, "runs", freshId);
      mkdirSync(path.join(freshRoot, "tmp"), { recursive: true });
      pendingManifest(f.runtimeRoot, freshId, [
        pathResource("temp-dir", freshId, freshRoot, "tmp", recent),
      ]);
      const unknownDir = path.join(f.runtimeRoot, "runs", crypto.randomUUID());
      mkdirSync(unknownDir, { recursive: true });
      writeFileSync(path.join(unknownDir, "keep"), "unknown");

      const fd = openSync(busyData, "r");
      try {
        await sweepRunResources({
          runtimeRoot: f.runtimeRoot,
          policy,
          trigger: "disk-pressure",
          now,
        });
      } finally {
        closeSync(fd);
      }

      expect(existsSync(path.join(eligibleRoot, "tmp"))).toBeFalse();
      expect(existsSync(path.join(noProofRoot, "tmp"))).toBeTrue();
      expect(existsSync(busyCache)).toBeTrue();
      expect(existsSync(path.join(freshRoot, "tmp"))).toBeTrue();
      expect(existsSync(path.join(unknownDir, "keep"))).toBeTrue();
      expect(readManifestFile(eligibleRoot).cleanup?.trigger).toBe(
        "disk-pressure",
      );
      expect(readManifestFile(eligibleRoot).cleanup?.outcome).toBe("completed");
      expect(
        readManifestFile(noProofRoot).cleanup?.deferred[0]?.reasons.join(" "),
      ).toContain("no verified artifact");
      expect(
        readManifestFile(busyRoot).cleanup?.deferred[0]?.reasons.join(" "),
      ).toContain("active consumer");
      expect(
        readManifestFile(freshRoot).cleanup?.deferred[0]?.reasons.join(" "),
      ).toContain("not expired");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);
});

function readManifestFile(runRoot: string): RunManifest {
  return JSON.parse(
    readFileSync(path.join(runRoot, "ownership.json"), "utf8"),
  ) as RunManifest;
}
