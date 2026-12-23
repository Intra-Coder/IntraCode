import type { PoolClient, QueryResultRow } from "pg";
import { isPlainObject } from "@software-factory/core";
import {
  recordReviewOutcomeInTransaction,
  recordReviewRejectionInTransaction,
  recordReviewRunFailureInTransaction,
  type StoredReviewValidation,
} from "./reviews";
import {
  recordPreparedReworkDecisionInTransaction,
  recordReworkRunOutcomeInTransaction,
  type PreparedReworkDecision,
} from "./reworks";
import {
  recordValidationOutcomeInTransaction,
  recordValidationRejectionInTransaction,
  recordValidationRunFailureInTransaction,
  type StoredValidationValidation,
} from "./validations";
import {
  recordScheduledVisualReviewInvalidInTransaction,
  recordVisualReviewOutcomeInTransaction,
  recordVisualReviewRejectionInTransaction,
  recordVisualReviewRunFailureInTransaction,
} from "./visual-reviews";

/**
 * Applies the review and Rework bookkeeping that must remain atomic with every
 * terminal Run transition, regardless of whether the transition came from a
 * Runner status update or from an Orchestrator-side block/reconciliation.
 */
export async function applyReviewAndReworkOutcomesInTransaction(
  client: PoolClient,
  runRow: QueryResultRow | Record<string, unknown>,
  input: {
    status: string;
    result?: Record<string, unknown> | null;
    reviewValidation?: StoredReviewValidation | null;
    reworkDecision?: PreparedReworkDecision | null;
    validationValidation?: StoredValidationValidation | null;
    failure?: unknown;
  },
): Promise<void> {
  const task = String(runRow.task ?? "");
  if (input.validationValidation?.ok) {
    await recordValidationOutcomeInTransaction(
      client,
      input.validationValidation,
    );
  } else if (input.validationValidation && !input.validationValidation.ok) {
    await recordValidationRejectionInTransaction(
      client,
      input.validationValidation,
    );
  } else if (
    task === "integration-validation" &&
    (input.status === "failed" || input.status === "blocked")
  ) {
    const result = isPlainObject(input.result) ? input.result : {};
    const failure = isPlainObject(input.failure)
      ? input.failure
      : isPlainObject(result.failure)
        ? result.failure
        : null;
    await recordValidationRunFailureInTransaction(
      client,
      runRow as Parameters<typeof recordValidationRunFailureInTransaction>[1],
      failure,
    );
  }
  if (input.reviewValidation?.ok) {
    await recordReviewOutcomeInTransaction(client, input.reviewValidation);
    if (input.reviewValidation.visualReview?.ok)
      await recordVisualReviewOutcomeInTransaction(
        client,
        input.reviewValidation.visualReview,
      );
    if (input.reworkDecision)
      await recordPreparedReworkDecisionInTransaction(
        client,
        input.reworkDecision,
      );
  } else if (input.reviewValidation && !input.reviewValidation.ok) {
    await recordReviewRejectionInTransaction(client, input.reviewValidation);
    if (
      input.reviewValidation.visualReview &&
      !input.reviewValidation.visualReview.ok
    )
      await recordVisualReviewRejectionInTransaction(
        client,
        input.reviewValidation.visualReview,
      );
    else {
      await recordScheduledVisualReviewInvalidInTransaction(client, {
        reviewRunId: input.reviewValidation.review.reviewRunId,
        reasons: input.reviewValidation.reasons,
        artifactChecksum: input.reviewValidation.artifactChecksum,
        reviewer: input.reviewValidation.reviewer,
      });
    }
  } else if (
    task === "automated-review" &&
    (input.status === "failed" || input.status === "blocked")
  ) {
    const result = isPlainObject(input.result) ? input.result : {};
    const failure = isPlainObject(input.failure)
      ? input.failure
      : isPlainObject(result.failure)
        ? result.failure
        : null;
    await recordReviewRunFailureInTransaction(
      client,
      runRow as Parameters<typeof recordReviewRunFailureInTransaction>[1],
      failure,
    );
    await recordVisualReviewRunFailureInTransaction(
      client,
      runRow as Parameters<typeof recordVisualReviewRunFailureInTransaction>[1],
      failure,
    );
  }
  if (
    task === "rework" &&
    (input.status === "succeeded" ||
      input.status === "failed" ||
      input.status === "blocked")
  ) {
    await recordReworkRunOutcomeInTransaction(
      client,
      runRow as Parameters<typeof recordReworkRunOutcomeInTransaction>[1],
      input.status,
      isPlainObject(input.result) ? input.result : undefined,
    );
  }
}
