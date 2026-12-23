import type { AttemptUsageTokens } from "./usage";

/** US dollars per million tokens. Reasoning is charged at the output rate. */
export interface TokenRates {
  input: number;
  output: number;
  cachedInput: number;
  cacheWrite: number;
}

/**
 * One line of the append-only price catalogue. A `rate` prices the tokens of a
 * model; a `plan` is a monthly subscription that pays for a whole provider.
 */
export type PriceEntry = {
  id: string;
  provider: string;
  source: string;
  effectiveFrom: string;
} & (
  | { kind: "rate"; model: string; rates: TokenRates }
  | { kind: "plan"; monthlyUsd: number }
);

export type PriceEntryInput = PriceEntry extends infer Entry
  ? Entry extends PriceEntry
    ? Omit<Entry, "id">
    : never
  : never;

export type PriceEntryValidation =
  { ok: true; value: PriceEntryInput } | { ok: false; error: string };

const amount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() && value.length <= 200
    ? value.trim()
    : null;

export function validatePriceEntry(raw: unknown): PriceEntryValidation {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return { ok: false, error: "a price must be an object" };
  const input = raw as Record<string, unknown>;
  const provider = text(input.provider);
  const source = text(input.source);
  if (!provider || !source)
    return { ok: false, error: "provider and source are required" };
  const effectiveMs = Date.parse(String(input.effectiveFrom ?? ""));
  if (Number.isNaN(effectiveMs))
    return { ok: false, error: "effectiveFrom must be a date" };
  const common = {
    provider,
    source,
    effectiveFrom: new Date(effectiveMs).toISOString(),
  };
  if (input.kind === "plan")
    return amount(input.monthlyUsd)
      ? {
          ok: true,
          value: { ...common, kind: "plan", monthlyUsd: input.monthlyUsd },
        }
      : { ok: false, error: "monthlyUsd must be a non-negative number" };
  if (input.kind !== "rate")
    return { ok: false, error: "kind must be rate or plan" };
  const model = text(input.model);
  if (!model) return { ok: false, error: "model is required" };
  const rates = (input.rates ?? {}) as Record<string, unknown>;
  const {
    input: inputRate,
    output,
    cachedInput = inputRate,
    cacheWrite = inputRate,
  } = rates;
  if (
    !amount(inputRate) ||
    !amount(output) ||
    !amount(cachedInput) ||
    !amount(cacheWrite)
  )
    return { ok: false, error: "rates must be non-negative numbers" };
  return {
    ok: true,
    value: {
      ...common,
      kind: "rate",
      model,
      rates: { input: inputRate, output, cachedInput, cacheWrite },
    },
  };
}

export interface CostAttempt {
  runId: string;
  attempt: number;
  provider: string;
  model: string;
  tokens: AttemptUsageTokens;
  /** What the Harness reported; null when it reported nothing. */
  reportedUsd: number | null;
  reportedAt: string;
}

/**
 * How the expense of an attempt is known:
 * - `actual`: the Harness reported a charge;
 * - `estimated`: tokens times the price in force, because nothing was reported;
 * - `allocated`: its share of a subscription;
 * - `unknown`: no charge, no price and no subscription.
 */
export const COST_BASES = [
  "actual",
  "estimated",
  "allocated",
  "unknown",
] as const;
export type CostBasis = (typeof COST_BASES)[number];

export interface AttemptCost {
  basis: CostBasis;
  /** Money spent. Null when unknown, never zero by default. */
  expenseUsd: number | null;
  /** What the same tokens cost at API prices. Informative, never an expense. */
  equivalentApiUsd: number | null;
  /** What one more attempt like this would add to the bill. */
  marginalUsd: number | null;
  /** The catalogue line the figure depends on. */
  priceId: string | null;
}

const inForce = <Entry extends PriceEntry>(
  entries: Entry[],
  at: number,
): Entry | null =>
  entries
    .filter(({ effectiveFrom }) => Date.parse(effectiveFrom) <= at)
    .sort(
      (left, right) =>
        Date.parse(right.effectiveFrom) - Date.parse(left.effectiveFrom),
    )[0] ?? null;

/** The five counters never overlap, so each token is charged once. */
export const priceTokens = (
  tokens: AttemptUsageTokens,
  rates: TokenRates,
): number =>
  (tokens.input * rates.input +
    (tokens.output + tokens.reasoning) * rates.output +
    tokens.cacheRead * rates.cachedInput +
    tokens.cacheWrite * rates.cacheWrite) /
  1_000_000;

const tokenCount = (tokens: AttemptUsageTokens): number =>
  tokens.input +
  tokens.output +
  tokens.reasoning +
  tokens.cacheRead +
  tokens.cacheWrite;

/**
 * Costs every attempt. A subscription is shared by all its attempts of the
 * month, so `attempts` must hold every attempt of the period, not a filtered
 * part. The month in progress is charged up to `now`.
 */
export function costAttempts(
  attempts: readonly CostAttempt[],
  prices: readonly PriceEntry[],
  now: Date,
): AttemptCost[] {
  const plans = prices.filter((entry) => entry.kind === "plan");
  const rates = prices.filter((entry) => entry.kind === "rate");
  const costed = attempts.map((attempt) => {
    const at = Date.parse(attempt.reportedAt);
    const plan = inForce(
      plans.filter(({ provider }) => provider === attempt.provider),
      at,
    );
    const rate = inForce(
      rates.filter(
        ({ provider, model }) =>
          provider === attempt.provider && model === attempt.model,
      ),
      at,
    );
    const equivalentApiUsd = rate
      ? priceTokens(attempt.tokens, rate.rates)
      : null;
    return { attempt, plan, rate, equivalentApiUsd };
  });

  // Attempts are weighed by API price when all have one, or else by tokens.
  const shares = new Map<string, { usd: number; priced: boolean }>();
  const shareKey = (provider: string, month: string) => `${provider} ${month}`;
  for (const { attempt, plan, equivalentApiUsd } of costed) {
    if (!plan) continue;
    const key = shareKey(attempt.provider, attempt.reportedAt.slice(0, 7));
    const share = shares.get(key) ?? { usd: 0, priced: true };
    shares.set(key, {
      usd: share.usd + (equivalentApiUsd ?? 0),
      priced: share.priced && equivalentApiUsd !== null,
    });
  }
  const weigh = (entry: (typeof costed)[number]) => {
    const share = shares.get(
      shareKey(entry.attempt.provider, entry.attempt.reportedAt.slice(0, 7)),
    )!;
    return share.priced && share.usd > 0
      ? entry.equivalentApiUsd!
      : tokenCount(entry.attempt.tokens);
  };
  const totals = new Map<string, number>();
  for (const entry of costed) {
    if (!entry.plan) continue;
    const key = shareKey(
      entry.attempt.provider,
      entry.attempt.reportedAt.slice(0, 7),
    );
    totals.set(key, (totals.get(key) ?? 0) + weigh(entry));
  }

  return costed.map((entry): AttemptCost => {
    const { attempt, plan, rate, equivalentApiUsd } = entry;
    if (plan) {
      const month = attempt.reportedAt.slice(0, 7);
      const from = Date.parse(`${month}-01T00:00:00Z`);
      const next = new Date(from);
      next.setUTCMonth(next.getUTCMonth() + 1);
      const elapsed = Math.min(
        1,
        Math.max(0, (now.getTime() - from) / (next.getTime() - from)),
      );
      const total = totals.get(shareKey(attempt.provider, month))!;
      return {
        basis: "allocated",
        expenseUsd:
          total > 0 ? (plan.monthlyUsd * elapsed * weigh(entry)) / total : 0,
        equivalentApiUsd,
        marginalUsd: 0,
        priceId: plan.id,
      };
    }
    // The Harness also reports zero for a model it has no price for.
    const reported =
      attempt.reportedUsd !== null &&
      (attempt.reportedUsd > 0 ||
        tokenCount(attempt.tokens) === 0 ||
        equivalentApiUsd === 0);
    if (reported)
      return {
        basis: "actual",
        expenseUsd: attempt.reportedUsd,
        equivalentApiUsd,
        marginalUsd: attempt.reportedUsd,
        priceId: null,
      };
    return {
      basis: equivalentApiUsd === null ? "unknown" : "estimated",
      expenseUsd: equivalentApiUsd,
      equivalentApiUsd,
      marginalUsd: equivalentApiUsd,
      priceId: rate?.id ?? null,
    };
  });
}

export interface CostSummary {
  runs: number;
  attempts: number;
  acceptedDeliveries: number;
  /** Known money spent, split by how it is known. */
  actualUsd: number;
  estimatedUsd: number;
  allocatedUsd: number;
  expenseUsd: number;
  equivalentApiUsd: number;
  marginalUsd: number;
  /** Attempts whose expense is unknown, so `expenseUsd` is a lower bound. */
  unknownAttempts: number;
  costPerAcceptedDeliveryUsd: number | null;
  tokens: AttemptUsageTokens;
}

const round = (value: number): number => Number(value.toFixed(6));

/** Adds up attempts and the Runs that own them; a Run may have no attempt. */
export function summarizeCosts(
  runs: readonly { id: string; accepted: boolean }[],
  attempts: readonly { tokens: AttemptUsageTokens; cost: AttemptCost }[],
): CostSummary {
  const by = { actual: 0, estimated: 0, allocated: 0, unknown: 0 };
  let equivalentApiUsd = 0;
  let marginalUsd = 0;
  let unknownAttempts = 0;
  const tokens: AttemptUsageTokens = {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
  };
  for (const { cost, tokens: used } of attempts) {
    by[cost.basis] += cost.expenseUsd ?? 0;
    equivalentApiUsd += cost.equivalentApiUsd ?? 0;
    marginalUsd += cost.marginalUsd ?? 0;
    if (cost.basis === "unknown") unknownAttempts += 1;
    tokens.input += used.input;
    tokens.output += used.output;
    tokens.reasoning += used.reasoning;
    tokens.cacheRead += used.cacheRead;
    tokens.cacheWrite += used.cacheWrite;
    tokens.total += tokenCount(used);
  }
  const acceptedDeliveries = runs.filter(({ accepted }) => accepted).length;
  const expenseUsd = by.actual + by.estimated + by.allocated;
  return {
    runs: runs.length,
    attempts: attempts.length,
    acceptedDeliveries,
    actualUsd: round(by.actual),
    estimatedUsd: round(by.estimated),
    allocatedUsd: round(by.allocated),
    expenseUsd: round(expenseUsd),
    equivalentApiUsd: round(equivalentApiUsd),
    marginalUsd: round(marginalUsd),
    unknownAttempts,
    costPerAcceptedDeliveryUsd:
      acceptedDeliveries > 0 ? round(expenseUsd / acceptedDeliveries) : null,
    tokens,
  };
}

export const COST_DIMENSIONS = [
  "project",
  "mission",
  "task",
  "model",
  "runner",
  "day",
] as const;
export type CostDimension = (typeof COST_DIMENSIONS)[number];

export interface CostReportFilter {
  projectId?: string;
  missionId?: string;
  task?: string;
  runnerId?: string;
  /** Model as `provider/model#effort`. */
  model?: string;
  /** Period of creation of the Runs, not of each attempt. */
  from?: string;
  to?: string;
}

export interface CostReportAttempt extends AttemptCost {
  runId: string;
  attempt: number;
  projectId: string;
  missionId: string | null;
  task: string;
  model: string;
  runnerId: string;
  outcome: string;
  durationMs: number;
  tokens: AttemptUsageTokens;
  reportedAt: string;
}

export interface CostReport {
  by: CostDimension;
  filter: CostReportFilter;
  summary: CostSummary;
  groups: ({ key: string } & CostSummary)[];
  /** The most expensive attempts, for drill-down. */
  attempts: CostReportAttempt[];
}
