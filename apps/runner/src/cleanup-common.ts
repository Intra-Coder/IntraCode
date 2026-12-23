import {
  evaluateCleanup,
  evaluateCleanupEligibility,
  type CleanupCandidate,
  type CleanupDecision,
  type CleanupEligibility,
  type CleanupEvaluationOptions,
  type CleanupPolicy,
  type CleanupTrigger,
  type DeliveryProof,
  type ResourceEntry,
  type ResourceKind,
} from "@software-factory/core";
import { processDisplayName, unique } from "./ownership";
import type {
  CleanupResourceOutcome,
  RunManifest,
} from "./runtime";

export const TERMINAL_OUTCOMES = new Set(["removed", "preserved", "absent"]);

export interface CleanupRunOptions {
  trigger?: CleanupTrigger;
  policy?: CleanupPolicy;
  now?: Date | string;
  excessCacheKeys?: ReadonlySet<string>;
  observeDatabases?: boolean;
}

export function cleanupEvaluationOptions(
  m: RunManifest,
  kind: ResourceKind,
  id: string,
  options: CleanupRunOptions,
): CleanupEvaluationOptions {
  const cacheExcess =
    kind === "cache" &&
    options.excessCacheKeys?.has(`${m.runId}:${id}`) === true;
  return {
    trigger: options.trigger ?? "run-end",
    policy: options.policy,
    now: options.now,
    cacheExcess,
  };
}

export function baseOutcome(
  entry: Partial<ResourceEntry>,
  id: string,
  kind: ResourceKind,
): Pick<
  CleanupResourceOutcome,
  "id" | "kind" | "path" | "name" | "recordedAt"
> {
  const rawName =
    kind === "process" && entry.proof?.type === "process"
      ? entry.proof.identity.command
      : entry.name;
  const processBacked =
    kind === "process" || kind === "browser" || kind === "local-service";
  const name =
    typeof rawName === "string" && rawName
      ? processBacked
        ? processDisplayName(rawName)
        : rawName
      : undefined;
  return {
    id,
    kind,
    ...(typeof entry.path === "string" && entry.path
      ? { path: entry.path }
      : {}),
    ...(name ? { name } : {}),
    recordedAt: new Date().toISOString(),
  };
}

export function makeOutcome(
  entry: Partial<ResourceEntry>,
  id: string,
  kind: ResourceKind,
  outcome: CleanupResourceOutcome["outcome"],
  reasons: string[],
  freedBytes: number,
  extra: { recovery?: CleanupResourceOutcome["recovery"] } = {},
): CleanupResourceOutcome {
  return {
    ...baseOutcome(entry, id, kind),
    outcome,
    reasons: unique(reasons),
    freedBytes: Math.max(0, freedBytes),
    ...extra,
  };
}

export function sameOutcome(
  left: CleanupResourceOutcome,
  right: CleanupResourceOutcome,
): boolean {
  return (
    left.id === right.id &&
    left.kind === right.kind &&
    left.outcome === right.outcome &&
    left.freedBytes === right.freedBytes &&
    JSON.stringify(left.reasons) === JSON.stringify(right.reasons) &&
    JSON.stringify(left.recovery ?? null) ===
      JSON.stringify(right.recovery ?? null)
  );
}

export interface CandidateEvaluation {
  candidate: CleanupCandidate;
  decision: CleanupDecision;
  eligibility?: CleanupEligibility;
}

/**
 * Builds the shared cleanup candidate and evaluates eligibility once, passing
 * the result into `evaluateCleanup` instead of recomputing it there.
 */
export function evaluateCandidate(
  m: RunManifest,
  entry: Partial<ResourceEntry>,
  kind: ResourceKind,
  resourcePath: string,
  activeConsumers: number,
  proof: DeliveryProof,
  options: CleanupEvaluationOptions,
  identityMatches?: boolean,
): CandidateEvaluation {
  const candidate: CleanupCandidate = {
    path: resourcePath,
    runId: m.runId,
    owner: "factory",
    kind,
    activeConsumers,
    ...(identityMatches === undefined ? {} : { identityMatches }),
    ...(typeof entry.createdAt === "string"
      ? { createdAt: entry.createdAt }
      : {}),
  };
  const eligibility = options.policy
    ? evaluateCleanupEligibility(
        {
          kind,
          ...(typeof entry.createdAt === "string"
            ? { createdAt: entry.createdAt }
            : {}),
        },
        options.policy,
        {
          trigger: options.trigger,
          now: options.now,
          cacheExcess: options.cacheExcess,
        },
      )
    : undefined;
  const decision = evaluateCleanup(candidate, proof, {
    ...options,
    eligibility,
  });
  return { candidate, decision, eligibility };
}
