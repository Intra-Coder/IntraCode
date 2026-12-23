import { isOfferExpired } from "./offers";
import {
  MANIFEST_PHASES,
  type ManifestOutcomeStatus,
  type ManifestPhase,
  type ManifestReconciliationDecision,
  type OfferReconciliationPlan,
  type OfferReconciliationRunSlice,
  type RunnerManifestReport,
  type RunnerOffer,
  type RunStatus,
  type ValidationResult,
} from "./types";

const MAX_MANIFEST_REPORTS = 500;
const MAX_REPORT_TEXT = 128;
const OUTCOME_STATUSES: readonly ManifestOutcomeStatus[] = [
  "succeeded",
  "failed",
  "cancelled",
  "blocked",
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isManifestPhase(value: unknown): value is ManifestPhase {
  return (
    typeof value === "string" &&
    (MANIFEST_PHASES as readonly string[]).includes(value)
  );
}

function isOutcomeStatus(value: unknown): value is ManifestOutcomeStatus {
  return (
    typeof value === "string" &&
    (OUTCOME_STATUSES as readonly string[]).includes(value)
  );
}

function normalizeReport(
  value: unknown,
  index: number,
): { ok: true; value: RunnerManifestReport } | { ok: false; errors: string[] } {
  const prefix = `manifests[${index}]`;
  if (!isPlainObject(value))
    return { ok: false, errors: [`${prefix} must be an object`] };
  const errors: string[] = [];
  if (
    typeof value.runId !== "string" ||
    value.runId.length === 0 ||
    value.runId.length > MAX_REPORT_TEXT ||
    /\s/.test(value.runId)
  )
    errors.push(`${prefix}.runId must be a non-empty identifier`);
  if (!isManifestPhase(value.phase))
    errors.push(
      `${prefix}.phase must be one of ${MANIFEST_PHASES.join(", ")}`,
    );
  if (typeof value.synced !== "boolean")
    errors.push(`${prefix}.synced must be a boolean`);
  const fencingToken =
    value.fencingToken === undefined || value.fencingToken === null
      ? null
      : value.fencingToken;
  if (
    fencingToken !== null &&
    (typeof fencingToken !== "number" ||
      !Number.isSafeInteger(fencingToken) ||
      fencingToken < 1)
  )
    errors.push(`${prefix}.fencingToken must be a positive integer`);
  const outcomeStatus =
    value.outcomeStatus === undefined || value.outcomeStatus === null
      ? null
      : value.outcomeStatus;
  if (outcomeStatus !== null && !isOutcomeStatus(outcomeStatus))
    errors.push(
      `${prefix}.outcomeStatus must be one of ${OUTCOME_STATUSES.join(", ")}`,
    );
  const booleanField = (key: string): boolean => {
    const raw = value[key];
    if (raw === undefined) return false;
    if (typeof raw !== "boolean") {
      errors.push(`${prefix}.${key} must be a boolean`);
      return false;
    }
    return raw;
  };
  const runtimeAvailable = booleanField("runtimeAvailable");
  const worktreePresent = booleanField("worktreePresent");
  const deliveryPersisted = booleanField("deliveryPersisted");
  const recoveryChecksum =
    value.recoveryChecksum === undefined || value.recoveryChecksum === null
      ? null
      : value.recoveryChecksum;
  if (
    recoveryChecksum !== null &&
    (typeof recoveryChecksum !== "string" ||
      !/^[a-f0-9]{64}$/.test(recoveryChecksum))
  )
    errors.push(`${prefix}.recoveryChecksum must be a SHA-256 hex digest`);
  const updatedAt =
    value.updatedAt === undefined || value.updatedAt === null
      ? null
      : value.updatedAt;
  if (
    updatedAt !== null &&
    (typeof updatedAt !== "string" ||
      updatedAt.length === 0 ||
      updatedAt.length > MAX_REPORT_TEXT)
  )
    errors.push(`${prefix}.updatedAt must be an ISO timestamp string`);
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      runId: value.runId as string,
      phase: value.phase as ManifestPhase,
      synced: value.synced as boolean,
      fencingToken: fencingToken as number | null,
      outcomeStatus: outcomeStatus as ManifestOutcomeStatus | null,
      runtimeAvailable,
      worktreePresent,
      deliveryPersisted,
      recoveryChecksum: recoveryChecksum as string | null,
      updatedAt: updatedAt as string | null,
    },
  };
}

/**
 * Validates and narrows Runner manifest reports. Only fixed local facts are
 * kept; prompts, content, paths and any unknown fields are discarded so
 * reports can never smuggle secrets into events or API views.
 */
export function normalizeManifestReports(
  input: unknown,
): ValidationResult<RunnerManifestReport[]> {
  if (!Array.isArray(input))
    return { ok: false, errors: ["manifests must be an array"] };
  if (input.length > MAX_MANIFEST_REPORTS)
    return {
      ok: false,
      errors: [`manifests accepts at most ${MAX_MANIFEST_REPORTS} entries`],
    };
  const errors: string[] = [];
  const value: RunnerManifestReport[] = [];
  for (let index = 0; index < input.length; index += 1) {
    const parsed = normalizeReport(input[index], index);
    if (!parsed.ok) {
      errors.push(...parsed.errors);
      continue;
    }
    value.push(parsed.value);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value };
}

function isActiveStatus(status: RunStatus): boolean {
  return status === "assigned" || status === "running";
}

function reconciliationMetadata(
  run: { fencingToken: number },
  report: RunnerManifestReport & { runnerId: string },
  reason: string,
  persistedDelivery: boolean,
) {
  return {
    reason,
    runnerId: report.runnerId,
    phase: report.phase,
    synced: report.synced,
    fencingToken: run.fencingToken,
    runtimeAvailable: report.runtimeAvailable,
    worktreePresent: report.worktreePresent,
    deliveryPersisted: report.deliveryPersisted,
    persistedDelivery,
    localOutcomeStatus: report.outcomeStatus,
    ...(report.recoveryChecksum
      ? { recoveryChecksum: report.recoveryChecksum }
      : {}),
  };
}

/**
 * Deterministic transition for an active Run when its current holder reports
 * a local manifest. The Orchestrator is the delivery authority: a local claim
 * of success is only accepted when the Orchestrator itself verifies the
 * persisted delivery; otherwise the Run closes as failed or blocked with a
 * reason and never emits a cleanup-success decision.
 */
export function planManifestReconciliation(input: {
  run: {
    id: string;
    status: RunStatus;
    assignedRunner: string | null;
    fencingToken: number;
    hasPersistedDelivery?: boolean;
  };
  report: RunnerManifestReport & { runnerId: string };
}): ManifestReconciliationDecision {
  const { run, report } = input;
  if (!isActiveStatus(run.status))
    return { action: "ignore", reason: "run-not-active" };
  if (run.assignedRunner !== report.runnerId)
    return { action: "ignore", reason: "runner-mismatch" };
  if (report.fencingToken !== run.fencingToken)
    return { action: "ignore", reason: "stale-fencing-token" };
  const persistedDelivery = run.hasPersistedDelivery === true;
  const metadata = (reason: string) =>
    reconciliationMetadata(run, report, reason, persistedDelivery);
  const resultFor = (reason: string) => ({
    reason: "reconciliation",
    reconciled: true,
    reconciliation: metadata(reason),
  });

  if (report.phase === "allocated" || report.phase === "running") {
    if (!report.runtimeAvailable) {
      return {
        action: "close",
        status: "failed",
        reason: "runtime-absent",
        error:
          "reconciliation: local runtime absent without persisted delivery; preserved evidence",
        result: resultFor("runtime-absent"),
      };
    }
    return {
      action: "close",
      status: "failed",
      reason: "interrupted-no-delivery",
      error:
        "reconciliation: interrupted without persisted delivery; preserved for recovery",
      result: resultFor("interrupted-no-delivery"),
    };
  }

  if (
    report.outcomeStatus === "failed" ||
    report.outcomeStatus === "cancelled"
  ) {
    return {
      action: "close",
      status: "failed",
      reason: "local-failure",
      error:
        "reconciliation: local manifest failed without persisted delivery; preserved for recovery",
      result: resultFor("local-failure"),
    };
  }
  if (report.outcomeStatus === "blocked") {
    return {
      action: "close",
      status: "blocked",
      reason: "local-failure",
      error:
        "reconciliation: local manifest blocked without persisted delivery; preserved for recovery",
      result: resultFor("local-failure"),
    };
  }

  if (!persistedDelivery) {
    if (report.outcomeStatus === "succeeded" || report.phase === "cleaned") {
      return {
        action: "close",
        status: "failed",
        reason: "unverified-success",
        error:
          "reconciliation: local success lacks verified persisted delivery; marked failed",
        result: resultFor("unverified-success"),
      };
    }
    if (report.phase === "failed") {
      return {
        action: "close",
        status: "failed",
        reason: report.outcomeStatus
          ? "local-failure"
          : "interrupted-no-delivery",
        error:
          "reconciliation: local manifest failed without persisted delivery; preserved for recovery",
        result: resultFor(
          report.outcomeStatus ? "local-failure" : "interrupted-no-delivery",
        ),
      };
    }
    return {
      action: "close",
      status: report.phase === "cleanup-deferred" ? "blocked" : "failed",
      reason: "delivery-not-persisted",
      error:
        "reconciliation: no persisted delivery; local work preserved for recovery",
      result: resultFor("delivery-not-persisted"),
    };
  }

  if (report.outcomeStatus === "succeeded" && report.phase === "cleaned") {
    return {
      action: "complete",
      status: "succeeded",
      reason: "verified-delivery",
      result: resultFor("verified-delivery"),
    };
  }
  if (report.phase === "cleaned") {
    return {
      action: "noop",
      reason: "persisted-delivery-awaiting-runner",
    };
  }
  if (report.phase === "failed") {
    return {
      action: "close",
      status: "failed",
      reason: report.outcomeStatus ? "local-failure" : "interrupted-no-delivery",
      error:
        "reconciliation: local manifest failed; preserved for recovery",
      result: resultFor(
        report.outcomeStatus ? "local-failure" : "interrupted-no-delivery",
      ),
    };
  }
  return { action: "noop", reason: "persisted-delivery-awaiting-runner" };
}

function newestOffer(offers: readonly RunnerOffer[]): RunnerOffer | null {
  return (
    [...offers].sort((left, right) => {
      const byTime = Date.parse(right.offeredAt) - Date.parse(left.offeredAt);
      if (Number.isFinite(byTime) && byTime !== 0) return byTime;
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    })[0] ?? null
  );
}

/**
 * Checks that every active Run in the current fencing epoch has an Offer in a
 * state compatible with its status. Missing, released, expired or
 * unconfirmed leases are closed for reconciliation instead of being allowed
 * to keep a Run assigned forever.
 */
export function planOfferReconciliation(input: {
  runs: readonly OfferReconciliationRunSlice[];
  offers: readonly RunnerOffer[];
  now?: Date | string;
}): OfferReconciliationPlan[] {
  const now =
    input.now instanceof Date
      ? input.now
      : typeof input.now === "string"
        ? new Date(input.now)
        : new Date();
  const plans: OfferReconciliationPlan[] = [];
  for (const run of input.runs) {
    if (!isActiveStatus(run.status)) continue;
    const runOffers = input.offers.filter((offer) => offer.runId === run.id);
    const current = runOffers.filter(
      (offer) => offer.fencingToken === run.fencingToken,
    );
    const offer = newestOffer(current);
    let reason: OfferReconciliationPlan["reason"] | null = null;
    if (!offer)
      // Legacy/manual assigned fixtures may carry only a pending capacity
      // reservation and no Offer history. Running executions and Runs that
      // already went through an Offer epoch must still be reconciled.
      reason =
        run.status === "running" || runOffers.length > 0
          ? "offer-missing"
          : null;
    else if (offer.runnerId !== run.assignedRunner)
      reason = "offer-holder-mismatch";
    else if (offer.state === "expired") reason = "offer-expired";
    else if (offer.state === "released") reason = "offer-released";
    else if (offer.state === "offered") {
      if (isOfferExpired(offer, now)) reason = "offer-expired";
      else if (run.status === "running") reason = "offer-unconfirmed";
    }
    if (!reason) continue;
    const label = reason.replace(/^offer-/, "");
    plans.push({
      runId: run.id,
      runnerId: run.assignedRunner,
      offerId: offer?.id ?? null,
      offerState: offer?.state ?? null,
      reason,
      error: `offer lease ${label}; run reconciled preserving work`,
    });
  }
  return plans;
}
