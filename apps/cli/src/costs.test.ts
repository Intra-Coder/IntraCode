import { expect, test } from "bun:test";
import type { PriceEntryInput } from "@software-factory/core";
import { isInForce, parseOpenCodeModels, priceFromFlags } from "./costs";

const LIST = `acme/fast
{
  "id": "fast",
  "providerID": "acme",
  "cost": { "input": 1, "output": 4, "cache": { "read": 0.1, "write": 0 } }
}
free/one
{
  "id": "one",
  "providerID": "free",
  "cost": { "input": 0, "output": 0, "cache": { "read": 0, "write": 0 } }
}
`;
const fast: PriceEntryInput = {
  kind: "rate",
  provider: "acme",
  model: "fast",
  source: "opencode models --verbose",
  effectiveFrom: "2026-05-01",
  rates: { input: 1, output: 4, cachedInput: 0.1, cacheWrite: 1 },
};

test("the OpenCode list gives API prices and skips free models", () => {
  expect(parseOpenCodeModels(LIST, { effectiveFrom: "2026-05-01" })).toEqual([
    fast,
  ]);
  expect(
    parseOpenCodeModels(LIST, {
      provider: "other",
      effectiveFrom: "2026-05-01",
    }),
  ).toEqual([]);
});

test("a price that went back to an old value is a change", () => {
  const old = { ...fast, id: "1" };
  const newer = { ...old, id: "2", rates: { ...old.rates, input: 2 } };
  expect(isInForce([old], fast)).toBe(true);
  expect(isInForce([newer, old], fast)).toBe(false);
  expect(isInForce([], fast)).toBe(false);
});

test("a plan takes a monthly fee, a model takes its rates", () => {
  const flags = (values: Record<string, string>) =>
    new Map(Object.entries({ provider: "acme", source: "invoice", ...values }));
  expect(priceFromFlags(flags({ monthly: "20" }))).toMatchObject({
    kind: "plan",
    monthlyUsd: 20,
  });
  expect(() => priceFromFlags(flags({ model: "m", input: "free" }))).toThrow(
    "--input",
  );
  expect(() => priceFromFlags(flags({ input: "1", output: "2" }))).toThrow(
    "--model",
  );
});
