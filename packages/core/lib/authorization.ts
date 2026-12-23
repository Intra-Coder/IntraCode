import {
  normalizeBranchName,
  resolveAutonomyLevel,
  type ChangeNature,
} from "./autonomy";
import type {
  CodeRestorationProof,
  CodeRestorationRefusalReason,
} from "./restoration";
import {
  evaluateRunResourceAuthority,
  normalizeSharedResources,
} from "./resources";
import type { WriteOrigin } from "./clean-base";
import type { SharedResourceReservation, TaskKind } from "./types";

export const PILOT_VERSION = "0.2.0";

const MINIMUM_AUTONOMY: Record<TaskKind, number> = {
  explore: 0,
  qa: 0,
  decompose: 0,
  retro: 0,
  dispatch: 0,
  implement: 1,
  ratchet: 1,
  "automated-review": 2,
  rework: 2,
  "integration-validation": 2,
};

export function minimumAutonomyForTask(task: TaskKind): number {
  return MINIMUM_AUTONOMY[task];
}

export const WRITE_TASKS: readonly TaskKind[] = ["implement", "ratchet", "rework"];

export type TaskChangeNature = "read" | "write";

export function taskChangeNature(task: TaskKind): TaskChangeNature {
  return WRITE_TASKS.includes(task) ? "write" : "read";
}

export interface AuthorizationCheck {
  ok: boolean;
  reason: string | null;
}

export interface RestorationAuthorizationCheck extends AuthorizationCheck {
  required: boolean;
  proof: CodeRestorationProof | null;
}

export interface ResourcesAuthorizationCheck extends AuthorizationCheck {
  required: boolean;
  requiredKeys: string[];
  missing: string[];
}

export interface TaskAuthorization {
  authorized: boolean;
  task: TaskKind;
  changeNature: TaskChangeNature;
  checks: {
    policy: AuthorizationCheck;
    branch: AuthorizationCheck;
    changeNature: AuthorizationCheck;
    restoration: RestorationAuthorizationCheck;
    resources: ResourcesAuthorizationCheck;
  };
  reasons: string[];
}

export interface TaskAuthorizationInput {
  task: TaskKind;
  policy: Record<string, unknown>;
  base: string;
  /**
   * Restoration proof alone, or the resolved origin of a write Run. With an
   * origin, `allowPendingCleanBase` lets a claim proceed until the assigned
   * Runner attests the base; permits never set it.
   */
  restoration?: CodeRestorationProof | null;
  origin?: WriteOrigin | null;
  allowPendingCleanBase?: boolean;
  sharedResources?: readonly string[];
  reservations?: readonly SharedResourceReservation[];
  runId?: string;
  now?: Date | string;
}

function policyCheck(
  task: TaskKind,
  policy: Record<string, unknown>,
  base: string,
  nature: ChangeNature,
): AuthorizationCheck {
  const resolved = resolveAutonomyLevel(policy, {
    branch: base,
    changeNature: nature,
  });
  const allowed =
    resolved.valid &&
    resolved.level >= minimumAutonomyForTask(task) &&
    resolved.level <= 4;
  return allowed
    ? { ok: true, reason: null }
    : { ok: false, reason: "insufficient autonomy" };
}

function branchCheck(base: string): AuthorizationCheck {
  return normalizeBranchName(base) === "dev"
    ? { ok: true, reason: null }
    : { ok: false, reason: "local pilot only permits dev" };
}

function changeNatureCheck(
  nature: TaskChangeNature,
  policy: Record<string, unknown>,
): AuthorizationCheck {
  const allowedNatures = policy.allowedChangeNatures;
  if (allowedNatures !== undefined) {
    if (
      !Array.isArray(allowedNatures) ||
      allowedNatures.length === 0 ||
      !allowedNatures.every((value) => typeof value === "string")
    )
      return { ok: false, reason: "invalid allowedChangeNatures policy" };
    if (!allowedNatures.includes(nature))
      return { ok: false, reason: "change nature not allowed" };
  }
  return { ok: true, reason: null };
}

function restorationCheck(
  nature: TaskChangeNature,
  proof: CodeRestorationProof | null,
): RestorationAuthorizationCheck {
  if (nature === "read") {
    return { ok: true, reason: null, required: false, proof };
  }
  const reasons: CodeRestorationRefusalReason[] =
    proof && proof.reasons.length > 0 ? proof.reasons : ["missing"];
  if (
    proof &&
    proof.verified &&
    proof.status === "verified" &&
    proof.reasons.length === 0
  ) {
    return { ok: true, reason: null, required: true, proof };
  }
  return {
    ok: false,
    reason: `code restoration proof ${reasons.join(", ")}`,
    required: true,
    proof,
  };
}

function cleanBaseCheck(
  origin: Extract<WriteOrigin, { kind: "clean-base" }>,
  allowPending: boolean,
): RestorationAuthorizationCheck {
  const pending = origin.reason === "missing" || origin.reason === "stale";
  const ok = origin.proof !== null || (allowPending && pending);
  return {
    ok,
    reason: ok ? null : `clean base proof ${origin.reason ?? "missing"}`,
    required: true,
    proof: null,
  };
}

function resourcesCheck(
  sharedResources: readonly string[] | undefined,
  reservations: readonly SharedResourceReservation[] | undefined,
  runId: string | undefined,
  now: Date | string | undefined,
): ResourcesAuthorizationCheck {
  if (!sharedResources || sharedResources.length === 0) {
    return {
      ok: true,
      reason: null,
      required: false,
      requiredKeys: [],
      missing: [],
    };
  }
  const normalized = normalizeSharedResources(sharedResources);
  if (normalized.errors.length > 0) {
    return {
      ok: false,
      reason: normalized.errors.join("; "),
      required: true,
      requiredKeys: [],
      missing: [],
    };
  }
  if (normalized.keys.length === 0) {
    return {
      ok: true,
      reason: null,
      required: false,
      requiredKeys: [],
      missing: [],
    };
  }
  const authority = evaluateRunResourceAuthority(
    normalized.keys,
    reservations ?? [],
    { runId, now },
  );
  if (authority.authorized) {
    return {
      ok: true,
      reason: null,
      required: true,
      requiredKeys: normalized.keys,
      missing: [],
    };
  }
  return {
    ok: false,
    reason: `shared resource reservation missing: ${authority.missing.join(", ")}`,
    required: true,
    requiredKeys: normalized.keys,
    missing: authority.missing,
  };
}

/**
 * Evaluates policy/autonomy, branch, change nature, code restoration proof and
 * shared resource reservations as independent checks. The caller decides the
 * effect from the combined result; Tasks execute only when every check passes.
 */
export function evaluateTaskAuthorization(
  input: TaskAuthorizationInput,
): TaskAuthorization {
  const nature = taskChangeNature(input.task);
  const origin = nature === "write" ? (input.origin ?? null) : null;
  const restoration =
    origin?.kind === "restoration" ? origin.proof : (input.restoration ?? null);
  const checks = {
    policy: policyCheck(input.task, input.policy, input.base, nature),
    branch: branchCheck(input.base),
    changeNature: changeNatureCheck(nature, input.policy),
    restoration:
      origin?.kind === "clean-base"
        ? cleanBaseCheck(origin, input.allowPendingCleanBase === true)
        : restorationCheck(nature, restoration),
    resources: resourcesCheck(
      input.sharedResources,
      input.reservations,
      input.runId,
      input.now,
    ),
  };
  const reasons = [
    checks.policy.reason,
    checks.branch.reason,
    checks.changeNature.reason,
    checks.restoration.reason,
    checks.resources.reason,
  ].filter((reason): reason is string => reason !== null);
  return {
    authorized: reasons.length === 0,
    task: input.task,
    changeNature: nature,
    checks,
    reasons,
  };
}

/**
 * Legacy string contract: returns null when authorized, or the joined denial
 * reasons otherwise. Delegates to `evaluateTaskAuthorization`.
 */
export function authorize(
  task: TaskKind,
  policy: Record<string, unknown>,
  base: string,
  restoration: CodeRestorationProof | null = null,
): string | null {
  const result = evaluateTaskAuthorization({
    task,
    policy,
    base,
    restoration,
  });
  return result.authorized ? null : result.reasons.join("; ");
}
