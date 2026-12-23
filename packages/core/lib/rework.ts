import { isGitCommitSha, isPlainObject } from "./context";
import {
  validateReviewDecision,
  type ReviewArtifact,
  type ReviewFinding,
  type ReviewVerdict,
} from "./review";

export const REWORK_VERSION = 1;
export const DEFAULT_MAX_REWORK_ATTEMPTS = 2;

export const REWORK_STATUSES = [
  "scheduled",
  "completed",
  "blocked",
  "failed",
  "exhausted",
] as const;
export type ReworkStatus = (typeof REWORK_STATUSES)[number];

export const REWORK_REFUSAL_REASONS = [
  "missing",
  "invalid",
  "not-findings",
  "findings-missing",
  "findings-invalid",
  "missing-binding",
  "attempt-invalid",
  "limit-invalid",
  "branch-owner-invalid",
] as const;
export type ReworkRefusalReason = (typeof REWORK_REFUSAL_REASONS)[number];

export interface ReworkRequest {
  version: 1;
  reviewRunId: string;
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  findings: ReviewFinding[];
  attempt: number;
  maxAttempts: number;
  branchOwnerRunId: string;
}

export type ReworkRequestValidation =
  | { ok: true; request: ReworkRequest }
  | { ok: false; reasons: ReworkRefusalReason[]; error: string };

export type ReworkDisposition =
  | { action: "none"; maxAttempts: number }
  | { action: "schedule"; attempt: number; maxAttempts: number }
  | { action: "exhausted"; attempt: number; maxAttempts: number };

const RUN_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE_REF_RE = /^[^\s\x00-\x1f\x7f]+$/;

export function validateReworkPolicy(
  policy: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  if (!isPlainObject(policy)) {
    return ["project policy must be an object"];
  }
  if ("maxReworkAttempts" in policy) {
    const value = policy.maxReworkAttempts;
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 1
    ) {
      errors.push("maxReworkAttempts must be a positive integer");
    }
  }
  return errors;
}

export function resolveReworkAttemptLimit(
  policy: Record<string, unknown>,
): number {
  const value = policy.maxReworkAttempts;
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1
    ? value
    : DEFAULT_MAX_REWORK_ATTEMPTS;
}

/**
 * Decides whether a completed review should produce a Rework Run, nothing
 * (approval), or end the cycle blocked for human decision at the configured
 * attempt limit. `previousAttempt` is the attempt number of the reviewed Run
 * when it is itself a Rework, or null when the reviewed Run was the original
 * production Run.
 */
export function decideRework(input: {
  verdict: ReviewVerdict;
  previousAttempt: number | null;
  maxAttempts: number;
}): ReworkDisposition {
  const maxAttempts =
    Number.isSafeInteger(input.maxAttempts) && input.maxAttempts >= 1
      ? input.maxAttempts
      : DEFAULT_MAX_REWORK_ATTEMPTS;
  if (input.verdict !== "findings") {
    return { action: "none", maxAttempts };
  }
  const previous =
    typeof input.previousAttempt === "number" &&
    Number.isSafeInteger(input.previousAttempt) &&
    input.previousAttempt >= 1
      ? input.previousAttempt
      : 0;
  const attempt = previous + 1;
  if (attempt > maxAttempts) {
    return { action: "exhausted", attempt: previous, maxAttempts };
  }
  return { action: "schedule", attempt, maxAttempts };
}

function orderedReasons(
  reasons: Set<ReworkRefusalReason>,
): ReworkRefusalReason[] {
  return REWORK_REFUSAL_REASONS.filter((reason) => reasons.has(reason));
}

export function validateReworkRequest(
  raw: unknown,
): ReworkRequestValidation {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid rework request: missing",
    };
  }
  const reasons = new Set<ReworkRefusalReason>();
  if (raw.version !== REWORK_VERSION) reasons.add("invalid");
  const reviewRunId =
    typeof raw.reviewRunId === "string" ? raw.reviewRunId.trim() : "";
  const sourceRunId =
    typeof raw.sourceRunId === "string" ? raw.sourceRunId.trim() : "";
  if (
    !RUN_ID_RE.test(reviewRunId) ||
    !RUN_ID_RE.test(sourceRunId) ||
    reviewRunId === sourceRunId
  )
    reasons.add("missing-binding");
  const baseRef = typeof raw.baseRef === "string" ? raw.baseRef.trim() : "";
  if (!baseRef || baseRef.length > 512 || !BASE_REF_RE.test(baseRef))
    reasons.add("missing-binding");
  const baseCommit =
    typeof raw.baseCommit === "string" ? raw.baseCommit.trim() : "";
  if (!isGitCommitSha(baseCommit)) reasons.add("missing-binding");
  const evaluatedCommit =
    typeof raw.evaluatedCommit === "string"
      ? raw.evaluatedCommit.trim()
      : "";
  if (!isGitCommitSha(evaluatedCommit)) reasons.add("missing-binding");
  if (
    isGitCommitSha(baseCommit) &&
    isGitCommitSha(evaluatedCommit) &&
    baseCommit === evaluatedCommit
  )
    reasons.add("missing-binding");

  const attempt = raw.attempt;
  if (
    typeof attempt !== "number" ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1
  )
    reasons.add("attempt-invalid");
  const maxAttempts = raw.maxAttempts;
  if (
    typeof maxAttempts !== "number" ||
    !Number.isSafeInteger(maxAttempts) ||
    maxAttempts < 1 ||
    (typeof attempt === "number" &&
      Number.isSafeInteger(attempt) &&
      attempt > maxAttempts)
  )
    reasons.add("limit-invalid");

  const branchOwnerRunId =
    typeof raw.branchOwnerRunId === "string"
      ? raw.branchOwnerRunId.trim()
      : "";
  if (!RUN_ID_RE.test(branchOwnerRunId)) reasons.add("branch-owner-invalid");

  const findings: ReviewFinding[] = [];
  if (!Array.isArray(raw.findings) || raw.findings.length === 0) {
    reasons.add("findings-missing");
  } else {
    const decision = validateReviewDecision({
      verdict: "findings",
      findings: raw.findings,
    });
    if (!decision.ok) reasons.add("findings-invalid");
    else findings.push(...decision.decision.findings);
  }

  const ordered = orderedReasons(reasons);
  if (ordered.length > 0) {
    return {
      ok: false,
      reasons: ordered,
      error: `invalid rework request: ${ordered.join(", ")}`,
    };
  }
  return {
    ok: true,
    request: {
      version: REWORK_VERSION,
      reviewRunId,
      sourceRunId,
      baseRef,
      baseCommit,
      evaluatedCommit,
      findings,
      attempt: attempt as number,
      maxAttempts: maxAttempts as number,
      branchOwnerRunId,
    },
  };
}

export function buildReworkRequest(input: {
  reviewRunId: string;
  sourceRunId: string;
  review: ReviewArtifact;
  attempt: number;
  maxAttempts: number;
  branchOwnerRunId: string;
}): ReworkRequest {
  if (input.review.verdict !== "findings") {
    throw new Error("invalid rework request: not-findings");
  }
  const validated = validateReworkRequest({
    version: REWORK_VERSION,
    reviewRunId: input.reviewRunId,
    sourceRunId: input.sourceRunId,
    baseRef: input.review.baseRef,
    baseCommit: input.review.baseCommit,
    evaluatedCommit: input.review.evaluatedCommit,
    findings: input.review.findings,
    attempt: input.attempt,
    maxAttempts: input.maxAttempts,
    branchOwnerRunId: input.branchOwnerRunId,
  });
  if (!validated.ok) throw new Error(validated.error);
  if (validated.request.sourceRunId !== input.review.sourceRunId)
    throw new Error("invalid rework request: missing-binding");
  return validated.request;
}
