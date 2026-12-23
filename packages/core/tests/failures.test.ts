import { describe, expect, test } from "bun:test";
import {
  FALLBACK_RESTRICTIONS,
  FALLBACK_TAXONOMY_VERSION,
  type FallbackCause,
  classifyRunFailure,
  failureClassificationFromResult,
  formatFailureClassification,
  formatFailureMetrics,
  summarizeFailureMetrics,
} from "../index";

const now = "2026-12-18T15:00:00.000Z";

describe("failure classification", () => {
  test("classifies a failure under resource pressure as environment, ignoring agent text", () => {
    const failure = classifyRunFailure({
      status: "failed",
      result: {
        reason: "agent-claimed-functional",
        error: "assertion failed: expected 1 to be 2",
        agentText: "quota exhausted; CPU pressure; network down",
        report: "test regression in the agent output",
      },
      error: "functional regression: test failed",
      runnerStage: "pressure",
      now,
    });
    expect(failure.category).toBe("environment");
    expect(failure.cause).toBe("resource-pressure");
    expect(failure.functionalRegression).toBe(false);
    expect(failure.retryable).toBe(true);
    expect(failure.fallback).toEqual({
      dimension: "runner",
      reason: "environment:resource-pressure",
    });
    expect(failure.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "capacity-stage",
          type: "capacity-stage",
          value: "pressure",
        }),
      ]),
    );
    expect(failure.classifiedAt).toBe(now);
    expect(failure.fallbackTaxonomy).toMatchObject({
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      cause: "runner-saturation",
      fallbackAllowed: true,
      allowedDimensions: ["runner"],
      restrictions: [...FALLBACK_RESTRICTIONS],
    });
    expect(failure.fallbackTaxonomy.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "capacity-stage",
          code: "resource-pressure",
          state: "pressure",
        }),
      ]),
    );
    const serialized = JSON.stringify(failure);
    expect(serialized).not.toContain("assertion failed");
    expect(serialized).not.toContain("agent-claimed-functional");
    expect(serialized).not.toContain("CPU pressure; network down");
  });
  test("classifies deterministic environment evidence by cause", () => {
    const capacityBlocked = classifyRunFailure({
      status: "blocked",
      result: { reason: "capacity", capacity: { reasons: ["max concurrency"] } },
      now,
    });
    expect(capacityBlocked).toMatchObject({
      category: "environment",
      cause: "runner-saturated",
      functionalRegression: false,
      retryable: true,
      fallback: { dimension: "runner" },
    });
    expect(capacityBlocked.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "run-status",
          type: "failure-reason",
          value: "capacity",
        }),
      ]),
    );

    const emergency = classifyRunFailure({
      status: "blocked",
      result: { reason: "emergency", emergency: { stage: "emergency" } },
      now,
    });
    expect(emergency).toMatchObject({
      category: "environment",
      cause: "runner-saturated",
    });

    const capacityDenied = classifyRunFailure({
      status: "blocked",
      events: [
        {
          type: "capacity.denied",
          data: { reason: "emergency", stage: "emergency" },
          createdAt: now,
        },
      ],
      now,
    });
    expect(capacityDenied).toMatchObject({
      category: "environment",
      cause: "runner-saturated",
    });

    const hostLost = classifyRunFailure({
      status: "failed",
      events: [
        { type: "host.lost", data: { reason: "host-loss" }, createdAt: now },
      ],
      now,
    });
    expect(hostLost).toMatchObject({
      category: "environment",
      cause: "host-loss",
      functionalRegression: false,
      retryable: true,
      fallback: { dimension: "runner" },
    });

    const heartbeatLost = classifyRunFailure({
      status: "failed",
      events: [
        {
          type: "runner.reconciliation-required",
          data: { reason: "heartbeat-stale" },
          createdAt: now,
        },
      ],
      now,
    });
    expect(heartbeatLost).toMatchObject({
      category: "environment",
      cause: "heartbeat-loss",
    });

    const network = classifyRunFailure({
      status: "failed",
      events: [
        {
          type: "model.failed",
          data: { model: "provider/model#low", reason: "unavailable" },
          createdAt: now,
        },
      ],
      now,
    });
    expect(network).toMatchObject({
      category: "environment",
      cause: "network",
      functionalRegression: false,
      retryable: true,
      fallback: { dimension: "provider" },
    });

    for (const reason of [
      "shared-resource",
      "reservation-expired",
      "reservation-missing",
      "shared-resources-unconfirmed",
    ]) {
      const shared = classifyRunFailure({
        status: "blocked",
        result: { reason },
        now,
      });
      expect(shared).toMatchObject({
        category: "environment",
        cause: "shared-resource",
      });
    }

    const recovery = classifyRunFailure({
      status: "failed",
      result: { reason: "recovery" },
      now,
    });
    expect(recovery).toMatchObject({
      category: "environment",
      cause: "host-loss",
    });
  });
  test("distinguishes quota, harness, authorization and functional with deterministic evidence", () => {
    const quota = classifyRunFailure({
      status: "failed",
      events: [
        {
          type: "model.failed",
          data: { model: "provider/model#low", reason: "quota" },
          createdAt: now,
        },
      ],
      now,
    });
    expect(quota).toMatchObject({
      category: "quota",
      cause: "quota",
      functionalRegression: false,
      retryable: true,
      fallback: { dimension: "provider" },
    });
    expect(quota.fallbackTaxonomy).toMatchObject({
      cause: "quota-exhausted",
      allowedDimensions: ["provider", "model"],
      fallbackAllowed: true,
    });
    expect(quota.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "model-event",
          type: "model.failed",
          value: "quota",
        }),
      ]),
    );

    const harness = classifyRunFailure({
      status: "failed",
      events: [
        {
          type: "model.failed",
          data: { model: "provider/model#low", reason: "harness" },
          createdAt: now,
        },
      ],
      now,
    });
    expect(harness).toMatchObject({
      category: "harness",
      cause: "harness",
      functionalRegression: false,
      retryable: true,
      fallback: { dimension: "model" },
    });
    expect(harness.fallbackTaxonomy).toMatchObject({
      cause: "harness-failure",
      allowedDimensions: ["model", "harness"],
      fallbackAllowed: true,
    });

    const timeout = classifyRunFailure({
      status: "failed",
      events: [
        {
          type: "model.failed",
          data: { model: "provider/model#low", reason: "timeout" },
          createdAt: now,
        },
      ],
      now,
    });
    expect(timeout).toMatchObject({
      category: "harness",
      cause: "timeout",
      fallback: { dimension: "model" },
    });

    const contextFailure = classifyRunFailure({
      status: "failed",
      events: [
        {
          type: "context.packaging_failed",
          data: { reason: "corrupt" },
          createdAt: now,
        },
      ],
      now,
    });
    expect(contextFailure).toMatchObject({
      category: "harness",
      cause: "context",
      retryable: false,
      fallback: null,
    });
    expect(contextFailure.fallbackTaxonomy).toMatchObject({
      cause: "insufficient-context",
      allowedDimensions: ["model", "harness"],
      fallbackAllowed: true,
    });

    const contextReason = classifyRunFailure({
      status: "failed",
      result: { contextReason: "unauthorized" },
      now,
    });
    expect(contextReason).toMatchObject({
      category: "authorization",
      cause: "authorization",
    });

    for (const input of [
      {
        status: "blocked" as const,
        events: [
          {
            type: "write.refused",
            data: { task: "implement", reasons: ["write refused"] },
            createdAt: now,
          },
        ],
      },
      {
        status: "failed" as const,
        events: [
          {
            type: "authorization.refused",
            data: { task: "explore", reasons: ["insufficient autonomy"] },
            createdAt: now,
          },
        ],
      },
      {
        status: "failed" as const,
        events: [
          {
            type: "model.failed",
            data: { model: "provider/model#low", reason: "authorization" },
            createdAt: now,
          },
        ],
      },
      { status: "blocked" as const, result: { reason: "authorization" } },
      {
        status: "blocked" as const,
        result: { reason: "shared-resource-scope" },
      },
    ]) {
      const failure = classifyRunFailure({ ...input, now });
      expect(failure).toMatchObject({
        category: "authorization",
        cause: "authorization",
        functionalRegression: false,
        retryable: false,
        fallback: null,
      });
      expect(failure.fallbackTaxonomy).toMatchObject({
        cause: "invalid-authorization",
        fallbackAllowed: false,
        allowedDimensions: [],
        restrictions: [...FALLBACK_RESTRICTIONS],
      });
    }

    const functional = classifyRunFailure({
      status: "failed",
      result: {
        error: "CPU pressure and quota exceeded in the agent report",
        agentText: "environment failure: out of memory, network reset",
      },
      error: "functional regression: expected output missing",
      now,
    });
    expect(functional).toMatchObject({
      category: "functional",
      cause: "functional",
      functionalRegression: true,
      retryable: false,
      fallback: null,
    });
    const serialized = JSON.stringify(functional);
    expect(serialized).not.toContain("CPU pressure");
    expect(serialized).not.toContain("out of memory");
    expect(serialized).not.toContain("functional regression");

    const verification = classifyRunFailure({
      status: "blocked",
      verification: { artifactsVerified: false },
      result: {
        delivery: { state: "incomplete" },
      },
      error: "environment pressure",
      now,
    });
    expect(verification).toMatchObject({
      category: "functional",
      cause: "verification",
      functionalRegression: true,
      retryable: false,
      fallback: null,
    });
    expect(verification.fallbackTaxonomy).toMatchObject({
      cause: "inadequate-result",
      allowedDimensions: ["effort", "model"],
      fallbackAllowed: true,
    });
    expect(verification.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "verification",
          type: "verification",
          value: "artifacts-unverified",
        }),
      ]),
    );
  });

  test("classifies policy and rework-limit blocks without functional regression", () => {
    for (const reason of ["rework-limit-exhausted", "implementation-paused"]) {
      const failure = classifyRunFailure({
        status: "blocked",
        result: { reason },
        runnerStage: "pressure",
        now,
      });
      expect(failure).toMatchObject({
        category: "authorization",
        cause: "policy",
        functionalRegression: false,
        retryable: false,
        fallback: null,
      });
      expect(failure.evidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source: "run-status",
            type: "failure-reason",
            value: reason,
          }),
        ]),
      );
    }
  });

  test("uses deterministic precedence: authorization, environment, quota, harness, functional", () => {
    const pressureBeatsQuotaAndText = classifyRunFailure({
      status: "failed",
      runnerStage: "critical",
      events: [
        {
          type: "model.failed",
          data: { model: "provider/model#low", reason: "quota" },
          createdAt: now,
        },
      ],
      error: "functional test failed",
      now,
    });
    expect(pressureBeatsQuotaAndText).toMatchObject({
      category: "environment",
      cause: "resource-pressure",
      functionalRegression: false,
    });

    const authorizationBeatsPressure = classifyRunFailure({
      status: "blocked",
      runnerStage: "pressure",
      events: [
        {
          type: "authorization.refused",
          data: { task: "implement", reasons: ["write refused"] },
          createdAt: now,
        },
      ],
      now,
    });
    expect(authorizationBeatsPressure).toMatchObject({
      category: "authorization",
      cause: "authorization",
    });

    const hostLossBeatsVerification = classifyRunFailure({
      status: "failed",
      events: [
        { type: "host.lost", data: { reason: "host-loss" }, createdAt: now },
      ],
      verification: { artifactsVerified: false },
      now,
    });
    expect(hostLossBeatsVerification).toMatchObject({
      category: "environment",
      cause: "host-loss",
    });

    const quotaBeatsVerification = classifyRunFailure({
      status: "failed",
      events: [
        {
          type: "model.failed",
          data: { model: "provider/model#low", reason: "quota" },
          createdAt: now,
        },
      ],
      verification: { artifactsVerified: false },
      now,
    });
    expect(quotaBeatsVerification).toMatchObject({
      category: "quota",
      cause: "quota",
    });
  });

  test("classifies budget, quota and fallback-blocked Runs without functional/verification regression", () => {
    const budgetExhausted = classifyRunFailure({
      status: "blocked",
      result: {
        reason: "budget-exhausted",
        budget: { reason: "budget-exhausted", remainingUsd: 0 },
      },
      events: [
        { type: "budget.blocked", data: { reason: "budget-exhausted" } },
      ],
      verification: { artifactsVerified: false, deliveryVerified: false },
      now,
    });
    expect(budgetExhausted).toMatchObject({
      category: "quota",
      cause: "quota",
      functionalRegression: false,
      retryable: true,
    });
    expect(budgetExhausted.fallbackTaxonomy).toMatchObject({
      cause: "quota-exhausted",
      fallbackAllowed: true,
    });
    expect(
      budgetExhausted.evidence.some(
        (entry) => entry.source === "verification",
      ),
    ).toBe(false);

    const quotaExhausted = classifyRunFailure({
      status: "blocked",
      result: { reason: "quota-exhausted", quota: { reason: "quota-exhausted" } },
      events: [{ type: "quota.blocked", data: { reason: "quota-exhausted" } }],
      verification: { artifactsVerified: false, deliveryVerified: false },
      now,
    });
    expect(quotaExhausted).toMatchObject({
      category: "quota",
      cause: "quota",
      functionalRegression: false,
    });
    expect(
      quotaExhausted.evidence.some((entry) => entry.source === "verification"),
    ).toBe(false);

    const fallbackQuota = classifyRunFailure({
      status: "blocked",
      result: {
        reason: "fallback-blocked",
        fallback: { cause: "quota-exhausted" },
      },
      events: [
        {
          type: "fallback.blocked",
          data: { reason: "fallback-blocked", cause: "quota-exhausted" },
        },
      ],
      verification: { artifactsVerified: false, deliveryVerified: false },
      now,
    });
    expect(fallbackQuota).toMatchObject({
      category: "quota",
      cause: "quota",
      functionalRegression: false,
    });
    expect(
      fallbackQuota.evidence.some((entry) => entry.source === "verification"),
    ).toBe(false);

    const fallbackSaturation = classifyRunFailure({
      status: "blocked",
      result: {
        reason: "fallback-blocked",
        fallback: { cause: "runner-saturation" },
      },
      events: [
        {
          type: "fallback.blocked",
          data: { reason: "fallback-blocked", cause: "runner-saturation" },
        },
      ],
      verification: { artifactsVerified: false, deliveryVerified: false },
      now,
    });
    expect(fallbackSaturation).toMatchObject({
      category: "environment",
      cause: "runner-saturated",
      functionalRegression: false,
    });
    expect(fallbackSaturation.fallbackTaxonomy.cause).toBe(
      "runner-saturation",
    );

    const invalidAuthorization = classifyRunFailure({
      status: "blocked",
      result: { reason: "invalid-authorization" },
      verification: { artifactsVerified: false, deliveryVerified: false },
      now,
    });
    expect(invalidAuthorization).toMatchObject({
      category: "authorization",
      cause: "authorization",
      functionalRegression: false,
      retryable: false,
    });
    expect(invalidAuthorization.fallbackTaxonomy).toMatchObject({
      cause: "invalid-authorization",
      fallbackAllowed: false,
    });

    const noAlternative = classifyRunFailure({
      status: "blocked",
      result: { reason: "no-eligible-alternative" },
      verification: { artifactsVerified: false, deliveryVerified: false },
      now,
    });
    expect(noAlternative).toMatchObject({
      category: "environment",
      cause: "runner-saturated",
      functionalRegression: false,
    });
    expect(
      noAlternative.evidence.some((entry) => entry.source === "verification"),
    ).toBe(false);
  });
});

describe("failure classification helpers", () => {
  test("parses only well-formed classification persisted in a run result", () => {
    const valid = classifyRunFailure({
      status: "failed",
      runnerStage: "pressure",
      now,
    });
    expect(failureClassificationFromResult({ failure: valid })).toEqual(valid);
    expect(failureClassificationFromResult(null)).toBeNull();
    expect(failureClassificationFromResult({ failure: { category: "x" } })).toBeNull();
    expect(
      failureClassificationFromResult({
        failure: {
          ...valid,
          evidence: [
            { source: "forged-source", type: "x", value: "y" },
          ],
        },
      }),
    ).toBeNull();
    expect(formatFailureClassification(valid)).toContain("environment");
    expect(formatFailureClassification(valid)).toContain("resource-pressure");
    expect(formatFailureClassification(valid)).toContain("sem regressão funcional");
  });

  test("classifies reassignment-blocked reasons deterministically without functional regression", () => {
    const cases = [
      ["unpersisted-work", "environment", "host-loss"],
      ["run-changed", "environment", "host-loss"],
      ["shared-resource-conflict", "environment", "shared-resource"],
      ["no-eligible-runner", "environment", "runner-saturated"],
      ["reassignment-limit", "authorization", "policy"],
      ["context-unavailable", "harness", "context"],
    ] as const;
    for (const [reason, category, cause] of cases) {
      const failure = classifyRunFailure({
        status: "blocked",
        result: {
          reason: "reassignment-blocked",
          reassignment: {
            reason,
            runnerId: "runner-a",
            fencingToken: 1,
            ...(reason === "context-unavailable"
              ? { contextReason: "corrupt" }
              : {}),
          },
        },
        now,
      });
      expect(failure).toMatchObject({
        category,
        cause,
        functionalRegression: false,
      });
      expect(failure.evidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source: "run-status",
            type: "reassignment-reason",
            value: reason,
          }),
        ]),
      );
    }
  });

  test("summarizes environment failures separately from functional regressions", () => {
    const environment = classifyRunFailure({
      status: "failed",
      runnerStage: "pressure",
      now,
    });
    const quota = classifyRunFailure({
      status: "failed",
      events: [
        {
          type: "model.failed",
          data: { model: "provider/model#low", reason: "quota" },
          createdAt: now,
        },
      ],
      now,
    });
    const functional = classifyRunFailure({
      status: "failed",
      error: "agent says out of memory",
      now,
    });
    const metrics = summarizeFailureMetrics([environment, quota, functional]);
    expect(metrics).toEqual({
      total: 3,
      byCategory: {
        environment: 1,
        quota: 1,
        harness: 0,
        authorization: 0,
        functional: 1,
      },
      byCause: {
        "resource-pressure": 1,
        quota: 1,
        functional: 1,
      },
      environmentFailures: 1,
      functionalRegressions: 1,
      retryable: 2,
    });
    expect(
      summarizeFailureMetrics([environment]).functionalRegressions,
    ).toBe(0);
    expect(formatFailureMetrics(metrics)).toBe(
      "Falhas: total=3 · ambiente=1 · cota=1 · harness=0 · autorização=0 · funcionais=1 · regressões funcionais=1 · retryáveis=2",
    );
  });

  test("classifies model failure causes with taxonomy fields from deterministic codes", () => {
    const cases: Array<[Record<string, unknown>, FallbackCause]> = [
      [
        {
          reason: "quota",
          cause: "quota-exhausted",
          fallbackEvidence: [
            { source: "harness", code: "quota-exhausted", status: 429 },
          ],
        },
        "quota-exhausted",
      ],
      [
        {
          reason: "unavailable",
          cause: "model-unavailable",
          fallbackEvidence: [
            { source: "harness", code: "model-not-found", status: 404 },
          ],
        },
        "model-unavailable",
      ],
      [
        {
          reason: "quota",
          cause: "temporary-limit",
          status: 429,
          fallbackEvidence: [
            { source: "harness", code: "rate-limit", status: 429 },
          ],
        },
        "temporary-limit",
      ],
      [
        {
          reason: "unavailable",
          cause: "api-failure",
          fallbackEvidence: [
            { source: "harness", code: "api-failure", status: 503 },
          ],
        },
        "api-failure",
      ],
      [
        {
          reason: "timeout",
          cause: "harness-failure",
          fallbackEvidence: [{ source: "harness", code: "timeout" }],
        },
        "harness-failure",
      ],
      [
        {
          reason: "harness",
          cause: "insufficient-context",
          fallbackEvidence: [{ source: "harness", code: "context-limit" }],
        },
        "insufficient-context",
      ],
      [
        {
          reason: "harness",
          cause: "inadequate-result",
          fallbackEvidence: [
            { source: "verification", code: "verification-failed" },
          ],
        },
        "inadequate-result",
      ],
      [
        {
          reason: "authorization",
          cause: "invalid-authorization",
          fallbackEvidence: [
            { source: "harness", code: "authorization-refused", status: 403 },
          ],
        },
        "invalid-authorization",
      ],
    ];
    for (const [data, expected] of cases) {
      const failure = classifyRunFailure({
        status: "failed",
        events: [
          {
            type: "model.failed",
            data: {
              model: "provider/model#low",
              ...data,
              taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
            },
            createdAt: now,
          },
        ],
        now,
      });
      expect(failure.fallbackTaxonomy.taxonomyVersion).toBe(
        FALLBACK_TAXONOMY_VERSION,
      );
      expect(failure.fallbackTaxonomy.cause).toBe(expected);
      expect(failure.fallbackTaxonomy.evidence.length).toBeGreaterThan(0);
      if (expected === "invalid-authorization") {
        expect(failure.fallbackTaxonomy.fallbackAllowed).toBe(false);
        expect(failure.fallbackTaxonomy.allowedDimensions).toEqual([]);
      }
    }

    const runnerStructured = classifyRunFailure({
      status: "failed",
      events: [
        {
          type: "model.failed",
          data: {
            model: "provider/model#low",
            reason: "quota",
            cause: "quota-exhausted",
            taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
            fallbackEvidence: [
              {
                source: "harness",
                code: "quota-exhausted",
                status: 429,
              },
            ],
          },
          createdAt: now,
        },
      ],
      now,
    });
    expect(runnerStructured.fallbackTaxonomy.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "harness",
          code: "quota-exhausted",
          status: 429,
        }),
      ]),
    );
    const serialized = JSON.stringify(runnerStructured);
    expect(serialized).not.toContain("prompt");
    expect(serialized).not.toContain("agentText");
  });

  test("parses legacy classifications and rejects malformed taxonomy audits", () => {
    const current = classifyRunFailure({
      status: "failed",
      events: [
        {
          type: "model.failed",
          data: { model: "provider/model#low", reason: "quota" },
          createdAt: now,
        },
      ],
      now,
    });
    expect(failureClassificationFromResult({ failure: current })).toEqual(
      current,
    );
    const legacy = { ...current } as Record<string, unknown>;
    delete legacy.fallbackTaxonomy;
    const parsedLegacy = failureClassificationFromResult({ failure: legacy });
    expect(parsedLegacy?.fallbackTaxonomy).toMatchObject({
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      cause: "quota-exhausted",
      fallbackAllowed: true,
      allowedDimensions: ["provider", "model"],
      restrictions: [...FALLBACK_RESTRICTIONS],
    });
    expect(
      failureClassificationFromResult({
        failure: {
          ...current,
          fallbackTaxonomy: {
            ...current.fallbackTaxonomy,
            taxonomyVersion: 99,
          },
        },
      }),
    ).toBeNull();
    expect(
      failureClassificationFromResult({
        failure: {
          ...current,
          fallbackTaxonomy: {
            ...current.fallbackTaxonomy,
            allowedDimensions: ["policy" as never],
          },
        },
      }),
    ).toBeNull();
  });
});
