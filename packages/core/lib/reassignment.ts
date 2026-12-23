import type {
  OrphanReassignmentDecision,
  OrphanReassignmentInput,
  ReassignmentPolicy,
  RunnerManifestReport,
} from "./types";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const DEFAULT_REASSIGNMENT_POLICY: ReassignmentPolicy = {
  enabled: false,
  maxReassignments: null,
};

export function validateReassignmentPolicy(
  policy: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  if (!isPlainObject(policy)) return ["project policy must be an object"];
  if (!("reassignment" in policy)) return errors;
  const raw = policy.reassignment;
  if (!isPlainObject(raw)) {
    return ["reassignment must be an object with enabled and optional maxReassignments"];
  }
  for (const key of Object.keys(raw)) {
    if (key !== "enabled" && key !== "maxReassignments")
      errors.push(`reassignment has unknown key ${key}`);
  }
  if ("enabled" in raw && typeof raw.enabled !== "boolean")
    errors.push("reassignment.enabled must be a boolean");
  if ("maxReassignments" in raw && raw.maxReassignments !== null) {
    const value = raw.maxReassignments;
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 1
    )
      errors.push("reassignment.maxReassignments must be a positive integer");
  }
  return errors;
}

export function resolveReassignmentPolicy(
  policy: Record<string, unknown>,
): ReassignmentPolicy {
  if (!isPlainObject(policy) || validateReassignmentPolicy(policy).length > 0)
    return { ...DEFAULT_REASSIGNMENT_POLICY };
  const raw = policy.reassignment;
  if (!isPlainObject(raw)) return { ...DEFAULT_REASSIGNMENT_POLICY };
  const enabled = raw.enabled === true;
  const maxReassignments =
    typeof raw.maxReassignments === "number" &&
    Number.isSafeInteger(raw.maxReassignments) &&
    raw.maxReassignments >= 1
      ? raw.maxReassignments
      : null;
  return { enabled, maxReassignments };
}

/**
 * Reconciled manifest facts show unpersisted local work when the old holder
 * reported a worktree, a recovery copy, a local outcome, or a phase beyond
 * allocation/running without Orchestrator-persisted delivery. Absence of a
 * report is not treated as proof of work; the decision only consumes facts the
 * Runner reported and the Orchestrator reconciles.
 */
export function manifestReportShowsUnpersistedWork(
  report: RunnerManifestReport | null | undefined,
): boolean {
  if (!report) return false;
  if (report.recoveryChecksum !== null) return true;
  if (report.outcomeStatus !== null) return true;
  if (report.worktreePresent) return true;
  if (report.phase !== "allocated" && report.phase !== "running") return true;
  if (report.deliveryPersisted) return true;
  return false;
}

export function evaluateOrphanReassignment(
  input: OrphanReassignmentInput,
): OrphanReassignmentDecision {
  const { run } = input;
  if (run.status !== "assigned" && run.status !== "running")
    return { action: "skip", reason: "run-not-active" };
  const policy = resolveReassignmentPolicy(input.policy);
  if (!policy.enabled) return { action: "skip", reason: "policy-disabled" };
  if (!input.holderLostReason)
    return { action: "skip", reason: "holder-not-lost" };
  if (input.hasPersistedDelivery === true)
    return { action: "skip", reason: "delivery-persisted" };
  const count = run.reassignmentsCount ?? 0;
  if (policy.maxReassignments !== null && count >= policy.maxReassignments) {
    return {
      action: "block",
      reason: "reassignment-limit",
      error:
        "reassignment blocked: reassignment limit reached; preserved for recovery",
    };
  }
  if (
    !input.context.available ||
    typeof input.context.checksum !== "string" ||
    input.context.checksum.length === 0
  ) {
    const contextReason =
      typeof input.context.reason === "string" && input.context.reason
        ? input.context.reason
        : "unavailable";
    return {
      action: "block",
      reason: "context-unavailable",
      contextReason,
      error:
        "reassignment blocked: persisted run context unavailable; preserved for recovery",
    };
  }
  if (manifestReportShowsUnpersistedWork(input.manifestReport)) {
    return {
      action: "block",
      reason: "unpersisted-work",
      error:
        "reassignment blocked: unpersisted local work; preserved for recovery",
    };
  }
  return {
    action: "reassign",
    reason: input.holderLostReason,
    contextChecksum: input.context.checksum,
    previousRunnerId: run.assignedRunner,
    previousFencingToken: run.fencingToken,
  };
}
