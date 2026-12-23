import { describe, expect, test } from "bun:test";
import {
  ACCEPTANCE_STATES,
  evaluateAcceptanceState,
  type ProofKind,
  type ProofReadinessProof,
} from "../index";

const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const advancedCommit = "c".repeat(40);
const currentBase = { ref: baseRef, commit: baseCommit };
const approvedReview = {
  reviewRunId: "review-run-1",
  status: "approved",
  verdict: "approved",
  baseRef,
  baseCommit,
  evaluatedCommit,
  reviewer: {
    runId: "review-run-1",
    runnerId: "review-runner",
    role: "reviewer" as const,
    harness: "opencode",
    agent: "review/model#low",
  },
};

function proof(
  kind: ProofKind,
  overrides: Partial<ProofReadinessProof> = {},
): ProofReadinessProof {
  return {
    id: `${kind}-1`,
    kind,
    baseRef,
    baseCommit,
    evaluatedCommit,
    validity: "current",
    staleReason: null,
    ...overrides,
  };
}

describe("five-state acceptance model", () => {
  test("distinguishes the five states and implements through accepted delivery", () => {
    expect([...ACCEPTANCE_STATES]).toEqual([
      "run-closed",
      "delivery-persisted",
      "delivery-integrated",
      "delivery-accepted",
      "delivery-published",
    ]);
    const accepted = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", { id: "review-proof" }),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
    });
    expect(accepted.allowed).toBe(true);
    expect(accepted.state).toBe("delivery-accepted");
    expect(accepted.stateLabel).toBe("Entrega aceita");
    expect(accepted.states).toEqual([
      {
        state: "run-closed",
        label: "Run encerrado",
        achieved: true,
        implemented: true,
        reason: null,
      },
      {
        state: "delivery-persisted",
        label: "Entrega persistida",
        achieved: true,
        implemented: true,
        reason: null,
      },
      {
        state: "delivery-integrated",
        label: "Entrega integrada",
        achieved: false,
        implemented: true,
        reason: "integration-missing",
      },
      {
        state: "delivery-accepted",
        label: "Entrega aceita",
        achieved: true,
        implemented: true,
        reason: null,
      },
      {
        state: "delivery-published",
        label: "Entrega publicada",
        achieved: false,
        implemented: true,
        reason: "publication-missing",
      },
    ]);
  });

  test("persists the integrated delivery transition only for the integrated commit on an authorized branch", () => {
    const proofs = [
      proof("delivery"),
      proof("verification"),
      proof("review", { id: "review-proof" }),
    ];
    const integrated = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs,
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
      integration: {
        status: "integrated",
        branch: "dev",
        baseRef,
        baseCommit,
        evaluatedCommit,
        integratedCommit: advancedCommit,
      },
    });
    expect(integrated.state).toBe("delivery-accepted");
    expect(integrated.states).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: "delivery-integrated",
          achieved: true,
          implemented: true,
          reason: null,
        }),
      ]),
    );

    const integratedOnly = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [proof("delivery"), proof("verification", { validity: "stale", staleReason: "base-advanced" })],
      currentBase: { ref: baseRef, commit: advancedCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
      integration: {
        status: "integrated",
        branch: "dev",
        baseRef,
        baseCommit,
        evaluatedCommit,
        integratedCommit: advancedCommit,
      },
    });
    expect(integratedOnly.allowed).toBe(false);
    expect(integratedOnly.state).toBe("delivery-integrated");
    expect(integratedOnly.stateLabel).toBe("Entrega integrada");
    expect(
      integratedOnly.states.find(
        (entry) => entry.state === "delivery-integrated",
      ),
    ).toEqual({
      state: "delivery-integrated",
      label: "Entrega integrada",
      achieved: true,
      implemented: true,
      reason: null,
    });

    const wrongCommit = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs,
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
      integration: {
        status: "integrated",
        branch: "dev",
        baseRef,
        baseCommit,
        evaluatedCommit: advancedCommit,
        integratedCommit: advancedCommit,
      },
    });
    expect(wrongCommit.state).toBe("delivery-accepted");
    expect(
      wrongCommit.states.find(
        (entry) => entry.state === "delivery-integrated",
      ),
    ).toMatchObject({
      achieved: false,
      implemented: true,
      reason: "integration-commit-mismatch",
    });

    const blockedIntegration = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [proof("delivery")],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      integration: {
        status: "blocked",
        branch: "dev",
        baseRef,
        baseCommit,
        evaluatedCommit,
        integratedCommit: evaluatedCommit,
      },
    });
    expect(blockedIntegration.state).toBe("delivery-persisted");
    expect(
      blockedIntegration.states.find(
        (entry) => entry.state === "delivery-integrated",
      ),
    ).toMatchObject({
      achieved: false,
      implemented: true,
      reason: "integration-missing",
    });
  });

  test("persists the published delivery state only for a published record on the expected commit", () => {
    const proofs = [
      proof("delivery"),
      proof("verification"),
      proof("review", { id: "review-proof" }),
    ];
    const baseInput = {
      runStatus: "succeeded",
      proofs,
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
    };
    const published = evaluateAcceptanceState({
      ...baseInput,
      environmentPublication: {
        status: "published",
        environment: "staging",
        evaluatedCommit,
      },
    });
    expect(published.state).toBe("delivery-published");
    expect(published.stateLabel).toBe("Entrega publicada");
    expect(published.states).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: "delivery-published",
          achieved: true,
          implemented: true,
          reason: null,
        }),
      ]),
    );
    expect(published.environmentPublication).toMatchObject({
      status: "published",
      environment: "staging",
      evaluatedCommit,
    });

    const wrongCommit = evaluateAcceptanceState({
      ...baseInput,
      environmentPublication: {
        status: "published",
        environment: "staging",
        evaluatedCommit: advancedCommit,
      },
    });
    expect(wrongCommit.state).toBe("delivery-accepted");
    expect(
      wrongCommit.states.find(
        (entry) => entry.state === "delivery-published",
      ),
    ).toMatchObject({
      achieved: false,
      implemented: true,
      reason: "publication-commit-mismatch",
    });

    const blockedPublication = evaluateAcceptanceState({
      ...baseInput,
      environmentPublication: {
        status: "blocked",
        environment: "staging",
        evaluatedCommit,
      },
    });
    expect(blockedPublication.state).toBe("delivery-accepted");
    expect(
      blockedPublication.states.find(
        (entry) => entry.state === "delivery-published",
      ),
    ).toMatchObject({
      achieved: false,
      implemented: true,
      reason: "publication-missing",
    });
  });

  test("refuses acceptance when deterministic verification is missing", () => {
    const decision = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [proof("delivery"), proof("review", { id: "review-proof" })],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.missingKinds).toEqual(["verification"]);
    expect(decision.reasons).toEqual(["missing-proof"]);
    expect(decision.state).toBe("delivery-persisted");
    expect(decision.requiredAction).toBe("new-execution");
  });

  test("refuses acceptance without an approved independent review on the current commit", () => {
    const missingReview = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [proof("delivery"), proof("verification")],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
    });
    expect(missingReview.allowed).toBe(false);
    expect(missingReview.missingKinds).toEqual(["review"]);
    expect(missingReview.reasons).toEqual(["missing-proof"]);

    const findingsReview = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", { id: "review-proof" }),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: {
        ...approvedReview,
        status: "findings",
        verdict: "findings",
      },
    });
    expect(findingsReview.allowed).toBe(false);
    expect(findingsReview.reasons).toEqual(["review-not-approved"]);
    expect(findingsReview.requiredAction).toBe("rework");
    expect(findingsReview.state).toBe("delivery-persisted");

    const divergentReview = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", {
          id: "review-proof",
          evaluatedCommit: advancedCommit,
        }),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
    });
    expect(divergentReview.allowed).toBe(false);
    expect(divergentReview.reasons).toEqual(["stale-proof"]);
    expect(divergentReview.staleProofs[0]).toMatchObject({
      kind: "review",
      reasons: ["evaluated-commit-mismatch"],
    });
    expect(divergentReview.requiredAction).toBe("rework");
  });

  test("refuses stale verification or review proof when the base advances", () => {
    const staleVerification = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [
        proof("delivery"),
        proof("verification", {
          validity: "stale",
          staleReason: "base-advanced",
        }),
        proof("review", { id: "review-proof" }),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
    });
    expect(staleVerification.allowed).toBe(false);
    expect(staleVerification.reasons).toContain("stale-proof");
    expect(staleVerification.state).toBe("delivery-persisted");

    const staleReview = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", { id: "review-proof" }),
      ],
      currentBase: { ref: baseRef, commit: advancedCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
    });
    expect(staleReview.allowed).toBe(false);
    expect(staleReview.reasons).toEqual(["stale-proof"]);
    expect(staleReview.requiredAction).toBe("rework");
    expect(staleReview.state).toBe("delivery-persisted");
  });

  test("refuses an approved review bound to another commit or base than the current one", () => {
    const otherCommit = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", { id: "review-proof" }),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: { ...approvedReview, evaluatedCommit: advancedCommit },
    });
    expect(otherCommit.allowed).toBe(false);
    expect(otherCommit.reasons).toEqual(["stale-proof"]);
    expect(otherCommit.staleProofs[0]).toMatchObject({
      kind: "review",
      reasons: ["evaluated-commit-mismatch"],
    });
    expect(otherCommit.requiredAction).toBe("rework");

    const otherBase = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", { id: "review-proof" }),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: { ...approvedReview, baseCommit: advancedCommit },
    });
    expect(otherBase.allowed).toBe(false);
    expect(otherBase.reasons).toEqual(["stale-proof"]);
    expect(otherBase.staleProofs[0]).toMatchObject({
      kind: "review",
      reasons: ["base-advanced"],
    });
  });

  test("keeps run-closed distinct from delivery-persisted and accepted", () => {
    const running = evaluateAcceptanceState({
      runStatus: "running",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", { id: "review-proof" }),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
    });
    expect(running.allowed).toBe(false);
    expect(running.state).toBeNull();
    expect(running.states.find((entry) => entry.state === "run-closed"))
      .toMatchObject({ achieved: false, reason: "run-open" });

    const closedWithoutDelivery = evaluateAcceptanceState({
      runStatus: "blocked",
      proofs: [],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
    });
    expect(closedWithoutDelivery.allowed).toBe(false);
    expect(closedWithoutDelivery.state).toBe("run-closed");
    expect(closedWithoutDelivery.stateLabel).toBe("Run encerrado");

    const succeededWithoutProofs = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs: [],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
    });
    expect(succeededWithoutProofs.allowed).toBe(false);
    expect(succeededWithoutProofs.state).toBe("run-closed");
  });
});
