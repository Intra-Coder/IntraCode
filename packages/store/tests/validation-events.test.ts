import { describe, expect, test } from "bun:test";
import {
  validationEventRecipients,
  validationFailureEventKey,
  validationOutcomeEventKey,
  validationRejectionEventKey,
} from "../validation-events";

describe("validation event idempotency and recipients", () => {
  test("includes the validation record id so two equal failures or rejections do not collide", () => {
    const firstFailure = validationFailureEventKey(
      "source-run",
      "validation.failed",
      "validation-record-1",
      "functional",
      "blocked",
    );
    const secondFailure = validationFailureEventKey(
      "source-run",
      "validation.failed",
      "validation-record-2",
      "functional",
      "blocked",
    );
    expect(firstFailure).not.toBe(secondFailure);
    expect(firstFailure).toContain("validation-record-1");

    const firstRejection = validationRejectionEventKey(
      "source-run",
      "validation-record-1",
      "missing:none",
    );
    const secondRejection = validationRejectionEventKey(
      "source-run",
      "validation-record-2",
      "missing:none",
    );
    expect(firstRejection).not.toBe(secondRejection);

    const firstOutcome = validationOutcomeEventKey(
      "source-run",
      "validation-record-1",
      "valid",
      "a".repeat(64),
    );
    const secondOutcome = validationOutcomeEventKey(
      "source-run",
      "validation-record-2",
      "valid",
      "a".repeat(64),
    );
    expect(firstOutcome).not.toBe(secondOutcome);
  });

  test("delivers validation events to validation, source and review runs", () => {
    expect(
      validationEventRecipients({
        validationRunId: "validation-run",
        sourceRunId: "source-run",
        reviewRunId: "review-run",
      }),
    ).toEqual(["validation-run", "source-run", "review-run"]);
    expect(
      validationEventRecipients({
        validationRunId: "validation-run",
        sourceRunId: "source-run",
        reviewRunId: null,
      }),
    ).toEqual(["validation-run", "source-run"]);
  });
});
