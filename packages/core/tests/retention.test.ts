import { describe, expect, test } from "bun:test";
import {
  DEFAULT_RETENTION_POLICY,
  RETENTION_ITEM_KINDS,
  evaluateRetentionItem,
  planRetention,
  resolveRetentionPolicy,
  retentionItemExpiry,
  validateRetentionPolicy,
  type RetentionItemFacts,
} from "../index";

describe("project retention policy", () => {
  test("defines deadlines for persisted artifacts, recovery copies, old run results and recovery areas", () => {
    expect(RETENTION_ITEM_KINDS).toEqual([
      "artifact",
      "recovery-copy",
      "run-result",
      "recovery-area",
    ]);
    expect(Object.keys(DEFAULT_RETENTION_POLICY.ttlSeconds).sort()).toEqual(
      [...RETENTION_ITEM_KINDS].sort(),
    );
    for (const kind of RETENTION_ITEM_KINDS) {
      expect(DEFAULT_RETENTION_POLICY.ttlSeconds[kind]).toBeGreaterThan(0);
    }
  });

  test("validates project policy overrides and resolves partial deadlines", () => {
    expect(validateRetentionPolicy({})).toEqual([]);
    expect(
      validateRetentionPolicy({
        retention: {
          ttlSeconds: {
            artifact: 120,
            "recovery-copy": 60,
            "run-result": 0,
            "recovery-area": 30,
          },
        },
      }),
    ).toEqual([]);

    const policy = resolveRetentionPolicy({
      retention: {
        ttlSeconds: { artifact: 120, "recovery-copy": 60 },
      },
    });
    expect(policy.ttlSeconds).toEqual({
      ...DEFAULT_RETENTION_POLICY.ttlSeconds,
      artifact: 120,
      "recovery-copy": 60,
    });
    expect(
      resolveRetentionPolicy({
        retention: { ttlSeconds: { artifact: -1, "run-result": "x" } },
      }).ttlSeconds.artifact,
    ).toBe(DEFAULT_RETENTION_POLICY.ttlSeconds.artifact);
    expect(resolveRetentionPolicy(undefined)).toEqual(
      DEFAULT_RETENTION_POLICY,
    );

    const errors = validateRetentionPolicy({
      retention: {
        ttlSeconds: {
          artifact: -1,
          "run-result": "soon",
          unknown: 10,
        },
      },
    });
    expect(errors.join("\n")).toContain(
      "retention.ttlSeconds.artifact must be a non-negative finite number",
    );
    expect(errors.join("\n")).toContain(
      "retention.ttlSeconds.run-result must be a non-negative finite number",
    );
    expect(errors.join("\n")).toContain(
      "retention.ttlSeconds.unknown is not supported",
    );
    expect(
      validateRetentionPolicy({ retention: "soon" }).join("\n"),
    ).toContain("retention must be an object");
  });

  test("computes expiry by retention item kind", () => {
    const policy = {
      ttlSeconds: { ...DEFAULT_RETENTION_POLICY.ttlSeconds, artifact: 60 },
    };
    const now = "2026-12-18T12:01:00.000Z";
    const expired = retentionItemExpiry(
      { kind: "artifact", createdAt: "2026-12-18T12:00:00.000Z" },
      policy,
      now,
    );
    expect(expired).toEqual({
      kind: "artifact",
      ageSeconds: 60,
      ttlSeconds: 60,
      expiresAt: "2026-12-18T12:01:00.000Z",
      expired: true,
    });
    const fresh = retentionItemExpiry(
      { kind: "recovery-copy", createdAt: "2026-12-18T11:59:30.000Z" },
      policy,
      now,
    );
    expect(fresh.expired).toBe(false);
    expect(fresh.ttlSeconds).toBe(
      DEFAULT_RETENTION_POLICY.ttlSeconds["recovery-copy"],
    );
    const unknownAge = retentionItemExpiry(
      { kind: "run-result", createdAt: null },
      policy,
      now,
    );
    expect(unknownAge.ageSeconds).toBeNull();
    expect(unknownAge.expired).toBe(false);
  });
});

const now = "2026-12-18T12:00:00.000Z";
const policy = {
  ttlSeconds: {
    artifact: 60,
    "recovery-copy": 60,
    "run-result": 60,
    "recovery-area": 60,
  },
};

function item(overrides: Partial<RetentionItemFacts> = {}): RetentionItemFacts {
  return {
    id: "artifact-1",
    kind: "artifact",
    runId: "run-1",
    owner: "factory",
    createdAt: "2026-12-18T11:58:00.000Z",
    activeConsumers: 0,
    lifecycle: "terminal",
    deliveryPersisted: true,
    changesPresent: false,
    approximateBytes: 1024,
    ...overrides,
  };
}

describe("retention protection and cleanup candidates", () => {
  test("keeps active runs, reviews, integrations and unknown lifecycles protected even past the deadline", () => {
    for (const [lifecycle, expected] of [
      ["active", "run is still active"],
      ["in-review", "delivery is in review"],
      ["in-integration", "delivery is in integration"],
      ["unknown", "run lifecycle is unknown"],
    ] as const) {
      const result = evaluateRetentionItem(
        item({ lifecycle }),
        policy,
        { now },
      );
      expect(result.expired).toBe(true);
      expect(result.protected).toBe(true);
      expect(result.cleanupCandidate).toBe(false);
      expect(result.status).toBe("protected");
      expect(result.protectedReasons.join(" ")).toContain(expected);
    }
  });

  test("protects an accepted delivery until its terminal deadline and then makes it a cleanup candidate", () => {
    const acceptedWithinDeadline = evaluateRetentionItem(
      item({
        lifecycle: "accepted",
        createdAt: "2026-12-18T11:59:30.000Z",
      }),
      policy,
      { now },
    );
    expect(acceptedWithinDeadline.expired).toBe(false);
    expect(acceptedWithinDeadline.protected).toBe(true);
    expect(acceptedWithinDeadline.status).toBe("protected");
    expect(acceptedWithinDeadline.cleanupCandidate).toBe(false);
    expect(acceptedWithinDeadline.protectedReasons.join(" ")).toContain(
      "accepted delivery",
    );

    const acceptedExpired = evaluateRetentionItem(
      item({ lifecycle: "accepted" }),
      policy,
      { now },
    );
    expect(acceptedExpired.expired).toBe(true);
    expect(acceptedExpired.protected).toBe(false);
    expect(acceptedExpired.cleanupCandidate).toBe(true);
    expect(acceptedExpired.status).toBe("expirable");
    expect(acceptedExpired.reason).toContain("retention expired");
    expect(acceptedExpired.reason).toContain("ownership proven");
    expect(acceptedExpired.reason).toContain("zero active consumers");
    expect(acceptedExpired.reason).toContain("delivery persisted");
    expect(acceptedExpired.approximateBytes).toBe(1024);
  });

  test("retains terminal deliveries inside the deadline and produces expiry candidates after it", () => {
    const fresh = evaluateRetentionItem(
      item({ createdAt: "2026-12-18T11:59:30.000Z" }),
      policy,
      { now },
    );
    expect(fresh.expired).toBe(false);
    expect(fresh.status).toBe("retained");
    expect(fresh.cleanupCandidate).toBe(false);
    expect(fresh.reasons.join(" ")).toContain("within retention");

    const expired = evaluateRetentionItem(item(), policy, { now });
    expect(expired.status).toBe("expirable");
    expect(expired.cleanupCandidate).toBe(true);
    expect(expired.cleanupAllowed).toBe(true);
    expect(expired.expiresAt).toBe("2026-12-18T11:59:00.000Z");
  });

  test("evaluates expiration candidates with the same ownership, consumers and persistence policy and never removes shared or unknown resources", () => {
    const cases: Array<[Partial<RetentionItemFacts>, string]> = [
      [{ owner: "unknown" }, "ownership is not proven"],
      [{ shared: true }, "shared resource is never removed"],
      [{ activeConsumers: 2 }, "active consumer"],
      [{ activeConsumers: -1 }, "inconclusive"],
      [{ deliveryPersisted: false }, "no verified artifact"],
      [{ changesPresent: true }, "unpersisted changes"],
      [{ runId: null }, "no run identity"],
    ];
    for (const [overrides, expectedReason] of cases) {
      const result = evaluateRetentionItem(item(overrides), policy, { now });
      expect(result.cleanupCandidate).toBe(false);
      expect(result.cleanupAllowed).toBe(false);
      expect(result.reasons.join(" ")).toContain(expectedReason);
      if (overrides.owner === "unknown" || overrides.shared === true) {
        expect(result.protected).toBe(true);
        expect(result.status).toBe("protected");
      } else {
        expect(result.status).toBe("deferred");
      }
    }
  });

  test("plans retention cycles grouping retained, protected, expirable and deferred items", () => {
    const plan = planRetention(
      [
        item({ id: "eligible" }),
        item({ id: "fresh", createdAt: "2026-12-18T11:59:45.000Z" }),
        item({ id: "review", lifecycle: "in-review" }),
        item({ id: "deferred", deliveryPersisted: false }),
      ],
      policy,
      { now },
    );
    expect(plan.items).toHaveLength(4);
    expect(plan.candidates.map((entry) => entry.id)).toEqual(["eligible"]);
    expect(plan.expirable.map((entry) => entry.id)).toEqual(["eligible"]);
    expect(plan.retained.map((entry) => entry.id)).toEqual(["fresh"]);
    expect(plan.protected.map((entry) => entry.id)).toEqual(["review"]);
    expect(plan.deferred.map((entry) => entry.id)).toEqual(["deferred"]);
    expect(plan.generatedAt).toBe(now);
  });
});
