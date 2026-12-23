import {
  isPlainObject,
  RUN_CONTEXT_CLEANUP_STATES,
  RUN_CONTEXT_DELIVERY_STATES,
  RUN_CONTEXT_REQUIRED_ARTIFACTS,
  type RunContextArtifact,
  type RunContextCleanup,
  type RunContextCleanupState,
  type RunContextDelivery,
  type RunContextDeliveryProof,
  type RunContextDeliveryState,
} from "./context";
import {
  isActiveRunStatus,
  type RunStatus,
} from "./types";

export interface RunContextProjectionRun {
  status: RunStatus;
  result: Record<string, unknown> | null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export function deriveRunContextDelivery(
  run: RunContextProjectionRun,
  verifiedArtifacts: readonly RunContextArtifact[],
): RunContextDelivery {
  const result = isPlainObject(run.result) ? run.result : {};
  const delivery = isPlainObject(result.delivery) ? result.delivery : null;
  const proofRaw =
    delivery && isPlainObject(delivery.proof) ? delivery.proof : null;
  let proof: RunContextDeliveryProof | null = proofRaw
    ? {
        artifactPersisted: proofRaw.artifactPersisted === true,
        changesPresent: proofRaw.changesPresent === true,
        commitPersisted: proofRaw.commitPersisted === true,
        bundlePersisted: proofRaw.bundlePersisted === true,
      }
    : null;
  const rawState =
    delivery && typeof delivery.state === "string" ? delivery.state : null;
  let state: RunContextDeliveryState;
  if (
    rawState &&
    RUN_CONTEXT_DELIVERY_STATES.includes(rawState as RunContextDeliveryState)
  ) {
    state = rawState as RunContextDeliveryState;
  } else if (isActiveRunStatus(run.status)) {
    state = "pending";
  } else if (run.status === "blocked") {
    state = "blocked";
  } else if (
    run.status === "failed" ||
    run.status === "cancelled" ||
    run.status === "expired"
  ) {
    state = "failed";
  } else if (run.status === "succeeded") {
    const kinds = new Set(verifiedArtifacts.map((artifact) => artifact.kind));
    state =
      kinds.has("report") && kinds.has("run-summary")
        ? "persisted"
        : "incomplete";
    if (!proof && state === "persisted") {
      proof = {
        artifactPersisted: true,
        changesPresent: false,
        commitPersisted: false,
        bundlePersisted: false,
      };
    }
  } else {
    state = "unknown";
  }
  return {
    state,
    proof,
    requiredArtifacts: [...RUN_CONTEXT_REQUIRED_ARTIFACTS],
  };
}

export function deriveRunContextCleanup(
  run: RunContextProjectionRun,
): RunContextCleanup {
  const result = isPlainObject(run.result) ? run.result : {};
  const cleanup = isPlainObject(result.cleanup) ? result.cleanup : null;
  if (!cleanup) {
    return {
      state: isActiveRunStatus(run.status) ? "pending" : "unknown",
      worktreeRemoved: null,
      reasons: [],
      resourcesRemoved: [],
      resourcesPreserved: [],
      recoveryReferences: [],
    };
  }
  const reasons = stringList(cleanup.reasons);
  const worktreeRemoved =
    typeof cleanup.worktreeRemoved === "boolean"
      ? cleanup.worktreeRemoved
      : null;
  const allowed =
    typeof cleanup.allowed === "boolean" ? cleanup.allowed : null;
  const state: RunContextCleanupState =
    worktreeRemoved === true
      ? "cleaned"
      : allowed === false
        ? "deferred"
        : reasons.length > 0
          ? "blocked"
          : "unknown";
  return {
    state,
    worktreeRemoved,
    reasons,
    resourcesRemoved: stringList(cleanup.resourcesRemoved),
    resourcesPreserved: stringList(cleanup.resourcesPreserved),
    recoveryReferences: stringList(cleanup.recoveryReferences),
  };
}
