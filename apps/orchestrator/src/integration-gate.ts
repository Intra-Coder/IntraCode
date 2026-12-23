import {
  type ProofReadinessDecision,
  WRITE_TASKS,
} from "@software-factory/core";
import type {
  FactoryStore,
  ProjectRecord,
  ProofRecord,
  RunRecord,
  RunReviewRecord,
  RunValidationRecord,
} from "@software-factory/store";
import { acceptanceReviewFacts } from "./acceptance";
import { evaluateRunProofReadiness } from "./proofs";
import { intentionsProven } from "./qa";
import type { SelfMaintenanceState } from "./self-maintenance";
import { validationFacts } from "./validations";

/**
 * Whether a delivery may enter the branch now. The operation asks it before it
 * acts, and the decisions center asks it to say what already waits for a person.
 */
export async function evaluateIntegrationGate(
  store: FactoryStore,
  input: {
    run: RunRecord;
    project: ProjectRecord;
    /** Already joined with the proofs of the review and of the validation. */
    proofs: readonly ProofRecord[];
    publication: { commitSha?: unknown } | null;
    linkedReview: RunReviewRecord | null;
    validation: RunValidationRecord | null;
    selfMaintenance: SelfMaintenanceState;
  },
): Promise<ProofReadinessDecision> {
  const { run, project, selfMaintenance } = input;
  const writes = WRITE_TASKS.includes(run.task);
  let gate = evaluateRunProofReadiness({
    run,
    project,
    proofs: input.proofs,
    publication: input.publication,
    mode: "integration",
    review: acceptanceReviewFacts(input.linkedReview),
    validation: validationFacts(input.validation),
    requireReviewProof: writes,
  });
  const refuse = (reasons: string[], requiredAction: string) => {
    gate = {
      ...gate,
      allowed: false,
      reasons: reasons as typeof gate.reasons,
      requiredAction: requiredAction as typeof gate.requiredAction,
      error: `integration refused: ${reasons.join(", ")}; required action: ${requiredAction}`,
    };
  };
  if (run.status !== "succeeded")
    refuse(
      [...new Set(["run-not-succeeded", ...gate.reasons])],
      "new-execution",
    );
  if (selfMaintenance.required && !selfMaintenance.allowed)
    refuse(
      [...new Set([...gate.reasons, ...selfMaintenance.reasons])],
      selfMaintenance.humanApproval.status !== "approved"
        ? "human-approval"
        : (gate.requiredAction ??
            selfMaintenance.requiredAction ??
            "new-execution"),
    );
  if (
    writes &&
    !(await intentionsProven(store, project.policy, {
      runId: run.id,
      commit: gate.expectedEvaluatedCommit ?? null,
    }))
  )
    refuse(
      [...gate.reasons, "intention-not-proven"],
      gate.requiredAction ?? "qa-assessment",
    );
  return gate;
}
