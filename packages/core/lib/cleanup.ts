import { evaluateCleanupEligibility } from "./policy";
import {
  RESOURCE_KIND_METADATA,
  type CleanupCandidate,
  type CleanupDecision,
  type CleanupEvaluationOptions,
  type DeliveryProof,
} from "./types";

const NEVER_CLEAN_PREFIXES = ["/Users/", "/home/", "/System/", "/etc/"];

export interface CleanupGuardInput {
  owner: "factory" | "unknown";
  runId?: string | null;
  activeConsumers: number;
  shared?: boolean;
  path?: string | null;
  refuseBroadProtectedPath?: boolean;
  identityMatches?: boolean;
  refuseDivergedIdentity?: boolean;
}

/**
 * Shared ownership, consumer, shared-resource and persistence proofs used by
 * both local resource cleanup and retention cleanup. Expiry never replaces a
 * guard.
 */
export function cleanupGuardReasons(
  input: CleanupGuardInput,
  proof: DeliveryProof,
): string[] {
  const reasons: string[] = [];
  if (input.owner !== "factory") {
    reasons.push("ownership is not proven");
  }
  if (input.shared === true) {
    reasons.push("shared resource is never removed");
  }
  if (!input.runId) {
    reasons.push("resource has no run identity");
  }
  if (!Number.isFinite(input.activeConsumers)) {
    reasons.push("active consumer inspection inconclusive");
  } else if (input.activeConsumers < 0) {
    reasons.push("active consumer inspection inconclusive");
  } else if (input.activeConsumers !== 0) {
    reasons.push(
      `resource still has ${input.activeConsumers} active consumer(s)`,
    );
  }
  if (
    input.refuseBroadProtectedPath &&
    typeof input.path === "string" &&
    NEVER_CLEAN_PREFIXES.some(
      (prefix) => input.path === prefix || input.path === prefix.slice(0, -1),
    )
  ) {
    reasons.push("refusing broad protected path");
  }
  if (input.refuseDivergedIdentity && input.identityMatches === false) {
    reasons.push("process identity diverged; refusing to terminate");
  }
  if (proof.changesPresent !== false) {
    reasons.push(
      "work contains unpersisted changes; preserve for manual recovery",
    );
  }
  if (!proof.artifactPersisted) {
    reasons.push("delivery has no verified artifact");
  }
  return reasons;
}

/**
 * A resource may be discarded only when IntraCode can prove ownership,
 * absence of active consumers, and preservation of anything worth keeping.
 * TTL/cache-budget eligibility never replaces any of those proofs.
 */
export function evaluateCleanup(
  candidate: CleanupCandidate,
  proof: DeliveryProof,
  options: CleanupEvaluationOptions = {},
): CleanupDecision {
  const metadata = RESOURCE_KIND_METADATA[candidate.kind];
  const reasons = cleanupGuardReasons(
    {
      owner: candidate.owner,
      runId: candidate.runId,
      activeConsumers: candidate.activeConsumers,
      path: candidate.path,
      refuseBroadProtectedPath: metadata?.pathBacked === true,
      identityMatches: candidate.identityMatches,
      refuseDivergedIdentity: metadata?.processBacked === true,
    },
    proof,
  );

  if (options.policy) {
    const eligibility =
      options.eligibility ??
      evaluateCleanupEligibility(candidate, options.policy, {
        trigger: options.trigger,
        now: options.now,
        cacheExcess: options.cacheExcess,
      });
    reasons.push(...eligibility.reasons);
  }

  return { allowed: reasons.length === 0, reasons };
}

export function deliveryIsPersisted(proof: DeliveryProof): boolean {
  return proof.artifactPersisted === true && proof.changesPresent === false;
}
