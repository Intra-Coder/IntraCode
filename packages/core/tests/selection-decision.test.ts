import { describe, expect, test } from "bun:test";
import {
  classifyTicket,
  formatSelectionDecisionLines,
  selectExecution,
  validateSelectionDecisionPolicy,
} from "../index";

const simpleClassification = classifyTicket({
  title: "Corrigir texto do README",
  body: "Ajuste simples de redação",
});

const riskyClassification = classifyTicket({
  title: "Migração de permissão de autorização",
  body: "Ajustar contrato concorrente e validar banco",
});

const runnerSelection = {
  selectedRunnerId: "runner-a",
  selectedRunnerName: "Runner A",
  selectedProfile: "standard",
  selectedFitRank: 0,
  selectedHeadroom: 0.8,
  evaluations: [
    {
      runnerId: "runner-a",
      runnerName: "Runner A",
      profile: "standard",
      eligible: true,
      selected: true,
      reasons: [],
    },
    {
      runnerId: "runner-b",
      runnerName: "Runner B",
      profile: "standard",
      eligible: false,
      selected: false,
      reasons: ["heartbeat stale"],
    },
  ],
  reasons: [],
};

describe("deterministic execution selection decision", () => {
  test("lists a deterministic choice, ordered alternatives and rejected reasons", () => {
    const input = {
      task: "explore" as const,
      policy: {
        autonomy: 0,
        allowedModels: [
          "provider-a/model-x#low",
          "provider-a/model-y#low",
        ],
        forbiddenProviders: ["provider-forbidden"],
      },
      classification: simpleClassification,
      catalog: [
        "provider-a/model-x",
        "provider-a/model-y",
        "provider-forbidden/model-z",
        "provider-a/model-forbidden",
        { harness: "opencode", provider: "provider-b", model: "model-w" },
      ],
      runnerSelection,
      now: "2026-12-18T12:00:00.000Z",
    };
    const decision = selectExecution(input);
    expect(decision.choice).not.toBeNull();
    expect(decision.choice?.runnerId).toBe("runner-a");
    expect(decision.choice?.runnerName).toBe("Runner A");
    expect(decision.choice?.runnerProfile).toBe("standard");
    expect(decision.choice?.harness).toBe("opencode");
    expect(decision.choice?.provider).toBe("provider-a");
    expect(decision.choice?.model).toBe("model-x");
    expect(decision.choice?.effort).toBe("low");
    expect(decision.choice?.spec).toBe("provider-a/model-x#low");
    expect(decision.choice?.estimate.costUsd).toBeNull();
    expect(decision.choice?.estimate.source).toBe("unknown");
    expect(decision.alternatives.map((entry) => entry.spec)).toEqual([
      "provider-a/model-x#low",
      "provider-a/model-y#low",
    ]);
    expect(decision.alternatives[0]?.selected).toBe(true);
    expect(decision.alternatives[1]?.selected).toBe(false);
    expect(
      decision.rejected.some((entry) =>
        entry.reasons.join(" ").includes(
          "provider provider-forbidden forbidden by policy",
        ),
      ),
    ).toBe(true);
    expect(
      decision.rejected.some((entry) =>
        entry.reasons.join(" ").includes("not in allowedModels"),
      ),
    ).toBe(true);
    expect(
      decision.rejected.some((entry) =>
        entry.reasons.join(" ").includes("heartbeat stale"),
      ),
    ).toBe(true);
    expect(decision.rejected.find((entry) => entry.runnerId === "runner-b"))
      .toMatchObject({ source: "runner", eligible: false });
    expect(decision.deterministic).toBe(true);
    expect(decision.version).toBe(1);
    expect(decision.evaluatedAt).toBe("2026-12-18T12:00:00.000Z");
    expect(decision.summary).toContain("provider-a/model-x#low");
    expect(decision.summary).toContain("runner-a");
    expect(decision.reasons).toEqual([]);

    const reordered = selectExecution({
      ...input,
      catalog: [...input.catalog].reverse(),
    });
    expect(reordered.choice).toEqual(decision.choice);
    expect(reordered.alternatives).toEqual(decision.alternatives);
    expect(selectedRejections(reordered)).toEqual(
      selectedRejections(decision),
    );
  });

  test("formats the selection decision for API and CLI explanation", () => {
    const decision = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider-a/model-x#low", "provider-a/model-y#low"],
      },
      classification: simpleClassification,
      catalog: ["provider-a/model-x", "provider-a/model-y"],
      runnerSelection,
      now: "2026-12-18T12:00:00.000Z",
    });
    const lines = formatSelectionDecisionLines(decision);
    expect(lines[0]).toContain("Seleção:");
    expect(lines[0]).toContain("runner-a");
    expect(lines[0]).toContain("provider-a/model-x#low");
    expect(lines.join("\n")).toContain("Alternativas:");
    expect(lines.join("\n")).toContain("provider-a/model-y#low");
    expect(formatSelectionDecisionLines(null)).toEqual([
      "Seleção: nenhuma decisão registrada",
    ]);

    const empty = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider-a/model-x#low"],
      },
      classification: simpleClassification,
      catalog: [],
    });
    expect(empty.choice).toBeNull();
    expect(empty.summary).toContain("nenhuma alternativa elegível");
    const emptyLines = formatSelectionDecisionLines(empty).join("\n");
    expect(emptyLines).toContain("Seleção: nenhuma alternativa elegível");
    expect(emptyLines).toContain("not available in harness catalog");
  });
});

describe("selection eligibility filters", () => {
  test("filters privacy, permissions, quality, autonomy and availability with reasons", () => {
    const decision = selectExecution({
      task: "explore",
      policy: {
        autonomy: 1,
        allowedModels: [
          "provider/model-standard#low",
          "provider/model-private#low",
          "provider/model-network#low",
          "provider/model-quality#low",
          "provider/model-minauto#low",
          "provider/model-unavailable#low",
        ],
        privacy: "local-only",
        allowedPermissions: ["read", "test"],
        deniedPermissions: ["network"],
        minQuality: "high",
      },
      classification: simpleClassification,
      catalog: [
        {
          harness: "opencode",
          provider: "provider",
          model: "model-standard",
          privacy: "standard",
          quality: "high",
          permissions: ["read"],
        },
        {
          harness: "opencode",
          provider: "provider",
          model: "model-private",
          privacy: "local-only",
          quality: "high",
          permissions: ["read", "test"],
        },
        {
          harness: "opencode",
          provider: "provider",
          model: "model-network",
          privacy: "local-only",
          quality: "high",
          permissions: ["read", "network"],
        },
        {
          harness: "opencode",
          provider: "provider",
          model: "model-quality",
          privacy: "local-only",
          quality: "medium",
          permissions: ["read"],
        },
        {
          harness: "opencode",
          provider: "provider",
          model: "model-minauto",
          privacy: "local-only",
          quality: "high",
          permissions: ["read"],
          minAutonomy: 2,
        },
        {
          harness: "opencode",
          provider: "provider",
          model: "model-unavailable",
          privacy: "local-only",
          quality: "high",
          permissions: ["read"],
          available: false,
        },
      ],
      runnerSelection,
    });
    expect(decision.choice?.spec).toBe("provider/model-private#low");
    const reasonsFor = (spec: string) =>
      decision.rejected
        .filter((entry) => entry.spec === spec)
        .flatMap((entry) => entry.reasons)
        .join(" ");
    expect(reasonsFor("provider/model-standard#low")).toContain(
      "privacy standard below policy minimum local-only",
    );
    expect(reasonsFor("provider/model-network#low")).toContain(
      "permission network not allowed by policy",
    );
    expect(reasonsFor("provider/model-quality#low")).toContain(
      "quality medium below policy minimum high",
    );
    expect(reasonsFor("provider/model-minauto#low")).toContain(
      "autonomy 1 below candidate minimum 2",
    );
    expect(reasonsFor("provider/model-unavailable#low")).toContain(
      "model unavailable in harness catalog",
    );

    const autonomyDenied = selectExecution({
      task: "implement",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
      },
      classification: simpleClassification,
      catalog: ["provider/model"],
      runnerSelection,
    });
    expect(autonomyDenied.choice).toBeNull();
    expect(autonomyDenied.reasons.join(" ")).toContain(
      "autonomy 0 below task implement minimum 1",
    );

    const harnessDenied = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
        allowedHarnesses: ["other"],
        forbiddenProviders: ["forbidden"],
      },
      classification: simpleClassification,
      catalog: [{ harness: "opencode", provider: "provider", model: "model" }],
      runnerSelection,
    });
    expect(harnessDenied.choice).toBeNull();
    expect(harnessDenied.reasons.join(" ")).toContain(
      "harness opencode not allowed by policy",
    );
  });

  test("excludes vendors and models forbidden by policy even when the catalog advertises them", () => {
    const decision = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: [
          "forbidden/model#low",
          "provider/model-good#low",
          "provider/model-forbidden#low",
        ],
        forbiddenProviders: ["forbidden"],
        forbiddenModels: ["provider/model-forbidden"],
      },
      classification: simpleClassification,
      catalog: [
        "forbidden/model",
        "provider/model-forbidden",
        "provider/model-good",
      ],
      runnerSelection,
    });
    expect(decision.choice?.spec).toBe("provider/model-good#low");
    expect(
      decision.rejected.some((entry) =>
        entry.reasons.includes("provider forbidden forbidden by policy"),
      ),
    ).toBe(true);
    expect(
      decision.rejected.some((entry) =>
        entry.reasons.includes(
          "model provider/model-forbidden#low forbidden by policy",
        ),
      ),
    ).toBe(true);
  });

  test("uses the runner selection result and refuses when no runner is eligible", () => {
    const noRunner = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
      },
      classification: simpleClassification,
      catalog: ["provider/model"],
      runnerSelection: {
        selectedRunnerId: null,
        evaluations: [
          {
            runnerId: "runner-a",
            profile: "standard",
            eligible: false,
            selected: false,
            reasons: ["insufficient disk"],
          },
        ],
        reasons: ["insufficient disk"],
      },
    });
    expect(noRunner.choice).toBeNull();
    expect(noRunner.alternatives).toEqual([]);
    expect(noRunner.reasons.join(" ")).toContain("insufficient disk");
    expect(
      noRunner.rejected.some(
        (entry) =>
          entry.source === "runner" &&
          entry.runnerId === "runner-a" &&
          entry.reasons.includes("insufficient disk"),
      ),
    ).toBe(true);
  });
});

describe("untrusted catalog input", () => {
  test("does not echo raw invalid catalog entries into rejection reasons", () => {
    const secret = "private-reasoning-or-secret-entry";
    const decision = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
      },
      catalog: [secret, "provider/model"],
      classification: simpleClassification,
      runnerSelection,
    });
    expect(decision.choice?.spec).toBe("provider/model#low");
    const rejectedText = decision.rejected
      .flatMap((entry) => [entry.reason, ...entry.reasons])
      .join(" ");
    expect(rejectedText).toContain("invalid harness catalog entry");
    expect(rejectedText).not.toContain(secret);
  });
});

describe("effort, cost, budget and quota facts", () => {
  test("selects the classification effort inside the policy allowed variants", () => {
    const decision = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: [
          "provider/model#low",
          "provider/model#medium",
          "provider/model#high",
        ],
      },
      classification: riskyClassification,
      catalog: ["provider/model"],
      runnerSelection,
    });
    expect(decision.choice?.effort).toBe("high");
    expect(decision.choice?.spec).toBe("provider/model#high");
    expect(decision.alternatives.map((entry) => entry.effort)).toEqual([
      "high",
      "medium",
      "low",
    ]);
  });

  test("uses observed cost and catalog estimates for effort choice, cost and deadline", () => {
    const decision = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low", "provider/model#high"],
      },
      classification: riskyClassification,
      catalog: [
        {
          provider: "provider",
          model: "model",
          estimatedDurationMs: 5_000,
        },
      ],
      runnerSelection,
      costObservations: [
        {
          spec: "provider/model#high",
          costUsd: 0.9,
          durationMs: 9_000,
          observedAt: "2026-12-18T11:00:00.000Z",
        },
        {
          spec: "provider/model#high",
          costUsd: 0.7,
          durationMs: 7_000,
          observedAt: "2026-12-18T12:00:00.000Z",
        },
        {
          spec: "provider/model#low",
          costUsd: 0.05,
          durationMs: 2_000,
          observedAt: "2026-12-18T12:00:00.000Z",
        },
      ],
    });
    // Without a budget or cost cap, classification high keeps the high effort.
    expect(decision.choice?.effort).toBe("high");
    expect(decision.choice?.estimate).toMatchObject({
      costUsd: 0.8,
      durationMs: 8_000,
      source: "observed",
      sampleCount: 2,
    });
    expect(
      decision.choice?.estimate.history.map((entry) => [
        entry.costUsd,
        entry.durationMs,
        entry.observedAt,
      ]),
    ).toEqual([
      [0.7, 7_000, "2026-12-18T12:00:00.000Z"],
      [0.9, 9_000, "2026-12-18T11:00:00.000Z"],
    ]);

    // A cost cap rejects the expensive preferred effort and picks the allowed
    // lower effort; observed cost drives the alternative order.
    const capped = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low", "provider/model#high"],
        maxAttemptCostUsd: 0.1,
      },
      classification: riskyClassification,
      catalog: ["provider/model"],
      runnerSelection,
      costObservations: [
        {
          spec: "provider/model#high",
          costUsd: 0.8,
          durationMs: 8_000,
          observedAt: "2026-12-18T12:00:00.000Z",
        },
        {
          spec: "provider/model#low",
          costUsd: 0.05,
          durationMs: 2_000,
          observedAt: "2026-12-18T12:00:00.000Z",
        },
      ],
    });
    expect(capped.choice?.effort).toBe("low");
    expect(capped.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "exceeds max attempt cost",
    );

    const deadline = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low", "provider/model#high"],
      },
      classification: simpleClassification,
      catalog: [
        {
          provider: "provider",
          model: "model",
          estimatedCostUsd: 0.01,
          estimatedDurationMs: 10_000,
        },
      ],
      runnerSelection,
      maxDurationMs: 5_000,
    });
    expect(deadline.choice).toBeNull();
    expect(deadline.reasons.join(" ")).toContain(
      "estimated duration 10000ms exceeds deadline 5000ms",
    );
  });

  test("exposes the recalibrated usage estimate and its history in the decision", () => {
    const decision = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
      },
      classification: simpleClassification,
      catalog: ["provider/model"],
      runnerSelection,
      costObservations: [
        {
          id: "run-old:1",
          runId: "run-old",
          attempt: 1,
          missionId: "mission-a",
          spec: "provider/model#low",
          costUsd: 0.1,
          durationMs: 1_000,
          observedAt: "2026-12-18T10:00:00.000Z",
          outcome: "succeeded",
          failureCause: null,
        },
        {
          id: "run-new:1",
          runId: "run-new",
          attempt: 1,
          missionId: null,
          spec: "provider/model#low",
          costUsd: 0.3,
          durationMs: 3_000,
          observedAt: "2026-12-18T11:00:00.000Z",
          outcome: "failed",
          failureCause: "quota-exhausted",
        },
      ],
    });
    expect(decision.choice?.estimate).toEqual({
      costUsd: 0.2,
      durationMs: 2_000,
      source: "observed",
      sampleCount: 2,
      history: [
        {
          id: "run-new:1",
          runId: "run-new",
          attempt: 1,
          missionId: null,
          spec: "provider/model#low",
          harness: null,
          provider: null,
          model: null,
          effort: null,
          costUsd: 0.3,
          durationMs: 3_000,
          outcome: "failed",
          failureCause: "quota-exhausted",
          observedAt: "2026-12-18T11:00:00.000Z",
        },
        {
          id: "run-old:1",
          runId: "run-old",
          attempt: 1,
          missionId: "mission-a",
          spec: "provider/model#low",
          harness: null,
          provider: null,
          model: null,
          effort: null,
          costUsd: 0.1,
          durationMs: 1_000,
          outcome: "succeeded",
          failureCause: null,
          observedAt: "2026-12-18T10:00:00.000Z",
        },
      ],
    });
    const lines = formatSelectionDecisionLines(decision).join("\n");
    expect(lines).toContain("origem observed");
    expect(lines).toContain("2 amostra(s)");
    expect(lines).toContain("run=run-new");
    expect(lines).toContain("tentativa=1");
    expect(lines).toContain("custo=$0.3");
    expect(lines).toContain("duração=3000ms");
    expect(lines).toContain("resultado=failed");
    expect(lines).toContain("causa=quota-exhausted");

    const catalogDecision = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
      },
      classification: simpleClassification,
      catalog: [
        {
          provider: "provider",
          model: "model",
          estimatedCostUsd: 0.05,
          estimatedDurationMs: 500,
        },
      ],
      runnerSelection,
    });
    expect(catalogDecision.choice?.estimate).toEqual({
      costUsd: 0.05,
      durationMs: 500,
      source: "catalog",
      sampleCount: 0,
      history: [],
    });
  });

  test("filters exhausted budget and provider/model quota facts", () => {
    const exhausted = selectExecution({
      task: "explore",
      policy: { autonomy: 0, allowedModels: ["provider/model#low"] },
      classification: simpleClassification,
      catalog: ["provider/model"],
      runnerSelection,
      budget: { exhausted: true },
    });
    expect(exhausted.choice).toBeNull();
    expect(exhausted.reasons.join(" ")).toContain("budget exhausted");

    const insufficient = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: [
          "provider-a/model-expensive#low",
          "provider-a/model-cheap#low",
        ],
      },
      classification: simpleClassification,
      catalog: [
        {
          provider: "provider-a",
          model: "model-expensive",
          estimatedCostUsd: 0.5,
        },
        {
          provider: "provider-a",
          model: "model-cheap",
          estimatedCostUsd: 0.01,
        },
      ],
      runnerSelection,
      budget: { remainingUsd: 0.1 },
    });
    expect(insufficient.choice?.spec).toBe("provider-a/model-cheap#low");
    expect(insufficient.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "exceeds remaining budget",
    );

    const quota = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: [
          "provider-a/model-a#low",
          "provider-b/model-b#low",
        ],
      },
      classification: simpleClassification,
      catalog: ["provider-a/model-a", "provider-b/model-b"],
      runnerSelection,
      quota: {
        entries: [
          {
            provider: "provider-a",
            model: "model-a",
            account: "acct-1",
            window: "hour",
            exhausted: true,
          },
        ],
      },
    });
    expect(quota.choice?.spec).toBe("provider-b/model-b#low");
    expect(quota.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "quota exhausted for provider provider-a/model model-a/account acct-1/window hour",
    );

    const modelQuota = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: [
          "provider-a/model-a#low",
          "provider-a/model-b#low",
        ],
      },
      classification: simpleClassification,
      catalog: [
        "provider-a/model-a",
        "provider-a/model-b",
      ],
      runnerSelection,
      quota: {
        exhaustedModels: ["provider-a/model-a"],
        exhaustedProviders: [],
      },
    });
    expect(modelQuota.choice?.spec).toBe("provider-a/model-b#low");
    expect(modelQuota.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "quota exhausted for model provider-a/model-a#low",
    );

    const accountQuota = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: [
          "provider-a/model-a#low",
          "provider-b/model-b#low",
        ],
      },
      classification: simpleClassification,
      catalog: [
        {
          provider: "provider-a",
          model: "model-a",
          account: "acct-exhausted",
        },
        {
          provider: "provider-b",
          model: "model-b",
          account: "acct-ok",
        },
      ],
      runnerSelection,
      quota: {
        entries: [
          {
            provider: "provider-a",
            model: "model-a",
            account: "acct-exhausted",
            exhausted: true,
          },
        ],
      },
    });
    expect(accountQuota.choice?.spec).toBe("provider-b/model-b#low");
    expect(accountQuota.choice?.account).toBe("acct-ok");
    expect(modelQuota.choice?.account).toBeNull();
  });

  test("skips attempted variants and enforces maxAttempts deterministically", () => {
    const partial = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: [
          "provider/model-a#low",
          "provider/model-b#low",
        ],
      },
      classification: simpleClassification,
      catalog: ["provider/model-a", "provider/model-b"],
      runnerSelection,
      attempted: ["provider/model-a#low"],
    });
    expect(partial.choice?.spec).toBe("provider/model-b#low");
    expect(partial.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "already attempted: provider/model-a#low",
    );

    const limitReached = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: [
          "provider/model-a#low",
          "provider/model-b#low",
        ],
        maxAttempts: 1,
      },
      classification: simpleClassification,
      catalog: ["provider/model-a", "provider/model-b"],
      runnerSelection,
      attempted: ["provider/model-a#low"],
    });
    expect(limitReached.choice).toBeNull();
    expect(limitReached.reasons.join(" ")).toContain(
      "attempt limit reached (1/1)",
    );
  });
});

describe("decision model recommendations and deterministic precedence", () => {
  test("active recommendations only enrich selection inside policy and catalog", () => {
    const applied = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low", "provider/model#high"],
      },
      classification: simpleClassification,
      catalog: ["provider/model"],
      runnerSelection,
      modelRecommendation: {
        alternativeId: "high",
        effort: "high",
        modelTier: "premium",
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "eval-1",
      },
    });
    expect(applied.choice?.effort).toBe("high");
    expect(applied.source).toBe("decision-model");
    expect(applied.modelDecision.applied).toBe(true);
    expect(applied.modelDecision.recommendedEffort).toBe("high");
    expect(applied.modelDecision.failureReason).toBeNull();

    const outside = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
      },
      classification: simpleClassification,
      catalog: ["provider/model"],
      runnerSelection,
      modelRecommendation: {
        alternativeId: "high",
        effort: "high",
        modelTier: "premium",
      },
    });
    expect(outside.choice?.effort).toBe("low");
    expect(outside.source).toBe("deterministic");
    expect(outside.modelDecision.applied).toBe(false);
    expect(outside.modelDecision.failureReason).toBe("outside-policy");

    const forbidden = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: [
          "provider-forbidden/model#high",
          "provider-allowed/model#low",
        ],
        forbiddenProviders: ["provider-forbidden"],
      },
      classification: simpleClassification,
      catalog: ["provider-forbidden/model", "provider-allowed/model"],
      runnerSelection,
      modelRecommendation: { effort: "high" },
    });
    expect(forbidden.choice?.spec).toBe("provider-allowed/model#low");
    expect(forbidden.modelDecision.failureReason).toBe("outside-policy");
    expect(forbidden.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "provider provider-forbidden forbidden by policy",
    );
  });

  test("explicit modelTier takes deterministic precedence and works without active models", () => {
    const explicit = selectExecution({
      task: "explore",
      modelTier: "economy",
      explicitModelTier: true,
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low", "provider/model#high"],
      },
      classification: riskyClassification,
      catalog: ["provider/model"],
      runnerSelection,
      modelRecommendation: { effort: "high", modelTier: "premium" },
    });
    expect(explicit.choice?.effort).toBe("low");
    expect(explicit.source).toBe("deterministic");
    expect(explicit.modelDecision.applied).toBe(false);
    expect(explicit.modelDecision.failureReason).toBe(
      "deterministic-precedence",
    );

    const deterministic = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
      },
      classification: simpleClassification,
      catalog: ["provider/model"],
      runnerSelection,
    });
    expect(deterministic.choice?.spec).toBe("provider/model#low");
    expect(deterministic.modelDecision.present).toBe(false);
    expect(deterministic.modelDecision.reasons.join(" ")).toContain(
      "deterministic rules selected without an active decision model",
    );
  });

  test("fails closed on invalid policy and empty allowed models", () => {
    const invalid = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model"],
      },
      classification: simpleClassification,
      catalog: ["provider/model"],
      runnerSelection,
    });
    expect(invalid.choice).toBeNull();
    expect(invalid.policyErrors.length).toBeGreaterThan(0);

    const mixed = selectExecution({
      task: "explore",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low", "provider/model"],
      },
      classification: simpleClassification,
      catalog: ["provider/model"],
      runnerSelection,
    });
    expect(mixed.choice).toBeNull();
    expect(mixed.policyErrors.length).toBeGreaterThan(0);
    expect(mixed.reasons.join(" ")).toContain("invalid project policy");

    const noModels = selectExecution({
      task: "explore",
      policy: { autonomy: 0, allowedModels: [] },
      classification: simpleClassification,
      catalog: ["provider/model"],
      runnerSelection,
    });
    expect(noModels.choice).toBeNull();
    expect(noModels.reasons.join(" ")).toContain(
      "project policy has no allowedModels",
    );
  });
});

function selectedRejections(
  decision: ReturnType<typeof selectExecution>,
): Array<{ spec: string | null; reasons: string[] }> {
  return decision.rejected
    .map((entry) => ({ spec: entry.spec ?? null, reasons: [...entry.reasons] }))
    .sort((left, right) =>
      `${left.spec ?? ""}:${left.reasons.join("|")}`.localeCompare(
        `${right.spec ?? ""}:${right.reasons.join("|")}`,
      ),
    );
}

describe("selection decision policy validation", () => {
  test("accepts valid policy fields and rejects malformed values", () => {
    expect(
      validateSelectionDecisionPolicy({
        allowedModels: ["provider/model#low"],
        forbiddenProviders: ["bad"],
        forbiddenModels: ["provider/model"],
        allowedHarnesses: ["opencode"],
        forbiddenHarnesses: ["other"],
        privacy: "restricted",
        allowedPermissions: ["read"],
        deniedPermissions: ["network"],
        minQuality: "medium",
        allowedEfforts: ["low", "medium"],
        maxAttemptCostUsd: 0.05,
      }),
    ).toEqual([]);
    const errors = validateSelectionDecisionPolicy({
      allowedModels: "provider/model#low",
      forbiddenProviders: ["", 1],
      forbiddenModels: "provider/model",
      allowedHarnesses: "opencode",
      forbiddenHarnesses: [""],
      privacy: "secret",
      allowedPermissions: "read",
      deniedPermissions: [""],
      minQuality: "ultra",
      allowedEfforts: ["extreme"],
      maxAttemptCostUsd: -1,
    });
    const joined = errors.join(" | ");
    for (const key of [
      "allowedModels",
      "forbiddenProviders",
      "forbiddenModels",
      "allowedHarnesses",
      "forbiddenHarnesses",
      "privacy",
      "allowedPermissions",
      "deniedPermissions",
      "minQuality",
      "allowedEfforts",
      "maxAttemptCostUsd",
    ]) {
      expect(joined).toContain(key);
    }
  });
});
