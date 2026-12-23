import { describe, expect, test } from "bun:test";
import {
  judgeAssessment,
  judgeIntention,
  type QaSignal,
  type QaTrail,
  uncoveredCriteria,
  validateQaPlan,
} from "@software-factory/core";

const intention = { path: ["abrir", "enviar"], maxDeviations: 1 };
const trail = (
  steps: number,
  over: Partial<QaTrail> & { signals?: QaSignal[] } = {},
): QaTrail => {
  const { signals = [], ...rest } = over;
  return {
    outcome: "reached",
    shortest: steps,
    missed: null,
    steps: Array.from({ length: steps }, (_, index) => ({
      action: "click",
      target: `botão ${index}`,
      address: "/",
      signals: index === 0 ? signals : [],
      picture: null,
      at: index,
    })),
    ...rest,
  };
};
const silent: QaSignal = { kind: "silent-action", detail: "/ botão Salvar" };
const gaveUp = (existsSomewhere: boolean | null, signals: QaSignal[] = []) =>
  trail(3, {
    outcome: "gave-up",
    signals,
    missed: {
      lookedFor: "excluir",
      reason: "não achei",
      existsSomewhere,
      appearsOnReload: false,
    },
  });
const judge = (...trails: QaTrail[]) => {
  const { verdict, cause, needsAnother } = judgeIntention(intention, trails);
  return [verdict, cause, needsAnother];
};

describe("verdict of an intention", () => {
  test("two independent executions on the expected path fulfil it", () => {
    expect(judge(trail(2))).toEqual(["inconclusive", null, true]);
    expect(judge(trail(2), trail(3))).toEqual(["fulfilled", null, false]);
  });

  test("a longer path without a cause on the screen is never green", () => {
    const wandering = trail(6, { shortest: 2 });
    expect(judge(trail(2), wandering)).toEqual(["inconclusive", null, true]);
    expect(judge(wandering, wandering, wandering)).toEqual([
      "inconclusive",
      null,
      false,
    ]);
    // Two clean executions prove the path, whatever a third agent did.
    expect(judge(trail(2), wandering, trail(2))[0]).toBe("fulfilled");
  });

  test("a path that nobody can shorten fails as a path", () => {
    expect(judge(trail(5), trail(6, { shortest: 5 }))).toEqual([
      "failed",
      "failed-path",
      false,
    ]);
    // Without a repetition there is no proof that the detour was needed.
    expect(judge(trail(5, { shortest: null }), trail(5))[0]).toBe(
      "inconclusive",
    );
  });

  test("silence fails: as a path when it worked, as a function when not", () => {
    const quiet = trail(2, { signals: [silent] });
    expect(judge(quiet, quiet)).toEqual(["failed", "failed-path", false]);
    const stuck = gaveUp(null, [silent]);
    expect(judge(stuck, stuck)).toEqual(["failed", "broken-function", false]);
  });

  test("a signal seen once is a doubt, not an approval", () => {
    const quiet = trail(2, { signals: [silent] });
    expect(judge(quiet, trail(2))).toEqual(["inconclusive", null, true]);
    expect(judge(quiet, trail(2), trail(2))).toEqual([
      "inconclusive",
      null,
      false,
    ]);
  });

  test("a workaround blocks green and does not blame the screen", () => {
    const around = trail(2, {
      signals: [{ kind: "workaround", detail: "abriu /admin" }],
    });
    expect(judge(around, around, around)).toEqual([
      "inconclusive",
      null,
      false,
    ]);
  });

  test("a result quoted in part is a doubt that says what the screen shows", () => {
    const partial = { expected: "Feito", shown: "Feito. Pedido 7 cancelado" };
    const quoted = trail(2, { outcome: "unfinished", shortest: null, partial });
    const { verdict, reasons } = judgeIntention(intention, [quoted, quoted]);
    expect(verdict).toBe("inconclusive");
    expect(reasons).toEqual([expect.stringContaining(partial.shown)]);
  });

  test("a server error is a broken function even when a retry passed", () => {
    const failed = trail(2, {
      signals: [{ kind: "failed-request", detail: "POST /pedidos 500" }],
    });
    expect(judge(failed, failed)).toEqual(["failed", "broken-function", false]);
  });

  test("not finding is a verdict only when three agree and the pages confirm", () => {
    expect(judge(gaveUp(false), gaveUp(false))[2]).toBe(true);
    expect(judge(gaveUp(false), gaveUp(false), gaveUp(false))).toEqual([
      "failed",
      "broken-function",
      false,
    ]);
    expect(judge(gaveUp(true), gaveUp(true), gaveUp(true))).toEqual([
      "failed",
      "failed-path",
      false,
    ]);
    expect(judge(gaveUp(true), gaveUp(false), gaveUp(null))[0]).toBe(
      "inconclusive",
    );
  });

  test("an execution that broke on its own does not count", () => {
    const broken = trail(9, { outcome: "unfinished", signals: [silent] });
    expect(judge(broken, broken)).toEqual(["inconclusive", null, true]);
    expect(judge(broken, trail(2), trail(2))[0]).toBe("fulfilled");
  });
});

describe("verdict of an assessment", () => {
  const good = {
    id: "comprar",
    hypothesis: false,
    result: judgeIntention(intention, [trail(2), trail(2)]),
  };
  const finding = {
    id: "x",
    kind: "http",
    blocking: true,
    repeated: true,
    address: "/",
    detail: "500",
  };
  const judged = (
    over: Partial<Parameters<typeof judgeAssessment>[0]>,
  ): string =>
    judgeAssessment({
      intentions: [good],
      findings: [],
      uncovered: [],
      ...over,
    }).verdict;

  test("green needs every criterion, every intention and no defect", () => {
    expect(judged({})).toBe("fulfilled");
    expect(judged({ uncovered: [2] })).toBe("inconclusive");
    expect(judged({ intentions: [] })).toBe("inconclusive");
    expect(judged({ findings: [finding] })).toBe("failed");
    expect(judged({ findings: [{ ...finding, blocking: false }] })).toBe(
      "fulfilled",
    );
  });

  test("an intermittent defect is reported and never green", () => {
    expect(judged({ findings: [{ ...finding, repeated: false }] })).toBe(
      "inconclusive",
    );
  });

  test("a hypothesis is never green, and fails only by a broken function", () => {
    const guess = { ...good, hypothesis: true };
    expect(judged({ intentions: [guess] })).toBe("inconclusive");
    const failing = (cause: "broken-function" | "failed-path") => ({
      ...guess,
      result: { ...good.result, verdict: "failed" as const, cause },
    });
    expect(judged({ intentions: [failing("failed-path")] })).toBe(
      "inconclusive",
    );
    expect(judged({ intentions: [failing("broken-function")] })).toBe("failed");
  });
});

describe("plan", () => {
  const raw = {
    intentions: [
      {
        id: "comprar",
        goal: "comprar uma caneca",
        criteria: [1],
        start: "/",
        path: ["abrir a caneca", "comprar"],
        result: [{ role: "heading", name: "Pedido confirmado" }],
      },
    ],
    checks: [
      { id: "lista", criteria: [2], kind: "http", path: "/api/produtos" },
      { id: "cli", kind: "command", command: "listar", contains: "Caneca" },
    ],
  };

  test("fills the defaults and shows what has no proof", () => {
    const validated = validateQaPlan(raw, 3);
    if (!validated.ok) throw new Error(validated.error);
    expect(validated.plan.intentions[0]).toMatchObject({
      maxDeviations: 1,
      phone: false,
    });
    expect(validated.plan.checks[0]).toMatchObject({
      method: "GET",
      status: 200,
    });
    expect(uncoveredCriteria(3, validated.plan)).toEqual([3]);
  });

  test.each<[string, Record<string, unknown>]>([
    ["start", { start: "https://evil.example" }],
    ["start", { start: "//evil.example" }],
    ["path", { path: [] }],
    ["result", { result: [] }],
    ["result", { result: [{ css: "#buy" }] }],
    ["criteria", { criteria: [9] }],
    ["maxDeviations", { maxDeviations: -1 }],
    ["id", { id: "Comprar!" }],
  ])("refuses an intention with a bad %s", (field, over) => {
    const result = validateQaPlan(
      { intentions: [{ ...raw.intentions[0], ...over }] },
      3,
    );
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toContain(field);
  });
});
