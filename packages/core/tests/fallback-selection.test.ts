import { describe, expect, test } from "bun:test";
import {
  FALLBACK_RESTRICTIONS,
  FALLBACK_TAXONOMY_VERSION,
  classifyTicket,
  formatSelectionDecisionLines,
  selectExecution,
  type FallbackCause,
  type SelectionCatalogEntry,
} from "../index";

const simpleClassification = classifyTicket({
  title: "Corrigir texto do README",
  body: "Ajuste simples de redação",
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
  ],
  reasons: [],
};

function decisionFor(input: {
  cause: FallbackCause;
  policy?: Record<string, unknown>;
  catalog?: readonly SelectionCatalogEntry[];
  attempted?: readonly string[];
  budget?: Record<string, unknown>;
  quota?: Record<string, unknown>;
  previous?: {
    runnerId?: string;
    harness?: string;
    provider?: string;
    model?: string;
    effort?: "low" | "medium" | "high";
    spec?: string;
  };
  runner?: typeof runnerSelection;
}) {
  return selectExecution({
    task: "explore",
    policy: {
      autonomy: 0,
      allowedModels: [
        "alpha/model-one#low",
        "alpha/model-two#low",
        "beta/model-one#low",
        "beta/model-two#low",
      ],
      maxAttempts: 3,
      ...(input.policy ?? {}),
    },
    classification: simpleClassification,
    catalog: input.catalog ?? [
      "alpha/model-one",
      "alpha/model-two",
      "beta/model-one",
      "beta/model-two",
    ],
    attempted: input.attempted ?? ["alpha/model-one#low"],
    runnerSelection: input.runner ?? runnerSelection,
    ...(input.budget ? { budget: input.budget as never } : {}),
    ...(input.quota ? { quota: input.quota as never } : {}),
    fallback: {
      cause: input.cause,
      previous: input.previous ?? {
        runnerId: "runner-a",
        harness: "opencode",
        provider: "alpha",
        model: "model-one",
        effort: "low",
        spec: "alpha/model-one#low",
      },
    },
  });
}

describe("fallback selection by classified cause", () => {
  test("quota exhausted changes provider without repeating it and respects policy", () => {
    const decision = decisionFor({
      cause: "quota-exhausted",
      policy: {
        forbiddenProviders: ["beta"],
      },
    });
    expect(decision.choice).toBeNull();
    expect(decision.fallback?.outcome).toBe("blocked");
    expect(
      decision.rejected
        .filter((entry) => entry.provider === "beta")
        .map((entry) => entry.reason)
        .join(" "),
    ).toContain("forbidden by policy");

    const allowed = decisionFor({ cause: "quota-exhausted" });
    expect(allowed.choice?.spec).not.toBe("alpha/model-one#low");
    expect(allowed.choice?.provider).toBe("beta");
    expect(allowed.choice?.effort).toBe("low");
    expect(allowed.choice?.harness).toBe("opencode");
    expect(allowed.choice?.runnerId).toBe("runner-a");
    expect(allowed.fallback).toMatchObject({
      cause: "quota-exhausted",
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      fallbackAllowed: true,
      allowedDimensions: ["provider", "model"],
      restrictions: [...FALLBACK_RESTRICTIONS],
      outcome: "selected",
    });
    expect(allowed.fallback?.changedDimensions).toContain("provider");
  });

  test("invalid authorization closes without fallback even when alternatives exist", () => {
    const decision = decisionFor({ cause: "invalid-authorization" });
    expect(decision.choice).toBeNull();
    expect(decision.alternatives).toEqual([]);
    expect(decision.fallback).toMatchObject({
      cause: "invalid-authorization",
      fallbackAllowed: false,
      allowedDimensions: [],
      outcome: "blocked",
      blockedReason: "invalid-authorization does not allow fallback",
    });
    expect(decision.reasons.join(" ")).toContain(
      "invalid-authorization does not allow fallback",
    );
  });
});

describe("fallback cause dimensions", () => {
  test("model unavailable changes only the model and keeps the provider", () => {
    const decision = decisionFor({
      cause: "model-unavailable",
      policy: {
        allowedModels: [
          "alpha/model-one#low",
          "alpha/model-two#low",
          "beta/model-one#low",
        ],
      },
    });
    expect(decision.choice?.spec).toBe("alpha/model-two#low");
    expect(decision.choice?.provider).toBe("alpha");
    expect(decision.fallback?.changedDimensions).toEqual(["model"]);

    const blocked = decisionFor({
      cause: "model-unavailable",
      policy: {
        allowedModels: [
          "alpha/model-one#low",
          "beta/model-one#low",
        ],
      },
      catalog: ["alpha/model-one", "beta/model-one"],
    });
    expect(blocked.choice).toBeNull();
    expect(blocked.fallback?.outcome).toBe("blocked");
    expect(blocked.reasons.join(" ")).toContain(
      "fallback cause model-unavailable cannot change provider",
    );
  });

  test("temporary limit changes only provider or model, never effort or harness", () => {
    const decision = decisionFor({
      cause: "temporary-limit",
      policy: {
        allowedModels: [
          "alpha/model-one#low",
          "alpha/model-one#high",
          "beta/model-one#low",
        ],
      },
      catalog: [
        {
          harness: "opencode",
          provider: "alpha",
          model: "model-one",
          efforts: ["low", "high"],
        },
        {
          harness: "opencode",
          provider: "beta",
          model: "model-one",
          efforts: ["low"],
        },
      ],
    });
    expect(decision.choice?.spec).toBe("beta/model-one#low");
    expect(decision.choice?.effort).toBe("low");
    expect(
      decision.rejected
        .filter((entry) => entry.spec === "alpha/model-one#high")
        .map((entry) => entry.reason)
        .join(" "),
    ).toContain("fallback cause temporary-limit cannot change effort");
  });

  test("api failure changes only the provider and preserves the model", () => {
    const decision = decisionFor({
      cause: "api-failure",
      policy: {
        allowedModels: [
          "alpha/model-one#low",
          "beta/model-one#low",
          "beta/model-two#low",
        ],
      },
    });
    expect(decision.choice?.spec).toBe("beta/model-one#low");
    expect(decision.fallback?.changedDimensions).toEqual(["provider"]);
    expect(
      decision.rejected
        .filter((entry) => entry.spec === "beta/model-two#low")
        .map((entry) => entry.reason)
        .join(" "),
    ).toContain("fallback cause api-failure cannot change model");
  });

  test("runner saturation changes only the runner and blocks without another eligible runner", () => {
    const selectedRunner = {
      ...runnerSelection,
      selectedRunnerId: "runner-b",
      selectedRunnerName: "Runner B",
      evaluations: [
        { ...runnerSelection.evaluations[0]!, eligible: false, selected: false, reasons: ["resource pressure"] },
        { runnerId: "runner-b", runnerName: "Runner B", profile: "standard", eligible: true, selected: true, reasons: [] },
      ],
    };
    const moved = decisionFor({
      cause: "runner-saturation",
      runner: selectedRunner as typeof runnerSelection,
    });
    expect(moved.choice?.runnerId).toBe("runner-b");
    expect(moved.choice?.spec).toBe("alpha/model-one#low");
    expect(moved.fallback?.changedDimensions).toEqual(["runner"]);

    const blocked = decisionFor({ cause: "runner-saturation" });
    expect(blocked.choice).toBeNull();
    expect(blocked.reasons.join(" ")).toContain(
      "fallback cause runner-saturation must change one of runner",
    );
  });

  test("harness failure changes model or harness while preserving policy quality and provider", () => {
    const decision = decisionFor({
      cause: "harness-failure",
      catalog: [
        {
          harness: "opencode",
          provider: "alpha",
          model: "model-one",
          privacy: "restricted",
          permissions: ["read"],
          quality: "high",
        },
        {
          harness: "opencode",
          provider: "alpha",
          model: "model-two",
          privacy: "restricted",
          permissions: ["read"],
          quality: "medium",
        },
        {
          harness: "opencode",
          provider: "alpha",
          model: "model-three",
          privacy: "restricted",
          permissions: ["read", "network"],
          quality: "high",
        },
        {
          harness: "opencode",
          provider: "alpha",
          model: "model-four",
          privacy: "standard",
          permissions: ["read"],
          quality: "high",
        },
        {
          harness: "opencode",
          provider: "alpha",
          model: "model-five",
          privacy: "restricted",
          permissions: ["read"],
          quality: "high",
        },
        {
          harness: "opencode",
          provider: "beta",
          model: "model-one",
          privacy: "restricted",
          permissions: ["read"],
          quality: "high",
        },
      ],
      policy: {
        allowedModels: [
          "alpha/model-one#low",
          "alpha/model-two#low",
          "alpha/model-three#low",
          "alpha/model-four#low",
          "alpha/model-five#low",
          "beta/model-one#low",
        ],
        privacy: "restricted",
        allowedPermissions: ["read"],
        deniedPermissions: ["network"],
        minQuality: "high",
        forbiddenProviders: ["beta"],
      },
    });
    expect(decision.choice?.spec).toBe("alpha/model-five#low");
    const reasons = decision.rejected.map((entry) => entry.reason).join(" ");
    expect(reasons).toContain("quality medium below policy minimum high");
    expect(reasons).toContain("permission network not allowed by policy");
    expect(reasons).toContain("privacy standard below policy minimum restricted");
    expect(reasons).toContain("provider beta forbidden by policy");
  });

  test("insufficient context changes model or harness and picks a compatible alternative", () => {
    const decision = decisionFor({
      cause: "insufficient-context",
      policy: {
        allowedModels: [
          "alpha/model-one#low",
          "alpha/model-two#low",
          "beta/model-one#low",
        ],
      },
    });
    expect(decision.choice?.spec).toBe("alpha/model-two#low");
    expect(decision.fallback?.allowedDimensions).toEqual(["model", "harness"]);
    expect(
      decision.rejected
        .filter((entry) => entry.spec === "beta/model-one#low")
        .map((entry) => entry.reason)
        .join(" "),
    ).toContain("fallback cause insufficient-context cannot change provider");
  });

  test("inadequate result only changes effort or model inside allowed models and budget", () => {
    const decision = decisionFor({
      cause: "inadequate-result",
      policy: {
        allowedModels: [
          "alpha/model-one#low",
          "alpha/model-one#high",
          "alpha/model-two#low",
          "alpha/model-two#high",
          "beta/model-one#low",
        ],
      },
      catalog: [
        { provider: "alpha", model: "model-one", estimatedCostUsd: 0.2 },
        { provider: "alpha", model: "model-two", estimatedCostUsd: 0.04 },
        { provider: "beta", model: "model-one", estimatedCostUsd: 0.01 },
      ],
      attempted: ["alpha/model-one#low"],
      budget: { remainingUsd: 0.1 },
    });
    expect(decision.choice).not.toBeNull();
    expect(["alpha/model-one#high", "alpha/model-two#low", "alpha/model-two#high"]).toContain(
      decision.choice!.spec,
    );
    expect(decision.choice?.provider).toBe("alpha");
    expect(decision.fallback?.changedDimensions.every((dimension) =>
      ["effort", "model"].includes(dimension),
    )).toBe(true);
    expect(
      decision.rejected
        .filter((entry) => entry.spec === "beta/model-one#low")
        .map((entry) => entry.reason)
        .join(" "),
    ).toContain("fallback cause inadequate-result cannot change provider");
    expect(
      decision.rejected
        .filter((entry) => entry.spec === "alpha/model-one#high")
        .map((entry) => entry.reason)
        .join(" "),
    ).toContain("exceeds remaining budget");

    const blocked = decisionFor({
      cause: "inadequate-result",
      policy: {
        allowedModels: ["alpha/model-one#low", "alpha/model-one#high"],
        maxAttemptCostUsd: 0.01,
        forbiddenProviders: ["beta"],
      },
      catalog: [
        { provider: "alpha", model: "model-one", estimatedCostUsd: 0.05 },
      ],
      attempted: ["alpha/model-one#low"],
    });
    expect(blocked.choice).toBeNull();
    expect(blocked.fallback?.outcome).toBe("blocked");
    expect(blocked.reasons.join(" ")).toContain("exceeds max attempt cost");
  });

  test("forbidden models are never chosen as fallback for any cause", () => {
    for (const cause of [
      "quota-exhausted",
      "model-unavailable",
      "temporary-limit",
      "api-failure",
      "harness-failure",
      "insufficient-context",
      "inadequate-result",
    ] as const) {
      const decision = decisionFor({
        cause,
        policy: {
          allowedModels: [
            "alpha/model-one#low",
            "beta/model-one#low",
            "beta/model-two#low",
            "alpha/model-two#low",
          ],
          forbiddenModels: ["beta/model-one"],
          forbiddenProviders: ["alpha"],
        },
        catalog: [
          "alpha/model-one",
          "alpha/model-two",
          "beta/model-one",
          "beta/model-two",
        ],
        runner: {
          ...runnerSelection,
          selectedRunnerId: "runner-b",
          selectedRunnerName: "Runner B",
        },
      });
      if (decision.choice) {
        expect(decision.choice.spec).not.toBe("beta/model-one#low");
        expect(decision.choice.provider).not.toBe("alpha");
      } else {
        expect(decision.fallback?.outcome).toBe("blocked");
      }
    }
  });
});

describe("fallback input fails closed", () => {
  test("rejects malformed fallback context instead of treating it as no fallback", () => {
    const base = {
      task: "explore" as const,
      policy: {
        autonomy: 0,
        allowedModels: ["alpha/model-one#low", "beta/model-one#low"],
      },
      classification: simpleClassification,
      catalog: ["alpha/model-one", "beta/model-one"],
      attempted: ["alpha/model-one#low"],
      runnerSelection,
    };
    for (const fallback of [
      { cause: "not-a-cause", previous: {} },
      "malformed",
      { cause: "quota-exhausted", previous: "malformed" },
    ]) {
      const decision = selectExecution({
        ...base,
        fallback: fallback as never,
      });
      expect(decision.choice).toBeNull();
      expect(decision.reasons.join(" ")).toContain("invalid fallback context");
    }
  });

  test("blocks candidates when previous has no comparable value for an allowed dimension", () => {
    const decision = decisionFor({
      cause: "quota-exhausted",
      previous: { runnerId: "runner-a" },
    });
    expect(decision.choice).toBeNull();
    expect(decision.reasons.join(" ")).toContain(
      "requires previous values for at least one of provider, model",
    );
    expect(decision.fallback).toMatchObject({
      cause: "quota-exhausted",
      outcome: "blocked",
    });
  });
});

describe("fallback audit and non-bypassable restrictions", () => {
  test("quota exhausted rejects the same provider even with a different model", () => {
    const decision = decisionFor({
      cause: "quota-exhausted",
      policy: {
        allowedModels: ["alpha/model-one#low", "alpha/model-two#low"],
      },
      catalog: ["alpha/model-one", "alpha/model-two"],
    });
    expect(decision.choice).toBeNull();
    expect(decision.reasons.join(" ")).toContain(
      "fallback cause quota-exhausted cannot repeat provider alpha",
    );
  });

  test("fallback never bypasses exhausted budget for any allowed cause", () => {
    for (const cause of [
      "quota-exhausted",
      "model-unavailable",
      "temporary-limit",
      "api-failure",
      "harness-failure",
      "insufficient-context",
      "inadequate-result",
    ] as const) {
      const decision = decisionFor({
        cause,
        budget: { exhausted: true },
      });
      expect(decision.choice).toBeNull();
      expect(decision.fallback?.outcome).toBe("blocked");
      expect(decision.reasons.join(" ")).toContain("budget exhausted");
    }
  });

  test("formats cause, alternatives, effective choice and result for audit", () => {
    const decision = decisionFor({ cause: "quota-exhausted" });
    const lines = formatSelectionDecisionLines(decision).join("\n");
    expect(lines).toContain("Fallback: causa=quota-exhausted");
    expect(lines).toContain("resultado=selected");
    expect(lines).toContain("beta/");
    expect(lines).toContain("Alternativas:");
    expect(lines).toContain("restrições=policy,quality,permissions,privacy,budget");
    const blocked = decisionFor({ cause: "invalid-authorization" });
    const blockedLines = formatSelectionDecisionLines(blocked).join("\n");
    expect(blockedLines).toContain("resultado=blocked");
    expect(blockedLines).toContain(
      "invalid-authorization does not allow fallback",
    );
  });
});
