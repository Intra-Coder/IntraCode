import { describe, expect, test } from "bun:test";
import {
  MANIFEST_PHASES,
  normalizeManifestReports,
  planManifestReconciliation,
  planOfferReconciliation,
  type RunnerManifestReport,
  type RunStatus,
} from "../index";

const report = (
  overrides: Partial<RunnerManifestReport & { runnerId: string }> = {},
): RunnerManifestReport & { runnerId: string } => ({
  runnerId: "runner-a",
  runId: "run-1",
  phase: "running",
  synced: false,
  fencingToken: 1,
  outcomeStatus: null,
  runtimeAvailable: true,
  worktreePresent: true,
  deliveryPersisted: false,
  recoveryChecksum: null,
  updatedAt: "2026-12-18T12:00:00.000Z",
  ...overrides,
});

const activeRun = (
  status: RunStatus = "running",
  overrides: Partial<{
    id: string;
    assignedRunner: string | null;
    fencingToken: number;
    hasPersistedDelivery: boolean;
  }> = {},
) => ({
  id: overrides.id ?? "run-1",
  status,
  assignedRunner:
    overrides.assignedRunner === undefined
      ? "runner-a"
      : overrides.assignedRunner,
  fencingToken: overrides.fencingToken ?? 1,
  hasPersistedDelivery: overrides.hasPersistedDelivery ?? false,
});

describe("manifest reconciliation planning", () => {
  test("closes an interrupted running manifest without persisted delivery as failed with reason", () => {
    const decision = planManifestReconciliation({
      run: activeRun(),
      report: report({ phase: "running" }),
    });
    expect(decision).toMatchObject({
      action: "close",
      status: "failed",
      reason: "interrupted-no-delivery",
    });
    if (decision.action !== "close") throw new Error("expected close");
    expect(decision.error).toContain("reconcil");
    expect(decision.result).toMatchObject({
      reason: "reconciliation",
      reconciled: true,
      reconciliation: {
        reason: "interrupted-no-delivery",
        runnerId: "runner-a",
        phase: "running",
        fencingToken: 1,
        persistedDelivery: false,
      },
    });
  });

  test("ignores reports from another holder, stale fencing tokens or terminal runs", () => {
    expect(
      planManifestReconciliation({
        run: activeRun(),
        report: report({ runnerId: "runner-b" }),
      }),
    ).toEqual({ action: "ignore", reason: "runner-mismatch" });
    expect(
      planManifestReconciliation({
        run: activeRun(),
        report: report({ fencingToken: 2 }),
      }),
    ).toEqual({ action: "ignore", reason: "stale-fencing-token" });
    expect(
      planManifestReconciliation({
        run: activeRun("succeeded"),
        report: report(),
      }),
    ).toEqual({ action: "ignore", reason: "run-not-active" });
  });

  test("covers every manifest phase without false success or cleanup", () => {
    for (const phase of MANIFEST_PHASES) {
      expect(
        planManifestReconciliation({
          run: activeRun("running"),
          report: report({ phase, synced: false }),
        }),
      ).toBeDefined();
    }

    expect(
      planManifestReconciliation({
        run: activeRun(),
        report: report({ phase: "allocated" }),
      }),
    ).toMatchObject({
      action: "close",
      status: "failed",
      reason: "interrupted-no-delivery",
    });

    expect(
      planManifestReconciliation({
        run: activeRun(),
        report: report({
          phase: "running",
          runtimeAvailable: false,
          worktreePresent: false,
        }),
      }),
    ).toMatchObject({
      action: "close",
      status: "failed",
      reason: "runtime-absent",
    });

    expect(
      planManifestReconciliation({
        run: activeRun(),
        report: report({
          phase: "delivered",
          deliveryPersisted: true,
        }),
      }),
    ).toMatchObject({
      action: "close",
      status: "failed",
      reason: "delivery-not-persisted",
    });

    expect(
      planManifestReconciliation({
        run: activeRun(),
        report: report({
          phase: "delivered",
          deliveryPersisted: true,
        }),
        // The report claims delivery, but only the Orchestrator persisted
        // delivery proof counts.
      }),
    ).not.toMatchObject({ action: "complete" });

    expect(
      planManifestReconciliation({
        run: activeRun(),
        report: report({
          phase: "cleanup-deferred",
          deliveryPersisted: true,
        }),
      }),
    ).toMatchObject({
      action: "close",
      status: "blocked",
      reason: "delivery-not-persisted",
    });

    expect(
      planManifestReconciliation({
        run: activeRun(),
        report: report({
          phase: "cleaned",
          synced: true,
          outcomeStatus: "succeeded",
          deliveryPersisted: true,
        }),
      }),
    ).toMatchObject({
      action: "close",
      status: "failed",
      reason: "unverified-success",
    });

    expect(
      planManifestReconciliation({
        run: activeRun(),
        report: report({
          phase: "failed",
          outcomeStatus: "failed",
        }),
      }),
    ).toMatchObject({
      action: "close",
      status: "failed",
      reason: "local-failure",
    });

    expect(
      planManifestReconciliation({
        run: activeRun(),
        report: report({
          phase: "cleanup-deferred",
          outcomeStatus: "blocked",
        }),
      }),
    ).toMatchObject({
      action: "close",
      status: "blocked",
      reason: "local-failure",
    });
  });

  test("reconciles verified persisted delivery only when the Orchestrator holds both artifacts", () => {
    expect(
      planManifestReconciliation({
        run: activeRun("running", { hasPersistedDelivery: true }),
        report: report({
          phase: "cleaned",
          synced: true,
          outcomeStatus: "succeeded",
        }),
      }),
    ).toMatchObject({
      action: "complete",
      status: "succeeded",
      reason: "verified-delivery",
    });

    expect(
      planManifestReconciliation({
        run: activeRun("running", { hasPersistedDelivery: true }),
        report: report({ phase: "delivered", outcomeStatus: null }),
      }),
    ).toMatchObject({
      action: "noop",
      reason: "persisted-delivery-awaiting-runner",
    });
  });
});

describe("manifest report normalization", () => {
  test("accepts all phases and strips unknown fields so reports carry no secrets", () => {
    const parsed = normalizeManifestReports([
      {
        runId: "run-1",
        phase: "cleanup-deferred",
        synced: false,
        fencingToken: 2,
        outcomeStatus: "blocked",
        runtimeAvailable: true,
        worktreePresent: false,
        deliveryPersisted: false,
        recoveryChecksum: "a".repeat(64),
        updatedAt: "2026-12-18T12:00:00.000Z",
        prompt: "secret prompt",
        content: "secret content",
      },
    ]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("expected valid report");
    expect(parsed.value).toEqual([
      {
        runId: "run-1",
        phase: "cleanup-deferred",
        synced: false,
        fencingToken: 2,
        outcomeStatus: "blocked",
        runtimeAvailable: true,
        worktreePresent: false,
        deliveryPersisted: false,
        recoveryChecksum: "a".repeat(64),
        updatedAt: "2026-12-18T12:00:00.000Z",
      },
    ]);
    expect(JSON.stringify(parsed.value)).not.toContain("secret");
  });

  test("rejects malformed, oversized or unsupported reports", () => {
    expect(normalizeManifestReports("nope").ok).toBeFalse();
    expect(normalizeManifestReports([{ runId: "run-1" }]).ok).toBeFalse();
    expect(
      normalizeManifestReports([
        { runId: "run-1", phase: "unknown", synced: false },
      ]).ok,
    ).toBeFalse();
    expect(
      normalizeManifestReports([
        {
          runId: "run-1",
          phase: "running",
          synced: false,
          recoveryChecksum: "not-a-checksum",
        },
      ]).ok,
    ).toBeFalse();
    expect(
      normalizeManifestReports(
        Array.from({ length: 501 }, (_, index) => ({
          runId: `run-${index}`,
          phase: "cleaned",
          synced: true,
        })),
      ).ok,
    ).toBeFalse();
  });
});

describe("offer reconciliation planning", () => {
  const offer = (overrides: Record<string, unknown> = {}) => ({
    id: "offer-1",
    runId: "run-1",
    runnerId: "runner-a",
    projectId: "project-1",
    task: "explore" as const,
    state: "confirmed" as const,
    leaseMs: 10_000,
    offeredAt: "2026-12-18T11:59:55.000Z",
    expiresAt: "2026-12-18T12:00:30.000Z",
    confirmedAt: "2026-12-18T11:59:56.000Z",
    expiredAt: null,
    releasedAt: null,
    fencingToken: 1,
    ...overrides,
  });

  test("flags active runs whose current-epoch offer is missing, expired, released or unconfirmed", () => {
    const run = {
      id: "run-1",
      status: "running" as RunStatus,
      assignedRunner: "runner-a",
      fencingToken: 1,
    };
    expect(
      planOfferReconciliation({ runs: [run], offers: [], now: "2026-12-18T12:00:00.000Z" }),
    ).toEqual([
      expect.objectContaining({
        runId: "run-1",
        runnerId: "runner-a",
        reason: "offer-missing",
      }),
    ]);
    expect(
      planOfferReconciliation({
        runs: [run],
        offers: [offer({ state: "released" })],
        now: "2026-12-18T12:00:00.000Z",
      })[0]?.reason,
    ).toBe("offer-released");
    expect(
      planOfferReconciliation({
        runs: [run],
        offers: [offer({ state: "expired" })],
        now: "2026-12-18T12:00:00.000Z",
      })[0]?.reason,
    ).toBe("offer-expired");
    expect(
      planOfferReconciliation({
        runs: [run],
        offers: [offer({ state: "offered" })],
        now: "2026-12-18T12:00:00.000Z",
      })[0]?.reason,
    ).toBe("offer-unconfirmed");
    expect(
      planOfferReconciliation({
        runs: [run],
        offers: [offer({ runnerId: "runner-b" })],
        now: "2026-12-18T12:00:00.000Z",
      })[0]?.reason,
    ).toBe("offer-holder-mismatch");
    expect(
      planOfferReconciliation({
        runs: [run],
        offers: [offer({ fencingToken: 0 })],
        now: "2026-12-18T12:00:00.000Z",
      })[0]?.reason,
    ).toBe("offer-missing");
  });

  test("accepts a valid pending offer for assigned and a confirmed offer for running", () => {
    expect(
      planOfferReconciliation({
        runs: [
          {
            id: "run-1",
            status: "assigned",
            assignedRunner: "runner-a",
            fencingToken: 1,
          },
        ],
        offers: [offer({ state: "offered" })],
        now: "2026-12-18T12:00:00.000Z",
      }),
    ).toEqual([]);
    expect(
      planOfferReconciliation({
        runs: [
          {
            id: "run-1",
            status: "assigned",
            assignedRunner: "runner-a",
            fencingToken: 1,
          },
        ],
        offers: [],
        now: "2026-12-18T12:00:00.000Z",
      }),
    ).toEqual([]);
    expect(
      planOfferReconciliation({
        runs: [
          {
            id: "run-1",
            status: "running",
            assignedRunner: "runner-a",
            fencingToken: 1,
          },
        ],
        offers: [offer({ state: "confirmed" })],
        now: "2026-12-18T12:00:00.000Z",
      }),
    ).toEqual([]);
  });
});
