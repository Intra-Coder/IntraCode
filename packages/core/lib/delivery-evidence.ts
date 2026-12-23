import type { AttemptCost } from "./cost-model";

/** Below this, chance decides more than the model, so the order stays. */
export const DELIVERY_EVIDENCE_MINIMUM = 5;
export const DELIVERY_EVIDENCE_DAYS = 90;

export interface DeliveryEvidenceRun {
  id: string;
  /** The Run that this one retries, reworks or continues. */
  previousRunId: string | null;
  task: string;
  status: string;
  accepted: boolean;
}

export interface DeliveryEvidenceAttempt {
  runId: string;
  attempt: number;
  /** Model as `provider/model#effort`. */
  spec: string;
  cost: Pick<AttemptCost, "expenseUsd">;
}

/** What starting a Task with a model has cost, until its delivery settled. */
export interface DeliveryEvidence {
  spec: string;
  /** Settled deliveries that started with this model. */
  deliveries: number;
  accepted: number;
  expenseUsd: number;
  /** Null when nothing was accepted. */
  costPerAcceptedUsd: number | null;
  /** Attempts without a known expense; any of them spoils the comparison. */
  unknownAttempts: number;
}

/** Ended without an accepted delivery. A `succeeded` Run may still get one. */
const LOST = ["failed", "blocked", "cancelled", "expired"];

/**
 * Follows each piece of work from its first Run to its last, and charges
 * everything to the model that started it: a cheap model that needs a Fallback
 * and two Reworks is not cheap. Work that is still open is left out.
 */
export function summarizeDeliveryEvidence(input: {
  task: string;
  runs: readonly DeliveryEvidenceRun[];
  attempts: readonly DeliveryEvidenceAttempt[];
}): DeliveryEvidence[] {
  const runs = new Map(input.runs.map((run) => [run.id, run]));
  const rootOf = (run: DeliveryEvidenceRun): DeliveryEvidenceRun | null => {
    const seen = new Set<string>();
    let current = run;
    while (current.previousRunId !== null) {
      const previous = runs.get(current.previousRunId);
      // The start is outside the period, so its cost is not known here.
      if (!previous || seen.has(current.id)) return null;
      seen.add(current.id);
      current = previous;
    }
    return current;
  };

  const chains = new Map<string, DeliveryEvidenceRun[]>();
  for (const run of input.runs) {
    const root = rootOf(run);
    if (root?.task === input.task)
      chains.set(root.id, [...(chains.get(root.id) ?? []), run]);
  }
  const attempts = new Map<string, DeliveryEvidenceAttempt[]>();
  for (const attempt of input.attempts)
    attempts.set(attempt.runId, [
      ...(attempts.get(attempt.runId) ?? []),
      attempt,
    ]);

  const bySpec = new Map<string, DeliveryEvidence>();
  for (const [rootId, chain] of chains) {
    const accepted = chain.some((run) => run.accepted);
    const continued = new Set(chain.map(({ previousRunId }) => previousRunId));
    const settled =
      accepted ||
      chain.every(
        ({ id, status }) => continued.has(id) || LOST.includes(status),
      );
    const first = [...(attempts.get(rootId) ?? [])].sort(
      (left, right) => left.attempt - right.attempt,
    )[0];
    if (!settled || !first) continue;
    const entry = bySpec.get(first.spec) ?? {
      spec: first.spec,
      deliveries: 0,
      accepted: 0,
      expenseUsd: 0,
      costPerAcceptedUsd: null,
      unknownAttempts: 0,
    };
    bySpec.set(first.spec, entry);
    entry.deliveries += 1;
    if (accepted) entry.accepted += 1;
    for (const { cost } of chain.flatMap(({ id }) => attempts.get(id) ?? [])) {
      entry.expenseUsd += cost.expenseUsd ?? 0;
      if (cost.expenseUsd === null) entry.unknownAttempts += 1;
    }
  }
  return [...bySpec.values()]
    .map((entry) => ({
      ...entry,
      expenseUsd: Number(entry.expenseUsd.toFixed(6)),
      costPerAcceptedUsd:
        entry.accepted > 0
          ? Number((entry.expenseUsd / entry.accepted).toFixed(6))
          : null,
    }))
    .sort((left, right) => (left.spec < right.spec ? -1 : 1));
}

/** The evidence of each option, or null when any of them has too little. */
export function comparableEvidence(
  specs: readonly string[],
  evidence: readonly DeliveryEvidence[],
): Map<string, DeliveryEvidence> | null {
  const found = new Map<string, DeliveryEvidence>();
  for (const spec of specs) {
    const entry = evidence.find((candidate) => candidate.spec === spec);
    if (
      !entry ||
      entry.deliveries < DELIVERY_EVIDENCE_MINIMUM ||
      entry.unknownAttempts > 0
    )
      return null;
    found.set(spec, entry);
  }
  return found;
}
