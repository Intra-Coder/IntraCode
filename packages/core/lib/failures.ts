import type { CapacityStage, RunStatus } from "./types";
import { CAPACITY_STAGES } from "./types";
import {
  classifyFallbackCause,
  fallbackClassificationForCause,
  fallbackClassificationFromValue,
  isFallbackCause,
  type FallbackCause,
  type FallbackClassification,
  type FallbackEvidenceFact,
} from "./fallback-taxonomy";

export const FAILURE_CATEGORIES = [
  "environment",
  "quota",
  "harness",
  "authorization",
  "functional",
] as const;

export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

export const FAILURE_CAUSES = [
  "resource-pressure",
  "host-loss",
  "heartbeat-loss",
  "network",
  "runner-saturated",
  "shared-resource",
  "quota",
  "harness",
  "timeout",
  "context",
  "authorization",
  "policy",
  "verification",
  "functional",
] as const;

export type FailureCause = (typeof FAILURE_CAUSES)[number];

export type FailureFallbackDimension =
  | "runner"
  | "provider"
  | "model"
  | "harness"
  | "none";

export const FAILURE_EVIDENCE_SOURCES = [
  "capacity-stage",
  "capacity-event",
  "heartbeat",
  "host",
  "run-event",
  "model-event",
  "authorization-event",
  "verification",
  "run-status",
] as const;

export type FailureEvidenceSource =
  (typeof FAILURE_EVIDENCE_SOURCES)[number];

export interface FailureEvidence {
  source: FailureEvidenceSource;
  type: string;
  value: string;
  at?: string;
}

export interface FailureFallback {
  dimension: FailureFallbackDimension;
  reason: string;
}

export interface RunFailureClassification {
  category: FailureCategory;
  cause: FailureCause;
  functionalRegression: boolean;
  retryable: boolean;
  fallback: FailureFallback | null;
  fallbackTaxonomy: FallbackClassification;
  evidence: FailureEvidence[];
  classifiedAt: string;
}

export interface FailureEventFact {
  type: string;
  data?: Record<string, unknown> | null;
  createdAt?: string | null;
}

export interface CapacityStageFact {
  stage: CapacityStage;
  at?: string | null;
  reasons?: readonly string[];
}

export interface FailureVerificationFact {
  deliveryVerified?: boolean | null;
  artifactsVerified?: boolean | null;
  checksPassed?: boolean | null;
  checksFailed?: number;
}

export interface ClassifyRunFailureInput {
  status: RunStatus;
  reason?: unknown;
  result?: Record<string, unknown> | null;
  events?: readonly FailureEventFact[] | null;
  runnerStage?: CapacityStage | null;
  capacityStages?: readonly CapacityStageFact[] | null;
  heartbeatLost?: boolean;
  hostLost?: boolean;
  verification?: FailureVerificationFact | null;
  /** Free text accepted for compatibility but never used as evidence. */
  error?: unknown;
  now?: Date | string;
}

export interface FailureMetrics {
  total: number;
  byCategory: Record<FailureCategory, number>;
  byCause: Record<string, number>;
  environmentFailures: number;
  functionalRegressions: number;
  retryable: number;
}

const PRESSURE_STAGES: readonly CapacityStage[] = [
  "pressure",
  "critical",
  "emergency",
  "recovery",
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isoNow(input: Date | string | undefined): string {
  if (input instanceof Date) return input.toISOString();
  if (typeof input === "string" && input.length > 0) return input;
  return new Date().toISOString();
}

function guidanceFor(cause: FailureCause): {
  category: FailureCategory;
  retryable: boolean;
  fallback: FailureFallback | null;
} {
  switch (cause) {
    case "resource-pressure":
    case "host-loss":
    case "heartbeat-loss":
    case "runner-saturated":
    case "shared-resource":
      return {
        category: "environment",
        retryable: true,
        fallback: {
          dimension: "runner",
          reason: `environment:${cause}`,
        },
      };
    case "network":
      return {
        category: "environment",
        retryable: true,
        fallback: {
          dimension: "provider",
          reason: "environment:network",
        },
      };
    case "quota":
      return {
        category: "quota",
        retryable: true,
        fallback: {
          dimension: "provider",
          reason: "quota",
        },
      };
    case "harness":
    case "timeout":
    case "context":
      return {
        category: "harness",
        retryable: cause !== "context",
        fallback:
          cause === "context"
            ? null
            : {
                dimension: "model",
                reason: `harness:${cause}`,
              },
      };
    case "authorization":
    case "policy":
      return { category: "authorization", retryable: false, fallback: null };
    case "verification":
    case "functional":
      return { category: "functional", retryable: false, fallback: null };
  }
}

function fallbackCauseForFailure(cause: FailureCause): FallbackCause {
  switch (cause) {
    case "authorization":
    case "policy":
      return "invalid-authorization";
    case "quota":
      return "quota-exhausted";
    case "network":
      return "api-failure";
    case "resource-pressure":
    case "host-loss":
    case "heartbeat-loss":
    case "runner-saturated":
    case "shared-resource":
      return "runner-saturation";
    case "context":
      return "insufficient-context";
    case "harness":
    case "timeout":
      return "harness-failure";
    case "verification":
    case "functional":
      return "inadequate-result";
  }
}

function legacyReasonForFallbackCause(cause: FallbackCause): string {
  switch (cause) {
    case "invalid-authorization":
      return "authorization";
    case "quota-exhausted":
    case "temporary-limit":
      return "quota";
    case "model-unavailable":
    case "api-failure":
      return "unavailable";
    case "runner-saturation":
      return "capacity";
    case "harness-failure":
      return "harness";
    case "insufficient-context":
      return "context";
    case "inadequate-result":
      return "verification";
  }
}

function addFallbackFact(
  facts: FallbackEvidenceFact[],
  fact: FallbackEvidenceFact,
): void {
  if (
    facts.some(
      (existing) =>
        existing.source === fact.source &&
        existing.code === fact.code &&
        (existing.status ?? null) === (fact.status ?? null) &&
        (existing.state ?? null) === (fact.state ?? null) &&
        (existing.at ?? null) === (fact.at ?? null),
    )
  )
    return;
  facts.push(fact);
}

function build(
  cause: FailureCause,
  evidence: FailureEvidence[],
  now: Date | string | undefined,
  fallbackFacts: FallbackEvidenceFact[] = [],
): RunFailureClassification {
  const guidance = guidanceFor(cause);
  const classifiedAt = isoNow(now);
  const fallbackTaxonomy =
    classifyFallbackCause({ evidence: fallbackFacts, now: classifiedAt }) ??
    fallbackClassificationForCause(fallbackCauseForFailure(cause), {
      now: classifiedAt,
    });
  return {
    category: guidance.category,
    cause,
    functionalRegression: guidance.category === "functional",
    retryable: guidance.retryable,
    fallback: guidance.fallback,
    fallbackTaxonomy,
    evidence,
    classifiedAt,
  };
}

const CAPACITY_REASONS = new Set([
  "capacity",
  "emergency",
  "capacity-reservation-expired",
  "capacity-reservation-missing",
  "offer-expired",
  "offer-missing",
  "offer-released",
  "offer-unconfirmed",
  "offer-holder-mismatch",
]);

const SHARED_RESOURCE_REASONS = new Set([
  "shared-resource",
  "reservation-expired",
  "reservation-missing",
  "shared-resources-unconfirmed",
]);

const BUDGET_BLOCK_REASONS = new Set([
  "budget-exhausted",
  "budget-insufficient",
]);

const QUOTA_BLOCK_REASONS = new Set(["quota-exhausted", "quota-blocked"]);

const FALLBACK_BLOCK_REASONS = new Set([
  "fallback-blocked",
  "no-eligible-alternative",
]);

function fallbackCauseEvidenceCode(cause: FallbackCause): string {
  switch (cause) {
    case "quota-exhausted":
      return "quota-exhausted";
    case "model-unavailable":
      return "model-not-found";
    case "temporary-limit":
      return "rate-limit";
    case "api-failure":
      return "api-failure";
    case "runner-saturation":
      return "capacity-denied";
    case "harness-failure":
      return "harness-error";
    case "insufficient-context":
      return "context-limit";
    case "inadequate-result":
      return "verification-failed";
    case "invalid-authorization":
      return "authorization-refused";
  }
}

function applyFallbackCauseEvidence(input: {
  cause: FallbackCause;
  entry: FailureEvidence;
  buckets: EvidenceBuckets;
  fallbackFacts: FallbackEvidenceFact[];
  source: "run-status" | "run-event";
  at?: string;
}): void {
  const { cause, entry, buckets, fallbackFacts, source, at } = input;
  addFallbackFact(fallbackFacts, {
    source,
    code: fallbackCauseEvidenceCode(cause),
    ...(at ? { at } : {}),
  });
  switch (cause) {
    case "invalid-authorization":
      addEvidence(buckets.authorization, entry);
      return;
    case "quota-exhausted":
    case "temporary-limit":
      addEvidence(buckets.quota, entry);
      return;
    case "model-unavailable":
    case "api-failure":
      addEvidence(buckets.events, entry);
      pushEnvironment(buckets, "network", entry);
      return;
    case "runner-saturation":
      addEvidence(buckets.events, entry);
      pushEnvironment(buckets, "runner-saturated", entry);
      return;
    case "harness-failure":
      addEvidence(buckets.events, entry);
      addEvidence(buckets.harness, entry);
      return;
    case "insufficient-context":
      addEvidence(buckets.events, entry);
      addEvidence(buckets.harness, { ...entry, type: "context-reason" });
      return;
    case "inadequate-result":
      addEvidence(buckets.events, entry);
      addEvidence(buckets.verification, entry);
      return;
  }
}

function fallbackObjectCause(result: Record<string, unknown>): FallbackCause | null {
  if (!isPlainObject(result.fallback)) return null;
  const cause = result.fallback.cause;
  return isFallbackCause(cause) ? cause : null;
}

const RECONCILIATION_CAPACITY_REASONS = new Set([
  "capacity-reservation-expired",
  "capacity-reservation-missing",
  "offer-expired",
  "offer-missing",
  "offer-released",
  "offer-unconfirmed",
  "offer-holder-mismatch",
]);

const RECONCILIATION_SHARED_REASONS = new Set([
  "reservation-expired",
  "reservation-missing",
]);

const POLICY_BLOCK_REASONS = new Set([
  "implementation-paused",
  "rework-limit-exhausted",
]);

interface EvidenceBuckets {
  environment: Map<FailureCause, FailureEvidence[]>;
  authorization: FailureEvidence[];
  policy: FailureEvidence[];
  quota: FailureEvidence[];
  harness: FailureEvidence[];
  stage: FailureEvidence[];
  reason: FailureEvidence[];
  events: FailureEvidence[];
  flags: FailureEvidence[];
  verification: FailureEvidence[];
}

const CONTEXT_REASONS = new Set([
  "missing",
  "corrupt",
  "invalid",
  "forbidden-content",
  "unsupported-version",
  "too-large",
  "divergent",
  "symlink",
  "unsafe-path",
  "unavailable",
  "write-failed",
  "packaging-failed",
]);

function addEvidence(
  list: FailureEvidence[],
  entry: FailureEvidence,
): void {
  if (
    list.some(
      (existing) =>
        existing.source === entry.source &&
        existing.type === entry.type &&
        existing.value === entry.value &&
        existing.at === entry.at,
    )
  )
    return;
  list.push(entry);
}

function pushEnvironment(
  buckets: EvidenceBuckets,
  cause: FailureCause,
  entry: FailureEvidence,
): void {
  const list = buckets.environment.get(cause) ?? [];
  addEvidence(list, entry);
  buckets.environment.set(cause, list);
}

function structuredReason(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 128
    ? value
    : null;
}

export function classifyRunFailure(
  input: ClassifyRunFailureInput,
): RunFailureClassification {
  const result = isPlainObject(input.result) ? input.result : {};
  const reason = structuredReason(input.reason) ?? structuredReason(result.reason);
  const reconciliationReason =
    isPlainObject(result.reconciliation) &&
    structuredReason(result.reconciliation.reason);
  const reassignment = isPlainObject(result.reassignment)
    ? result.reassignment
    : null;
  const reassignmentReason = reassignment
    ? structuredReason(reassignment.reason)
    : null;
  const reassignmentContextReason = reassignment
    ? structuredReason(reassignment.contextReason)
    : null;
  const contextReason =
    structuredReason(result.contextReason) ?? reassignmentContextReason;
  const buckets: EvidenceBuckets = {
    environment: new Map(),
    authorization: [],
    policy: [],
    quota: [],
    harness: [],
    stage: [],
    reason: [],
    events: [],
    flags: [],
    verification: [],
  };
  const fallbackFacts: FallbackEvidenceFact[] = [];

  const stages: Array<{ stage: CapacityStage; at?: string | null }> = [];
  if (input.runnerStage) stages.push({ stage: input.runnerStage });
  for (const fact of input.capacityStages ?? []) {
    if (CAPACITY_STAGES.includes(fact.stage)) stages.push(fact);
  }
  for (const fact of input.events ?? []) {
    if (fact.type !== "capacity.stage-changed") continue;
    const data = isPlainObject(fact.data) ? fact.data : {};
    const stage = data.to ?? data.stage;
    if (
      typeof stage === "string" &&
      CAPACITY_STAGES.includes(stage as CapacityStage)
    )
      stages.push({
        stage: stage as CapacityStage,
        at: fact.createdAt ?? null,
      });
  }
  for (const fact of stages) {
    if (!PRESSURE_STAGES.includes(fact.stage)) continue;
    const entry: FailureEvidence = {
      source: "capacity-stage",
      type: "capacity-stage",
      value: fact.stage,
      ...(fact.at ? { at: fact.at } : {}),
    };
    addEvidence(buckets.stage, entry);
    pushEnvironment(buckets, "resource-pressure", entry);
    addFallbackFact(fallbackFacts, {
      source: "capacity-stage",
      code: "resource-pressure",
      state: fact.stage,
      ...(fact.at ? { at: fact.at } : {}),
    });
  }

  if (reason) {
    if (BUDGET_BLOCK_REASONS.has(reason)) {
      const entry: FailureEvidence = {
        source: "run-status",
        type: "failure-reason",
        value: reason,
      };
      addEvidence(buckets.reason, entry);
      addEvidence(buckets.quota, entry);
      addFallbackFact(fallbackFacts, {
        source: "run-status",
        code: "quota-exhausted",
        state: reason,
      });
    } else if (QUOTA_BLOCK_REASONS.has(reason)) {
      const entry: FailureEvidence = {
        source: "run-status",
        type: "failure-reason",
        value: reason,
      };
      addEvidence(buckets.reason, entry);
      addEvidence(buckets.quota, entry);
      addFallbackFact(fallbackFacts, {
        source: "run-status",
        code: "quota-exhausted",
        state: "quota-exhausted",
      });
    } else if (FALLBACK_BLOCK_REASONS.has(reason)) {
      const entry: FailureEvidence = {
        source: "run-status",
        type: "failure-reason",
        value: reason,
      };
      addEvidence(buckets.reason, entry);
      const cause = fallbackObjectCause(result);
      if (cause) {
        applyFallbackCauseEvidence({
          cause,
          entry,
          buckets,
          fallbackFacts,
          source: "run-status",
        });
      } else {
        pushEnvironment(buckets, "runner-saturated", entry);
        addFallbackFact(fallbackFacts, {
          source: "run-status",
          code: "capacity-denied",
          state: "no-eligible-alternative",
        });
      }
    } else if (CAPACITY_REASONS.has(reason)) {
      const entry: FailureEvidence = {
        source: "run-status",
        type: "failure-reason",
        value: reason,
      };
      addEvidence(buckets.reason, entry);
      pushEnvironment(buckets, "runner-saturated", entry);
      addFallbackFact(fallbackFacts, {
        source: "run-status",
        code: "capacity-denied",
        state: reason,
      });
    } else if (SHARED_RESOURCE_REASONS.has(reason)) {
      const entry: FailureEvidence = {
        source: "run-status",
        type: "failure-reason",
        value: reason,
      };
      addEvidence(buckets.reason, entry);
      pushEnvironment(buckets, "shared-resource", entry);
      addFallbackFact(fallbackFacts, {
        source: "run-status",
        code: "shared-resource-conflict",
        state: reason,
      });
    } else if (reason === "recovery") {
      const entry: FailureEvidence = {
        source: "run-status",
        type: "failure-reason",
        value: reason,
      };
      addEvidence(buckets.reason, entry);
      pushEnvironment(buckets, "host-loss", entry);
      addFallbackFact(fallbackFacts, {
        source: "run-status",
        code: "host-loss",
        state: "recovery",
      });
    }
  }
  if (
    reason === "authorization" ||
    reason === "shared-resource-scope" ||
    reason === "invalid-authorization"
  ) {
    const entry: FailureEvidence = {
      source: "run-status",
      type: "failure-reason",
      value: reason,
    };
    addEvidence(buckets.reason, entry);
    addEvidence(buckets.authorization, entry);
    addFallbackFact(fallbackFacts, {
      source: "run-status",
      code: "authorization-refused",
      state: reason,
    });
  }
  if (reason && POLICY_BLOCK_REASONS.has(reason)) {
    const entry: FailureEvidence = {
      source: "run-status",
      type: "failure-reason",
      value: reason,
    };
    addEvidence(buckets.reason, entry);
    addEvidence(buckets.policy, entry);
  }
  if (isPlainObject(result.budget) && !BUDGET_BLOCK_REASONS.has(reason ?? "")) {
    const entry: FailureEvidence = {
      source: "run-status",
      type: "budget-blocked",
      value: "budget-exhausted",
    };
    addEvidence(buckets.quota, entry);
    addFallbackFact(fallbackFacts, {
      source: "run-status",
      code: "quota-exhausted",
      state: "budget-exhausted",
    });
  }
  if (isPlainObject(result.quota) && !QUOTA_BLOCK_REASONS.has(reason ?? "")) {
    const entry: FailureEvidence = {
      source: "run-status",
      type: "quota-blocked",
      value: "quota-exhausted",
    };
    addEvidence(buckets.quota, entry);
    addFallbackFact(fallbackFacts, {
      source: "run-status",
      code: "quota-exhausted",
      state: "quota-exhausted",
    });
  }
  if (
    !FALLBACK_BLOCK_REASONS.has(reason ?? "") &&
    reason !== "invalid-authorization"
  ) {
    const fallbackCause = fallbackObjectCause(result);
    if (fallbackCause) {
      applyFallbackCauseEvidence({
        cause: fallbackCause,
        entry: {
          source: "run-status",
          type: "fallback-blocked",
          value: fallbackCause,
        },
        buckets,
        fallbackFacts,
        source: "run-status",
      });
    }
  }
  if (contextReason) {
    const entry: FailureEvidence = {
      source: "run-status",
      type: "context-reason",
      value: contextReason,
    };
    addEvidence(buckets.reason, entry);
    if (contextReason === "unauthorized") {
      addEvidence(buckets.authorization, entry);
      addFallbackFact(fallbackFacts, {
        source: "context",
        code: "authorization-refused",
        state: "unauthorized",
      });
    } else if (CONTEXT_REASONS.has(contextReason)) {
      addEvidence(buckets.harness, entry);
      addFallbackFact(fallbackFacts, {
        source: "context",
        code: "packaging-failed",
        state: contextReason,
      });
    }
  }
  if (reason === "emergency" || isPlainObject(result.emergency)) {
    const entry: FailureEvidence = {
      source: "run-status",
      type: "failure-reason",
      value: "emergency",
    };
    addEvidence(buckets.reason, entry);
    pushEnvironment(buckets, "runner-saturated", entry);
    addFallbackFact(fallbackFacts, {
      source: "run-status",
      code: "capacity-denied",
      state: "emergency",
    });
  }
  if (reassignmentReason) {
    const entry: FailureEvidence = {
      source: "run-status",
      type: "reassignment-reason",
      value: reassignmentReason,
    };
    if (reassignmentReason === "unpersisted-work" || reassignmentReason === "run-changed") {
      addEvidence(buckets.reason, entry);
      pushEnvironment(buckets, "host-loss", entry);
    } else if (reassignmentReason === "shared-resource-conflict") {
      addEvidence(buckets.reason, entry);
      pushEnvironment(buckets, "shared-resource", entry);
    } else if (reassignmentReason === "no-eligible-runner") {
      addEvidence(buckets.reason, entry);
      pushEnvironment(buckets, "runner-saturated", entry);
    } else if (reassignmentReason === "context-unavailable") {
      addEvidence(buckets.reason, entry);
      addEvidence(buckets.harness, entry);
    } else if (reassignmentReason === "reassignment-limit") {
      addEvidence(buckets.reason, entry);
      addEvidence(buckets.policy, entry);
    }
  }
  if (reconciliationReason) {
    if (
      reconciliationReason === "runtime-absent" ||
      reconciliationReason === "interrupted-no-delivery"
    ) {
      const entry: FailureEvidence = {
        source: "run-status",
        type: "reconciliation-reason",
        value: reconciliationReason,
      };
      addEvidence(buckets.reason, entry);
      pushEnvironment(buckets, "host-loss", entry);
      addFallbackFact(fallbackFacts, {
        source: "run-status",
        code: "host-loss",
        state: reconciliationReason,
      });
    } else if (RECONCILIATION_CAPACITY_REASONS.has(reconciliationReason)) {
      const entry: FailureEvidence = {
        source: "run-status",
        type: "reconciliation-reason",
        value: reconciliationReason,
      };
      addEvidence(buckets.reason, entry);
      pushEnvironment(buckets, "runner-saturated", entry);
      addFallbackFact(fallbackFacts, {
        source: "run-status",
        code: "capacity-denied",
        state: reconciliationReason,
      });
    } else if (RECONCILIATION_SHARED_REASONS.has(reconciliationReason)) {
      const entry: FailureEvidence = {
        source: "run-status",
        type: "reconciliation-reason",
        value: reconciliationReason,
      };
      addEvidence(buckets.reason, entry);
      pushEnvironment(buckets, "shared-resource", entry);
      addFallbackFact(fallbackFacts, {
        source: "run-status",
        code: "shared-resource-conflict",
        state: reconciliationReason,
      });
    }
  }

  for (const fact of input.events ?? []) {
    const data = isPlainObject(fact.data) ? fact.data : {};
    const at = fact.createdAt ?? undefined;
    const entry = (
      source: FailureEvidence["source"],
      type: string,
      value: string,
    ): FailureEvidence => ({
      source,
      type,
      value,
      ...(at ? { at } : {}),
    });
    if (fact.type === "capacity.denied") {
      const detail: FailureEvidence = entry(
        "capacity-event",
        "capacity.denied",
        typeof data.reason === "string" && data.reason
          ? data.reason
          : typeof data.stage === "string" && data.stage
            ? data.stage
            : "denied",
      );
      addEvidence(buckets.events, detail);
      pushEnvironment(buckets, "runner-saturated", detail);
      addFallbackFact(fallbackFacts, {
        source: "run-event",
        code: "capacity-denied",
        state:
          typeof data.stage === "string" && data.stage
            ? data.stage
            : typeof data.reason === "string" && data.reason
              ? data.reason
              : null,
        ...(at ? { at } : {}),
      });
    } else if (fact.type === "resource.conflict") {
      const detail = entry("run-event", "resource.conflict", "occupied");
      addEvidence(buckets.events, detail);
      pushEnvironment(buckets, "shared-resource", detail);
      addFallbackFact(fallbackFacts, {
        source: "run-event",
        code: "shared-resource-conflict",
        ...(at ? { at } : {}),
      });
    } else if (fact.type === "host.lost") {
      const detail = entry("host", "host.lost", "host-loss");
      addEvidence(buckets.events, detail);
      pushEnvironment(buckets, "host-loss", detail);
      addFallbackFact(fallbackFacts, {
        source: "run-event",
        code: "host-loss",
        ...(at ? { at } : {}),
      });
    } else if (fact.type === "runner.reconciliation-required") {
      const detail = entry("heartbeat", "runner.reconciliation-required", "heartbeat-stale");
      addEvidence(buckets.events, detail);
      pushEnvironment(buckets, "heartbeat-loss", detail);
      addFallbackFact(fallbackFacts, {
        source: "run-event",
        code: "heartbeat-loss",
        ...(at ? { at } : {}),
      });
    } else if (fact.type === "run.reconciled") {
      const reconciled = structuredReason(data.reason);
      if (reconciled === "runtime-absent" || reconciled === "interrupted-no-delivery") {
        const detail = entry("run-event", "run.reconciled", reconciled);
        addEvidence(buckets.events, detail);
        pushEnvironment(buckets, "host-loss", detail);
        addFallbackFact(fallbackFacts, {
          source: "run-event",
          code: "host-loss",
          state: reconciled,
          ...(at ? { at } : {}),
        });
      } else if (reconciled && RECONCILIATION_CAPACITY_REASONS.has(reconciled)) {
        const detail = entry("run-event", "run.reconciled", reconciled);
        addEvidence(buckets.events, detail);
        pushEnvironment(buckets, "runner-saturated", detail);
        addFallbackFact(fallbackFacts, {
          source: "run-event",
          code: "capacity-denied",
          state: reconciled,
          ...(at ? { at } : {}),
        });
      } else if (reconciled && RECONCILIATION_SHARED_REASONS.has(reconciled)) {
        const detail = entry("run-event", "run.reconciled", reconciled);
        addEvidence(buckets.events, detail);
        pushEnvironment(buckets, "shared-resource", detail);
        addFallbackFact(fallbackFacts, {
          source: "run-event",
          code: "shared-resource-conflict",
          state: reconciled,
          ...(at ? { at } : {}),
        });
      }
    } else if (fact.type === "model.failed") {
      const modelClassification = classifyFallbackCause({
        modelFailure: data,
        now: at ?? input.now,
      });
      if (modelClassification) {
        for (const evidenceEntry of modelClassification.evidence) {
          addFallbackFact(fallbackFacts, {
            source: evidenceEntry.source,
            code: evidenceEntry.code,
            status: evidenceEntry.status ?? null,
            state: evidenceEntry.state ?? null,
            at: evidenceEntry.at ?? at ?? null,
          });
        }
        const rawReason = structuredReason(data.reason);
        const legacyReason = rawReason
          ? rawReason
          : legacyReasonForFallbackCause(modelClassification.cause);
        const timedOut =
          modelClassification.evidence.some(
            (evidenceEntry) => evidenceEntry.code === "timeout",
          ) || legacyReason === "timeout";
        const detailValue =
          modelClassification.cause === "harness-failure" && timedOut
            ? "timeout"
            : legacyReason;
        const detail = entry("model-event", "model.failed", detailValue);
        addEvidence(buckets.events, detail);
        switch (modelClassification.cause) {
          case "invalid-authorization":
            addEvidence(buckets.authorization, detail);
            break;
          case "quota-exhausted":
          case "temporary-limit":
            addEvidence(buckets.quota, detail);
            break;
          case "model-unavailable":
          case "api-failure":
            pushEnvironment(buckets, "network", detail);
            break;
          case "runner-saturation":
            pushEnvironment(buckets, "runner-saturated", detail);
            break;
          case "harness-failure":
            addEvidence(buckets.harness, detail);
            break;
          case "insufficient-context":
            addEvidence(buckets.harness, {
              ...detail,
              type: "context-reason",
            });
            break;
          case "inadequate-result":
            addEvidence(buckets.verification, detail);
            break;
        }
      }
    } else if (fact.type === "budget.blocked" || fact.type === "quota.blocked") {
      const blockReason =
        structuredReason(data.reason) ??
        (fact.type === "budget.blocked"
          ? "budget-exhausted"
          : "quota-exhausted");
      const detail = entry(
        "run-event",
        fact.type,
        fact.type === "budget.blocked" ? blockReason : "quota-exhausted",
      );
      addEvidence(buckets.events, detail);
      addEvidence(buckets.quota, detail);
      addFallbackFact(fallbackFacts, {
        source: "run-event",
        code: "quota-exhausted",
        ...(at ? { at } : {}),
      });
    } else if (fact.type === "fallback.blocked") {
      const cause = isFallbackCause(data.cause) ? data.cause : null;
      const detail = entry(
        "run-event",
        "fallback.blocked",
        cause ?? structuredReason(data.reason) ?? "fallback-blocked",
      );
      addEvidence(buckets.events, detail);
      if (cause) {
        applyFallbackCauseEvidence({
          cause,
          entry: detail,
          buckets,
          fallbackFacts,
          source: "run-event",
          ...(at ? { at } : {}),
        });
      } else {
        pushEnvironment(buckets, "runner-saturated", detail);
        addFallbackFact(fallbackFacts, {
          source: "run-event",
          code: "capacity-denied",
          ...(at ? { at } : {}),
        });
      }
    } else if (
      fact.type === "write.refused" ||
      fact.type === "authorization.refused"
    ) {
      const detail = entry("authorization-event", fact.type, "refused");
      addEvidence(buckets.events, detail);
      addEvidence(buckets.authorization, detail);
      addFallbackFact(fallbackFacts, {
        source: "authorization-event",
        code: "authorization-refused",
        ...(at ? { at } : {}),
      });
    } else if (fact.type === "context.packaging_failed") {
      const failureReason =
        structuredReason(data.reason) &&
        CONTEXT_REASONS.has(structuredReason(data.reason)!)
          ? structuredReason(data.reason)!
          : "packaging-failed";
      const detail = entry("run-event", "context.packaging_failed", failureReason);
      addEvidence(buckets.events, detail);
      addEvidence(buckets.harness, detail);
      addFallbackFact(fallbackFacts, {
        source: "context",
        code: "packaging-failed",
        state: failureReason,
        ...(at ? { at } : {}),
      });
    } else if (fact.type === "artifact.verified") {
      if (data.verified === false) {
        const detail = entry("verification", "artifact.verified", "unverified");
        addEvidence(buckets.verification, detail);
        addFallbackFact(fallbackFacts, {
          source: "verification",
          code: "verification-failed",
          ...(at ? { at } : {}),
        });
      }
    }
  }
  if (input.hostLost) {
    const entry: FailureEvidence = {
      source: "host",
      type: "host-lost",
      value: "host-loss",
    };
    addEvidence(buckets.flags, entry);
    pushEnvironment(buckets, "host-loss", entry);
    addFallbackFact(fallbackFacts, {
      source: "environment",
      code: "host-loss",
    });
  }
  if (input.heartbeatLost) {
    const entry: FailureEvidence = {
      source: "heartbeat",
      type: "heartbeat-lost",
      value: "heartbeat-stale",
    };
    addEvidence(buckets.flags, entry);
    pushEnvironment(buckets, "heartbeat-loss", entry);
    addFallbackFact(fallbackFacts, {
      source: "environment",
      code: "heartbeat-loss",
    });
  }

  const preExecutionBlock =
    (reason !== null &&
      (BUDGET_BLOCK_REASONS.has(reason) ||
        QUOTA_BLOCK_REASONS.has(reason) ||
        FALLBACK_BLOCK_REASONS.has(reason) ||
        reason === "invalid-authorization")) ||
    isPlainObject(result.budget) ||
    isPlainObject(result.quota) ||
    (input.events ?? []).some(
      (fact) =>
        fact.type === "budget.blocked" ||
        fact.type === "quota.blocked" ||
        fact.type === "fallback.blocked",
    );
  if (input.verification && !preExecutionBlock) {
    if (
      input.verification.artifactsVerified === false ||
      input.verification.deliveryVerified === false
    ) {
      addEvidence(buckets.verification, {
        source: "verification",
        type: "verification",
        value:
          input.verification.artifactsVerified === false
            ? "artifacts-unverified"
            : "delivery-unverified",
      });
      addFallbackFact(fallbackFacts, {
        source: "verification",
        code: "verification-failed",
      });
    }
    if (
      input.verification.checksPassed === false ||
      (typeof input.verification.checksFailed === "number" &&
        input.verification.checksFailed > 0)
    ) {
      addEvidence(buckets.verification, {
        source: "verification",
        type: "verification",
        value: "checks-failed",
      });
      addFallbackFact(fallbackFacts, {
        source: "verification",
        code: "verification-failed",
      });
    }
  }

  const environmentOrder: FailureCause[] = [
    "host-loss",
    "heartbeat-loss",
    "resource-pressure",
    "runner-saturated",
    "shared-resource",
    "network",
  ];
  if (buckets.authorization.length > 0) {
    return build(
      "authorization",
      buckets.authorization,
      input.now,
      fallbackFacts,
    );
  }
  if (buckets.policy.length > 0) {
    return build("policy", buckets.policy, input.now);
  }
  for (const cause of environmentOrder) {
    const evidence = buckets.environment.get(cause);
    if (evidence && evidence.length > 0) {
      return build(cause, evidence, input.now, fallbackFacts);
    }
  }
  if (buckets.quota.length > 0) {
    return build("quota", buckets.quota, input.now, fallbackFacts);
  }
  if (buckets.harness.length > 0) {
    const cause = buckets.harness.some(
      (entry) =>
        entry.type === "context-reason" ||
        entry.type === "context.packaging_failed" ||
        (entry.type === "reassignment-reason" &&
          entry.value === "context-unavailable"),
    )
      ? "context"
      : buckets.harness.some((entry) => entry.value === "timeout")
        ? "timeout"
        : "harness";
    return build(cause, buckets.harness, input.now, fallbackFacts);
  }
  if (buckets.verification.length > 0) {
    return build(
      "verification",
      buckets.verification,
      input.now,
      fallbackFacts,
    );
  }
  const fallbackEvidence: FailureEvidence[] = [
    {
      source: "run-status",
      type: "failure-status",
      value: input.status,
    },
  ];
  return build("functional", fallbackEvidence, input.now, fallbackFacts);
}

export function failureClassificationFromResult(
  result: unknown,
): RunFailureClassification | null {
  if (!isPlainObject(result)) return null;
  const failure = result.failure;
  if (!isPlainObject(failure)) return null;
  if (
    typeof failure.category !== "string" ||
    !(FAILURE_CATEGORIES as readonly string[]).includes(failure.category)
  )
    return null;
  if (
    typeof failure.cause !== "string" ||
    !(FAILURE_CAUSES as readonly string[]).includes(failure.cause)
  )
    return null;
  if (
    typeof failure.functionalRegression !== "boolean" ||
    typeof failure.retryable !== "boolean" ||
    typeof failure.classifiedAt !== "string" ||
    !Array.isArray(failure.evidence)
  )
    return null;
  const fallback = failure.fallback;
  if (fallback !== null) {
    if (
      !isPlainObject(fallback) ||
      typeof fallback.dimension !== "string" ||
      !["runner", "provider", "model", "harness", "none"].includes(
        fallback.dimension,
      ) ||
      typeof fallback.reason !== "string"
    )
      return null;
  }
  const evidence: FailureEvidence[] = [];
  for (const entry of failure.evidence) {
    if (
      !isPlainObject(entry) ||
      typeof entry.source !== "string" ||
      !(FAILURE_EVIDENCE_SOURCES as readonly string[]).includes(entry.source) ||
      typeof entry.type !== "string" ||
      entry.type.length === 0 ||
      entry.type.length > 128 ||
      typeof entry.value !== "string" ||
      entry.value.length === 0 ||
      entry.value.length > 256 ||
      (entry.at !== undefined && typeof entry.at !== "string")
    )
      return null;
    evidence.push({
      source: entry.source as FailureEvidenceSource,
      type: entry.type,
      value: entry.value,
      ...(typeof entry.at === "string" ? { at: entry.at } : {}),
    });
  }
  const cause = failure.cause as FailureCause;
  let fallbackTaxonomy: FallbackClassification;
  if (failure.fallbackTaxonomy !== undefined) {
    const parsed = fallbackClassificationFromValue(failure.fallbackTaxonomy);
    if (!parsed) return null;
    fallbackTaxonomy = parsed;
  } else {
    fallbackTaxonomy = fallbackClassificationForCause(
      fallbackCauseForFailure(cause),
      { now: failure.classifiedAt },
    );
  }
  return {
    category: failure.category as FailureCategory,
    cause,
    functionalRegression: failure.functionalRegression,
    retryable: failure.retryable,
    fallback:
      fallback === null
        ? null
        : {
            dimension: fallback.dimension as FailureFallbackDimension,
            reason: fallback.reason as string,
          },
    fallbackTaxonomy,
    evidence,
    classifiedAt: failure.classifiedAt,
  };
}

export function summarizeFailureMetrics(
  entries: readonly Pick<
    RunFailureClassification,
    "category" | "cause" | "retryable"
  >[],
): FailureMetrics {
  const byCategory: Record<FailureCategory, number> = {
    environment: 0,
    quota: 0,
    harness: 0,
    authorization: 0,
    functional: 0,
  };
  const byCause: Record<string, number> = {};
  let retryable = 0;
  let total = 0;
  for (const entry of entries) {
    if (!(FAILURE_CATEGORIES as readonly string[]).includes(entry.category))
      continue;
    byCategory[entry.category] += 1;
    total += 1;
    byCause[entry.cause] = (byCause[entry.cause] ?? 0) + 1;
    if (entry.retryable) retryable += 1;
  }
  return {
    total,
    byCategory,
    byCause,
    environmentFailures: byCategory.environment,
    functionalRegressions: byCategory.functional,
    retryable,
  };
}

export function formatFailureMetrics(metrics: FailureMetrics): string {
  return [
    `Falhas: total=${metrics.total}`,
    `ambiente=${metrics.byCategory.environment}`,
    `cota=${metrics.byCategory.quota}`,
    `harness=${metrics.byCategory.harness}`,
    `autorização=${metrics.byCategory.authorization}`,
    `funcionais=${metrics.byCategory.functional}`,
    `regressões funcionais=${metrics.functionalRegressions}`,
    `retryáveis=${metrics.retryable}`,
  ].join(" · ");
}

export function formatFailureClassification(
  failure: RunFailureClassification,
): string {
  const fallback = failure.fallback
    ? `fallback ${failure.fallback.dimension}`
    : "sem fallback";
  return `${failure.category} (${failure.cause}) · ${
    failure.retryable ? "retry recomendado" : "sem retry"
  } · ${fallback} · ${
    failure.functionalRegression
      ? "regressão funcional"
      : "sem regressão funcional"
  }`;
}
