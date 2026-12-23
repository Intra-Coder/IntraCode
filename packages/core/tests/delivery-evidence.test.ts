import { expect, test } from "bun:test";
import {
  type DeliveryEvidence,
  selectExecution,
  summarizeDeliveryEvidence,
} from "../index";

const run = (
  id: string,
  status: string,
  previousRunId: string | null = null,
  accepted = false,
  task = "implement",
) => ({ id, status, previousRunId, accepted, task });
const attempt = (
  runId: string,
  number: number,
  spec: string,
  expenseUsd: number | null,
) => ({ runId, attempt: number, spec, cost: { expenseUsd } });

test("fallbacks and Reworks are charged to the model that started the work", () => {
  const evidence = summarizeDeliveryEvidence({
    task: "implement",
    runs: [
      run("a", "succeeded"),
      run("a2", "succeeded", "a", true, "rework"),
      run("b", "failed"),
      // Still open, or started before the period: neither has a full cost.
      run("c", "succeeded"),
      run("d", "failed"),
      run("d2", "running", "d"),
      run("e", "failed", "gone"),
    ],
    attempts: [
      attempt("a", 2, "x/strong#low", 3),
      attempt("a", 1, "x/cheap#low", 1),
      attempt("a2", 1, "x/strong#low", 4),
      attempt("b", 1, "x/cheap#low", 2),
      attempt("c", 1, "x/cheap#low", 100),
      attempt("d", 1, "x/cheap#low", 100),
      attempt("e", 1, "x/cheap#low", 100),
    ],
  });
  expect(evidence).toEqual([
    {
      spec: "x/cheap#low",
      deliveries: 2,
      accepted: 1,
      expenseUsd: 10,
      costPerAcceptedUsd: 10,
      unknownAttempts: 0,
    },
  ]);
});

const history = (
  spec: string,
  costPerAcceptedUsd: number | null,
  changes: Partial<DeliveryEvidence> = {},
): DeliveryEvidence => ({
  spec,
  deliveries: 5,
  accepted: costPerAcceptedUsd === null ? 0 : 5,
  expenseUsd: 5 * (costPerAcceptedUsd ?? 1),
  costPerAcceptedUsd,
  unknownAttempts: 0,
  ...changes,
});
const choose = (
  deliveryEvidence?: DeliveryEvidence[],
  allowedModels = ["x/cheap#low", "x/strong#low", "x/strong#high"],
) =>
  selectExecution({
    task: "implement",
    policy: { autonomy: 3, allowedModels, maxAttempts: 3 },
    catalog: ["x/cheap", "x/strong"],
    modelTier: "economy",
    explicitModelTier: true,
    costObservations: [
      { spec: "x/cheap#low", costUsd: 0.1 },
      { spec: "x/strong#low", costUsd: 0.9 },
    ],
    deliveryEvidence,
  });

test("the model with the cheapest accepted delivery starts the Run", () => {
  expect(choose().choice?.spec).toBe("x/cheap#low");
  expect(choose().telemetry).toBeNull();

  const decision = choose([
    history("x/cheap#low", 4),
    history("x/strong#low", 2),
    history("x/strong#high", 0.01),
  ]);
  // The effort still comes from the classification.
  expect(decision.choice?.spec).toBe("x/strong#low");
  expect(decision.telemetry).toMatchObject({
    applied: true,
    reason: "cost-per-accepted-delivery",
    evidence: [{ spec: "x/cheap#low" }, { spec: "x/strong#low" }],
  });
  expect(
    choose([history("x/cheap#low", null), history("x/strong#low", 9)]).choice
      ?.spec,
  ).toBe("x/strong#low");
});

test("too little evidence about any option keeps the usual order", () => {
  const strong = history("x/strong#low", 1);
  for (const cheap of [
    [],
    [history("x/cheap#low", 4, { deliveries: 4 })],
    [history("x/cheap#low", 4, { unknownAttempts: 1 })],
  ]) {
    const decision = choose([...cheap, strong]);
    expect(decision.choice?.spec).toBe("x/cheap#low");
    expect(decision.telemetry).toMatchObject({
      applied: false,
      reason: "insufficient-sample",
    });
  }
});

test("a model outside the policy is never chosen for its history", () => {
  const decision = choose(
    [history("x/cheap#low", 4), history("x/strong#low", 1)],
    ["x/cheap#low"],
  );
  expect(decision.choice?.spec).toBe("x/cheap#low");
  expect(decision.telemetry).toMatchObject({
    applied: false,
    reason: "single-option",
    evidence: [{ spec: "x/cheap#low" }],
  });
});
