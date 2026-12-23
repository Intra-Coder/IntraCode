import {
  evaluateAttemptQuotaReservation,
  selectionQuotaFacts,
  type AttemptQuotaDecision,
  type PolicyQuotaAvailability,
  type QuotaEvaluation,
  type QuotaSnapshot,
  type SelectionDecision,
  type SelectionQuotaFacts,
} from "@software-factory/core";
import type {
  FactoryStore,
  QuotaRecord,
  RunRecord,
} from "@software-factory/store";

export type QuotaBlockReason = "quota-exhausted";

export interface QuotaBlockDetails {
  reason: QuotaBlockReason;
  error: string;
  exhaustedSpecs?: string[];
  entries: QuotaEvaluation[];
}

export interface QuotaBlockPlan {
  reason: QuotaBlockReason;
  error: string;
  detail: QuotaBlockDetails;
}

export function quotaSnapshotsFromRecords(
  quotas: readonly QuotaRecord[],
): QuotaSnapshot[] {
  return quotas.map((quota) => ({
    provider: quota.provider,
    account: quota.account,
    model: quota.model,
    window: quota.window,
    limitUnits: quota.limitUnits,
    usedUnits: quota.usedUnits,
    windowStartedAt: quota.windowStartedAt,
    windowResetsAt: quota.windowResetsAt,
  }));
}

export async function loadQuotas(store: FactoryStore): Promise<QuotaRecord[]> {
  if (typeof store.listQuotas !== "function") return [];
  return store.listQuotas();
}

export async function listRunQuotaReservations(
  store: FactoryStore,
  run: Pick<RunRecord, "id">,
) {
  if (typeof store.listQuotaReservations !== "function") return [];
  return store.listQuotaReservations({ runId: run.id, latest: true });
}

export function quotaFactsForSelection(
  quotas: readonly QuotaRecord[],
  now: Date | string = new Date(),
): SelectionQuotaFacts | null {
  return selectionQuotaFacts(quotaSnapshotsFromRecords(quotas), now);
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

function collectEntries(
  quotas: readonly QuotaRecord[],
  specs: readonly string[],
  now: Date | string,
): QuotaEvaluation[] {
  const snapshots = quotaSnapshotsFromRecords(quotas);
  const seen = new Set<string>();
  const entries: QuotaEvaluation[] = [];
  for (const spec of specs) {
    const decision = evaluateAttemptQuotaReservation({
      quotas: snapshots,
      spec,
      now,
    });
    for (const entry of decision.entries) {
      const key = `${entry.provider}|${entry.account}|${entry.model}|${entry.window}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ ...entry });
    }
  }
  return entries;
}

export function buildQuotaBlock(input: {
  quotas?: readonly QuotaRecord[];
  decision?: SelectionDecision | null;
  rejection?: AttemptQuotaDecision | null;
  availability?: PolicyQuotaAvailability | null;
  now?: Date | string;
}): QuotaBlockPlan | null {
  const quotas = Array.isArray(input.quotas) ? input.quotas : [];
  const now = input.now ?? new Date();
  if (input.rejection) {
    const error = input.rejection.message ?? "quota exhausted";
    return {
      reason: "quota-exhausted",
      error,
      detail: {
        reason: "quota-exhausted",
        error,
        entries: input.rejection.entries.map((entry) => ({ ...entry })),
      },
    };
  }
  if (input.availability?.allExhausted) {
    const availability = input.availability;
    const error = availability.message ?? "quota exhausted";
    return {
      reason: "quota-exhausted",
      error,
      detail: {
        reason: "quota-exhausted",
        error,
        exhaustedSpecs: [...availability.exhaustedSpecs],
        entries: collectEntries(quotas, availability.exhaustedSpecs, now),
      },
    };
  }
  if (input.decision && input.decision.choice === null) {
    // Only structured `quota` rejections represent quota exhaustion; policy
    // rejections whose model text contains "quota" are not quota blocks.
    const quotaReasons = uniqueStrings(
      input.decision.rejected
        .filter((entry) => entry.source === "quota")
        .flatMap((entry) => entry.reasons),
    ).filter((reason) => reason.startsWith("quota exhausted"));
    if (quotaReasons.length === 0) return null;
    const error = quotaReasons.join("; ");
    const specs = input.decision.rejected
      .filter((entry) => entry.source === "quota" && typeof entry.spec === "string")
      .map((entry) => entry.spec as string);
    return {
      reason: "quota-exhausted",
      error,
      detail: {
        reason: "quota-exhausted",
        error,
        entries: collectEntries(quotas, specs, now),
      },
    };
  }
  return null;
}
