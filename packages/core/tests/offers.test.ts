import { describe, expect, test } from "bun:test";
import {
  DEFAULT_OFFER_TTL_MS,
  evaluateOfferConfirmation,
  isOfferExpired,
  isOfferPending,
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
    state: "offered",
    leaseMs: 10_000,
    offeredAt: "2026-12-18T11:59:55.000Z",
    expiresAt: "2026-12-18T12:00:05.000Z",
    confirmedAt: null,
    expiredAt: null,
    releasedAt: null,
    fencingToken: 1,
    ...overrides,
  };
}

describe("runner offer lease", () => {
  test("uses a bounded default lease for offers", () => {
    expect(DEFAULT_OFFER_TTL_MS).toBeGreaterThan(0);
    expect(Number.isFinite(DEFAULT_OFFER_TTL_MS)).toBe(true);
  });

  test("accepts confirmation from the offered runner only before expiry", () => {
    expect(
      evaluateOfferConfirmation(offer(), { runnerId: "runner-a", now }),
    ).toEqual({ allowed: true, alreadyConfirmed: false });
    expect(isOfferPending(offer(), now)).toBe(true);
    expect(isOfferExpired(offer(), now)).toBe(false);

    expect(
      evaluateOfferConfirmation(offer(), {
        runnerId: "runner-b",
        now,
      }),
    ).toEqual({ allowed: false, reason: "runner-mismatch" });

    const atExpiry = new Date("2026-12-18T12:00:05.000Z");
    expect(
      evaluateOfferConfirmation(offer(), { runnerId: "runner-a", now: atExpiry }),
    ).toEqual({ allowed: false, reason: "expired" });
    expect(isOfferPending(offer(), atExpiry)).toBe(false);
    expect(isOfferExpired(offer(), atExpiry)).toBe(true);
  });

  test("rejects expired or released offers and repeats confirmation idempotently", () => {
    expect(
      evaluateOfferConfirmation(
        offer({ state: "expired", expiredAt: "2026-12-18T12:00:05.000Z" }),
        { runnerId: "runner-a", now },
      ),
    ).toEqual({ allowed: false, reason: "expired" });
    expect(
      evaluateOfferConfirmation(
        offer({ state: "released", releasedAt: "2026-12-18T11:59:59.000Z" }),
        { runnerId: "runner-a", now },
      ),
    ).toEqual({ allowed: false, reason: "released" });
    expect(
      evaluateOfferConfirmation(
        offer({
          state: "confirmed",
          confirmedAt: "2026-12-18T11:59:57.000Z",
        }),
        { runnerId: "runner-a", now },
      ),
    ).toEqual({ allowed: true, alreadyConfirmed: true });
    expect(
      evaluateOfferConfirmation(
        offer({ state: "confirmed", confirmedAt: "2026-12-18T11:59:57.000Z" }),
        { runnerId: "runner-a", runId: "other-run", now },
      ),
    ).toEqual({ allowed: false, reason: "run-mismatch" });
  });
});
