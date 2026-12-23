import { describe, expect, test } from "bun:test";
import {
  PROOF_KINDS,
  compareProofToBase,
  evaluateProofReadiness,
  validateProofBinding,
  type ProofKind,
  type ProofReadinessProof,
} from "../index";

const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const advancedCommit = "c".repeat(40);
const currentBase = { ref: baseRef, commit: baseCommit };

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

describe("proof base/commit binding", () => {
  test("all proof kinds record base ref, base commit and evaluated commit", () => {
    expect([...PROOF_KINDS]).toEqual([
      "delivery",
      "verification",
      "review",
      "validation",
    ]);
    for (const kind of PROOF_KINDS) {
      const validated = validateProofBinding({
        runId: "run-1",
        kind,
        baseRef: `  ${baseRef} `,
        baseCommit,
        evaluatedCommit,
      });
      expect(validated.ok).toBe(true);
      if (!validated.ok) continue;
      expect(validated.binding).toEqual({
        runId: "run-1",
        kind,
        baseRef,
        baseCommit,
        evaluatedCommit,
      });
    }
  });

  test("rejects missing or malformed binding facts and unknown kinds", () => {
    for (const raw of [
      null,
      {},
      { runId: "", kind: "delivery", baseRef, baseCommit, evaluatedCommit },
      { runId: "run-1", kind: "other", baseRef, baseCommit, evaluatedCommit },
      { runId: "run-1", kind: "delivery", baseRef: " ", baseCommit, evaluatedCommit },
      {
        runId: "run-1",
        kind: "delivery",
        baseRef,
        baseCommit: "short",
        evaluatedCommit,
      },
      {
        runId: "run-1",
        kind: "delivery",
        baseRef,
        baseCommit,
        evaluatedCommit: "z".repeat(40),
      },
    ]) {
      const validated = validateProofBinding(raw);
      expect(validated.ok).toBe(false);
      if (validated.ok) continue;
      expect(validated.reasons.length).toBeGreaterThan(0);
      expect(validated.error).toContain("invalid proof binding");
    }
  });
});

describe("proof base comparison", () => {
  test("keeps a proof current while base ref and base commit match", () => {
    const comparison = compareProofToBase(
      { baseRef, baseCommit },
      { ref: baseRef, commit: baseCommit },
    );
    expect(comparison).toMatchObject({
      validity: "current",
      stale: false,
      reasons: [],
      staleReason: null,
      proofBase: { ref: baseRef, commit: baseCommit },
      currentBase: { ref: baseRef, commit: baseCommit },
    });
  });

  test("marks a proof stale when the base commit advances", () => {
    const comparison = compareProofToBase(
      { baseRef, baseCommit },
      { ref: baseRef, commit: advancedCommit },
    );
    expect(comparison.validity).toBe("stale");
    expect(comparison.stale).toBe(true);
    expect(comparison.reasons).toEqual(["base-advanced"]);
    expect(comparison.staleReason).toBe("base-advanced");
    expect(comparison.proofBase.commit).toBe(baseCommit);
    expect(comparison.currentBase.commit).toBe(advancedCommit);
  });

  test("marks a proof stale when the base ref changes or both ref and commit change", () => {
    const refChanged = compareProofToBase(
      { baseRef, baseCommit },
      { ref: "refs/remotes/origin/release", commit: baseCommit },
    );
    expect(refChanged.reasons).toEqual(["base-ref-mismatch"]);
    expect(refChanged.staleReason).toBe("base-ref-mismatch");

    const bothChanged = compareProofToBase(
      { baseRef, baseCommit },
      { ref: "refs/remotes/origin/release", commit: advancedCommit },
    );
    expect(bothChanged.reasons).toEqual([
      "base-advanced",
      "base-ref-mismatch",
    ]);
    expect(bothChanged.staleReason).toBe("base-advanced");
  });
});

describe("proof readiness for acceptance and integration", () => {
  test("accepts a delivery with current delivery, verification and approved review proofs", () => {
    const decision = evaluateProofReadiness({
      mode: "acceptance",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", { id: "review-proof" }),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: {
        reviewRunId: "review-run-1",
        status: "approved",
        verdict: "approved",
        baseRef,
        baseCommit,
        evaluatedCommit,
      },
    });
    expect(decision).toMatchObject({
      allowed: true,
      mode: "acceptance",
      reasons: [],
      requiredKinds: ["delivery", "verification", "review"],
      missingKinds: [],
      staleProofs: [],
      requiredAction: null,
      error: null,
    });
  });

  test("refuses acceptance when base advanced and requires a new execution", () => {
    const decision = evaluateProofReadiness({
      mode: "acceptance",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", { id: "review-proof" }),
      ],
      currentBase: { ref: baseRef, commit: advancedCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      review: {
        reviewRunId: "review-run-1",
        status: "approved",
        verdict: "approved",
        baseRef,
        baseCommit,
        evaluatedCommit,
      },
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasons).toEqual(["stale-proof"]);
    expect(decision.requiredAction).toBe("rework");
    expect(decision.staleProofs.map((entry) => entry.kind)).toEqual([
      "delivery",
      "verification",
      "review",
    ]);
    for (const stale of decision.staleProofs) {
      expect(stale.reasons).toEqual(["base-advanced"]);
      expect(stale.baseCommit).toBe(baseCommit);
      expect(stale.evaluatedCommit).toBe(evaluatedCommit);
    }
    expect(decision.error).toContain("stale-proof");
    expect(decision.error).toContain("base-advanced");
  });

  test("stale review proof blocks and requires Rework", () => {
    const decision = evaluateProofReadiness({
      mode: "acceptance",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", { id: "review-1" }),
      ],
      currentBase: { ref: baseRef, commit: advancedCommit },
      expectedEvaluatedCommit: evaluatedCommit,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.staleProofs.map((entry) => entry.kind)).toContain("review");
    expect(decision.requiredAction).toBe("rework");
    expect(decision.error).toContain("rework");
  });

  test("integration requires a current validation proof in addition to delivery and verification", () => {
    const missing = evaluateProofReadiness({
      mode: "integration",
      proofs: [proof("delivery"), proof("verification")],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
    });
    expect(missing.allowed).toBe(false);
    expect(missing.requiredKinds).toEqual([
      "delivery",
      "verification",
      "validation",
    ]);
    expect(missing.missingKinds).toEqual(["validation"]);
    expect(missing.reasons).toEqual(["missing-proof"]);
    expect(missing.requiredAction).toBe("new-execution");

    const allowed = evaluateProofReadiness({
      mode: "integration",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("validation"),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
    });
    expect(allowed.allowed).toBe(true);
    expect(allowed.requiredAction).toBeNull();
  });

  test("integration of a write delivery requires current approved review evidence when requested", () => {
    const validation = {
      validationRunId: "validation-run-1",
      status: "valid",
      verdict: "valid",
      baseRef,
      baseCommit,
      evaluatedCommit,
      conflictFiles: [],
    };
    const review = {
      reviewRunId: "review-run-1",
      status: "approved",
      verdict: "approved",
      baseRef,
      baseCommit,
      evaluatedCommit,
    };
    const withoutReviewProof = evaluateProofReadiness({
      mode: "integration",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("validation"),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review,
      validation,
      requireReviewProof: true,
    });
    expect(withoutReviewProof.allowed).toBe(false);
    expect(withoutReviewProof.requiredKinds).toEqual([
      "delivery",
      "verification",
      "review",
      "validation",
    ]);
    expect(withoutReviewProof.missingKinds).toEqual(["review"]);
    expect(withoutReviewProof.reasons).toContain("missing-proof");
    expect(withoutReviewProof.requiredAction).toBe("new-execution");

    const findings = evaluateProofReadiness({
      mode: "integration",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review"),
        proof("validation"),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: { ...review, verdict: "findings" },
      validation,
      requireReviewProof: true,
    });
    expect(findings.allowed).toBe(false);
    expect(findings.reasons).toContain("review-not-approved");
    expect(findings.requiredAction).toBe("rework");

    const staleReview = evaluateProofReadiness({
      mode: "integration",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", { validity: "stale", staleReason: "base-advanced" }),
        proof("validation"),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review,
      validation,
      requireReviewProof: true,
    });
    expect(staleReview.allowed).toBe(false);
    expect(staleReview.reasons).toContain("stale-proof");
    expect(staleReview.requiredAction).toBe("rework");

    const allowed = evaluateProofReadiness({
      mode: "integration",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review"),
        proof("validation"),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review,
      validation,
      requireReviewProof: true,
    });
    expect(allowed.allowed).toBe(true);
    expect(allowed.requiredAction).toBeNull();
    expect(allowed.reasons).toEqual([]);
  });

  test("refuses when the proof evaluated a different commit or base is unobserved", () => {
    const mismatch = evaluateProofReadiness({
      mode: "acceptance",
      proofs: [
        proof("delivery", { evaluatedCommit: advancedCommit }),
        proof("verification"),
        proof("review", { id: "review-proof" }),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: {
        reviewRunId: "review-run-1",
        status: "approved",
        verdict: "approved",
        baseRef,
        baseCommit,
        evaluatedCommit,
      },
    });
    expect(mismatch.allowed).toBe(false);
    expect(mismatch.staleProofs[0]?.reasons).toEqual([
      "evaluated-commit-mismatch",
    ]);
    expect(mismatch.error).toContain("evaluated-commit-mismatch");

    const unobserved = evaluateProofReadiness({
      mode: "acceptance",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("review", { id: "review-proof" }),
      ],
      currentBase: null,
      expectedEvaluatedCommit: evaluatedCommit,
      review: {
        reviewRunId: "review-run-1",
        status: "approved",
        verdict: "approved",
        baseRef,
        baseCommit,
        evaluatedCommit,
      },
    });
    expect(unobserved.allowed).toBe(false);
    expect(unobserved.reasons).toEqual(["base-unobserved"]);
    expect(unobserved.requiredAction).toBe("new-execution");
  });

  test("persisted staleness remains blocking even if current base matches the proof", () => {
    const decision = evaluateProofReadiness({
      mode: "acceptance",
      proofs: [
        proof("delivery", {
          validity: "stale",
          staleReason: "base-advanced",
        }),
        proof("verification"),
      ],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.staleProofs[0]?.reasons).toContain("base-advanced");
  });
});
