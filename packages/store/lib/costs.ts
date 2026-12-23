import {
  costAttempts,
  type CostDimension,
  type CostReport,
  type CostReportAttempt,
  type CostReportFilter,
  type CostSummary,
  DELIVERY_EVIDENCE_DAYS,
  type DeliveryEvidence,
  type PriceEntry,
  type PriceEntryInput,
  summarizeCosts,
  summarizeDeliveryEvidence,
} from "@software-factory/core";
import type { Pool, QueryResultRow } from "pg";
import { loadDeliveryFlowInputFromPool } from "./metrics";
import { mapAttemptUsageRow } from "./usage";
import { StoreError } from "./store-error";
import { toIsoString } from "./run-records";

export const PRICE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS price_catalog (
    id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('rate', 'plan')),
    provider text NOT NULL,
    model text,
    rates jsonb,
    monthly_usd double precision,
    source text NOT NULL,
    effective_from timestamptz NOT NULL,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS price_catalog_version_idx
    ON price_catalog(kind, provider, COALESCE(model, ''), effective_from);
`;

const isAccepted = (state: string | null | undefined): boolean =>
  state === "delivery-accepted" || state === "delivery-published";

const mapPrice = (row: QueryResultRow): PriceEntry => {
  const common = {
    id: String(row.id),
    provider: String(row.provider),
    source: String(row.source),
    effectiveFrom: toIsoString(row.effective_from),
  };
  return row.kind === "plan"
    ? { ...common, kind: "plan", monthlyUsd: Number(row.monthly_usd) }
    : { ...common, kind: "rate", model: String(row.model), rates: row.rates };
};

/** Every price ever recorded, newest first. A price is never edited. */
export async function listPrices(pool: Pool): Promise<PriceEntry[]> {
  const found = await pool.query(
    "SELECT * FROM price_catalog ORDER BY effective_from DESC, provider, model",
  );
  return found.rows.map(mapPrice);
}

export async function addPrice(
  pool: Pool,
  input: { price: PriceEntryInput; createdBy: string },
): Promise<PriceEntry> {
  const { price } = input;
  const added = await pool.query(
    `INSERT INTO price_catalog
       (id, kind, provider, model, rates, monthly_usd, source, effective_from, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT DO NOTHING RETURNING *`,
    [
      crypto.randomUUID(),
      price.kind,
      price.provider,
      price.kind === "rate" ? price.model : null,
      price.kind === "rate" ? JSON.stringify(price.rates) : null,
      price.kind === "plan" ? price.monthlyUsd : null,
      price.source,
      price.effectiveFrom,
      input.createdBy,
    ],
  );
  if (!added.rows[0])
    throw new StoreError(
      "price-exists",
      "a price of this kind already starts at that date; past prices are never changed",
    );
  return mapPrice(added.rows[0]);
}

async function loadAttemptCosts(pool: Pool, now: Date, since = new Date(0)) {
  const usage = (
    await pool.query(
      `SELECT * FROM attempt_usage
       WHERE reported_at >= date_trunc('month', $1::timestamptz, 'UTC')
       ORDER BY reported_at, id`,
      [since.toISOString()],
    )
  ).rows.map(mapAttemptUsageRow);
  const costs = costAttempts(
    usage.map((entry) => ({ ...entry, reportedUsd: entry.costUsd })),
    await listPrices(pool),
    now,
  );
  return { usage, costs };
}

/** What each model has cost per accepted delivery when it started this Task. */
export async function getDeliveryEvidence(
  pool: Pool,
  input: { projectId: string; task: string; now?: Date },
): Promise<DeliveryEvidence[]> {
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - DELIVERY_EVIDENCE_DAYS * 86_400_000);
  const flow = await loadDeliveryFlowInputFromPool(pool, {
    projectId: input.projectId,
    createdAfter: since.toISOString(),
  });
  const { usage, costs } = await loadAttemptCosts(pool, now, since);
  return summarizeDeliveryEvidence({
    task: input.task,
    runs: flow.runs.map((run) => ({
      id: run.runId,
      previousRunId: run.previousRunId ?? null,
      task: run.task ?? "",
      status: run.status ?? "",
      accepted: isAccepted(run.acceptanceState),
    })),
    attempts: usage.map((entry, index) => ({ ...entry, cost: costs[index]! })),
  });
}

const TOP_ATTEMPTS = 50;

/**
 * Costs the Runs created in the period with all their attempts, so that the
 * money and the accepted deliveries come from the same Runs.
 */
export async function getCostReport(
  pool: Pool,
  input: { filter?: CostReportFilter; by?: CostDimension; now?: Date } = {},
): Promise<CostReport> {
  const { filter = {}, by = "project", now = new Date() } = input;
  const flow = await loadDeliveryFlowInputFromPool(pool, {
    projectId: filter.projectId,
    missionId: filter.missionId,
  });
  const from = filter.from ? Date.parse(filter.from) : -Infinity;
  const to = filter.to ? Date.parse(filter.to) : Infinity;
  const runs = new Map(
    flow.runs
      .filter(({ createdAt, task }) => {
        const at = Date.parse(createdAt);
        return at >= from && at < to && (!filter.task || task === filter.task);
      })
      .map((run) => [run.runId, run]),
  );

  // Every attempt is costed first: a subscription is shared by all of them.
  const { usage, costs } = await loadAttemptCosts(pool, now);
  const attempts = usage
    .map((entry, index): CostReportAttempt => ({
      ...costs[index]!,
      runId: entry.runId,
      attempt: entry.attempt,
      projectId: entry.projectId,
      missionId: entry.missionId,
      task: entry.task,
      model: entry.spec,
      runnerId: entry.runnerId,
      outcome: entry.outcome,
      durationMs: entry.durationMs,
      tokens: entry.tokens,
      reportedAt: entry.reportedAt,
    }))
    .filter(
      (entry) =>
        runs.has(entry.runId) &&
        (!filter.runnerId || entry.runnerId === filter.runnerId) &&
        (!filter.model || entry.model === filter.model),
    );
  if (filter.runnerId || filter.model) {
    const used = new Set(attempts.map(({ runId }) => runId));
    for (const id of runs.keys()) if (!used.has(id)) runs.delete(id);
  }

  const summarize = (
    ids: Iterable<string>,
    part: readonly CostReportAttempt[],
  ): CostSummary =>
    summarizeCosts(
      [...ids].map((id) => ({
        id,
        accepted: isAccepted(runs.get(id)!.acceptanceState),
      })),
      part.map((entry) => ({ tokens: entry.tokens, cost: entry })),
    );

  const groups = new Map<
    string,
    { ids: Set<string>; attempts: CostReportAttempt[] }
  >();
  const groupOf = (key: string) => {
    const group = groups.get(key) ?? { ids: new Set(), attempts: [] };
    groups.set(key, group);
    return group;
  };
  const keyOf = (runId: string, attempt?: CostReportAttempt) => {
    const run = runs.get(runId)!;
    return {
      project: run.projectId,
      mission: run.missionId ?? "",
      task: run.task ?? "",
      day: run.createdAt.slice(0, 10),
      model: attempt?.model,
      runner: attempt?.runnerId,
    }[by];
  };
  for (const id of runs.keys()) {
    // A Run without attempts has no model and no Runner to count for.
    const key = keyOf(id);
    if (key !== undefined) groupOf(key).ids.add(id);
  }
  for (const entry of attempts) {
    const group = groupOf(keyOf(entry.runId, entry)!);
    group.ids.add(entry.runId);
    group.attempts.push(entry);
  }

  return {
    by,
    filter,
    summary: summarize(runs.keys(), attempts),
    groups: [...groups]
      .map(([key, group]) => ({
        key,
        ...summarize(group.ids, group.attempts),
      }))
      .sort((left, right) =>
        by === "day"
          ? left.key.localeCompare(right.key)
          : right.expenseUsd - left.expenseUsd ||
            left.key.localeCompare(right.key),
      ),
    attempts: attempts
      .sort(
        (left, right) =>
          (right.expenseUsd ?? -1) - (left.expenseUsd ?? -1) ||
          right.reportedAt.localeCompare(left.reportedAt),
      )
      .slice(0, TOP_ATTEMPTS),
  };
}
