import { isPlainObject } from "./context";

export const CI_METRICS = [
  "wallSeconds",
  "runnerSeconds",
  "queueSeconds",
  "setupSeconds",
] as const;
export type CiMetric = (typeof CI_METRICS)[number];

/** One execution of a pipeline. Null is what the source could not tell. */
export interface CiSample {
  id: string;
  commit: string;
  startedAt: string;
  conclusion: "success" | "failure" | "cancelled";
  /** From the start of the first check to the end of the last one. */
  wallSeconds: number;
  /** Sum of every check: what the machines were busy for. */
  runnerSeconds: number;
  queueSeconds: number | null;
  setupSeconds: number | null;
  cacheHit: boolean | null;
  /** Checks that ran, with how long each took. */
  checks: Record<string, number>;
  tests: number | null;
}

export interface CiReport {
  samples: number;
  /** Median of the successful executions; a failed one ends early. */
  median: Record<CiMetric, number | null>;
  cancelledRate: number | null;
  failureRate: number | null;
  /** Commits that failed and passed without a change, of those that ran. */
  flakyRate: number | null;
  cacheHitRate: number | null;
  slowestChecks: { name: string; medianSeconds: number }[];
}

export interface CiExperimentVerdict {
  verdict: "accepted" | "rejected";
  /** Relative change of the metric; negative is faster. */
  change: number;
  reasons: string[];
  baseline: CiReport;
  candidate: CiReport;
}

/** Successful executions that each side of a comparison needs. */
export const CI_MINIMUM_SAMPLES = 5;
/** Smaller changes cannot be told from the machine's own variation. */
const MINIMUM_IMPROVEMENT = 0.05;
/** How much the other cost may grow in exchange. */
const MAXIMUM_TRADE = 0.1;
const SLOWEST_CHECKS = 5;

function quantile(values: readonly number[], at: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const position = (sorted.length - 1) * at;
  const low = sorted[Math.floor(position)]!;
  const high = sorted[Math.ceil(position)]!;
  return low + (high - low) * (position - Math.floor(position));
}

const rate = (part: number, whole: number) => (whole ? part / whole : null);

const succeeded = (samples: readonly CiSample[]) =>
  samples.filter(({ conclusion }) => conclusion === "success");

const measured = (samples: readonly CiSample[], metric: CiMetric) =>
  succeeded(samples).flatMap((sample) => sample[metric] ?? []);

export function summarizeCi(samples: readonly CiSample[]): CiReport {
  const finished = samples.filter(
    ({ conclusion }) => conclusion !== "cancelled",
  );
  const byCommit = new Map<string, Set<string>>();
  for (const { commit, conclusion } of finished)
    byCommit.set(commit, (byCommit.get(commit) ?? new Set()).add(conclusion));
  const cached = samples.filter(({ cacheHit }) => cacheHit !== null);
  const checks = new Map<string, number[]>();
  for (const sample of succeeded(samples))
    for (const [name, seconds] of Object.entries(sample.checks))
      checks.set(name, [...(checks.get(name) ?? []), seconds]);
  return {
    samples: samples.length,
    median: Object.fromEntries(
      CI_METRICS.map((metric) => [
        metric,
        quantile(measured(samples, metric), 0.5),
      ]),
    ) as CiReport["median"],
    cancelledRate: rate(samples.length - finished.length, samples.length),
    failureRate: rate(
      finished.filter(({ conclusion }) => conclusion === "failure").length,
      finished.length,
    ),
    flakyRate: rate(
      [...byCommit.values()].filter((conclusions) => conclusions.size > 1)
        .length,
      byCommit.size,
    ),
    cacheHitRate: rate(
      cached.filter(({ cacheHit }) => cacheHit).length,
      cached.length,
    ),
    slowestChecks: [...checks]
      .map(([name, seconds]) => ({
        name,
        medianSeconds: quantile(seconds, 0.5)!,
      }))
      .sort((left, right) => right.medianSeconds - left.medianSeconds)
      .slice(0, SLOWEST_CHECKS),
  };
}

/** Why these samples cannot decide anything about a metric, or null. */
export function ciSamplesProblem(
  samples: readonly CiSample[],
  metric: CiMetric,
): string | null {
  const count = measured(samples, metric).length;
  return count < CI_MINIMUM_SAMPLES
    ? `${count} successful executions report ${metric}; ${CI_MINIMUM_SAMPLES} are needed`
    : null;
}

function coverageProblems(
  baseline: readonly CiSample[],
  candidate: readonly CiSample[],
): string[] {
  const names = (samples: readonly CiSample[]) =>
    new Set(succeeded(samples).flatMap(({ checks }) => Object.keys(checks)));
  const ran = names(candidate);
  const missing = [...names(baseline)].filter((name) => !ran.has(name));
  const known = succeeded(baseline).flatMap(({ tests }) => tests ?? []);
  const after = succeeded(candidate).map(({ tests }) => tests);
  const before = known.length > 0 ? Math.max(...known) : null;
  const least = after.includes(null) ? null : Math.min(...(after as number[]));
  return [
    ...(missing.length > 0
      ? [`checks no longer run: ${missing.join(", ")}`]
      : []),
    ...(before !== null && (least === null || least < before)
      ? [`tests went from ${before} to ${least ?? "unknown"}`]
      : []),
  ];
}

/**
 * Decides whether a change to a pipeline stays. It has to be clearly faster,
 * keep every check and test, and not move the cost somewhere else.
 */
export function evaluateCiExperiment(input: {
  metric: CiMetric;
  baseline: readonly CiSample[];
  candidate: readonly CiSample[];
}): CiExperimentVerdict {
  const { metric } = input;
  for (const samples of [input.baseline, input.candidate]) {
    const problem = ciSamplesProblem(samples, metric);
    if (problem) throw new Error(problem);
  }
  const baseline = summarizeCi(input.baseline);
  const candidate = summarizeCi(input.candidate);
  const changeOf = (name: CiMetric) => {
    const before = baseline.median[name];
    const after = candidate.median[name];
    return before && after !== null ? after / before - 1 : 0;
  };
  const change = changeOf(metric);
  const reasons = coverageProblems(input.baseline, input.candidate);
  const usual = quantile(measured(input.baseline, metric), 0.25)!;
  if (change > -MINIMUM_IMPROVEMENT || candidate.median[metric]! >= usual)
    reasons.push(
      `${metric} changed ${(change * 100).toFixed(1)}%, which is not a clear improvement`,
    );
  for (const other of ["wallSeconds", "runnerSeconds"] as const)
    if (other !== metric && changeOf(other) > MAXIMUM_TRADE)
      reasons.push(
        `${other} grew ${(changeOf(other) * 100).toFixed(1)}% in exchange`,
      );
  if ((candidate.flakyRate ?? 0) > (baseline.flakyRate ?? 0))
    reasons.push("more commits fail and pass without a change");
  return {
    verdict: reasons.length === 0 ? "accepted" : "rejected",
    change,
    reasons,
    baseline,
    candidate,
  };
}

const isSeconds = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Reads measurements that came from outside, such as a file. */
export function parseCiSamples(
  raw: unknown,
): { ok: true; samples: CiSample[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 200)
    return { ok: false, error: "samples must be a list of 1 to 200 entries" };
  const samples: CiSample[] = [];
  for (const [index, entry] of raw.entries()) {
    const fail = (field: string) => ({
      ok: false as const,
      error: `samples[${index}].${field} is invalid`,
    });
    if (!isPlainObject(entry)) return fail("value");
    const { id, commit, startedAt, conclusion, checks, tests } = entry;
    if (typeof id !== "string" || !id) return fail("id");
    if (typeof commit !== "string" || !/^[0-9a-f]{7,40}$/.test(commit))
      return fail("commit");
    if (typeof startedAt !== "string" || Number.isNaN(Date.parse(startedAt)))
      return fail("startedAt");
    if (!["success", "failure", "cancelled"].includes(String(conclusion)))
      return fail("conclusion");
    for (const metric of CI_METRICS) {
      const value = entry[metric] ?? null;
      const optional = metric === "queueSeconds" || metric === "setupSeconds";
      if (!(isSeconds(value) || (optional && value === null)))
        return fail(metric);
    }
    if (!isPlainObject(checks) || !Object.values(checks).every(isSeconds))
      return fail("checks");
    if (tests !== undefined && tests !== null && !isSeconds(tests))
      return fail("tests");
    samples.push({
      id,
      commit,
      startedAt,
      conclusion: conclusion as CiSample["conclusion"],
      wallSeconds: entry.wallSeconds as number,
      runnerSeconds: entry.runnerSeconds as number,
      queueSeconds: (entry.queueSeconds as number | undefined) ?? null,
      setupSeconds: (entry.setupSeconds as number | undefined) ?? null,
      cacheHit: typeof entry.cacheHit === "boolean" ? entry.cacheHit : null,
      checks: checks as Record<string, number>,
      tests: (tests as number | null | undefined) ?? null,
    });
  }
  return { ok: true, samples };
}
