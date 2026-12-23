import { describe, expect, test } from "bun:test";
import {
  QUOTA_ATTEMPT_UNITS,
  evaluateAttemptQuotaReservation,
  evaluatePolicyQuotaAvailability,
  formatQuotaLine,
  quotaWindowBounds,
  selectionQuotaFacts,
  validateQuotaInput,
  type QuotaSnapshot,
} from "../index";

const evaluationNow = "2026-12-18T18:20:00.000Z";

function quota(overrides: Partial<QuotaSnapshot> = {}): QuotaSnapshot {
  return {
    provider: "opencode-go",
    account: "acct-one",
    model: "deepseek-v4.1-flash",
    window: "hour",
    limitUnits: 2,
    usedUnits: 0,
    windowStartedAt: "2026-12-18T18:00:00.000Z",
    windowResetsAt: "2026-12-18T19:00:00.000Z",
    ...overrides,
  };
}

describe("quota domain", () => {
  test("validates provider, account, model, window and unit limit", () => {
    const valid = validateQuotaInput({
      provider: " opencode-go ",
      account: " acct-one ",
      model: " deepseek-v4.1-flash ",
      window: "hour",
      limitUnits: 3,
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value).toEqual({
        provider: "opencode-go",
        account: "acct-one",
        model: "deepseek-v4.1-flash",
        window: "hour",
        limitUnits: 3,
      });
    }
    const wildcard = validateQuotaInput({
      provider: "opencode-go",
      window: "day",
      limitUnits: 0,
    });
    expect(wildcard.ok).toBe(true);
    if (wildcard.ok) {
      expect(wildcard.value).toEqual({
        provider: "opencode-go",
        account: "*",
        model: "*",
        window: "day",
        limitUnits: 0,
      });
    }
    const nestedModel = validateQuotaInput({
      provider: "openrouter",
      account: "*",
      model: "anthropic/claude-3.5",
      window: "hour",
      limitUnits: 1,
    });
    expect(nestedModel.ok).toBe(true);
    if (nestedModel.ok) {
      expect(nestedModel.value.model).toBe("anthropic/claude-3.5");
    }
    const invalid = validateQuotaInput({
      provider: "bad provider",
      account: "has space",
      model: "api_key=super-secret-value",
      window: "decade",
      limitUnits: -1,
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      const message = invalid.errors.join("; ");
      expect(message).toContain("provider");
      expect(message).toContain("account");
      expect(message).toContain("model");
      expect(message).toContain("window");
      expect(message).toContain("limitUnits");
    }
    expect(
      validateQuotaInput({
        provider: "opencode-go",
        window: "hour",
        limitUnits: 1.5,
      }).ok,
    ).toBe(false);
    expect(
      validateQuotaInput({
        provider: "opencode-go",
        account: "sk-abcdefghijklmnop",
        window: "hour",
        limitUnits: 1,
      }).ok,
    ).toBe(false);
  });

  test("computes deterministic UTC window boundaries for every window", () => {
    const instant = "2026-12-18T18:34:56.789Z";
    expect(quotaWindowBounds("hour", instant)).toEqual({
      window: "hour",
      startedAt: "2026-12-18T18:00:00.000Z",
      resetsAt: "2026-12-18T19:00:00.000Z",
    });
    expect(quotaWindowBounds("day", instant)).toEqual({
      window: "day",
      startedAt: "2026-12-18T00:00:00.000Z",
      resetsAt: "2026-12-19T00:00:00.000Z",
    });
    expect(quotaWindowBounds("week", instant)).toEqual({
      window: "week",
      startedAt: "2026-12-14T00:00:00.000Z",
      resetsAt: "2026-12-21T00:00:00.000Z",
    });
    expect(quotaWindowBounds("month", instant)).toEqual({
      window: "month",
      startedAt: "2026-12-01T00:00:00.000Z",
      resetsAt: "2027-01-01T00:00:00.000Z",
    });
    expect(quotaWindowBounds("hour", "2026-12-18T19:00:00.000Z")).toEqual({
      window: "hour",
      startedAt: "2026-12-18T19:00:00.000Z",
      resetsAt: "2026-12-18T20:00:00.000Z",
    });
  });

  test("matches quotas by provider, account, model and window and debits one attempt unit", () => {
    const allowed = evaluateAttemptQuotaReservation({
      quotas: [quota()],
      spec: "opencode-go/deepseek-v4.1-flash#low",
      account: "acct-one",
      now: evaluationNow,
    });
    expect(allowed).toMatchObject({
      allowed: true,
      reason: "allowed",
      units: QUOTA_ATTEMPT_UNITS,
      matched: 1,
      message: null,
    });
    expect(allowed.entries).toHaveLength(1);
    expect(allowed.entries[0]).toMatchObject({
      provider: "opencode-go",
      account: "acct-one",
      model: "deepseek-v4.1-flash",
      window: "hour",
      limitUnits: 2,
      usedBeforeUnits: 0,
      usedAfterUnits: 1,
      remainingAfterUnits: 1,
      resetApplied: false,
      windowStartedAt: "2026-12-18T18:00:00.000Z",
      windowResetsAt: "2026-12-18T19:00:00.000Z",
    });

    const wildcard = evaluateAttemptQuotaReservation({
      quotas: [
        quota({
          account: "*",
          model: "*",
          limitUnits: 1,
          usedUnits: 0,
        }),
      ],
      spec: "opencode-go/deepseek-v4.1-flash#low",
      account: "other-account",
      now: evaluationNow,
    });
    expect(wildcard.allowed).toBe(true);
    expect(wildcard.entries).toHaveLength(1);

    const mismatchAccount = evaluateAttemptQuotaReservation({
      quotas: [quota()],
      spec: "opencode-go/deepseek-v4.1-flash#low",
      account: "other-account",
      now: evaluationNow,
    });
    expect(mismatchAccount).toMatchObject({
      allowed: true,
      units: 0,
      matched: 0,
      entries: [],
    });

    const mismatchModel = evaluateAttemptQuotaReservation({
      quotas: [quota()],
      spec: "opencode-go/deepseek-v4.1-flash-fast#low",
      account: "acct-one",
      now: evaluationNow,
    });
    expect(mismatchModel.matched).toBe(0);

    const mismatchWindow = evaluateAttemptQuotaReservation({
      quotas: [quota({ usedUnits: 2 })],
      spec: "opencode-go/deepseek-v4.1-flash#low",
      account: "acct-one",
      now: evaluationNow,
    });
    expect(mismatchWindow.allowed).toBe(false);

    const unknownAccount = evaluateAttemptQuotaReservation({
      quotas: [quota()],
      spec: "opencode-go/deepseek-v4.1-flash#low",
      account: null,
      now: evaluationNow,
    });
    expect(unknownAccount.allowed).toBe(true);
    expect(unknownAccount.matched).toBe(1);
  });

  test("rejects an exhausted quota and resets expired windows deterministically", () => {
    const exhausted = evaluateAttemptQuotaReservation({
      quotas: [quota({ usedUnits: 2 })],
      spec: "opencode-go/deepseek-v4.1-flash#low",
      account: "acct-one",
      now: evaluationNow,
    });
    expect(exhausted.allowed).toBe(false);
    expect(exhausted.reason).toBe("exhausted");
    expect(exhausted.units).toBe(0);
    expect(exhausted.message).toContain(
      "opencode-go/acct-one/deepseek-v4.1-flash/hour",
    );

    const reset = evaluateAttemptQuotaReservation({
      quotas: [
        quota({
          usedUnits: 2,
          windowStartedAt: "2026-12-18T17:00:00.000Z",
          windowResetsAt: "2026-12-18T18:00:00.000Z",
        }),
      ],
      spec: "opencode-go/deepseek-v4.1-flash#low",
      account: "acct-one",
      now: evaluationNow,
    });
    expect(reset.allowed).toBe(true);
    expect(reset.entries[0]).toMatchObject({
      resetApplied: true,
      usedBeforeUnits: 0,
      usedAfterUnits: 1,
      remainingAfterUnits: 1,
      windowStartedAt: "2026-12-18T18:00:00.000Z",
      windowResetsAt: "2026-12-18T19:00:00.000Z",
    });

    const multiple = evaluateAttemptQuotaReservation({
      quotas: [
        quota({ model: "*", limitUnits: 2, usedUnits: 1 }),
        quota({ model: "deepseek-v4.1-flash", limitUnits: 1, usedUnits: 1 }),
      ],
      spec: "opencode-go/deepseek-v4.1-flash#low",
      account: "acct-one",
      now: evaluationNow,
    });
    expect(multiple.allowed).toBe(false);
    expect(multiple.reason).toBe("exhausted");
    expect(multiple.entries).toHaveLength(2);
    expect(multiple.entries.every((entry) => entry.usedAfterUnits === entry.usedBeforeUnits)).toBe(
      true,
    );
  });

  test("builds selection quota facts and policy availability", () => {
    expect(selectionQuotaFacts([], evaluationNow)).toBeNull();
    expect(
      selectionQuotaFacts(
        [
          quota({ limitUnits: 2, usedUnits: 2 }),
          quota({
            model: "*",
            account: "*",
            window: "day",
            limitUnits: 5,
            usedUnits: 1,
            windowStartedAt: "2026-12-18T00:00:00.000Z",
            windowResetsAt: "2026-12-19T00:00:00.000Z",
          }),
        ],
        evaluationNow,
      ),
    ).toEqual({
      entries: [
        {
          provider: "opencode-go",
          model: "deepseek-v4.1-flash",
          account: "acct-one",
          window: "hour",
          exhausted: true,
          remaining: 0,
        },
        {
          provider: "opencode-go",
          window: "day",
          exhausted: false,
          remaining: 4,
        },
      ],
    });

    const partial = evaluatePolicyQuotaAvailability({
      quotas: [quota({ limitUnits: 1, usedUnits: 1 })],
      allowedModels: [
        "opencode-go/deepseek-v4.1-flash#low",
        "other-provider/model-x#low",
      ],
      now: evaluationNow,
    });
    expect(partial).toMatchObject({
      total: 2,
      availableSpecs: ["other-provider/model-x#low"],
      exhaustedSpecs: ["opencode-go/deepseek-v4.1-flash#low"],
      allExhausted: false,
    });
    const all = evaluatePolicyQuotaAvailability({
      quotas: [quota({ model: "*", limitUnits: 1, usedUnits: 1 })],
      allowedModels: [
        "opencode-go/deepseek-v4.1-flash#low",
        "opencode-go/deepseek-v4.1-flash-fast#low",
      ],
      now: evaluationNow,
    });
    expect(all).toMatchObject({
      total: 2,
      availableSpecs: [],
      allExhausted: true,
    });
    expect(all.exhaustedSpecs).toHaveLength(2);
    expect(all.message).toContain("quota exhausted");
    const empty = evaluatePolicyQuotaAvailability({
      quotas: [quota({ usedUnits: 2 })],
      allowedModels: [],
      now: evaluationNow,
    });
    expect(empty.total).toBe(0);
    expect(empty.allExhausted).toBe(false);
  });

  test("formats quotas for CLI and API without secrets", () => {
    const line = formatQuotaLine(
      quota({
        limitUnits: 2,
        usedUnits: 1,
        windowStartedAt: "2026-12-18T18:00:00.000Z",
        windowResetsAt: "2026-12-18T19:00:00.000Z",
      }),
    );
    expect(line).toContain("provider:opencode-go");
    expect(line).toContain("conta:acct-one");
    expect(line).toContain("modelo:deepseek-v4.1-flash");
    expect(line).toContain("janela:hour");
    expect(line).toContain("usado 1/2");
    expect(line).toContain("restante 1");
    expect(line).toContain("2026-12-18T19:00:00.000Z");
  });
});
