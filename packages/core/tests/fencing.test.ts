import { describe, expect, test } from "bun:test";
import {
  evaluateFencingToken,
  fencingRejectionMessage,
  resolveRunHolder,
  type CapacityReservation,
  type RunnerOffer,
} from "../index";

const now = new Date("2026-12-18T12:00:00.000Z");

function offer(overrides: Partial<RunnerOffer> = {}): RunnerOffer {
  return {
    id: "offer-1",
    runId: "run-1",
    runnerId: "runner-a",
    projectId: "project-1",
    task: "explore",
    state: "confirmed",
    leaseMs: 10_000,
    offeredAt: "2026-12-18T11:59:55.000Z",
    expiresAt: "2026-12-18T11:59:59.000Z",
    confirmedAt: "2026-12-18T11:59:56.000Z",
    expiredAt: null,
    releasedAt: null,
    fencingToken: 1,
    ...overrides,
  };
}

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
    acquiredAt: "2026-12-18T11:59:55.000Z",
    expiresAt: "2026-12-18T12:00:30.000Z",
    version: 1,
    ttlMs: 60_000,
    expiredAt: null,
    releasedAt: null,
    fencingToken: 1,
    ...overrides,
  };
}

describe("monotonic fencing token", () => {
  test("accepts only the current token and classifies stale or malformed tokens", () => {
    expect(
      evaluateFencingToken({ currentToken: 2, presentedToken: 2 }),
    ).toEqual({ accepted: true, fencingToken: 2 });
    expect(
      evaluateFencingToken({ currentToken: 2, presentedToken: 1 }),
    ).toEqual({ accepted: false, reason: "stale-token", presentedToken: 1 });
    expect(
      evaluateFencingToken({ currentToken: 2, presentedToken: 3 }),
    ).toEqual({ accepted: false, reason: "invalid-token", presentedToken: 3 });
    expect(
      evaluateFencingToken({ currentToken: 2, presentedToken: undefined }),
    ).toEqual({ accepted: false, reason: "missing-token", presentedToken: null });
    expect(
      evaluateFencingToken({ currentToken: 2, presentedToken: 0 }),
    ).toEqual({ accepted: false, reason: "missing-token", presentedToken: 0 });
    expect(
      evaluateFencingToken({ currentToken: 2, presentedToken: "2" }),
    ).toEqual({ accepted: false, reason: "missing-token", presentedToken: null });
    expect(
      evaluateFencingToken({ currentToken: 0, presentedToken: 1 }),
    ).toEqual({ accepted: false, reason: "invalid-token", presentedToken: 1 });
    expect(fencingRejectionMessage("stale-token")).toContain("rejected");
    expect(fencingRejectionMessage("missing-token")).toContain("required");
  });
});

describe("run holder state", () => {
  test("describes the active holder for the current fencing token", () => {
    const holder = resolveRunHolder({
      runId: "run-1",
      status: "running",
      assignedRunner: "runner-a",
      fencingToken: 1,
      offers: [offer(), offer({ id: "old", runnerId: "runner-a", fencingToken: 0 })],
      capacityReservations: [reservation()],
      now,
    });
    expect(holder).toEqual({
      runId: "run-1",
      runnerId: "runner-a",
      fencingToken: 1,
      active: true,
      offerId: "offer-1",
      offerState: "confirmed",
      leaseExpiresAt: "2026-12-18T11:59:59.000Z",
      capacityReservationId: "cap-1",
      capacityReservationState: "active",
      expiresAt: "2026-12-18T12:00:30.000Z",
    });
  });

  test("marks the holder inactive when its offer, reservation or assignment is no longer current", () => {
    expect(
      resolveRunHolder({
        runId: "run-1",
        status: "queued",
        assignedRunner: null,
        fencingToken: 2,
        offers: [
          offer({ id: "offer-1", fencingToken: 1, state: "expired" }),
          offer({ id: "offer-2", fencingToken: 2, state: "offered" }),
        ],
        capacityReservations: [
          reservation({ id: "cap-2", state: "pending", fencingToken: 2 }),
        ],
        now,
      }),
    ).toMatchObject({
      runnerId: null,
      fencingToken: 2,
      active: false,
      offerId: "offer-2",
      offerState: "offered",
      capacityReservationId: "cap-2",
      capacityReservationState: "pending",
    });

    expect(
      resolveRunHolder({
        runId: "run-1",
        status: "running",
        assignedRunner: "runner-b",
        fencingToken: 2,
        offers: [
          offer({
            id: "offer-a",
            runnerId: "runner-a",
            fencingToken: 1,
            state: "confirmed",
          }),
        ],
        capacityReservations: [
          reservation({
            id: "cap-a",
            runnerId: "runner-a",
            fencingToken: 1,
          }),
        ],
        now,
      }),
    ).toMatchObject({
      runnerId: "runner-b",
      fencingToken: 2,
      active: false,
      offerId: null,
      capacityReservationId: null,
    });

    expect(
      resolveRunHolder({
        runId: "run-1",
        status: "running",
        assignedRunner: "runner-a",
        fencingToken: 2,
        offers: [
          offer({
            id: "offer-2",
            fencingToken: 2,
            state: "offered",
            expiresAt: "2026-12-18T11:59:00.000Z",
          }),
        ],
        capacityReservations: [
          reservation({ id: "cap-2", fencingToken: 2 }),
        ],
        now,
      }).active,
    ).toBe(false);

    expect(
      resolveRunHolder({
        runId: "run-1",
        status: "running",
        assignedRunner: "runner-a",
        fencingToken: 2,
        offers: [
          offer({
            id: "offer-2",
            fencingToken: 2,
            expiresAt: "2026-12-18T12:00:30.000Z",
          }),
        ],
        capacityReservations: [
          reservation({
            id: "cap-2",
            fencingToken: 2,
            expiresAt: "2026-12-18T12:00:00.000Z",
          }),
        ],
        now,
      }).active,
    ).toBe(false);
  });
});
