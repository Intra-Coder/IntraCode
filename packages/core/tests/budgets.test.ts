import { describe, expect, test } from "bun:test";
import {
  BUDGET_SCOPES,
  evaluateAttemptBudgetReservation,
  formatBudgetLine,
  selectionBudgetFacts,
  validateBudgetInput,
  type BudgetSnapshot,
} from "../index";

function budget(overrides: Partial<BudgetSnapshot> = {}): BudgetSnapshot {
  return {
    scope: "run",
    scopeId: "run-1",
    limitUsd: 1,
    reservedUsd: 0,
    remainingUsd: 1,
    ...overrides,
  };
}

describe("budget domain", () => {
  test("validates scope, scope id and limit", () => {
    expect(BUDGET_SCOPES).toEqual([
      "run",
      "project",
      "mission",
      "maintenance",
    ]);
    for (const scope of BUDGET_SCOPES) {
      const valid = validateBudgetInput({
        scope,
        scopeId: ` ${scope}-1 `,
        limitUsd: 2.5,
      });
      expect(valid.ok).toBe(true);
      if (valid.ok) {
        expect(valid.value).toEqual({
          scope,
          scopeId: `${scope}-1`,
          limitUsd: 2.5,
        });
      }
    }
    const invalid = validateBudgetInput({
      scope: "runner",
      scopeId: "has space",
      limitUsd: -1,
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      const message = invalid.errors.join("; ");
      expect(message).toContain("scope");
      expect(message).toContain("scopeId");
      expect(message).toContain("limitUsd");
    }
    const nonNumeric = validateBudgetInput({
      scope: "run",
      scopeId: "run-1",
      limitUsd: Number.NaN,
    });
    expect(nonNumeric.ok).toBe(false);
    const zero = validateBudgetInput({
      scope: "project",
      scopeId: "project-1",
      limitUsd: 0,
    });
    expect(zero.ok).toBe(true);
    const secret = validateBudgetInput(
      {
        scope: "project",
        scopeId: "api_key=super-secret-value",
        limitUsd: 1,
      },
      ["super-secret-value"],
    );
    expect(secret.ok).toBe(false);
  });

  test("builds selection budget facts from all applicable scopes", () => {
    expect(selectionBudgetFacts([])).toBeNull();
    expect(
      selectionBudgetFacts([
        budget({ scope: "run", scopeId: "run-1", limitUsd: 2, reservedUsd: 0.5 }),
        budget({
          scope: "project",
          scopeId: "project-1",
          limitUsd: 1,
          reservedUsd: 0.25,
        }),
        budget({
          scope: "mission",
          scopeId: "mission-1",
          limitUsd: 5,
          reservedUsd: 0,
        }),
      ]),
    ).toEqual({ exhausted: false, remainingUsd: 0.75 });
    expect(
      selectionBudgetFacts([
        budget({
          scope: "run",
          scopeId: "run-1",
          limitUsd: 1,
          reservedUsd: 0.25,
        }),
        budget({
          scope: "mission",
          scopeId: "mission-1",
          limitUsd: 1,
          reservedUsd: 1,
        }),
      ]),
    ).toEqual({ exhausted: true, remainingUsd: 0 });
  });

  test("reserves the estimate, policy cap or remaining budget across every applicable scope", () => {
    const empty = evaluateAttemptBudgetReservation({ budgets: [] });
    expect(empty).toMatchObject({
      allowed: true,
      reason: "allowed",
      amountUsd: 0,
      remainingUsd: null,
      scopes: [],
    });

    const scopes = [
      budget({
        scope: "run",
        scopeId: "run-1",
        limitUsd: 1,
        reservedUsd: 0.25,
      }),
      budget({
        scope: "project",
        scopeId: "project-1",
        limitUsd: 2,
        reservedUsd: 1,
      }),
      budget({
        scope: "mission",
        scopeId: "mission-1",
        limitUsd: 5,
        reservedUsd: 0,
      }),
    ];
    const estimated = evaluateAttemptBudgetReservation({
      budgets: scopes,
      estimatedCostUsd: 0.4,
      policyMaxAttemptCostUsd: 0.9,
    });
    expect(estimated.allowed).toBe(true);
    expect(estimated.amountUsd).toBe(0.4);
    expect(estimated.remainingUsd).toBe(0.75);
    expect(estimated.scopes.map((entry) => entry.scope)).toEqual([
      "run",
      "project",
      "mission",
    ]);
    expect(estimated.scopes.every((entry) => entry.sufficient)).toBe(true);

    const capped = evaluateAttemptBudgetReservation({
      budgets: scopes.slice(0, 1),
      estimatedCostUsd: null,
      policyMaxAttemptCostUsd: 0.5,
    });
    expect(capped.allowed).toBe(true);
    expect(capped.amountUsd).toBe(0.5);

    const conservative = evaluateAttemptBudgetReservation({
      budgets: scopes.slice(0, 1),
      estimatedCostUsd: null,
      policyMaxAttemptCostUsd: null,
    });
    expect(conservative.allowed).toBe(true);
    expect(conservative.amountUsd).toBe(0.75);
  });

  test("exposes the recalibrated estimate and history in the budget decision", () => {
    const estimate = {
      costUsd: 0.25,
      durationMs: 500,
      source: "observed" as const,
      sampleCount: 1,
      history: [
        {
          id: "run-1:1",
          runId: "run-1",
          attempt: 1,
          missionId: null,
          spec: "provider/model#low",
          harness: "opencode",
          provider: "provider",
          model: "model",
          effort: "low" as const,
          costUsd: 0.25,
          durationMs: 500,
          outcome: "succeeded" as const,
          failureCause: null,
          observedAt: "2026-12-18T10:00:00.000Z",
        },
      ],
    };
    const allowed = evaluateAttemptBudgetReservation({
      budgets: [budget({ limitUsd: 1, reservedUsd: 0 })],
      estimatedCostUsd: estimate.costUsd,
      estimate,
    });
    expect(allowed.allowed).toBe(true);
    expect(allowed.amountUsd).toBe(0.25);
    expect(allowed.estimate).toEqual(estimate);
    const insufficient = evaluateAttemptBudgetReservation({
      budgets: [budget({ limitUsd: 1, reservedUsd: 0.9 })],
      estimatedCostUsd: estimate.costUsd,
      estimate,
    });
    expect(insufficient.allowed).toBe(false);
    expect(insufficient.reason).toBe("insufficient");
    expect(insufficient.estimate).toEqual(estimate);
    expect(insufficient.amountUsd).toBe(0.25);
  });

  test("rejects exhausted and insufficient budgets without exceeding the limit", () => {
    const exhausted = evaluateAttemptBudgetReservation({
      budgets: [
        budget({
          scope: "run",
          scopeId: "run-1",
          limitUsd: 1,
          reservedUsd: 0.5,
        }),
        budget({
          scope: "mission",
          scopeId: "mission-1",
          limitUsd: 1,
          reservedUsd: 1,
        }),
      ],
      estimatedCostUsd: 0.1,
    });
    expect(exhausted.allowed).toBe(false);
    expect(exhausted.reason).toBe("exhausted");
    expect(exhausted.message).toContain("mission:mission-1");
    expect(
      exhausted.scopes.find((entry) => entry.scope === "mission")?.sufficient,
    ).toBe(false);

    const insufficient = evaluateAttemptBudgetReservation({
      budgets: [
        budget({
          scope: "run",
          scopeId: "run-1",
          limitUsd: 1,
          reservedUsd: 0.25,
        }),
        budget({
          scope: "project",
          scopeId: "project-1",
          limitUsd: 1,
          reservedUsd: 0.6,
        }),
      ],
      estimatedCostUsd: 0.5,
    });
    expect(insufficient.allowed).toBe(false);
    expect(insufficient.reason).toBe("insufficient");
    expect(insufficient.amountUsd).toBe(0.5);
    expect(insufficient.remainingUsd).toBe(0.4);
    expect(insufficient.message).toContain("project:project-1");
    expect(
      insufficient.scopes.find((entry) => entry.scope === "run")?.sufficient,
    ).toBe(true);
    expect(
      insufficient.scopes.find((entry) => entry.scope === "project")
        ?.sufficient,
    ).toBe(false);
  });

  test("formats budgets for CLI and API without secrets", () => {
    const line = formatBudgetLine(
      budget({
        scope: "project",
        scopeId: "exemplo",
        limitUsd: 1.5,
        reservedUsd: 0.5,
        remainingUsd: 1,
      }),
    );
    expect(line).toContain("project:exemplo");
    expect(line).toContain("1.5");
    expect(line).toContain("0.5");
    expect(line).toContain("1");
  });
});
