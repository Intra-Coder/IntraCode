import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  DEFAULT_CLEANUP_POLICY,
  DEFAULT_RESOURCE_TTL_MS,
  MIN_RESOURCE_TTL_MS,
  PROGRESS_KINDS,
  RESERVATION_STATES,
  admitBatch,
  canRenewReservation,
  candidateChain,
  classifyTicket,
  eligibleModels,
  evaluateCacheBudget,
  evaluateCapacity,
  evaluateCleanup,
  evaluateCleanupEligibility,
  evaluateReservationRenewal,
  evaluateRunResourceAuthority,
  evaluateResourceAcquisition,
  globalResourceKey,
  hostResourceKey,
  intersectSharedResources,
  isLostReservationReason,
  isReservationActive,
  isReservationExpired,
  normalizeSharedResources,
  planResourceReconciliation,
  projectResourceKey,
  reservationLostError,
  resolveResourceTtlMs,
  resourceConflictReason,
  resourceExpiry,
  selectCandidate,
  sharedResourceScope,
  summarizeInventory,
  validateResourceKeysForRun,
  validateResourceTtlPolicy,
  type CleanupPolicy,
  type RunnerSnapshot,
  type SharedResourceReservation,
} from "../index";

const snapshot: RunnerSnapshot = {
  id: "runner-1",
  name: "Dev Host",
  kind: "dedicated",
  host: "local",
  workspaceRoot: "/tmp/sf",
  totalDiskMb: 100_000,
  freeDiskMb: 30_000,
  totalMemoryMb: 16_384,
  availableMemoryMb: 8_192,
  swapUsedMb: 100,
  cpuCount: 8,
  load1: 1,
  load5: 1,
  load15: 1,
  activeRuns: 0,
  measuredAt: new Date().toISOString(),
};

const reservation = (
  overrides: Partial<SharedResourceReservation> = {},
): SharedResourceReservation => ({
  id: "reservation-1",
  resourceKey: "host:dev-host/port:5432",
  scope: "host",
  runId: "run-1",
  runnerId: "runner-1",
  state: "active",
  acquiredAt: "2026-12-17T11:59:00.000Z",
  expiresAt: "2026-12-17T12:01:00.000Z",
  version: 1,
  releasedAt: null,
  fencingToken: 1,
  ...overrides,
});

describe("capacity admission", () => {
  test("admits a small run with plenty of capacity", () => {
    const result = evaluateCapacity(snapshot, DEFAULT_CAPACITY_POLICY, {
      diskMb: 2_000,
      memoryMb: 1_000,
      cpuCores: 1,
    });
    expect(result.allowed).toBe(true);
    expect(result.stage).toBe("normal");
  });

  test("rejects when disk would fall below safety margin", () => {
    const result = evaluateCapacity(
      { ...snapshot, freeDiskMb: 7_000 },
      DEFAULT_CAPACITY_POLICY,
      { diskMb: 1_000, memoryMb: 100, cpuCores: 1 },
    );
    expect(result.allowed).toBe(false);
    expect(result.reasons.join(" ")).toContain("insufficient disk");
  });

  test("rejects when CPU load would exceed policy", () => {
    const result = evaluateCapacity(
      { ...snapshot, load1: 8 },
      DEFAULT_CAPACITY_POLICY,
      { diskMb: 100, memoryMb: 100, cpuCores: 2 },
    );
    expect(result.allowed).toBe(false);
    expect(result.stage).toBe("pressure");
  });

  test("batch admission prevents collective overcommit", () => {
    const result = admitBatch(
      { ...snapshot, freeDiskMb: 10_000, availableMemoryMb: 5_000 },
      { ...DEFAULT_CAPACITY_POLICY, maxConcurrentRuns: 10 },
      [
        { diskMb: 3_000, memoryMb: 1_000, cpuCores: 1 },
        { diskMb: 3_000, memoryMb: 1_000, cpuCores: 1 },
        { diskMb: 3_000, memoryMb: 1_000, cpuCores: 1 },
      ],
    );
    expect(result.accepted.length).toBeLessThan(3);
    expect(result.rejected.length).toBeGreaterThan(0);
  });
});

describe("cleanup safety", () => {
  test("cleans a worktree after work is persisted", () => {
    const result = evaluateCleanup(
      {
        path: "/tmp/sf/worktrees/run-1",
        runId: "run-1",
        owner: "factory",
        kind: "worktree",
        activeConsumers: 0,
      },
      {
        artifactPersisted: true,
        changesPresent: false,
        commitPersisted: true,
        bundlePersisted: false,
      },
    );
    expect(result.allowed).toBe(true);
  });

  test("blocks cleanup when local commits were not published", () => {
    const result = evaluateCleanup(
      {
        path: "/tmp/sf/worktrees/run-1",
        runId: "run-1",
        owner: "factory",
        kind: "worktree",
        activeConsumers: 0,
      },
      {
        artifactPersisted: true,
        changesPresent: true,
        commitPersisted: false,
        bundlePersisted: false,
      },
    );
    expect(result.allowed).toBe(false);
    expect(result.reasons.join(" ")).toContain("unpersisted changes");
  });

  test("a bundle flag alone cannot authorize losing local changes", () => {
    const result = evaluateCleanup(
      {
        path: "/tmp/sf/worktrees/run-1",
        runId: "run-1",
        owner: "factory",
        kind: "worktree",
        activeConsumers: 0,
      },
      {
        artifactPersisted: true,
        changesPresent: true,
        commitPersisted: false,
        bundlePersisted: true,
      },
    );
    expect(result.allowed).toBe(false);
  });

  test("never cleans unknown-owner resources", () => {
    const result = evaluateCleanup(
      {
        path: "/tmp/user-project",
        runId: "",
        owner: "unknown",
        kind: "temp-dir",
        activeConsumers: 0,
      },
      {
        artifactPersisted: true,
        changesPresent: false,
        commitPersisted: true,
        bundlePersisted: false,
      },
    );
    expect(result.allowed).toBe(false);
  });

  test("evaluates every resource kind with ownership, zero consumers and persisted delivery", () => {
    const persisted = {
      artifactPersisted: true,
      changesPresent: false,
      commitPersisted: false,
      bundlePersisted: false,
    };
    for (const kind of [
      "worktree",
      "temp-dir",
      "cache",
      "process",
      "database",
      "browser",
      "local-service",
    ] as const) {
      const decision = evaluateCleanup(
        {
          path: "/tmp/sf/runs/run-1/resource",
          runId: "run-1",
          owner: "factory",
          kind,
          activeConsumers: 0,
          identityMatches: true,
        },
        persisted,
      );
      expect(decision.allowed).toBe(true);
      expect(decision.reasons).toEqual([]);
    }
  });

  test("inconclusive consumer inspection defers cleanup", () => {
    const decision = evaluateCleanup(
      {
        path: "/tmp/sf/runs/run-1/worktree",
        runId: "run-1",
        owner: "factory",
        kind: "worktree",
        activeConsumers: -1,
      },
      {
        artifactPersisted: true,
        changesPresent: false,
        commitPersisted: true,
        bundlePersisted: false,
      },
    );
    expect(decision.allowed).toBe(false);
    expect(decision.reasons.join(" ")).toContain("inconclusive");
  });

  test("process identity divergence blocks termination", () => {
    for (const kind of ["process", "browser", "local-service"] as const) {
      const decision = evaluateCleanup(
        {
          path: "/tmp/sf/runs/run-1/resource",
          runId: "run-1",
          owner: "factory",
          kind,
          activeConsumers: 0,
          identityMatches: false,
        },
        {
          artifactPersisted: true,
          changesPresent: false,
          commitPersisted: false,
          bundlePersisted: false,
        },
      );
      expect(decision.allowed).toBe(false);
      expect(decision.reasons.join(" ")).toContain("identity");
    }
  });

  test("cleanup decisions are pure and repeatable", () => {
    const candidate = {
      path: "/tmp/sf/runs/run-1/worktree",
      runId: "run-1",
      owner: "factory" as const,
      kind: "worktree" as const,
      activeConsumers: 0,
    };
    const proof = {
      artifactPersisted: true,
      changesPresent: false,
      commitPersisted: false,
      bundlePersisted: false,
    };
    const first = evaluateCleanup(candidate, proof);
    const second = evaluateCleanup(candidate, proof);
    expect(second).toEqual(first);
  });
});

describe("inventory summary and ownership contract", () => {
  test("summarizes pending resources per kind with owned and unknown distinction", () => {
    const summary = summarizeInventory(
      [
        {
          kind: "worktree",
          owner: "factory",
          runId: "run-1",
          path: "/runtime/runs/run-1/worktree",
          approximateBytes: 1_000,
          createdAt: "2026-12-17T11:58:00.000Z",
        },
        {
          kind: "temp-dir",
          owner: "factory",
          runId: "run-1",
          path: "/runtime/runs/run-1/tmp",
          approximateBytes: 500,
          createdAt: "2026-12-17T11:59:00.000Z",
        },
        {
          kind: "temp-dir",
          owner: "unknown",
          runId: null,
          path: "/runtime/runs/legacy",
          approximateBytes: 250,
          createdAt: "2026-12-17T11:57:00.000Z",
          reasons: ["manifest missing"],
        },
      ],
      "2026-12-17T12:00:00.000Z",
    );

    expect(summary.totalCount).toBe(3);
    expect(summary.ownedCount).toBe(2);
    expect(summary.unknownCount).toBe(1);
    expect(summary.approximateBytes).toBe(1_750);
    expect(summary.oldestAgeSeconds).toBe(180);
    expect(summary.byKind).toEqual([
      {
        kind: "worktree",
        count: 1,
        ownedCount: 1,
        unknownCount: 0,
        approximateBytes: 1_000,
        oldestAgeSeconds: 120,
      },
      {
        kind: "temp-dir",
        count: 2,
        ownedCount: 1,
        unknownCount: 1,
        approximateBytes: 750,
        oldestAgeSeconds: 180,
      },
    ]);
    expect(summarizeInventory([], "2026-12-17T12:00:00.000Z")).toEqual({
      totalCount: 0,
      ownedCount: 0,
      unknownCount: 0,
      approximateBytes: 0,
      oldestAgeSeconds: null,
      byKind: [],
      generatedAt: "2026-12-17T12:00:00.000Z",
    });
  });

  test("unknown resources of every kind are never allowed into cleanup", () => {
    const proof = {
      artifactPersisted: true,
      changesPresent: false,
      commitPersisted: true,
      bundlePersisted: false,
    };
    for (const kind of [
      "database",
      "process",
      "browser",
      "local-service",
    ] as const) {
      const decision = evaluateCleanup(
        {
          path: "/tmp/legacy",
          runId: "run-1",
          owner: "unknown",
          kind,
          activeConsumers: 0,
        },
        proof,
      );
      expect(decision.allowed).toBe(false);
      expect(decision.reasons).toContain("ownership is not proven");
    }
  });
});

describe("shared resource keys", () => {
  test("normalizes, lowercases and deduplicates keys preserving order", () => {
    const result = normalizeSharedResources([
      " Host:Dev-Host/Port:5432 ",
      "project:Exemplo/migration:102",
      "host:dev-host/port:5432",
      "opaque-key:one",
    ]);
    expect(result.errors).toEqual([]);
    expect(result.keys).toEqual([
      "host:dev-host/port:5432",
      "project:exemplo/migration:102",
      "opaque-key:one",
    ]);
  });

  test("absent and empty lists preserve the current behavior", () => {
    expect(normalizeSharedResources(undefined)).toEqual({
      keys: [],
      errors: [],
    });
    expect(normalizeSharedResources([])).toEqual({ keys: [], errors: [] });
  });

  test("rejects invalid, whitespace, control and secret-like keys without echoing them", () => {
    const result = normalizeSharedResources([
      "ok:key",
      "two words",
      "bad\nkey",
      "a".repeat(250),
      "password=hunter2",
      "api_key=supersecret",
      "postgres://user:supersecret@host/db",
      "host:missing-resource",
      42,
    ]);
    expect(result.keys).toEqual(["ok:key"]);
    expect(result.errors.length).toBe(8);
    const joined = result.errors.join(" | ");
    expect(joined).not.toContain("hunter2");
    expect(joined).not.toContain("supersecret");
    expect(joined).not.toContain("postgres://");
    expect(normalizeSharedResources("not-a-list").errors.length).toBe(1);
  });

  test("builds scoped keys that include host and project identity", () => {
    expect(hostResourceKey("Dev-Host.local", "port:5432")).toBe(
      "host:dev-host.local/port:5432",
    );
    expect(projectResourceKey("Exemplo", "migration:102")).toBe(
      "project:exemplo/migration:102",
    );
    expect(globalResourceKey("cache:shared")).toBe("global:cache:shared");
    expect(sharedResourceScope("host:dev-host/port:5432")).toBe("host");
    expect(sharedResourceScope("project:exemplo/migration:102")).toBe(
      "project",
    );
    expect(sharedResourceScope("opaque:key")).toBe("global");
  });

  test("rejects unscoped host or port-like keys", () => {
    const result = normalizeSharedResources([
      "port:5432",
      "port-5432",
      "global:port:5432",
      "project:exemplo/port:5432",
      "some-host/port:5432",
      "host:dev-host/port:5432",
    ]);
    expect(result.keys).toEqual(["host:dev-host/port:5432"]);
    expect(result.errors.length).toBe(5);
  });

  test("validates project and host keys against the run identity", () => {
    expect(
      validateResourceKeysForRun(
        [
          "project:exemplo/migration:102",
          "host:dev-host/port:5432",
          "global:cache:shared",
        ],
        { projectId: "Exemplo", host: "Dev-Host" },
      ),
    ).toEqual([]);
    const errors = validateResourceKeysForRun(
      ["project:other/migration:102", "host:other-host/port:5432"],
      { projectId: "exemplo", host: "dev-host" },
    );
    expect(errors).toHaveLength(2);
    expect(errors.join(" ")).toContain("project");
    expect(errors.join(" ")).toContain("host");
    expect(
      validateResourceKeysForRun(["host:dev-host/port:5432"], {
        projectId: "exemplo",
        host: null,
        requireHost: true,
      }),
    ).toHaveLength(1);
    expect(
      validateResourceKeysForRun(["host:dev-host/port:5432"], {
        projectId: "exemplo",
      }),
    ).toEqual([]);
  });

  test("exports canonical progress and reservation filter constants", () => {
    expect(PROGRESS_KINDS).toEqual([
      "harness-output",
      "harness-step",
      "run-event",
    ]);
    expect(RESERVATION_STATES).toEqual([
      "active",
      "expired",
      "released",
      "all",
    ]);
    expect(isLostReservationReason("reservation-expired")).toBe(true);
    expect(isLostReservationReason("reservation-missing")).toBe(true);
    expect(isLostReservationReason("other")).toBe(false);
    expect(
      reservationLostError(["project:b/x:2", "project:b/x:1"], "reservation-missing"),
    ).toBe(
      "shared resource reservation missing: project:b/x:1, project:b/x:2; run reconciled preserving work",
    );
  });
});

describe("shared resource acquisition", () => {
  const now = new Date("2026-12-17T12:00:00.000Z");

  test("intersects resource lists deterministically", () => {
    expect(
      intersectSharedResources(["a", "b", "a"], ["b", "c", "a"]),
    ).toEqual(["a", "b"]);
    expect(intersectSharedResources([], ["a"])).toEqual([]);
  });

  test("accepts acquisition when nothing holds the requested keys", () => {
    expect(
      evaluateResourceAcquisition(
        ["host:dev-host/port:5432"],
        [],
        { now },
      ),
    ).toEqual({ allowed: true });
    expect(evaluateResourceAcquisition([], [reservation()], { now })).toEqual({
      allowed: true,
    });
  });

  test("blocks acquisition with the conflicting key and run id", () => {
    const decision = evaluateResourceAcquisition(
      ["project:exemplo/migration:102", "host:dev-host/port:5432"],
      [reservation()],
      { now, runId: "candidate-run" },
    );
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.conflicts).toEqual([
        {
          resourceKey: "host:dev-host/port:5432",
          runId: "run-1",
          expiresAt: "2026-12-17T12:01:00.000Z",
        },
      ]);
      const reason = resourceConflictReason(decision.conflicts);
      expect(reason).toContain("host:dev-host/port:5432");
      expect(reason).toContain("run-1");
    }
  });

  test("ignores expired, released and same-run reservations", () => {
    expect(isReservationExpired(reservation(), now)).toBe(false);
    expect(isReservationActive(reservation(), now)).toBe(true);
    const expired = reservation({
      expiresAt: "2026-12-17T12:00:00.000Z",
    });
    expect(isReservationExpired(expired, now)).toBe(true);
    expect(isReservationActive(expired, now)).toBe(false);
    expect(isReservationActive(reservation({ state: "released" }), now)).toBe(
      false,
    );
    expect(
      evaluateResourceAcquisition(
        ["host:dev-host/port:5432"],
        [expired, reservation({ state: "released" })],
        { now, runId: "candidate-run" },
      ),
    ).toEqual({ allowed: true });
    expect(
      evaluateResourceAcquisition(
        ["host:dev-host/port:5432"],
        [reservation()],
        { now, runId: "run-1" },
      ),
    ).toEqual({ allowed: true });
  });

  test("reports missing authority for declared keys without active reservations", () => {
    expect(
      evaluateRunResourceAuthority(
        ["host:dev-host/port:5432", "project:exemplo/migration:102"],
        [reservation()],
        { now, runId: "run-1" },
      ),
    ).toEqual({
      authorized: false,
      missing: ["project:exemplo/migration:102"],
    });
    expect(
      evaluateRunResourceAuthority(
        ["host:dev-host/port:5432"],
        [reservation()],
        { now, runId: "run-1" },
      ),
    ).toEqual({ authorized: true, missing: [] });
  });
});

describe("shared resource renewal and reconciliation", () => {
  const now = new Date("2026-12-17T12:00:00.000Z");

  test("renews only an active, unexpired reservation with confirmed progress", () => {
    const active = reservation();
    expect(
      evaluateReservationRenewal(active, { now, progressConfirmed: true }),
    ).toEqual({ renewable: true, reason: "renewed" });
    expect(canRenewReservation(active, { now, progressConfirmed: true })).toBe(
      true,
    );
    expect(
      evaluateReservationRenewal(active, { now, progressConfirmed: false }),
    ).toEqual({ renewable: false, reason: "no-progress" });
    expect(canRenewReservation(active, { now, progressConfirmed: false })).toBe(
      false,
    );
  });

  test("never renews released or expired reservations", () => {
    expect(
      evaluateReservationRenewal(reservation({ state: "released" }), {
        now,
        progressConfirmed: true,
      }),
    ).toEqual({ renewable: false, reason: "released" });
    expect(
      evaluateReservationRenewal(
        reservation({ expiresAt: "2026-12-17T12:00:00.000Z" }),
        { now, progressConfirmed: true },
      ),
    ).toEqual({ renewable: false, reason: "expired" });
    expect(
      evaluateReservationRenewal(reservation({ state: "expired" }), {
        now,
        progressConfirmed: true,
      }),
    ).toEqual({ renewable: false, reason: "expired" });
    expect(
      canRenewReservation(
        reservation({ expiresAt: "2026-12-17T11:59:59.000Z" }),
        { now, progressConfirmed: true },
      ),
    ).toBe(false);
  });

  test("plans expiry, owner run blocking and terminal release idempotently", () => {
    const expired = reservation({
      id: "res-expired",
      resourceKey: "project:exemplo/migration:102",
      runId: "run-active",
      state: "active",
      expiresAt: "2026-12-17T12:00:00.000Z",
    });
    const alive = reservation({
      id: "res-other",
      resourceKey: "host:dev-host/port:5432",
      runId: "run-active",
    });
    const terminalActive = reservation({
      id: "res-terminal",
      resourceKey: "project:exemplo/cache:1",
      runId: "run-terminal",
      state: "active",
    });
    const alreadyReleased = reservation({
      id: "res-released",
      resourceKey: "project:exemplo/old:1",
      runId: "run-terminal",
      state: "released",
      releasedAt: "2026-12-17T11:59:30.000Z",
    });
    const plan = planResourceReconciliation({
      now,
      reservations: [expired, alive, terminalActive, alreadyReleased],
      runs: [
        {
          id: "run-active",
          status: "running",
          assignedRunner: "runner-1",
          sharedResources: [
            "project:exemplo/migration:102",
            "host:dev-host/port:5432",
          ],
        },
        {
          id: "run-terminal",
          status: "failed",
          assignedRunner: "runner-2",
          sharedResources: ["project:exemplo/cache:1", "project:exemplo/old:1"],
        },
      ],
    });
    expect(plan.expire.map((r) => r.id)).toEqual(["res-expired"]);
    expect(plan.releaseTerminal.map((r) => r.id)).toEqual(["res-terminal"]);
    expect(plan.blockRuns).toHaveLength(1);
    expect(plan.blockRuns[0]).toMatchObject({
      runId: "run-active",
      runnerId: "runner-1",
      keys: ["project:exemplo/migration:102"],
      reason: "reservation-expired",
    });
    expect(plan.blockRuns[0]!.error).toContain("project:exemplo/migration:102");
    const repeat = planResourceReconciliation({
      now,
      reservations: [
        { ...expired, state: "expired" },
        alive,
        { ...terminalActive, state: "released" },
        alreadyReleased,
      ],
      runs: [
        { id: "run-active", status: "blocked", assignedRunner: "runner-1" },
        { id: "run-terminal", status: "failed", assignedRunner: "runner-2" },
      ],
    });
    expect(repeat.expire).toEqual([]);
    expect(repeat.releaseTerminal.map((r) => r.id)).toEqual(["res-other"]);
    expect(repeat.blockRuns).toEqual([]);
    const afterRelease = planResourceReconciliation({
      now,
      reservations: [
        { ...expired, state: "expired" },
        { ...alive, state: "released" },
        { ...terminalActive, state: "released" },
        alreadyReleased,
      ],
      runs: [
        { id: "run-active", status: "blocked", assignedRunner: "runner-1" },
        { id: "run-terminal", status: "failed", assignedRunner: "runner-2" },
      ],
    });
    expect(afterRelease.expire).toEqual([]);
    expect(afterRelease.releaseTerminal).toEqual([]);
    expect(afterRelease.blockRuns).toEqual([]);
  });

  test("does not block a terminal run or a run with active reservations", () => {
    const plan = planResourceReconciliation({
      now,
      reservations: [
        reservation({
          id: "res-1",
          runId: "run-terminal",
          expiresAt: "2026-12-17T12:00:00.000Z",
          state: "active",
        }),
        reservation({
          id: "res-2",
          runId: "run-ok",
          resourceKey: "project:exemplo/ok:1",
          state: "active",
        }),
      ],
      runs: [
        { id: "run-terminal", status: "failed", assignedRunner: "runner-1" },
        {
          id: "run-ok",
          status: "running",
          assignedRunner: "runner-2",
          sharedResources: ["project:exemplo/ok:1"],
        },
      ],
    });
    expect(plan.expire.map((r) => r.id)).toEqual(["res-1"]);
    expect(plan.blockRuns).toEqual([]);
  });

  test("blocks active runs whose declared resources have missing, expired or released rows", () => {
    const missing = planResourceReconciliation({
      now,
      reservations: [],
      runs: [
        {
          id: "run-zero",
          status: "assigned",
          assignedRunner: "runner-1",
          sharedResources: [
            "project:exemplo/migration:102",
            "project:exemplo/migration:101",
          ],
        },
      ],
    });
    expect(missing.blockRuns).toHaveLength(1);
    expect(missing.blockRuns[0]).toMatchObject({
      runId: "run-zero",
      runnerId: "runner-1",
      keys: [
        "project:exemplo/migration:101",
        "project:exemplo/migration:102",
      ],
      reason: "reservation-missing",
    });
    expect(missing.blockRuns[0]!.error).toContain("project:exemplo/migration:102");
    expect(missing.blockRuns[0]!.error).toContain("reconcil");

    const expired = planResourceReconciliation({
      now,
      reservations: [
        reservation({
          id: "res-expired",
          resourceKey: "project:exemplo/migration:102",
          runId: "run-expired",
          state: "active",
          expiresAt: "2026-12-17T12:00:00.000Z",
        }),
      ],
      runs: [
        {
          id: "run-expired",
          status: "running",
          assignedRunner: "runner-1",
          sharedResources: ["project:exemplo/migration:102"],
        },
      ],
    });
    expect(expired.blockRuns[0]).toMatchObject({
      runId: "run-expired",
      reason: "reservation-expired",
    });
    expect(expired.blockRuns[0]!.error).toContain("expired");

    const released = planResourceReconciliation({
      now,
      reservations: [
        reservation({
          id: "res-released",
          resourceKey: "project:exemplo/migration:102",
          runId: "run-released",
          state: "released",
          releasedAt: "2026-12-17T11:59:30.000Z",
        }),
      ],
      runs: [
        {
          id: "run-released",
          status: "running",
          assignedRunner: "runner-1",
          sharedResources: ["project:exemplo/migration:102"],
        },
      ],
    });
    expect(released.blockRuns[0]).toMatchObject({
      runId: "run-released",
      reason: "reservation-missing",
    });
  });
});

describe("shared resource TTL policy", () => {
  test("uses the default TTL when policy does not configure one", () => {
    expect(resolveResourceTtlMs({}, "host")).toBe(DEFAULT_RESOURCE_TTL_MS);
    expect(resolveResourceTtlMs({}, "project")).toBe(DEFAULT_RESOURCE_TTL_MS);
    expect(resolveResourceTtlMs({}, "global")).toBe(DEFAULT_RESOURCE_TTL_MS);
  });

  test("resolves project default and per-scope overrides", () => {
    const policy = {
      sharedResourceTtlMs: 120_000,
      sharedResourceTtlByScopeMs: { host: 45_000, project: 90_000 },
    };
    expect(resolveResourceTtlMs(policy, "host")).toBe(45_000);
    expect(resolveResourceTtlMs(policy, "project")).toBe(90_000);
    expect(resolveResourceTtlMs(policy, "global")).toBe(120_000);
  });

  test("falls back safely on invalid TTL policy and reports errors", () => {
    expect(resolveResourceTtlMs({ sharedResourceTtlMs: -5 }, "host")).toBe(
      DEFAULT_RESOURCE_TTL_MS,
    );
    expect(resolveResourceTtlMs({ sharedResourceTtlMs: 12.5 }, "host")).toBe(
      DEFAULT_RESOURCE_TTL_MS,
    );
    expect(
      resolveResourceTtlMs(
        { sharedResourceTtlMs: 10_000, sharedResourceTtlByScopeMs: { host: 1 } },
        "host",
      ),
    ).toBe(10_000);
    expect(
      resolveResourceTtlMs({ sharedResourceTtlMs: MIN_RESOURCE_TTL_MS - 1 }, "host"),
    ).toBe(DEFAULT_RESOURCE_TTL_MS);
    expect(
      resolveResourceTtlMs({ sharedResourceTtlByScopeMs: "bad" }, "global"),
    ).toBe(DEFAULT_RESOURCE_TTL_MS);
    expect(validateResourceTtlPolicy({})).toEqual([]);
    expect(
      validateResourceTtlPolicy({
        sharedResourceTtlMs: 30_000,
        sharedResourceTtlByScopeMs: { host: 15_000 },
      }),
    ).toEqual([]);
    expect(
      validateResourceTtlPolicy({ sharedResourceTtlMs: -5 }).length,
    ).toBeGreaterThan(0);
    expect(
      validateResourceTtlPolicy({ sharedResourceTtlMs: 12.5 }).length,
    ).toBeGreaterThan(0);
    expect(
      validateResourceTtlPolicy({ sharedResourceTtlByScopeMs: { host: 0 } }).length,
    ).toBeGreaterThan(0);
    expect(
      validateResourceTtlPolicy({
        sharedResourceTtlByScopeMs: { host: "30000" },
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateResourceTtlPolicy({ sharedResourceTtlByScopeMs: "bad" }).length,
    ).toBeGreaterThan(0);
    expect(
      validateResourceTtlPolicy({
        sharedResourceTtlByScopeMs: { unknown: 10_000 },
      }).length,
    ).toBeGreaterThan(0);
  });

  test("model eligibility accepts valid TTL policy and rejects invalid or unknown keys", () => {
    const name = "opencode-go/deepseek-v4.1-flash";
    const base = { autonomy: 0, allowedModels: [`${name}#low`] };
    const available = [name];
    expect(eligibleModels("economy", available, base)).toHaveLength(1);
    expect(
      eligibleModels("economy", available, {
        ...base,
        sharedResourceTtlMs: 30_000,
        sharedResourceTtlByScopeMs: { host: 15_000 },
      }),
    ).toHaveLength(1);
    expect(
      eligibleModels("economy", available, {
        ...base,
        sharedResourceTtlMs: -1,
      }),
    ).toHaveLength(0);
    expect(
      eligibleModels("economy", available, {
        ...base,
        sharedResourceTtlByScopeMs: { host: 10 },
      }),
    ).toHaveLength(0);
    expect(
      eligibleModels("economy", available, { ...base, budget: 0 }),
    ).toHaveLength(0);
  });
});

describe("expiry, cache budget and cleanup triggers", () => {
  const persisted = {
    artifactPersisted: true,
    changesPresent: false,
    commitPersisted: false,
    bundlePersisted: false,
  };
  const policy: CleanupPolicy = {
    ...DEFAULT_CLEANUP_POLICY,
    ttlSeconds: {
      ...DEFAULT_CLEANUP_POLICY.ttlSeconds,
      "temp-dir": 60,
      cache: 3600,
    },
    cacheBudgetBytes: 1_000,
  };
  const now = "2026-12-17T12:00:00.000Z";
  const twoMinutesAgo = "2026-12-17T11:58:00.000Z";
  const thirtySecondsAgo = "2026-12-17T11:59:30.000Z";

  test("TTL is per resource kind and expiry alone never authorizes discard", () => {
    expect(resourceExpiry({ kind: "temp-dir", createdAt: twoMinutesAgo }, policy, now)).toEqual({
      kind: "temp-dir",
      ageSeconds: 120,
      ttlSeconds: 60,
      expired: true,
    });
    expect(resourceExpiry({ kind: "cache", createdAt: twoMinutesAgo }, policy, now)).toEqual({
      kind: "cache",
      ageSeconds: 120,
      ttlSeconds: 3600,
      expired: false,
    });

    const expiredTemp = {
      path: "/tmp/sf/runs/run-1/tmp",
      runId: "run-1",
      owner: "factory" as const,
      kind: "temp-dir" as const,
      activeConsumers: 0,
      createdAt: twoMinutesAgo,
    };
    const eligible = evaluateCleanup(expiredTemp, persisted, {
      policy,
      now,
      trigger: "periodic",
    });
    expect(eligible).toEqual({ allowed: true, reasons: [] });

    expect(
      evaluateCleanup(expiredTemp, persisted, {
        policy,
        now,
        trigger: "periodic",
      }),
    ).toEqual(evaluateCleanup(expiredTemp, persisted));

    expect(
      evaluateCleanup(expiredTemp, persisted, {
        policy,
        now,
        trigger: "run-end",
      }).allowed,
    ).toBe(true);

    const freshTemp = { ...expiredTemp, createdAt: thirtySecondsAgo };
    const notExpired = evaluateCleanup(freshTemp, persisted, {
      policy,
      now,
      trigger: "periodic",
    });
    expect(notExpired.allowed).toBe(false);
    expect(notExpired.reasons.join(" ")).toContain("not expired");

    const expiredUnknown = evaluateCleanup(
      { ...expiredTemp, owner: "unknown" },
      persisted,
      { policy, now, trigger: "periodic" },
    );
    expect(expiredUnknown.allowed).toBe(false);
    expect(expiredUnknown.reasons).toContain("ownership is not proven");

    const expiredBusy = evaluateCleanup(
      { ...expiredTemp, activeConsumers: 1 },
      persisted,
      { policy, now, trigger: "periodic" },
    );
    expect(expiredBusy.allowed).toBe(false);
    expect(expiredBusy.reasons.join(" ")).toContain("active consumer");

    const expiredUnpersisted = evaluateCleanup(
      expiredTemp,
      { ...persisted, artifactPersisted: false },
      { policy, now, trigger: "periodic" },
    );
    expect(expiredUnpersisted.allowed).toBe(false);
    expect(expiredUnpersisted.reasons).toContain("delivery has no verified artifact");

    const expiredDirty = evaluateCleanup(
      expiredTemp,
      { ...persisted, changesPresent: true },
      { policy, now, trigger: "periodic" },
    );
    expect(expiredDirty.allowed).toBe(false);
    expect(expiredDirty.reasons.join(" ")).toContain("unpersisted changes");
  });

  test("cleanup eligibility separates expiry/excess from ownership and delivery proofs", () => {
    const fresh = evaluateCleanupEligibility(
      { kind: "temp-dir", createdAt: thirtySecondsAgo },
      policy,
      { now, trigger: "periodic" },
    );
    expect(fresh.eligible).toBe(false);
    expect(fresh.expired).toBe(false);
    expect(fresh.reasons.join(" ")).toContain("not expired");

    const expired = evaluateCleanupEligibility(
      { kind: "temp-dir", createdAt: twoMinutesAgo },
      policy,
      { now, trigger: "periodic" },
    );
    expect(expired.eligible).toBe(true);
    expect(expired.expired).toBe(true);
    expect(expired.reasons).toEqual([]);

    const cacheWithinBudget = evaluateCleanupEligibility(
      { kind: "cache", createdAt: thirtySecondsAgo },
      policy,
      { now, trigger: "periodic", cacheExcess: false },
    );
    expect(cacheWithinBudget.eligible).toBe(false);
    expect(cacheWithinBudget.reasons.join(" ")).toContain("within budget");

    const cacheExcess = evaluateCleanupEligibility(
      { kind: "cache", createdAt: thirtySecondsAgo },
      policy,
      { now, trigger: "periodic", cacheExcess: true },
    );
    expect(cacheExcess.eligible).toBe(true);
    expect(cacheExcess.expired).toBe(false);
    expect(cacheExcess.cacheExcess).toBe(true);

    expect(
      evaluateCleanupEligibility(
        { kind: "cache", createdAt: thirtySecondsAgo },
        policy,
        { now, trigger: "disk-pressure", cacheExcess: true },
      ).eligible,
    ).toBe(true);
    expect(
      evaluateCleanupEligibility(
        { kind: "cache", createdAt: thirtySecondsAgo },
        policy,
        { now, trigger: "run-end" },
      ).eligible,
    ).toBe(true);
  });

  test("cache budget selects oldest excess per Runner/project and keeps within-budget caches pending", () => {
    const evaluation = evaluateCacheBudget(
      [
        { id: "newest", projectId: "p1", approximateBytes: 600, createdAt: "2026-12-17T11:00:00.000Z" },
        { id: "oldest", projectId: "p1", approximateBytes: 600, createdAt: "2026-12-17T09:00:00.000Z" },
        { id: "middle", projectId: "p1", approximateBytes: 600, createdAt: "2026-12-17T10:00:00.000Z" },
        { id: "other-project", projectId: "p2", approximateBytes: 2_000, createdAt: "2026-12-17T08:00:00.000Z" },
      ],
      {
        cacheBudgetBytes: 1_000,
        cacheBudgetBytesByProject: { p2: 5_000 },
      },
    );
    expect(evaluation.overBudget).toBe(true);
    expect(evaluation.totalBytes).toBe(3_800);
    expect(evaluation.budgetBytes).toBe(6_000);
    expect(evaluation.excessBytes).toBe(800);
    expect(evaluation.excessIds).toEqual(["oldest", "middle"]);
    expect(evaluation.byProject).toEqual([
      {
        projectId: "p1",
        totalBytes: 1_800,
        budgetBytes: 1_000,
        excessBytes: 800,
        overBudget: true,
        excessIds: ["oldest", "middle"],
      },
      {
        projectId: "p2",
        totalBytes: 2_000,
        budgetBytes: 5_000,
        excessBytes: 0,
        overBudget: false,
        excessIds: [],
      },
    ]);

    const within = evaluateCacheBudget(
      [
        { id: "a", projectId: "p1", approximateBytes: 400, createdAt: "2026-12-17T09:00:00.000Z" },
        { id: "b", projectId: "p1", approximateBytes: 600, createdAt: "2026-12-17T10:00:00.000Z" },
      ],
      { cacheBudgetBytes: 1_000 },
    );
    expect(within).toMatchObject({
      totalBytes: 1_000,
      budgetBytes: 1_000,
      excessBytes: 0,
      overBudget: false,
      excessIds: [],
    });

    const cacheBase = {
      path: "/tmp/sf/runs/run-1/cache/vitest",
      runId: "run-1",
      owner: "factory" as const,
      kind: "cache" as const,
      activeConsumers: 0,
      createdAt: thirtySecondsAgo,
    };
    const withinBudget = evaluateCleanup(cacheBase, persisted, {
      policy,
      now,
      trigger: "periodic",
      cacheExcess: false,
    });
    expect(withinBudget.allowed).toBe(false);
    expect(withinBudget.reasons.join(" ")).toContain("within budget and has not expired");
    expect(
      evaluateCleanup(cacheBase, persisted, {
        policy,
        now,
        trigger: "periodic",
        cacheExcess: true,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateCleanup(
        { ...cacheBase, activeConsumers: 1 },
        persisted,
        { policy, now, trigger: "periodic", cacheExcess: true },
      ).allowed,
    ).toBe(false);
    expect(
      evaluateCleanup(
        { ...cacheBase, owner: "unknown" },
        persisted,
        { policy, now, trigger: "periodic", cacheExcess: true },
      ).allowed,
    ).toBe(false);
    expect(
      evaluateCleanup(
        cacheBase,
        { ...persisted, changesPresent: true },
        { policy, now, trigger: "periodic", cacheExcess: true },
      ).allowed,
    ).toBe(false);
  });
});

describe("classification and model selection", () => {
  test("classifies a migration/auth ticket as premium", () => {
    const result = classifyTicket({
      title: "Migração de permissão de autorização",
      body: "Ajustar contrato concorrente e validar banco",
    });
    expect(result.risk).toBe("high");
    expect(result.recommendedModelTier).toBe("premium");
  });

  test("uses fallback when preferred model is unavailable", () => {
    const candidate = selectCandidate("economy", [
      "opencode-go/deepseek-v4.1-flash",
    ]);
    expect(candidate?.model).toBe("deepseek-v4.1-flash");
  });

  test("keeps every eligible fallback in chain order", () => {
    const chain = candidateChain("economy", [
      "opencode-go/deepseek-v4.1-flash",
      "opencode-go/deepseek-v4.1-flash-fast",
    ]);
    expect(chain.map((candidate) => candidate.model)).toEqual([
      "deepseek-v4.1-flash-fast",
      "deepseek-v4.1-flash",
    ]);
  });
});
