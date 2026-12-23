import { isGitCommitSha, isPlainObject } from "./context";

export const PROOF_KINDS = [
  "delivery",
  "verification",
  "review",
  "validation",
] as const;

export type ProofKind = (typeof PROOF_KINDS)[number];

export const PROOF_VALIDITY_STATES = ["current", "stale"] as const;

export type ProofValidityState = (typeof PROOF_VALIDITY_STATES)[number];

export const PROOF_STALE_REASONS = [
  "base-advanced",
  "base-ref-mismatch",
  "evaluated-commit-mismatch",
] as const;

export type ProofStaleReason = (typeof PROOF_STALE_REASONS)[number];

export const PROOF_READINESS_MODES = ["acceptance", "integration"] as const;

export type ProofReadinessMode = (typeof PROOF_READINESS_MODES)[number];

export const PROOF_READINESS_REASONS = [
  "run-not-succeeded",
  "base-unobserved",
  "missing-proof",
  "stale-proof",
  "review-not-approved",
  "validation-not-valid",
] as const;

export type ProofReadinessReason = (typeof PROOF_READINESS_REASONS)[number];

export const PROOF_BINDING_REFUSAL_REASONS = [
  "missing",
  "invalid-run-id",
  "invalid-kind",
  "invalid-base-ref",
  "invalid-base-commit",
  "invalid-evaluated-commit",
] as const;

export type ProofBindingRefusalReason =
  (typeof PROOF_BINDING_REFUSAL_REASONS)[number];

const BASE_REF_RE = /^[^\s\x00-\x1f\x7f]+$/;

export interface ProofBinding {
  runId: string;
  kind: ProofKind;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
}

export type ProofBindingValidation =
  | { ok: true; binding: ProofBinding }
  | {
      ok: false;
      reasons: ProofBindingRefusalReason[];
      error: string;
    };

function orderedBindingReasons(
  reasons: Set<ProofBindingRefusalReason>,
): ProofBindingRefusalReason[] {
  return PROOF_BINDING_REFUSAL_REASONS.filter((reason) =>
    reasons.has(reason),
  );
}

export function validateProofBinding(raw: unknown): ProofBindingValidation {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid proof binding: missing",
    };
  }
  const reasons = new Set<ProofBindingRefusalReason>();
  const runId = typeof raw.runId === "string" ? raw.runId.trim() : "";
  if (!runId) reasons.add("invalid-run-id");
  const kind =
    typeof raw.kind === "string" && (PROOF_KINDS as readonly string[]).includes(raw.kind)
      ? (raw.kind as ProofKind)
      : null;
  if (!kind) reasons.add("invalid-kind");
  const baseRef =
    typeof raw.baseRef === "string" ? raw.baseRef.trim() : "";
  if (!baseRef || baseRef.length > 512 || !BASE_REF_RE.test(baseRef))
    reasons.add("invalid-base-ref");
  const baseCommit =
    typeof raw.baseCommit === "string" ? raw.baseCommit.trim() : "";
  if (!isGitCommitSha(baseCommit)) reasons.add("invalid-base-commit");
  const evaluatedCommit =
    typeof raw.evaluatedCommit === "string"
      ? raw.evaluatedCommit.trim()
      : "";
  if (!isGitCommitSha(evaluatedCommit))
    reasons.add("invalid-evaluated-commit");

  const ordered = orderedBindingReasons(reasons);
  if (ordered.length > 0) {
    return {
      ok: false,
      reasons: ordered,
      error: `invalid proof binding: ${ordered.join(", ")}`,
    };
  }
  return {
    ok: true,
    binding: {
      runId,
      kind: kind!,
      baseRef,
      baseCommit,
      evaluatedCommit,
    },
  };
}

export interface ProofBaseFacts {
  baseRef: string;
  baseCommit: string;
}

export interface CurrentProjectBase {
  ref: string;
  commit: string;
}

export interface ProofBaseComparison {
  validity: ProofValidityState;
  stale: boolean;
  reasons: ProofStaleReason[];
  staleReason: ProofStaleReason | null;
  proofBase: { ref: string; commit: string };
  currentBase: { ref: string; commit: string };
}

export function compareProofToBase(
  proof: ProofBaseFacts,
  currentBase: CurrentProjectBase,
): ProofBaseComparison {
  const reasons = new Set<ProofStaleReason>();
  if (proof.baseCommit !== currentBase.commit) reasons.add("base-advanced");
  if (proof.baseRef !== currentBase.ref) reasons.add("base-ref-mismatch");
  const ordered = PROOF_STALE_REASONS.filter((reason) =>
    reasons.has(reason),
  );
  const stale = ordered.length > 0;
  return {
    validity: stale ? "stale" : "current",
    stale,
    reasons: ordered,
    staleReason: ordered[0] ?? null,
    proofBase: { ref: proof.baseRef, commit: proof.baseCommit },
    currentBase: { ref: currentBase.ref, commit: currentBase.commit },
  };
}

export interface ProofReadinessProof extends ProofBaseFacts {
  id?: string;
  kind: ProofKind;
  evaluatedCommit: string;
  validity?: ProofValidityState;
  staleReason?: ProofStaleReason | null;
}

export interface StaleProofSummary {
  id: string | null;
  kind: ProofKind;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  reasons: ProofStaleReason[];
}

export type ProofReadinessRequiredAction =
  | "new-execution"
  | "rework"
  | "human-approval";

export interface ProofReadinessDecision {
  allowed: boolean;
  mode: ProofReadinessMode;
  reasons: ProofReadinessReason[];
  requiredKinds: ProofKind[];
  missingKinds: ProofKind[];
  staleProofs: StaleProofSummary[];
  requiredAction: ProofReadinessRequiredAction | null;
  currentBase: CurrentProjectBase | null;
  expectedEvaluatedCommit: string | null;
  error: string | null;
}

export interface ProofReviewFacts {
  reviewRunId?: string;
  status?: string;
  verdict?: string | null;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  reviewer?: unknown;
}

export interface ProofValidationFacts {
  validationRunId?: string;
  status?: string;
  verdict?: string | null;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  conflictFiles?: string[];
}

function requiredKindsForMode(mode: ProofReadinessMode): ProofKind[] {
  return mode === "integration"
    ? ["delivery", "verification", "validation"]
    : ["delivery", "verification", "review"];
}

export function evaluateProofReadiness(input: {
  mode: ProofReadinessMode;
  proofs: readonly ProofReadinessProof[];
  currentBase: CurrentProjectBase | null;
  expectedEvaluatedCommit?: string | null;
  review?: ProofReviewFacts | null;
  validation?: ProofValidationFacts | null;
  /**
   * Write deliveries (such as Ratchet) must also prove that the independent
   * review approved the exact evaluated commit on the current base. This is
   * opt-in so read tasks and generic integration contracts keep their shape.
   */
  requireReviewProof?: boolean;
}): ProofReadinessDecision {
  const requireReviewProof =
    input.mode === "integration" && input.requireReviewProof === true;
  const requiredKinds: ProofKind[] = requireReviewProof
    ? ["delivery", "verification", "review", "validation"]
    : requiredKindsForMode(input.mode);
  const reasons = new Set<ProofReadinessReason>();
  const presentKinds = new Set(input.proofs.map((proof) => proof.kind));
  const validation = input.validation ?? null;
  const validationConflict =
    validation !== null &&
    (validation.verdict === "conflict" || validation.status === "conflict");
  const validationNotValid =
    validationConflict ||
    (validation !== null &&
      typeof validation.status === "string" &&
      ["invalid", "failed", "environment-failure"].includes(
        validation.status,
      ));
  // A completed validation without a valid proof (for example a conflict) is
  // reported as an invalid validation instead of a missing proof kind.
  if (
    input.mode === "integration" &&
    validation !== null &&
    (validation.status === "valid" ||
      validationNotValid ||
      validation.status === "conflict")
  )
    presentKinds.add("validation");
  const missingKinds = requiredKinds.filter((kind) => !presentKinds.has(kind));
  const expectedEvaluatedCommit =
    typeof input.expectedEvaluatedCommit === "string" &&
    isGitCommitSha(input.expectedEvaluatedCommit)
      ? input.expectedEvaluatedCommit
      : null;

  if (!input.currentBase) reasons.add("base-unobserved");
  if (missingKinds.length > 0) reasons.add("missing-proof");

  const staleProofs: StaleProofSummary[] = [];
  for (const proof of input.proofs) {
    const proofReasons = new Set<ProofStaleReason>();
    if (proof.validity === "stale") {
      if (
        proof.staleReason &&
        (PROOF_STALE_REASONS as readonly string[]).includes(proof.staleReason)
      )
        proofReasons.add(proof.staleReason);
      else proofReasons.add("base-advanced");
    }
    if (input.currentBase) {
      for (const reason of compareProofToBase(proof, input.currentBase).reasons)
        proofReasons.add(reason);
    }
    if (
      expectedEvaluatedCommit !== null &&
      proof.evaluatedCommit !== expectedEvaluatedCommit
    )
      proofReasons.add("evaluated-commit-mismatch");
    const ordered = PROOF_STALE_REASONS.filter((reason) =>
      proofReasons.has(reason),
    );
    if (ordered.length > 0) {
      staleProofs.push({
        id: proof.id ?? null,
        kind: proof.kind,
        baseRef: proof.baseRef,
        baseCommit: proof.baseCommit,
        evaluatedCommit: proof.evaluatedCommit,
        reasons: ordered,
      });
    }
  }
  if ((input.mode === "acceptance" || requireReviewProof) && input.review) {
    const review = input.review;
    const factReasons = new Set<ProofStaleReason>();
    if (
      expectedEvaluatedCommit !== null &&
      typeof review.evaluatedCommit === "string" &&
      isGitCommitSha(review.evaluatedCommit) &&
      review.evaluatedCommit !== expectedEvaluatedCommit
    )
      factReasons.add("evaluated-commit-mismatch");
    if (input.currentBase) {
      if (
        typeof review.baseCommit === "string" &&
        isGitCommitSha(review.baseCommit) &&
        review.baseCommit !== input.currentBase.commit
      )
        factReasons.add("base-advanced");
      if (
        typeof review.baseRef === "string" &&
        review.baseRef.length > 0 &&
        review.baseRef !== input.currentBase.ref
      )
        factReasons.add("base-ref-mismatch");
    }
    const orderedFacts = PROOF_STALE_REASONS.filter((reason) =>
      factReasons.has(reason),
    );
    if (orderedFacts.length > 0) {
      const existing = staleProofs.find((entry) => entry.kind === "review");
      if (existing) {
        existing.reasons = PROOF_STALE_REASONS.filter((reason) =>
          new Set([...existing.reasons, ...orderedFacts]).has(reason),
        );
      } else {
        staleProofs.push({
          id: null,
          kind: "review",
          baseRef: typeof review.baseRef === "string" ? review.baseRef : "",
          baseCommit:
            typeof review.baseCommit === "string" ? review.baseCommit : "",
          evaluatedCommit:
            typeof review.evaluatedCommit === "string"
              ? review.evaluatedCommit
              : "",
          reasons: orderedFacts,
        });
      }
    }
  }
  if (input.mode === "integration" && validation) {
    const factReasons = new Set<ProofStaleReason>();
    if (
      expectedEvaluatedCommit !== null &&
      typeof validation.evaluatedCommit === "string" &&
      isGitCommitSha(validation.evaluatedCommit) &&
      validation.evaluatedCommit !== expectedEvaluatedCommit
    )
      factReasons.add("evaluated-commit-mismatch");
    if (input.currentBase) {
      if (
        typeof validation.baseCommit === "string" &&
        isGitCommitSha(validation.baseCommit) &&
        validation.baseCommit !== input.currentBase.commit
      )
        factReasons.add("base-advanced");
      if (
        typeof validation.baseRef === "string" &&
        validation.baseRef.length > 0 &&
        validation.baseRef !== input.currentBase.ref
      )
        factReasons.add("base-ref-mismatch");
    }
    const orderedFacts = PROOF_STALE_REASONS.filter((reason) =>
      factReasons.has(reason),
    );
    if (orderedFacts.length > 0) {
      const existing = staleProofs.find((entry) => entry.kind === "validation");
      if (existing) {
        existing.reasons = PROOF_STALE_REASONS.filter((reason) =>
          new Set([...existing.reasons, ...orderedFacts]).has(reason),
        );
      } else {
        staleProofs.push({
          id: null,
          kind: "validation",
          baseRef: typeof validation.baseRef === "string" ? validation.baseRef : "",
          baseCommit:
            typeof validation.baseCommit === "string"
              ? validation.baseCommit
              : "",
          evaluatedCommit:
            typeof validation.evaluatedCommit === "string"
              ? validation.evaluatedCommit
              : "",
          reasons: orderedFacts,
        });
      }
    }
    if (validationNotValid) reasons.add("validation-not-valid");
  }
  if (staleProofs.length > 0) reasons.add("stale-proof");
  const review = input.review ?? null;
  const reviewApproved =
    review !== null &&
    review.status === "approved" &&
    review.verdict === "approved";
  if (input.mode === "acceptance") {
    if (presentKinds.has("review") && !reviewApproved)
      reasons.add("review-not-approved");
  } else if (requireReviewProof) {
    if (
      (presentKinds.has("review") || review !== null) &&
      !reviewApproved
    )
      reasons.add("review-not-approved");
  }

  const orderedReasons = PROOF_READINESS_REASONS.filter((reason) =>
    reasons.has(reason),
  );
  const allowed = orderedReasons.length === 0;
  const reviewRequiresRework =
    (input.mode === "acceptance" || requireReviewProof) &&
    (input.review?.verdict === "findings" ||
      input.review?.status === "findings");
  const validationRequiresRework =
    input.mode === "integration" && validationConflict;
  const requiredAction = allowed
    ? null
    : staleProofs.some((proof) => proof.kind === "review") ||
        reviewRequiresRework ||
        validationRequiresRework
      ? "rework"
      : "new-execution";
  const staleDetail = staleProofs.length
    ? ` (${staleProofs
        .map((proof) => `${proof.kind}: ${proof.reasons.join("+")}`)
        .join(", ")})`
    : "";
  return {
    allowed,
    mode: input.mode,
    reasons: orderedReasons,
    requiredKinds,
    missingKinds,
    staleProofs,
    requiredAction,
    currentBase: input.currentBase
      ? { ref: input.currentBase.ref, commit: input.currentBase.commit }
      : null,
    expectedEvaluatedCommit,
    error: allowed
      ? null
      : `${input.mode} refused: ${orderedReasons.join(", ")}${staleDetail}; required action: ${requiredAction}`,
  };
}
