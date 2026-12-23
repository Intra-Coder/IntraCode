import {
  evaluateCapacity,
  resolveAdmissionRequest,
  type CapacityAssessment,
  type CapacityPolicy,
  type CapacityRequest,
  type RunnerSnapshot,
  type RunRequirements,
} from "@software-factory/core";

export interface RunnerAdmissionRun {
  requirements: RunRequirements;
  selection?: unknown;
}

/**
 * Local Runner admission uses the same recalibrated estimate persisted by the
 * Orchestrator (`runs.selection.estimate.estimated`) so both authorities
 * agree on the demand being evaluated.
 */
export function evaluateRunAdmission(
  snapshot: RunnerSnapshot,
  margins: CapacityPolicy,
  run: RunnerAdmissionRun,
): { request: CapacityRequest; assessment: CapacityAssessment } {
  const request = resolveAdmissionRequest(run.requirements, run.selection);
  return {
    request,
    assessment: evaluateCapacity(snapshot, margins, request, {
      previousStage: snapshot.stage,
    }),
  };
}
