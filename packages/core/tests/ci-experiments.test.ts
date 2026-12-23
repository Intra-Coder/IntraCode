import { expect, test } from "bun:test";
import {
  type CiSample,
  evaluateCiExperiment,
  parseCiSamples,
  summarizeCi,
} from "../index";

let next = 0;
const sample = (wall: number, over: Partial<CiSample> = {}): CiSample => ({
  id: `run-${(next += 1)}`,
  commit: next.toString(16).padStart(40, "0"),
  startedAt: "2026-12-01T00:00:00Z",
  conclusion: "success",
  wallSeconds: wall,
  runnerSeconds: wall * 2,
  queueSeconds: 3,
  setupSeconds: null,
  cacheHit: null,
  checks: { types: wall / 2, tests: wall },
  tests: 100,
  ...over,
});
const samples = (walls: number[], over: Partial<CiSample> = {}) =>
  walls.map((wall) => sample(wall, over));
const BEFORE = [100, 102, 98, 101, 99];
const judge = (candidate: CiSample[], baseline = samples(BEFORE)) =>
  evaluateCiExperiment({ metric: "wallSeconds", baseline, candidate });

test("a faster pipeline with the same checks and tests is accepted", () => {
  const { verdict, change, reasons } = judge(samples([60, 61, 59, 62, 58]));
  expect({ verdict, reasons }).toEqual({ verdict: "accepted", reasons: [] });
  expect(change).toBeCloseTo(-0.4);
});

test.each([
  ["noise", samples([97, 99, 98, 96, 100]), "not a clear improvement"],
  ["a slower pipeline", samples([130, 131, 129, 132, 128]), "30.0%"],
  [
    "a check that no longer runs",
    samples([50, 50, 50, 50, 50], { checks: { types: 50 } }),
    "checks no longer run: tests",
  ],
  [
    "fewer tests",
    [...samples([50, 50, 50, 50]), sample(50, { tests: 99 })],
    "tests went from 100 to 99",
  ],
  [
    "tests nobody counted",
    samples([50, 50, 50, 50, 50], { tests: null }),
    "tests went from 100 to unknown",
  ],
  [
    "the cost moved to the machines",
    samples([50, 50, 50, 50, 50], { runnerSeconds: 400 }),
    "runnerSeconds grew 100.0%",
  ],
  [
    "a flaky pipeline",
    [
      ...samples([50, 50, 50, 50, 50], { commit: "a".repeat(40) }),
      sample(9, { commit: "a".repeat(40), conclusion: "failure" }),
    ],
    "pass without a change",
  ],
])("%s is rejected", (_name, candidate, reason) => {
  const result = judge(candidate);
  expect(result.verdict).toBe("rejected");
  expect(result.reasons.join("\n")).toContain(reason);
});

test("too few successful executions decide nothing", () => {
  const candidate = [
    ...samples([50, 50, 50, 50]),
    sample(5, { conclusion: "failure" }),
  ];
  expect(() => judge(candidate)).toThrow("4 successful executions");
});

test("a report leaves failures out of the times and unknowns out of rates", () => {
  const commit = "b".repeat(40);
  const report = summarizeCi([
    sample(10, { commit, cacheHit: true }),
    sample(1, { commit, conclusion: "failure", cacheHit: false }),
    sample(2, { conclusion: "cancelled" }),
    sample(20),
  ]);
  expect(report.median).toEqual({
    wallSeconds: 15,
    runnerSeconds: 30,
    queueSeconds: 3,
    setupSeconds: null,
  });
  expect(report.cancelledRate).toBe(0.25);
  expect(report.failureRate).toBeCloseTo(1 / 3);
  expect(report.flakyRate).toBe(0.5);
  expect(report.cacheHitRate).toBe(0.5);
  expect(report.slowestChecks[0]).toEqual({ name: "tests", medianSeconds: 15 });
});

test("measurements from a file are validated field by field", () => {
  expect(parseCiSamples([sample(1)])).toMatchObject({ ok: true });
  for (const [change, field] of [
    [{ wallSeconds: -1 }, "wallSeconds"],
    [{ commit: "HEAD" }, "commit"],
    [{ checks: { a: "1" } }, "checks"],
    [{ conclusion: "ok" }, "conclusion"],
  ] as const)
    expect(parseCiSamples([{ ...sample(1), ...change }])).toEqual({
      ok: false,
      error: `samples[0].${field} is invalid`,
    });
  expect(parseCiSamples([])).toMatchObject({ ok: false });
});
