import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_RESERVATION_TTL_MS,
  MAX_CAPACITY_RESERVATION_TTL_MS,
  MIN_CAPACITY_RESERVATION_TTL_MS,
  evaluateCapacityReservationRenewal,
  isCapacityReservationActive,
  isLostReservationReason,
  planCapacityReconciliation,
  resolveCapacityReservationTtlMs,
  validateCapacityReservationTtlPolicy,
  type CapacityReservation,
  type ReconciliationRunSlice,
} from "../index";

const now = new Date("2026-12-18T12:00:00.000Z");

function reservation(
  overrides: Partial<CapacityReservation> = {},
): CapacityReservation {
  return {
    id: "cap-1",
    runId: "run-1",
    runnerId: "runner-a",
    projectId: "project-1",
    task: "explore",
    diskMb: 1024,
    memoryMb: 512,
    cpuCores: 1,
    state: "active",
    acquiredAt: "2026-12-18T11:59:30.000Z",
    expiresAt: "2026-12-18T12:00:30.000Z",
    version: 1,
    ttlMs: 60_000,
    expiredAt: null,
    releasedAt: null,
    fencingToken: 1,
    ...overrides,
  };
}

function run(overrides: Partial<ReconciliationRunSlice> = {}): ReconciliationRunSlice {
  return {
    id: "run-1",
    status: "running",
    assignedRunner: "runner-a",
    sharedResources: [],
    ...overrides,
  };
}

describe("capacity reservation TTL policy", () => {
  test("validates and resolves the policy TTL with a bounded default", () => {
    expect(DEFAULT_CAPACITY_RESERVATION_TTL_MS).toBeGreaterThan(0);
    expect(resolveCapacityReservationTtlMs({})).toBe(
      DEFAULT_CAPACITY_RESERVATION_TTL_MS,
    );
    expect(
      resolveCapacityReservationTtlMs({ capacityReservationTtlMs: 5_000 }),
    ).toBe(5_000);
    expect(
      resolveCapacityReservationTtlMs({ capacityReservationTtlMs: "bad" }),
    ).toBe(DEFAULT_CAPACITY_RESERVATION_TTL_MS);
    expect(
      validateCapacityReservationTtlPolicy({ capacityReservationTtlMs: 5_000 }),
    ).toEqual([]);
    expect(
      validateCapacityReservationTtlPolicy({ capacityReservationTtlMs: 1 }),
    ).not.toEqual([]);
    expect(
      validateCapacityReservationTtlPolicy({
        capacityReservationTtlMs: MIN_CAPACITY_RESERVATION_TTL_MS - 1,
      }),
    ).not.toEqual([]);
    expect(
      validateCapacityReservationTtlPolicy({
        capacityReservationTtlMs: MAX_CAPACITY_RESERVATION_TTL_MS + 1,
      }),
    ).not.toEqual([]);
    expect(
      validateCapacityReservationTtlPolicy({ capacityReservationTtlMs: 1.5 }),
    ).not.toEqual([]);
  });
});

describe("capacity reservation renewal", () => {
  test("renews only an active, unexpired reservation with confirmed progress", () => {
    expect(
      evaluateCapacityReservationRenewal(reservation(), {
        now,
        progressConfirmed: true,
      }),
    ).toEqual({ renewable: true, reason: "renewed" });
    expect(
      evaluateCapacityReservationRenewal(reservation(), {
        now,
        progressConfirmed: false,
      }),
    ).toEqual({ renewable: false, reason: "no-progress" });
  });

  test("refuses renewal after expiry or release and never renews a pending offer", () => {
    expect(
      evaluateCapacityReservationRenewal(
        reservation({ expiresAt: "2026-12-18T12:00:00.000Z" }),
        { now, progressConfirmed: true },
      ),
    ).toEqual({ renewable: false, reason: "expired" });
    expect(
      evaluateCapacityReservationRenewal(reservation({ state: "expired" }), {
        now,
        progressConfirmed: true,
      }),
    ).toEqual({ renewable: false, reason: "expired" });
    expect(
      evaluateCapacityReservationRenewal(reservation({ state: "released" }), {
        now,
        progressConfirmed: true,
      }),
    ).toEqual({ renewable: false, reason: "released" });
    expect(
      evaluateCapacityReservationRenewal(reservation({ state: "pending" }), {
        now,
        progressConfirmed: true,
      }),
    ).toEqual({ renewable: false, reason: "pending" });
  });

  test("authorizes only an active unexpired reservation", () => {
    expect(isCapacityReservationActive(reservation(), now)).toBe(true);
    expect(
      isCapacityReservationActive(
        reservation({ expiresAt: "2026-12-18T12:00:00.000Z" }),
        now,
      ),
    ).toBe(false);
    expect(
      isCapacityReservationActive(reservation({ state: "pending" }), now),
    ).toBe(false);
  });
});

describe("capacity lost authority reasons", () => {
  test("recognizes capacity reservation loss as a reconciliation loss", () => {
    expect(isLostReservationReason("capacity-reservation-expired")).toBe(true);
    expect(isLostReservationReason("capacity-reservation-missing")).toBe(true);
    expect(isLostReservationReason("reservation-expired")).toBe(true);
    expect(isLostReservationReason("capacity")).toBe(false);
  });
});

describe("capacity reconciliation plan", () => {
  test("expires lapsed reservations, blocks owners and releases terminal rows", () => {
    const plan = planCapacityReconciliation({
      reservations: [
        reservation({ id: "cap-expired", runId: "run-running" }),
        reservation({
          id: "cap-pending-expired",
          runId: "run-assigned",
          state: "pending",
        }),
        reservation({
          id: "cap-terminal",
          runId: "run-succeeded",
          expiresAt: "2026-12-18T12:02:00.000Z",
        }),
      ],
      runs: [
        run({ id: "run-running", status: "running" }),
        run({ id: "run-assigned", status: "assigned" }),
        run({ id: "run-succeeded", status: "succeeded" }),
      ],
      now: new Date("2026-12-18T12:01:00.000Z"),
    });
    expect(plan.expire.map((row) => row.id).sort()).toEqual([
      "cap-expired",
      "cap-pending-expired",
    ]);
    expect(plan.releaseTerminal.map((row) => row.id)).toEqual([
      "cap-terminal",
    ]);
    expect(plan.blockRuns).toHaveLength(2);
    const assigned = plan.blockRuns.find(
      (entry) => entry.runId === "run-assigned",
    );
    expect(assigned?.reason).toBe("capacity-reservation-expired");
    expect(assigned?.reservationId).toBe("cap-pending-expired");
    expect(assigned?.error).toContain("reconcil");
    const running = plan.blockRuns.find(
      (entry) => entry.runId === "run-running",
    );
    expect(running?.reason).toBe("capacity-reservation-expired");
    expect(running?.reservationId).toBe("cap-expired");
  });

  test("expires lapsed reservations before releasing terminal rows per reconciliation order", () => {
    const plan = planCapacityReconciliation({
      reservations: [
        reservation({
          id: "cap-terminal-expired",
          runId: "run-succeeded",
          expiresAt: "2026-12-18T12:00:00.000Z",
        }),
        reservation({
          id: "cap-terminal-active",
          runId: "run-blocked",
        }),
      ],
      runs: [
        run({ id: "run-succeeded", status: "succeeded" }),
        run({ id: "run-blocked", status: "blocked" }),
      ],
      now: new Date("2026-12-18T12:00:00.000Z"),
    });
    expect(plan.expire.map((row) => row.id)).toEqual([
      "cap-terminal-expired",
    ]);
    expect(plan.releaseTerminal.map((row) => row.id)).toEqual([
      "cap-terminal-active",
    ]);
  });

  test("blocks active runs without capacity authority and keeps offered runs pending", () => {
    const plan = planCapacityReconciliation({
      reservations: [
        reservation({
          id: "cap-pending",
          runId: "run-offered",
          state: "pending",
          expiresAt: "2026-12-18T12:01:30.000Z",
        }),
        reservation({
          id: "cap-pending-running",
          runId: "run-pending-running",
          state: "pending",
          expiresAt: "2026-12-18T12:01:30.000Z",
        }),
      ],
      runs: [
        run({ id: "run-offered", status: "assigned" }),
        run({ id: "run-missing", status: "running" }),
        run({
          id: "run-pending-running",
          status: "running",
          assignedRunner: "runner-b",
        }),
      ],
      now,
    });
    expect(plan.expire).toEqual([]);
    const missing = plan.blockRuns.find(
      (entry) => entry.runId === "run-missing",
    );
    expect(missing?.reason).toBe("capacity-reservation-missing");
    expect(missing?.reservationId).toBeNull();
    const pendingRunning = plan.blockRuns.find(
      (entry) => entry.runId === "run-pending-running",
    );
    expect(pendingRunning?.reason).toBe("capacity-reservation-missing");
    expect(pendingRunning?.reservationId).toBe("cap-pending-running");
    expect(
      plan.blockRuns.some((entry) => entry.runId === "run-offered"),
    ).toBe(false);
  });
});
