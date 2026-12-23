import { createHash } from "node:crypto";
import { isGitCommitSha, isPlainObject } from "./context";
import { redactSensitiveText } from "./redaction";

export const DEFAULT_REVIEW_HARNESS = "opencode";

export const REVIEW_ARTIFACT_KIND = "review";
export const REVIEW_VERSION = 1;

export const REVIEW_ROLES = ["producer", "corrector", "reviewer"] as const;
export type ReviewRole = (typeof REVIEW_ROLES)[number];

export const REVIEW_VERDICTS = ["approved", "findings"] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

export const REVIEW_SEVERITIES = [
  "critical",
  "high",
  "medium",
  "low",
  "info",
] as const;
export type ReviewSeverity = (typeof REVIEW_SEVERITIES)[number];

export const REVIEW_REQUIRED_EVIDENCE = [
  "diff",
  "report",
  "run-summary",
  "source-context",
  "source-delivery",
] as const;

export const REVIEW_REFUSAL_REASONS = [
  "missing",
  "invalid",
  "missing-binding",
  "binding-mismatch",
  "evaluated-commit-mismatch",
  "base-mismatch",
  "diff-mismatch",
  "diff-corrupt",
  "checks-missing",
  "checks-mismatch",
  "checks-failed",
  "harness-declaration",
  "findings-missing",
  "findings-invalid",
  "findings-present-on-approval",
  "evidence-missing",
  "evidence-corrupt",
  "identity-invalid",
  "reviewer-run-mismatch",
  "reviewer-identity-mismatch",
  "identity-not-independent",
  "self-approval",
  "binding-checksum-mismatch",
  "reference-missing",
  "reference-mismatch",
  "missing-capture",
  "invalid-capture",
  "coverage-incomplete",
  "missing-metadata",
  "missing-field",
  "invalid-field",
  "missing-image",
  "invalid-image",
  "derivative-not-original",
  "unsupported-format",
  "format-mismatch",
  "contract-mismatch",
  "size-exceeded",
  "size-mismatch",
  "dimensions-mismatch",
  "dimensions-too-small",
  "checksum-mismatch",
  "blocking-finding",
  "secret-detected",
] as const;
export type ReviewRefusalReason = (typeof REVIEW_REFUSAL_REASONS)[number];

export interface ReviewIdentity {
  runId: string;
  runnerId: string;
  role: ReviewRole;
  harness: string;
  agent: string;
}

export type ReviewIdentityValidation =
  | { ok: true; identity: ReviewIdentity }
  | { ok: false; reasons: string[]; error: string };

export interface ReviewIndependenceConflict {
  sourceRunId: string;
  role: ReviewRole;
  match: "run" | "actor";
  identity: ReviewIdentity;
}

export interface ReviewIndependenceDecision {
  independent: boolean;
  conflicts: ReviewIndependenceConflict[];
  reason: "self-approval" | null;
}

export interface ReviewFinding {
  severity: ReviewSeverity;
  file: string;
  line: number | null;
  description: string;
  evidence: string;
}

export interface ReviewCheck {
  name: string;
  command: string;
  source: "runner";
  status: "passed" | "failed";
  exitCode: number | null;
  timedOut: boolean;
  outputChecksum: string;
  durationMs: number;
}

export interface ReviewEvidence {
  kind: string;
  checksum: string;
  bytes: number;
}

export interface ReviewDecision {
  verdict: ReviewVerdict;
  findings: ReviewFinding[];
}

export type ReviewDecisionValidation =
  | { ok: true; decision: ReviewDecision }
  | { ok: false; reasons: ReviewRefusalReason[]; error: string };

export interface ReviewArtifact {
  version: 1;
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diff: string;
  diffChecksum: string;
  checks: ReviewCheck[];
  evidence: ReviewEvidence[];
  reviewer: ReviewIdentity;
  verdict: ReviewVerdict;
  findings: ReviewFinding[];
  bindingChecksum: string;
}

export interface ReviewInput {
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diff: string;
  checks: ReviewCheck[];
  evidence: ReviewEvidence[];
  reviewer: ReviewIdentity;
  verdict: ReviewVerdict;
  findings?: ReviewFinding[];
}

export interface ReviewSummary {
  version: 1;
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  checks: ReviewCheck[];
  evidence: ReviewEvidence[];
  reviewer: ReviewIdentity;
  verdict: ReviewVerdict;
  findingsCount: number;
  findings: ReviewFinding[];
  bindingChecksum: string;
}

export interface ReviewExpectedBinding {
  sourceRunId?: string;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  diffChecksum?: string;
}

export interface RequiredReviewCheck {
  name: string;
  command?: string;
}

export interface ReviewValidationContext {
  expectedBinding?: ReviewExpectedBinding;
  producers?: readonly ReviewIdentity[];
  persistedEvidence?: Readonly<Record<string, string>>;
  requiredChecks?: readonly RequiredReviewCheck[];
  expectedReviewer?: Partial<
    Pick<ReviewIdentity, "runnerId" | "harness" | "agent">
  >;
}

export type ReviewValidation =
  | {
      ok: true;
      review: ReviewArtifact;
      summary: ReviewSummary;
    }
  | { ok: false; reasons: ReviewRefusalReason[]; error: string };

const SHA256_RE = /^[a-f0-9]{64}$/;
const BASE_REF_RE = /^[^\s\x00-\x1f\x7f]+$/;

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

export function deriveReviewIdentity(input: {
  runId: string;
  runnerId?: unknown;
  role: ReviewRole;
  attempts?: unknown;
  result?: unknown;
  summaryModel?: string | null;
}): ReviewIdentity {
  const runnerId =
    typeof input.runnerId === "string" && input.runnerId.trim()
      ? input.runnerId.trim()
      : "unknown";
  const attempts = Array.isArray(input.attempts)
    ? input.attempts.filter((entry): entry is string => typeof entry === "string")
    : [];
  const result = isPlainObject(input.result) ? input.result : {};
  const reviewResult = isPlainObject(result.review) ? result.review : {};
  const reviewReviewer = isPlainObject(reviewResult.reviewer)
    ? reviewResult.reviewer
    : {};
  let agent = "";
  for (const candidate of [
    attempts.length > 0 ? attempts[attempts.length - 1] : null,
    result.model,
    reviewReviewer.agent,
    input.summaryModel ?? null,
  ]) {
    if (typeof candidate === "string" && candidate.trim()) {
      agent = candidate.trim();
      break;
    }
  }
  const harness =
    typeof result.harness === "string" && result.harness.trim()
      ? result.harness.trim()
      : DEFAULT_REVIEW_HARNESS;
  return {
    runId: input.runId,
    runnerId,
    role: input.role,
    harness,
    agent: agent || "unknown",
  };
}

export function redactReviewFindings(
  findings: readonly ReviewFinding[],
  knownSecrets: readonly (string | null | undefined)[] = [],
): ReviewFinding[] {
  return findings.map((finding) => ({
    ...finding,
    file: redactSensitiveText(finding.file, knownSecrets),
    description: redactSensitiveText(finding.description, knownSecrets),
    evidence: redactSensitiveText(finding.evidence, knownSecrets),
  }));
}

export function redactReviewDecision(
  decision: ReviewDecision,
  knownSecrets: readonly (string | null | undefined)[] = [],
): ReviewDecision {
  return {
    verdict: decision.verdict,
    findings: redactReviewFindings(decision.findings, knownSecrets),
  };
}

function orderedReasons(
  reasons: Set<ReviewRefusalReason>,
): ReviewRefusalReason[] {
  return REVIEW_REFUSAL_REASONS.filter((reason) => reasons.has(reason));
}

export function validateReviewIdentity(raw: unknown): ReviewIdentityValidation {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid review identity: missing",
    };
  }
  const reasons: string[] = [];
  const runId = typeof raw.runId === "string" ? raw.runId.trim() : "";
  const runnerId =
    typeof raw.runnerId === "string" ? raw.runnerId.trim() : "";
  const role =
    typeof raw.role === "string" &&
    (REVIEW_ROLES as readonly string[]).includes(raw.role)
      ? (raw.role as ReviewRole)
      : null;
  const harness =
    typeof raw.harness === "string" ? raw.harness.trim() : "";
  const agent = typeof raw.agent === "string" ? raw.agent.trim() : "";
  if (!runId) reasons.push("invalid-run-id");
  if (!runnerId) reasons.push("invalid-runner-id");
  if (!role) reasons.push("invalid-role");
  if (!harness) reasons.push("invalid-harness");
  if (!agent) reasons.push("invalid-agent");
  if (reasons.length > 0) {
    return {
      ok: false,
      reasons,
      error: `invalid review identity: ${reasons.join(", ")}`,
    };
  }
  return {
    ok: true,
    identity: { runId, runnerId, role: role!, harness, agent },
  };
}

export function evaluateReviewIndependence(input: {
  reviewer: ReviewIdentity;
  producers: readonly ReviewIdentity[];
}): ReviewIndependenceDecision {
  const conflicts: ReviewIndependenceConflict[] = [];
  for (const producer of input.producers) {
    if (producer.role === "reviewer") continue;
    if (input.reviewer.runId === producer.runId) {
      conflicts.push({
        sourceRunId: producer.runId,
        role: producer.role,
        match: "run",
        identity: producer,
      });
      continue;
    }
    if (
      input.reviewer.runnerId === producer.runnerId &&
      input.reviewer.harness === producer.harness &&
      input.reviewer.agent === producer.agent
    ) {
      conflicts.push({
        sourceRunId: producer.runId,
        role: producer.role,
        match: "actor",
        identity: producer,
      });
    }
  }
  return {
    independent: conflicts.length === 0,
    conflicts,
    reason: conflicts.length > 0 ? "self-approval" : null,
  };
}

function normalizeFinding(raw: unknown): ReviewFinding | null {
  if (!isPlainObject(raw)) return null;
  const severity =
    typeof raw.severity === "string" &&
    (REVIEW_SEVERITIES as readonly string[]).includes(raw.severity)
      ? (raw.severity as ReviewSeverity)
      : null;
  const file = typeof raw.file === "string" ? raw.file.trim() : "";
  const line =
    raw.line === undefined || raw.line === null
      ? null
      : typeof raw.line === "number" &&
          Number.isInteger(raw.line) &&
          raw.line > 0
        ? raw.line
        : undefined;
  const description =
    typeof raw.description === "string" ? raw.description.trim() : "";
  const evidence =
    typeof raw.evidence === "string" ? raw.evidence.trim() : "";
  if (!severity || !file || line === undefined || !description || !evidence)
    return null;
  return { severity, file, line, description, evidence };
}

export function validateReviewDecision(
  raw: unknown,
): ReviewDecisionValidation {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid review decision: missing",
    };
  }
  const reasons = new Set<ReviewRefusalReason>();
  const verdict =
    typeof raw.verdict === "string" &&
    (REVIEW_VERDICTS as readonly string[]).includes(raw.verdict)
      ? (raw.verdict as ReviewVerdict)
      : null;
  if (!verdict) reasons.add("invalid");
  const rawFindings = raw.findings === undefined ? [] : raw.findings;
  const findings: ReviewFinding[] = [];
  if (!Array.isArray(rawFindings)) {
    reasons.add("findings-invalid");
  } else {
    for (const entry of rawFindings) {
      const finding = normalizeFinding(entry);
      if (!finding) reasons.add("findings-invalid");
      else findings.push(finding);
    }
  }
  if (verdict === "approved" && findings.length > 0)
    reasons.add("findings-present-on-approval");
  if (verdict === "findings" && findings.length === 0)
    reasons.add("findings-missing");

  const ordered = orderedReasons(reasons);
  if (ordered.length > 0) {
    return {
      ok: false,
      reasons: ordered,
      error: `invalid review decision: ${ordered.join(", ")}`,
    };
  }
  return { ok: true, decision: { verdict: verdict!, findings } };
}

function normalizeCheck(raw: unknown): ReviewCheck | null {
  if (!isPlainObject(raw)) return null;
  if (raw.source !== "runner") return null;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const command = typeof raw.command === "string" ? raw.command.trim() : "";
  if (
    !name ||
    !command ||
    (raw.status !== "passed" && raw.status !== "failed") ||
    !(
      raw.exitCode === null ||
      (typeof raw.exitCode === "number" && Number.isInteger(raw.exitCode))
    ) ||
    typeof raw.timedOut !== "boolean" ||
    typeof raw.outputChecksum !== "string" ||
    !SHA256_RE.test(raw.outputChecksum) ||
    typeof raw.durationMs !== "number" ||
    !Number.isFinite(raw.durationMs) ||
    raw.durationMs < 0
  )
    return null;
  return {
    name,
    command,
    source: "runner",
    status: raw.status,
    exitCode: raw.exitCode as number | null,
    timedOut: raw.timedOut,
    outputChecksum: raw.outputChecksum,
    durationMs: raw.durationMs,
  };
}

function normalizeEvidence(raw: unknown): ReviewEvidence | null {
  if (!isPlainObject(raw)) return null;
  const kind = typeof raw.kind === "string" ? raw.kind.trim() : "";
  if (
    !kind ||
    typeof raw.checksum !== "string" ||
    !SHA256_RE.test(raw.checksum) ||
    typeof raw.bytes !== "number" ||
    !Number.isSafeInteger(raw.bytes) ||
    raw.bytes < 0
  )
    return null;
  return { kind, checksum: raw.checksum, bytes: raw.bytes };
}

function canonicalBinding(review: Omit<ReviewArtifact, "bindingChecksum">) {
  return JSON.stringify({
    version: review.version,
    sourceRunId: review.sourceRunId,
    baseRef: review.baseRef,
    baseCommit: review.baseCommit,
    evaluatedCommit: review.evaluatedCommit,
    diffChecksum: review.diffChecksum,
    checks: review.checks.map((check) => ({
      name: check.name,
      command: check.command,
      source: check.source,
      status: check.status,
      exitCode: check.exitCode,
      timedOut: check.timedOut,
      outputChecksum: check.outputChecksum,
      durationMs: check.durationMs,
    })),
    evidence: review.evidence.map((entry) => ({
      kind: entry.kind,
      checksum: entry.checksum,
      bytes: entry.bytes,
    })),
    reviewer: {
      runId: review.reviewer.runId,
      runnerId: review.reviewer.runnerId,
      role: review.reviewer.role,
      harness: review.reviewer.harness,
      agent: review.reviewer.agent,
    },
    verdict: review.verdict,
    findings: review.findings.map((finding) => ({
      severity: finding.severity,
      file: finding.file,
      line: finding.line,
      description: finding.description,
      evidence: finding.evidence,
    })),
  });
}

export function reviewBindingChecksum(
  review: Omit<ReviewArtifact, "bindingChecksum">,
): string {
  return sha256(canonicalBinding(review));
}

export function validateReviewArtifact(
  raw: unknown,
  context: ReviewValidationContext = {},
): ReviewValidation {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid review artifact: missing",
    };
  }
  const reasons = new Set<ReviewRefusalReason>();
  if (raw.version !== REVIEW_VERSION) reasons.add("invalid");

  const sourceRunId =
    typeof raw.sourceRunId === "string" ? raw.sourceRunId.trim() : "";
  if (!sourceRunId) reasons.add("missing-binding");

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

  const diff = typeof raw.diff === "string" ? raw.diff : "";
  const diffChecksum =
    typeof raw.diffChecksum === "string" ? raw.diffChecksum.trim() : "";
  if (!SHA256_RE.test(diffChecksum)) reasons.add("missing-binding");
  if (!diff.trim()) reasons.add("diff-corrupt");
  else if (SHA256_RE.test(diffChecksum) && sha256(diff) !== diffChecksum)
    reasons.add("diff-corrupt");

  const identity = validateReviewIdentity(raw.reviewer);
  if (!identity.ok) reasons.add("identity-invalid");
  const reviewer = identity.ok ? identity.identity : null;
  if (reviewer && reviewer.role !== "reviewer") reasons.add("identity-invalid");

  const decision = validateReviewDecision({
    verdict: raw.verdict,
    findings: raw.findings ?? [],
  });
  if (!decision.ok) {
    for (const reason of decision.reasons) {
      if (reason === "invalid") reasons.add("invalid");
      else reasons.add(reason);
    }
  }

  const checks: ReviewCheck[] = [];
  let checksByName = new Map<string, ReviewCheck>();
  if (!Array.isArray(raw.checks) || raw.checks.length === 0) {
    reasons.add("checks-missing");
  } else {
    const names = new Set<string>();
    let allPassed = true;
    for (const entry of raw.checks) {
      if (isPlainObject(entry) && entry.source !== "runner") {
        reasons.add("harness-declaration");
        reasons.add("invalid");
        continue;
      }
      const check = normalizeCheck(entry);
      if (!check) {
        reasons.add("invalid");
        allPassed = false;
        continue;
      }
      if (names.has(check.name)) {
        reasons.add("invalid");
        continue;
      }
      names.add(check.name);
      const passed = check.status === "passed";
      const deterministicPass = !check.timedOut && check.exitCode === 0;
      if (passed !== deterministicPass) reasons.add("invalid");
      if (!passed || !deterministicPass) allPassed = false;
      checks.push(check);
    }
    checksByName = new Map(checks.map((check) => [check.name, check]));
    for (const required of context.requiredChecks ?? []) {
      const expectedName = required.name.trim();
      const requiredCheck = checksByName.get(expectedName);
      if (!requiredCheck) {
        reasons.add("checks-missing");
        continue;
      }
      if (
        typeof required.command === "string" &&
        required.command.trim() &&
        requiredCheck.command !== required.command.trim()
      )
        reasons.add("checks-mismatch");
    }
    if (
      decision.ok &&
      decision.decision.verdict === "approved" &&
      !allPassed
    ) {
      reasons.add("checks-failed");
    }
  }

  const evidence: ReviewEvidence[] = [];
  if (!Array.isArray(raw.evidence) || raw.evidence.length === 0) {
    reasons.add("evidence-missing");
  } else {
    const kinds = new Set<string>();
    for (const entry of raw.evidence) {
      const normalized = normalizeEvidence(entry);
      if (!normalized || kinds.has(normalized.kind)) {
        reasons.add("evidence-corrupt");
        continue;
      }
      kinds.add(normalized.kind);
      if (
        normalized.kind === "diff" &&
        SHA256_RE.test(diffChecksum) &&
        normalized.checksum !== diffChecksum
      ) {
        reasons.add("evidence-corrupt");
      }
      evidence.push(normalized);
    }
    for (const required of REVIEW_REQUIRED_EVIDENCE) {
      if (!kinds.has(required)) reasons.add("evidence-missing");
    }
  }

  const expected = context.expectedBinding;
  if (expected) {
    if (
      expected.sourceRunId !== undefined &&
      expected.sourceRunId !== sourceRunId
    )
      reasons.add("binding-mismatch");
    if (
      expected.evaluatedCommit !== undefined &&
      expected.evaluatedCommit !== evaluatedCommit
    )
      reasons.add("evaluated-commit-mismatch");
    if (
      expected.baseRef !== undefined &&
      expected.baseRef !== baseRef
    )
      reasons.add("base-mismatch");
    if (
      expected.baseCommit !== undefined &&
      expected.baseCommit !== baseCommit
    )
      reasons.add("base-mismatch");
    if (
      expected.diffChecksum !== undefined &&
      expected.diffChecksum !== diffChecksum
    )
      reasons.add("diff-mismatch");
  }

  if (reviewer && context.expectedReviewer) {
    const expected = context.expectedReviewer;
    if (
      (expected.runnerId !== undefined &&
        reviewer.runnerId !== expected.runnerId) ||
      (expected.harness !== undefined &&
        reviewer.harness !== expected.harness) ||
      (expected.agent !== undefined && reviewer.agent !== expected.agent)
    )
      reasons.add("reviewer-identity-mismatch");
  }

  if (context.producers && reviewer) {
    const independence = evaluateReviewIndependence({
      reviewer,
      producers: context.producers,
    });
    if (!independence.independent) {
      reasons.add("identity-not-independent");
      reasons.add("self-approval");
    }
  }

  if (context.persistedEvidence) {
    for (const entry of evidence) {
      const persisted = context.persistedEvidence[entry.kind];
      if (typeof persisted !== "string")
        reasons.add("evidence-missing");
      else if (persisted !== entry.checksum)
        reasons.add("evidence-corrupt");
    }
  }

  const baseReview: Omit<ReviewArtifact, "bindingChecksum"> = {
    version: REVIEW_VERSION,
    sourceRunId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    diff,
    diffChecksum,
    checks,
    evidence,
    reviewer: reviewer ?? {
      runId: "",
      runnerId: "",
      role: "reviewer" as const,
      harness: "",
      agent: "",
    },
    verdict: (decision.ok
      ? decision.decision.verdict
      : "approved") as ReviewVerdict,
    findings: decision.ok ? decision.decision.findings : [],
  };
  const expectedChecksum = reviewBindingChecksum(baseReview);
  if (
    typeof raw.bindingChecksum !== "string" ||
    !SHA256_RE.test(raw.bindingChecksum) ||
    raw.bindingChecksum !== expectedChecksum
  )
    reasons.add("binding-checksum-mismatch");

  const ordered = orderedReasons(reasons);
  if (ordered.length > 0) {
    return {
      ok: false,
      reasons: ordered,
      error: `invalid review artifact: ${ordered.join(", ")}`,
    };
  }
  const review: ReviewArtifact = {
    ...baseReview,
    bindingChecksum: expectedChecksum,
  };
  return {
    ok: true,
    review,
    summary: summarizeReview(review),
  };
}

export function summarizeReview(review: ReviewArtifact): ReviewSummary {
  return {
    version: review.version,
    sourceRunId: review.sourceRunId,
    baseRef: review.baseRef,
    baseCommit: review.baseCommit,
    evaluatedCommit: review.evaluatedCommit,
    diffChecksum: review.diffChecksum,
    checks: review.checks.map((check) => ({ ...check })),
    evidence: review.evidence.map((entry) => ({ ...entry })),
    reviewer: { ...review.reviewer },
    verdict: review.verdict,
    findingsCount: review.findings.length,
    findings: review.findings.map((finding) => ({ ...finding })),
    bindingChecksum: review.bindingChecksum,
  };
}

export function createReviewArtifact(input: ReviewInput): ReviewArtifact {
  const diffChecksum = sha256(input.diff);
  const baseReview: Omit<ReviewArtifact, "bindingChecksum"> = {
    version: REVIEW_VERSION,
    sourceRunId: input.sourceRunId,
    baseRef: input.baseRef,
    baseCommit: input.baseCommit,
    evaluatedCommit: input.evaluatedCommit,
    diff: input.diff,
    diffChecksum,
    checks: input.checks,
    evidence: input.evidence,
    reviewer: input.reviewer,
    verdict: input.verdict,
    findings: input.findings ?? [],
  };
  const bindingChecksum = reviewBindingChecksum(baseReview);
  const validated = validateReviewArtifact({
    ...baseReview,
    bindingChecksum,
  });
  if (!validated.ok) throw new Error(validated.error);
  return validated.review;
}

export function parseReviewArtifact(
  content: string,
  context: ReviewValidationContext = {},
): ReviewValidation {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    return {
      ok: false,
      reasons: ["invalid"],
      error: "invalid review artifact: invalid",
    };
  }
  return validateReviewArtifact(parsed, context);
}
