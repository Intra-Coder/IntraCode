import { expect, test } from "bun:test";
import {
  costAttempts,
  type CostAttempt,
  type PriceEntry,
  summarizeCosts,
  validatePriceEntry,
} from "../index";

const tokens = (input: number, output = 0) => ({
  input,
  output,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total: input + output,
});
const attempt = (changes: Partial<CostAttempt>): CostAttempt => ({
  runId: "r",
  attempt: 1,
  provider: "api",
  model: "m",
  tokens: tokens(1_000_000),
  reportedUsd: null,
  reportedAt: "2026-05-10T00:00:00.000Z",
  ...changes,
});
const rate = (
  id: string,
  provider: string,
  input: number,
  effectiveFrom = "2026-01-01T00:00:00.000Z",
): PriceEntry => ({
  id,
  kind: "rate",
  provider,
  model: "m",
  source: "price page",
  effectiveFrom,
  rates: { input, output: input * 5, cachedInput: 0.1, cacheWrite: input },
});
const JUNE = new Date("2026-06-15T00:00:00Z");

test("each counter is charged once, and reasoning at the output rate", () => {
  const [cost] = costAttempts(
    [
      attempt({
        tokens: {
          input: 1_000_000,
          output: 100_000,
          reasoning: 100_000,
          cacheRead: 1_000_000,
          cacheWrite: 1_000_000,
          total: 3_200_000,
        },
      }),
    ],
    [rate("p1", "api", 2)],
    JUNE,
  );
  // 2 + 0.2 × 10 + 0.1 + 2
  expect(cost).toMatchObject({ basis: "estimated", priceId: "p1" });
  expect(cost!.expenseUsd).toBeCloseTo(6.1);
});

test("the price in force at the attempt is used, not the newest", () => {
  const prices = [
    rate("old", "api", 1),
    rate("new", "api", 9, "2026-05-20T00:00:00.000Z"),
  ];
  const costs = costAttempts(
    [attempt({}), attempt({ reportedAt: "2026-05-21T00:00:00.000Z" })],
    prices,
    JUNE,
  );
  expect(costs.map(({ priceId }) => priceId)).toEqual(["old", "new"]);
  expect(costs.map(({ expenseUsd }) => expenseUsd)).toEqual([1, 9]);
});

test("a reported charge is actual; zero for used tokens is not a price", () => {
  const costs = costAttempts(
    [
      attempt({ reportedUsd: 0.4 }),
      attempt({ reportedUsd: 0 }),
      attempt({ reportedUsd: 0, model: "unlisted" }),
      attempt({ reportedUsd: 0, provider: "free" }),
    ],
    [rate("p", "api", 1), rate("f", "free", 0)],
    JUNE,
  );
  expect(costs.map(({ basis }) => basis)).toEqual([
    "actual",
    "estimated",
    "unknown",
    "actual",
  ]);
  expect(costs[2]!.expenseUsd).toBeNull();
});

test("a subscription is shared by its month and keeps the API price apart", () => {
  const prices: PriceEntry[] = [
    rate("r", "sub", 10),
    {
      id: "plan",
      kind: "plan",
      provider: "sub",
      monthlyUsd: 30,
      source: "invoice",
      effectiveFrom: "2026-05-01T00:00:00.000Z",
    },
  ];
  const used = [
    attempt({ provider: "sub", tokens: tokens(2_000_000) }),
    attempt({ provider: "sub", tokens: tokens(1_000_000), reportedUsd: 0 }),
  ];
  const costs = costAttempts(used, prices, JUNE);
  expect(costs.map(({ expenseUsd }) => expenseUsd)).toEqual([20, 10]);
  const summary = summarizeCosts(
    [
      { id: "a", accepted: true },
      { id: "b", accepted: false },
    ],
    used.map(({ tokens: spent }, index) => ({
      tokens: spent,
      cost: costs[index]!,
    })),
  );
  expect(summary).toMatchObject({
    allocatedUsd: 30,
    expenseUsd: 30,
    equivalentApiUsd: 30,
    marginalUsd: 0,
    costPerAcceptedDeliveryUsd: 30,
    unknownAttempts: 0,
  });

  // Half of June has passed, so half of the fee is spent.
  const [current] = costAttempts(
    [attempt({ provider: "sub", reportedAt: "2026-06-10T00:00:00.000Z" })],
    prices,
    new Date("2026-06-16T00:00:00Z"),
  );
  expect(current!.expenseUsd).toBeCloseTo(15);
});

test("an attempt without price leaves the total as a lower bound", () => {
  const used = attempt({ model: "unlisted" });
  const [cost] = costAttempts([used], [], JUNE);
  expect(
    summarizeCosts(
      [{ id: "r", accepted: false }],
      [{ tokens: used.tokens, cost: cost! }],
    ),
  ).toMatchObject({
    expenseUsd: 0,
    unknownAttempts: 1,
    costPerAcceptedDeliveryUsd: null,
  });
});

test("a price needs a source, a date and complete rates", () => {
  const valid = {
    kind: "rate",
    provider: "api",
    model: "m",
    source: "page",
    effectiveFrom: "2026-01-01",
    rates: { input: 1, output: 2 },
  };
  expect(validatePriceEntry(valid)).toMatchObject({
    ok: true,
    value: { rates: { input: 1, output: 2, cachedInput: 1, cacheWrite: 1 } },
  });
  for (const broken of [
    { ...valid, source: "" },
    { ...valid, effectiveFrom: "soon" },
    { ...valid, rates: { input: -1, output: 2 } },
    { ...valid, kind: "plan" },
    { ...valid, model: undefined },
  ])
    expect(validatePriceEntry(broken).ok).toBe(false);
});
