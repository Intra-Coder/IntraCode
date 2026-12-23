import type { ModelCandidate } from "./types";
import { validateCapacityReservationTtlPolicy } from "./capacity-reservations";
import { validateQueuePriorityPolicy } from "./queue-priority";
import { validateReassignmentPolicy } from "./reassignment";
import { validateResourceTtlPolicy } from "./resources";
import { validateRetentionPolicy } from "./retention";
import { parseBrowsePolicy } from "./browse-policy";
import { validateSelectionPolicy } from "./selection";
import { parseSkillPolicy } from "./skills";

export function modelSpec(m: ModelCandidate) {
  return `${m.provider}/${m.model}#${m.effort}`;
}

export function eligibleModels(
  tier: keyof typeof DEFAULT_MODEL_CHAINS,
  available: string[],
  policy: Record<string, unknown>,
) {
  const {
    allowedModels,
    maxAttempts = 2,
    autonomy,
    sharedResourceTtlMs,
    sharedResourceTtlByScopeMs,
    capacityReservationTtlMs,
    allowedRunnerKinds: _allowedRunnerKinds,
    allowedRunnerProfiles: _allowedRunnerProfiles,
    allowedSandboxes: _allowedSandboxes,
    browse: _browse,
    preferredRunnerProfiles: _preferredRunnerProfiles,
    maxConcurrentRuns: _maxConcurrentRuns,
    allowedChangeNatures: _allowedChangeNatures,
    verificationCommands: _verificationCommands,
    maxReworkAttempts: _maxReworkAttempts,
    reassignment: _reassignment,
    reviewQueueThreshold: _reviewQueueThreshold,
    implementationPauseMode: _implementationPauseMode,
    retention: _retention,
    allowForcePush: _allowForcePush,
    selfMaintenance: _selfMaintenance,
    ...unsupported
  } = policy;
  const ttlPolicy: Record<string, unknown> = {};
  if (sharedResourceTtlMs !== undefined)
    ttlPolicy.sharedResourceTtlMs = sharedResourceTtlMs;
  if (sharedResourceTtlByScopeMs !== undefined)
    ttlPolicy.sharedResourceTtlByScopeMs = sharedResourceTtlByScopeMs;
  const capacityPolicy: Record<string, unknown> = {};
  if (capacityReservationTtlMs !== undefined)
    capacityPolicy.capacityReservationTtlMs = capacityReservationTtlMs;
  if (
    Object.keys(unsupported).length ||
    validateResourceTtlPolicy(ttlPolicy).length ||
    validateCapacityReservationTtlPolicy(capacityPolicy).length ||
    validateSelectionPolicy(policy).length ||
    !parseBrowsePolicy(policy).ok ||
    !parseSkillPolicy(policy).ok ||
    validateQueuePriorityPolicy(policy).length ||
    validateReassignmentPolicy(policy).length ||
    validateRetentionPolicy(policy).length ||
    ("allowForcePush" in policy && typeof policy.allowForcePush !== "boolean") ||
    !Array.isArray(allowedModels) ||
    !allowedModels.every((x) => typeof x === "string") ||
    typeof maxAttempts !== "number" ||
    !Number.isSafeInteger(maxAttempts) ||
    maxAttempts < 1
  )
    return [];
  return candidateChain(tier, available)
    .filter((m) => allowedModels.includes(modelSpec(m)))
    .slice(0, maxAttempts);
}

export const DEFAULT_MODEL_CHAINS: Record<
  "economy" | "standard" | "premium",
  ModelCandidate[]
> = {
  economy: [
    {
      harness: "opencode",
      provider: "opencode-go",
      model: "deepseek-v4.1-flash-fast",
      effort: "low",
    },
    {
      harness: "opencode",
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      effort: "low",
    },
  ],
  standard: [
    {
      harness: "opencode",
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      effort: "medium",
    },
    {
      harness: "opencode",
      provider: "opencode-go",
      model: "gpt-6-luna",
      effort: "medium",
    },
  ],
  premium: [
    {
      harness: "opencode",
      provider: "opencode-go",
      model: "gpt-6-luna",
      effort: "high",
    },
    {
      harness: "opencode",
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      effort: "high",
    },
  ],
};

export function candidateChain(
  tier: "economy" | "standard" | "premium",
  availableModels: string[],
  chains: Record<string, ModelCandidate[]> = DEFAULT_MODEL_CHAINS,
): ModelCandidate[] {
  const available = new Set(availableModels);
  return (chains[tier] ?? []).filter((candidate) =>
    available.has(`${candidate.provider}/${candidate.model}`),
  );
}

export function selectCandidate(
  tier: "economy" | "standard" | "premium",
  availableModels: string[],
  chains: Record<string, ModelCandidate[]> = DEFAULT_MODEL_CHAINS,
): ModelCandidate | null {
  return candidateChain(tier, availableModels, chains)[0] ?? null;
}
