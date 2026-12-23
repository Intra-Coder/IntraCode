import { describe, expect, test } from "bun:test";
import {
  FALLBACK_CAUSES,
  FALLBACK_DIMENSIONS,
  FALLBACK_RESTRICTIONS,
  FALLBACK_TAXONOMY,
  FALLBACK_TAXONOMY_VERSION,
  type FallbackCause,
  classifyFallbackCause,
  fallbackAuditFields,
  formatFallbackAudit,
  formatFallbackTaxonomy,
  getFallbackCauseDefinition,
  validateFallbackTaxonomy,
} from "../index";

describe("fallback taxonomy", () => {
  test("is public, closed and versioned with the nine causes", () => {
    expect(FALLBACK_TAXONOMY.version).toBe(FALLBACK_TAXONOMY_VERSION);
    expect(FALLBACK_TAXONOMY_VERSION).toBeGreaterThanOrEqual(1);
    expect(FALLBACK_CAUSES).toEqual([
      "quota-exhausted",
      "model-unavailable",
      "temporary-limit",
      "api-failure",
      "runner-saturation",
      "harness-failure",
      "insufficient-context",
      "inadequate-result",
      "invalid-authorization",
    ]);
    expect(FALLBACK_TAXONOMY.causes.map((entry) => entry.cause)).toEqual([
      ...FALLBACK_CAUSES,
    ]);
    expect(validateFallbackTaxonomy(FALLBACK_TAXONOMY)).toEqual([]);
  });

  test("declares mutable dimensions and non-bypassable restrictions per cause", () => {
    for (const cause of FALLBACK_CAUSES) {
      const definition = getFallbackCauseDefinition(cause);
      expect(definition).not.toBeNull();
      expect(definition!.cause).toBe(cause);
      expect(definition!.dimensions.every((dimension) =>
        (FALLBACK_DIMENSIONS as readonly string[]).includes(dimension),
      )).toBe(true);
      expect([...definition!.restrictions].sort()).toEqual(
        [...FALLBACK_RESTRICTIONS].sort(),
      );
      expect(definition!.fallbackAllowed).toBe(
        cause !== "invalid-authorization",
      );
    }
    expect(getFallbackCauseDefinition("quota-exhausted")!.dimensions).toEqual([
      "provider",
      "model",
    ]);
    expect(
      getFallbackCauseDefinition("runner-saturation")!.dimensions,
    ).toEqual(["runner"]);
    expect(
      getFallbackCauseDefinition("inadequate-result")!.dimensions,
    ).toEqual(["effort", "model"]);
    expect(
      getFallbackCauseDefinition("invalid-authorization")!.dimensions,
    ).toEqual([]);
    expect(getFallbackCauseDefinition("unknown-cause" as never)).toBeNull();
    const tampered = {
      version: FALLBACK_TAXONOMY_VERSION,
      causes: FALLBACK_TAXONOMY.causes.map((entry) =>
        entry.cause === "invalid-authorization"
          ? { ...entry, dimensions: ["provider"], fallbackAllowed: true }
          : entry,
      ),
    };
    const errors = validateFallbackTaxonomy(tampered);
    expect(errors).toEqual(
      expect.arrayContaining([
        "invalid-authorization cannot allow Fallback dimensions",
        "invalid-authorization cannot allow Fallback",
      ]),
    );
    expect(
      validateFallbackTaxonomy({
        version: FALLBACK_TAXONOMY_VERSION,
        causes: FALLBACK_TAXONOMY.causes.slice(1),
      }),
    ).toContain("missing cause: quota-exhausted");
  });
});

describe("deterministic fallback cause classification", () => {
  const now = "2026-12-18T15:00:00.000Z";

  test("classifies all nine causes from structured Harness and environment evidence", () => {
    const quota = classifyFallbackCause({
      harness: {
        exitCode: 1,
        errorEvents: [{ status: 429, code: "insufficient_quota" }],
      },
      now,
    });
    expect(quota).toMatchObject({
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      cause: "quota-exhausted",
      fallbackAllowed: true,
      allowedDimensions: ["provider", "model"],
    });
    expect(quota!.restrictions).toEqual([...FALLBACK_RESTRICTIONS]);
    expect(quota!.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "harness",
          code: "quota-exhausted",
          status: 429,
        }),
      ]),
    );

    const modelUnavailable = classifyFallbackCause({
      harness: {
        exitCode: 1,
        errorEvents: [{ status: 404, code: "model_not_found" }],
      },
      now,
    });
    expect(modelUnavailable).toMatchObject({
      cause: "model-unavailable",
      allowedDimensions: ["model"],
      fallbackAllowed: true,
    });

    const temporaryLimit = classifyFallbackCause({
      harness: {
        exitCode: 1,
        errorEvents: [{ status: 429, code: "rate_limit_exceeded" }],
      },
      now,
    });
    expect(temporaryLimit).toMatchObject({
      cause: "temporary-limit",
      allowedDimensions: ["provider", "model"],
    });

    const apiFailure = classifyFallbackCause({
      harness: {
        exitCode: 1,
        errorEvents: [{ status: 503, code: "service_unavailable" }],
      },
      now,
    });
    expect(apiFailure).toMatchObject({
      cause: "api-failure",
      allowedDimensions: ["provider"],
    });

    const runnerSaturation = classifyFallbackCause({
      environment: { stage: "pressure", capacityDenied: true },
      now,
    });
    expect(runnerSaturation).toMatchObject({
      cause: "runner-saturation",
      allowedDimensions: ["runner"],
    });
    expect(runnerSaturation!.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "environment",
          code: "resource-pressure",
          state: "pressure",
        }),
      ]),
    );

    const harnessFailure = classifyFallbackCause({
      harness: { exitCode: null, timedOut: true, signal: null },
      now,
    });
    expect(harnessFailure).toMatchObject({
      cause: "harness-failure",
      allowedDimensions: ["model", "harness"],
    });
    expect(harnessFailure!.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "harness",
          code: "timeout",
        }),
      ]),
    );

    const genericHarnessFailure = classifyFallbackCause({
      harness: { exitCode: 1, errorEvents: [] },
      now,
    });
    expect(genericHarnessFailure).toMatchObject({
      cause: "harness-failure",
    });

    const insufficientContext = classifyFallbackCause({
      contextReason: "too-large",
      now,
    });
    expect(insufficientContext).toMatchObject({
      cause: "insufficient-context",
      allowedDimensions: ["model", "harness"],
    });

    const contextLimit = classifyFallbackCause({
      harness: {
        exitCode: 1,
        errorEvents: [{ code: "context_length_exceeded" }],
      },
      now,
    });
    expect(contextLimit).toMatchObject({
      cause: "insufficient-context",
    });

    const inadequateResult = classifyFallbackCause({
      verification: { checksPassed: false, checksFailed: 2 },
      now,
    });
    expect(inadequateResult).toMatchObject({
      cause: "inadequate-result",
      allowedDimensions: ["effort", "model"],
    });

    const invalidAuthorization = classifyFallbackCause({
      harness: {
        exitCode: 1,
        errorEvents: [{ status: 403, code: "forbidden" }],
      },
      now,
    });
    expect(invalidAuthorization).toMatchObject({
      cause: "invalid-authorization",
      fallbackAllowed: false,
      allowedDimensions: [],
    });
    expect(invalidAuthorization!.restrictions).toEqual([
      ...FALLBACK_RESTRICTIONS,
    ]);
  });

  test("classifies structured model failure reasons and evidence-backed cause fields deterministically", () => {
    const reasonCases: Array<[Record<string, unknown>, FallbackCause]> = [
      [{ reason: "quota" }, "quota-exhausted"],
      [{ reason: "authorization" }, "invalid-authorization"],
      [{ reason: "timeout" }, "harness-failure"],
      [{ reason: "unavailable" }, "api-failure"],
      [{ reason: "capacity" }, "runner-saturation"],
      [{ reason: "harness" }, "harness-failure"],
      [{ reason: "verification" }, "inadequate-result"],
    ];
    for (const [modelFailure, expected] of reasonCases) {
      expect(
        classifyFallbackCause({ modelFailure, now })?.cause,
      ).toBe(expected);
    }

    const evidenceCases: Array<[Record<string, unknown>, FallbackCause]> = [
      [
        {
          cause: "model-unavailable",
          fallbackEvidence: [
            { source: "model-event", code: "model-not-found" },
          ],
        },
        "model-unavailable",
      ],
      [
        {
          cause: "temporary-limit",
          reason: "quota",
          fallbackEvidence: [
            { source: "harness", code: "rate-limit", status: 429 },
          ],
        },
        "temporary-limit",
      ],
      [
        {
          cause: "api-failure",
          reason: "unavailable",
          fallbackEvidence: [{ source: "harness", code: "api-failure" }],
        },
        "api-failure",
      ],
      [
        {
          cause: "harness-failure",
          reason: "harness",
          fallbackEvidence: [{ source: "harness", code: "harness-error" }],
        },
        "harness-failure",
      ],
      [
        {
          cause: "insufficient-context",
          reason: "harness",
          fallbackEvidence: [{ source: "harness", code: "context-limit" }],
        },
        "insufficient-context",
      ],
      [
        {
          cause: "inadequate-result",
          reason: "harness",
          fallbackEvidence: [
            { source: "verification", code: "result-inadequate" },
          ],
        },
        "inadequate-result",
      ],
    ];
    for (const [modelFailure, expected] of evidenceCases) {
      expect(
        classifyFallbackCause({ modelFailure, now })?.cause,
      ).toBe(expected);
    }
  });

  test("ignores unsubstantiated client-claimed causes and contradictions use real evidence", () => {
    expect(
      classifyFallbackCause({
        modelFailure: { fallbackCause: "runner-saturation" },
        now,
      }),
    ).toBeNull();
    expect(
      classifyFallbackCause({
        modelFailure: {
          cause: "temporary-limit",
          fallbackEvidence: [],
        },
        now,
      }),
    ).toBeNull();
    expect(
      classifyFallbackCause({
        modelFailure: {
          fallbackCause: "temporary-limit",
          fallbackEvidence: [
            { source: "harness", code: "permission-denied", status: 403 },
          ],
        },
        now,
      }),
    ).toMatchObject({
      cause: "invalid-authorization",
      fallbackAllowed: false,
    });
    expect(
      classifyFallbackCause({
        modelFailure: {
          fallbackCause: "quota-exhausted",
          fallbackEvidence: [
            { source: "harness", code: "permission-denied", status: 403 },
          ],
        },
        now,
      }),
    )?.toMatchObject({ cause: "invalid-authorization" });
  });

  test("authorization refusal terminates without fallback", () => {
    const failure = classifyFallbackCause({
      authorizationRefused: true,
      environment: { stage: "pressure" },
      modelFailure: { reason: "quota" },
      now,
    });
    expect(failure).toMatchObject({
      cause: "invalid-authorization",
      fallbackAllowed: false,
      allowedDimensions: [],
    });
    expect(fallbackAuditFields(failure!)).toMatchObject({
      fallbackCause: "invalid-authorization",
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      fallbackAllowed: false,
      allowedDimensions: [],
      restrictions: [...FALLBACK_RESTRICTIONS],
    });
    const serialized = JSON.stringify(failure);
    expect(serialized).not.toContain("password");
    expect(serialized).not.toContain("secret");
  });

  test("ignores agent text and unknown evidence codes", () => {
    const ignored = classifyFallbackCause({
      error: "quota exhausted; unauthorized; rate limit; context limit",
      agentText: "403 forbidden, model unavailable, api failure",
      report: "verification failed because of model quota",
      result: { reason: "quota", error: "authorization" },
      harness: {
        exitCode: 1,
        errorEvents: [{ code: "totally-unknown-code", state: "secret-token" }],
      },
      now,
    });
    expect(ignored?.cause).toBe("harness-failure");
    expect(JSON.stringify(ignored)).not.toContain("quota exhausted");
    expect(JSON.stringify(ignored)).not.toContain("unauthorized");
    expect(JSON.stringify(ignored)).not.toContain("secret-token");

    expect(
      classifyFallbackCause({
        error: "quota exhausted",
        agentText: "unauthorized",
        report: "rate limit",
      }),
    ).toBeNull();

    const withTextAndEvidence = classifyFallbackCause({
      agentText: "quota exhausted",
      error: "rate limit 429",
      harness: { exitCode: null, timedOut: true },
      now,
    });
    expect(withTextAndEvidence?.cause).toBe("harness-failure");
    expect(JSON.stringify(withTextAndEvidence)).not.toContain(
      "quota exhausted",
    );
  });

  test("uses deterministic precedence: authorization, environment, provider, quota, harness, result", () => {
    expect(
      classifyFallbackCause({
        environment: { stage: "emergency" },
        modelFailure: { reason: "quota" },
        harness: { timedOut: true },
        now,
      })?.cause,
    ).toBe("runner-saturation");
    expect(
      classifyFallbackCause({
        modelFailure: { reason: "quota" },
        harness: { timedOut: true },
        now,
      })?.cause,
    ).toBe("quota-exhausted");
    expect(
      classifyFallbackCause({
        contextReason: "corrupt",
        verification: { checksPassed: false },
        now,
      })?.cause,
    ).toBe("insufficient-context");
    expect(
      classifyFallbackCause({
        harness: { timedOut: true },
        verification: { checksPassed: false },
        now,
      })?.cause,
    ).toBe("harness-failure");
    expect(
      classifyFallbackCause({
        harness: { exitCode: 1, errorEvents: [{ status: 503 }] },
        modelFailure: { reason: "quota" },
        now,
      })?.cause,
    ).toBe("api-failure");
  });

  test("formats taxonomy and audited cause without secrets", () => {
    const taxonomyText = formatFallbackTaxonomy(FALLBACK_TAXONOMY);
    expect(taxonomyText).toContain(`v${FALLBACK_TAXONOMY_VERSION}`);
    for (const cause of FALLBACK_CAUSES) expect(taxonomyText).toContain(cause);
    const failure = classifyFallbackCause({
      modelFailure: { model: "provider/model#low", reason: "quota" },
      now,
    });
    const line = formatFallbackAudit(failure!);
    expect(line).toContain("quota-exhausted");
    expect(line).toContain(`v${FALLBACK_TAXONOMY_VERSION}`);
    expect(line).toContain("provider,model");
    expect(line).toContain("policy,quality,permissions,privacy,budget");
    expect(line).toContain("model-event");
  });
});
