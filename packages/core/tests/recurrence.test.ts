import { expect, test } from "bun:test";
import { findRecurrences, type RunTrouble } from "../index";

const trouble = (
  runId: string,
  cause: string,
  over: Partial<RunTrouble> = {},
): RunTrouble => ({
  runId,
  task: "implement",
  kind: "attempt-failed",
  cause,
  costUsd: 0.5,
  ...over,
});

test("only what repeats in three Runs counts, not three times in one", () => {
  const found = findRecurrences({
    troubles: [
      ...["a", "b", "c"].map((id) => trouble(id, "rate-limit")),
      trouble("a", "rate-limit", { costUsd: null }),
      ...["a", "a", "a", "b"].map((id) => trouble(id, "timeout")),
    ],
    runsByTask: { implement: 12 },
  });
  expect(found).toEqual([
    {
      task: "implement",
      kind: "attempt-failed",
      cause: "rate-limit",
      runIds: ["a", "b", "c"],
      occurrences: 4,
      runsInPeriod: 12,
      rate: 0.25,
      costUsd: 1.5,
    },
  ]);
});

test("tasks and kinds are not mixed, and the most frequent comes first", () => {
  const runs = (count: number, prefix: string) =>
    Array.from({ length: count }, (_, index) => `${prefix}${index}`);
  const found = findRecurrences({
    troubles: [
      ...runs(3, "x").map((id) =>
        trouble(id, "quota", { task: "explore", costUsd: 9 }),
      ),
      ...runs(4, "y").map((id) =>
        trouble(id, "verification", { kind: "run-blocked" }),
      ),
      ...runs(2, "z").map((id) => trouble(id, "verification")),
    ],
    runsByTask: { explore: 3, implement: 8 },
  });
  expect(found.map(({ task, cause, rate }) => [task, cause, rate])).toEqual([
    ["implement", "verification", 0.5],
    ["explore", "quota", 1],
  ]);
});
