import { createHash } from "node:crypto";
import { isGitCommitSha, isPlainObject } from "./context";
import type { CurrentProjectBase } from "./proofs";
import { containsSensitiveText, redactSensitiveText } from "./redaction";
import {
  APPROVED_REFERENCE_SOURCE_KINDS,
  validateApprovedReference,
  type ApprovedReferenceFormat,
  type ApprovedReferenceSourceKind,
} from "./approved-reference";
import {
  VISUAL_EVIDENCE_ALLOWED_FORMATS,
  VISUAL_EVIDENCE_MIN_HEIGHT,
  VISUAL_EVIDENCE_MIN_WIDTH,
  normalizeVisualEvidenceDevice,
  validateVisualEvidence,
  visualEvidenceDeviceMatches,
  type VisualEvidenceDevice,
  type VisualEvidenceFormat,
  type VisualEvidenceMetadata,
} from "./visual-evidence";
import {
  scenarioMatchesEvidence,
  validateVisualCaptureContract,
  validateVisualEvidenceAgainstContract,
  type VisualCaptureContract,
  type VisualCaptureScenario,
} from "./visual-capture";
import {
  evaluateReviewIndependence,
  validateReviewIdentity,
  type ReviewFinding,
  type ReviewIdentity,
  type ReviewSeverity,
  type ReviewVerdict,
} from "./review";

export const VISUAL_REVIEW_ARTIFACT_KIND = "visual-review";
export const VISUAL_REVIEW_VERSION = 1;

export const VISUAL_REVIEW_VALIDITY_STATES = ["current", "stale"] as const;
export type VisualReviewValidityState =
  (typeof VISUAL_REVIEW_VALIDITY_STATES)[number];

export const VISUAL_REVIEW_STALE_REASONS = [
  "base-advanced",
  "base-ref-mismatch",
  "evaluated-commit-mismatch",
  "reference-version-changed",
] as const;
export type VisualReviewStaleReason =
  (typeof VISUAL_REVIEW_STALE_REASONS)[number];

export const VISUAL_REVIEW_REQUIRED_CHECKS = [
  "format",
  "dimensions",
  "checksum",
  "binding",
] as const;
export type VisualReviewCheckKind =
  (typeof VISUAL_REVIEW_REQUIRED_CHECKS)[number];

export const VISUAL_REVIEW_BLOCKING_SEVERITIES = [
  "critical",
  "high",
] as const;

export const VISUAL_REVIEW_REFUSAL_REASONS = [
  "missing",
  "invalid",
  "missing-binding",
  "binding-mismatch",
  "evaluated-commit-mismatch",
  "base-mismatch",
  "identity-invalid",
  "reviewer-run-mismatch",
  "reviewer-identity-mismatch",
  "identity-not-independent",
  "self-approval",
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
  "checks-missing",
  "checks-failed",
  "checks-mismatch",
  "findings-missing",
  "findings-invalid",
  "blocking-finding",
  "binding-checksum-mismatch",
  "secret-detected",
] as const;
export type VisualReviewRefusalReason =
  (typeof VISUAL_REVIEW_REFUSAL_REASONS)[number];

export interface VisualReviewReference {
  referenceId: string;
  referenceVersion: number;
  projectId: string;
  scenario: string;
  device: VisualEvidenceDevice;
  source: string;
  sourceKind: ApprovedReferenceSourceKind;
  format: ApprovedReferenceFormat;
  width: number;
  height: number;
  checksum: string;
}

export interface VisualReviewCapture {
  evidenceId: string;
  runId: string;
  scenario: string;
  device: VisualEvidenceDevice;
  steps: string[];
  expectedResult: string;
  observedResult: string;
  format: VisualEvidenceFormat;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
  role: "original";
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  referenceId: string;
  referenceVersion: number;
  referenceChecksum: string;
}

export interface VisualReviewCheck {
  kind: VisualReviewCheckKind;
  scenario: string;
  device: VisualEvidenceDevice;
  checksum: string;
  status: "passed" | "failed";
  detail: string;
}

export interface VisualReviewFinding {
  severity: ReviewSeverity;
  referenceId: string;
  referenceVersion: number;
  referenceChecksum?: string;
  device: VisualEvidenceDevice;
  scenario: string;
  deviation: string;
  evidence: string;
}

export interface VisualReviewDecision {
  verdict: ReviewVerdict;
  findings: VisualReviewFinding[];
}

export interface VisualReviewArtifact {
  version: 1;
  kind: "visual-review";
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  reviewer: ReviewIdentity;
  references: VisualReviewReference[];
  captures: VisualReviewCapture[];
  checks: VisualReviewCheck[];
  verdict: ReviewVerdict;
  findings: VisualReviewFinding[];
  bindingChecksum: string;
}

export interface VisualReviewInput {
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  reviewer: ReviewIdentity;
  references: VisualReviewReference[];
  captures: VisualReviewCapture[];
  checks: VisualReviewCheck[];
  verdict: ReviewVerdict;
  findings?: VisualReviewFinding[];
}

export interface VisualReviewSummary {
  version: 1;
  kind: "visual-review";
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  reviewer: ReviewIdentity;
  references: VisualReviewReference[];
  captures: VisualReviewCapture[];
  checks: VisualReviewCheck[];
  verdict: ReviewVerdict;
  findingsCount: number;
  findings: VisualReviewFinding[];
  bindingChecksum: string;
}

export interface VisualReviewExpectedBinding {
  sourceRunId?: string;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
}

export interface VisualReviewExpectedReference extends VisualReviewReference {
  bytes?: Uint8Array;
}

export interface VisualReviewPersistedEvidence {
  id: string;
  metadata: VisualEvidenceMetadata;
  bytes?: Uint8Array;
}

export interface VisualReviewValidationContext {
  expectedBinding?: VisualReviewExpectedBinding;
  projectId?: string | null;
  captureContract?: VisualCaptureContract;
  expectedReferences?: readonly VisualReviewExpectedReference[];
  persistedEvidence?: readonly VisualReviewPersistedEvidence[];
  producers?: readonly ReviewIdentity[];
  expectedReviewer?: Partial<
    Pick<ReviewIdentity, "runId" | "runnerId" | "harness" | "agent">
  >;
  requiredChecks?: readonly VisualReviewCheckKind[];
  knownSecrets?: readonly (string | null | undefined)[];
}

export type VisualReviewValidation =
  | {
      ok: true;
      review: VisualReviewArtifact;
      summary: VisualReviewSummary;
    }
  | {
      ok: false;
      reasons: VisualReviewRefusalReason[];
      error: string;
    };

export type VisualReviewDecisionValidation =
  | { ok: true; decision: VisualReviewDecision }
  | {
      ok: false;
      reasons: VisualReviewRefusalReason[];
      error: string;
    };

const SHA256_RE = /^[a-f0-9]{64}$/;
const BASE_REF_RE = /^[^\s\x00-\x1f\x7f]+$/;
const REVIEW_SEVERITIES: readonly ReviewSeverity[] = [
  "critical",
  "high",
  "medium",
  "low",
  "info",
];
const REVIEW_VERDICTS: readonly ReviewVerdict[] = ["approved", "findings"];

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

function orderedReasons(
  reasons: Set<VisualReviewRefusalReason>,
): VisualReviewRefusalReason[] {
  return VISUAL_REVIEW_REFUSAL_REASONS.filter((reason) =>
    reasons.has(reason),
  );
}

function errorMessage(
  reasons: readonly VisualReviewRefusalReason[],
): string {
  return `invalid visual review artifact: ${reasons.join(", ")}`;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

function normalizeDevice(
  raw: unknown,
  reasons: Set<VisualReviewRefusalReason>,
): VisualEvidenceDevice | null {
  const normalized = normalizeVisualEvidenceDevice(raw);
  for (const reason of normalized.reasons) reasons.add(reason);
  return normalized.device;
}

function sameDevice(
  expected: VisualEvidenceDevice,
  actual: VisualEvidenceDevice,
): boolean {
  return visualEvidenceDeviceMatches(expected, actual);
}

function addEvidenceReasons(
  reasons: Set<VisualReviewRefusalReason>,
  incoming: readonly string[],
  fallback: VisualReviewRefusalReason = "invalid-capture",
): void {
  const allowed = new Set<string>(VISUAL_REVIEW_REFUSAL_REASONS);
  for (const reason of incoming) {
    if (allowed.has(reason))
      reasons.add(reason as VisualReviewRefusalReason);
    else reasons.add(fallback);
  }
}

function normalizeReference(
  raw: unknown,
  reasons: Set<VisualReviewRefusalReason>,
): VisualReviewReference | null {
  if (!isPlainObject(raw)) {
    reasons.add("invalid-field");
    return null;
  }
  const referenceId = nonEmptyString(raw.referenceId);
  const referenceVersion = positiveInteger(raw.referenceVersion);
  const projectId = nonEmptyString(raw.projectId);
  const scenario = nonEmptyString(raw.scenario);
  const device = normalizeDevice(raw.device, reasons);
  const source = nonEmptyString(raw.source);
  const sourceKind =
    typeof raw.sourceKind === "string" &&
    (APPROVED_REFERENCE_SOURCE_KINDS as readonly string[]).includes(
      raw.sourceKind,
    )
      ? (raw.sourceKind as ApprovedReferenceSourceKind)
      : null;
  const format =
    typeof raw.format === "string" &&
    (VISUAL_EVIDENCE_ALLOWED_FORMATS as readonly string[]).includes(raw.format)
      ? (raw.format as ApprovedReferenceFormat)
      : null;
  const width = positiveInteger(raw.width);
  const height = positiveInteger(raw.height);
  const checksum = typeof raw.checksum === "string" ? raw.checksum : "";
  if (!referenceId) reasons.add("missing-field");
  if (!referenceVersion) reasons.add("missing-field");
  if (!projectId) reasons.add("missing-field");
  if (!scenario) reasons.add("missing-field");
  if (!source) reasons.add("missing-field");
  if (!sourceKind) reasons.add("invalid-field");
  if (!format) reasons.add("unsupported-format");
  if (!width || !height) reasons.add("invalid-field");
  if (!SHA256_RE.test(checksum)) reasons.add("checksum-mismatch");
  if (width && width < VISUAL_EVIDENCE_MIN_WIDTH)
    reasons.add("dimensions-too-small");
  if (height && height < VISUAL_EVIDENCE_MIN_HEIGHT)
    reasons.add("dimensions-too-small");
  if (
    !referenceId ||
    !referenceVersion ||
    !projectId ||
    !scenario ||
    !device ||
    !source ||
    !sourceKind ||
    !format ||
    !width ||
    !height ||
    !SHA256_RE.test(checksum)
  )
    return null;
  return {
    referenceId,
    referenceVersion,
    projectId,
    scenario,
    device,
    source,
    sourceKind,
    format,
    width,
    height,
    checksum,
  };
}

function normalizeCapture(
  raw: unknown,
  reasons: Set<VisualReviewRefusalReason>,
): VisualReviewCapture | null {
  if (!isPlainObject(raw)) {
    reasons.add("invalid-field");
    return null;
  }
  if (
    raw.role !== "original" ||
    raw.derivedFrom !== undefined ||
    raw.derivativeOf !== undefined
  )
    reasons.add("derivative-not-original");
  if (raw.role === undefined) reasons.add("missing-field");
  const evidenceId = nonEmptyString(raw.evidenceId);
  const runId = nonEmptyString(raw.runId);
  const scenario = nonEmptyString(raw.scenario);
  const device = normalizeDevice(raw.device, reasons);
  let steps: string[] | null = null;
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    reasons.add("missing-field");
  } else {
    const normalized: string[] = [];
    for (const entry of raw.steps) {
      const value = nonEmptyString(entry);
      if (!value) {
        reasons.add("invalid-field");
        break;
      }
      normalized.push(value);
    }
    if (normalized.length === raw.steps.length) steps = normalized;
  }
  const expectedResult = nonEmptyString(raw.expectedResult);
  const observedResult = nonEmptyString(raw.observedResult);
  const format =
    typeof raw.format === "string" &&
    (VISUAL_EVIDENCE_ALLOWED_FORMATS as readonly string[]).includes(raw.format)
      ? (raw.format as VisualEvidenceFormat)
      : null;
  const width = positiveInteger(raw.width);
  const height = positiveInteger(raw.height);
  const bytes = positiveInteger(raw.bytes);
  const checksum = typeof raw.checksum === "string" ? raw.checksum : "";
  const baseRef = nonEmptyString(raw.baseRef);
  const baseCommit = typeof raw.baseCommit === "string" ? raw.baseCommit.trim() : "";
  const evaluatedCommit =
    typeof raw.evaluatedCommit === "string" ? raw.evaluatedCommit.trim() : "";
  const referenceId = nonEmptyString(raw.referenceId);
  const referenceVersion = positiveInteger(raw.referenceVersion);
  const referenceChecksum =
    typeof raw.referenceChecksum === "string" ? raw.referenceChecksum : "";
  if (!evidenceId) reasons.add("missing-field");
  if (!runId) reasons.add("missing-field");
  if (!scenario) reasons.add("missing-field");
  if (!steps) reasons.add("missing-field");
  if (!expectedResult) reasons.add("missing-field");
  if (!observedResult) reasons.add("missing-field");
  if (!format) reasons.add("unsupported-format");
  if (!width || !height) reasons.add("missing-field");
  if (width && width < VISUAL_EVIDENCE_MIN_WIDTH)
    reasons.add("dimensions-too-small");
  if (height && height < VISUAL_EVIDENCE_MIN_HEIGHT)
    reasons.add("dimensions-too-small");
  if (!bytes) reasons.add("missing-field");
  if (!SHA256_RE.test(checksum)) reasons.add("checksum-mismatch");
  if (!baseRef) reasons.add("missing-field");
  if (!isGitCommitSha(baseCommit) || !isGitCommitSha(evaluatedCommit))
    reasons.add("missing-field");
  if (!referenceId) reasons.add("reference-missing");
  if (!referenceVersion) reasons.add("reference-missing");
  if (!SHA256_RE.test(referenceChecksum)) reasons.add("reference-mismatch");
  if (
    !evidenceId ||
    !runId ||
    !scenario ||
    !device ||
    !steps ||
    !expectedResult ||
    !observedResult ||
    !format ||
    !width ||
    !height ||
    !bytes ||
    !SHA256_RE.test(checksum) ||
    !baseRef ||
    !isGitCommitSha(baseCommit) ||
    !isGitCommitSha(evaluatedCommit) ||
    !referenceId ||
    !referenceVersion ||
    !SHA256_RE.test(referenceChecksum) ||
    raw.role !== "original"
  )
    return null;
  return {
    evidenceId,
    runId,
    scenario,
    device,
    steps,
    expectedResult,
    observedResult,
    format,
    width,
    height,
    bytes,
    checksum,
    role: "original",
    baseRef,
    baseCommit,
    evaluatedCommit,
    referenceId,
    referenceVersion,
    referenceChecksum,
  };
}

function normalizeCheck(
  raw: unknown,
  reasons: Set<VisualReviewRefusalReason>,
): VisualReviewCheck | null {
  if (!isPlainObject(raw)) {
    reasons.add("invalid-field");
    return null;
  }
  const kind =
    typeof raw.kind === "string" &&
    (VISUAL_REVIEW_REQUIRED_CHECKS as readonly string[]).includes(raw.kind)
      ? (raw.kind as VisualReviewCheckKind)
      : null;
  const scenario = nonEmptyString(raw.scenario);
  const device = normalizeDevice(raw.device, reasons);
  const checksum = typeof raw.checksum === "string" ? raw.checksum : "";
  const status =
    raw.status === "passed" || raw.status === "failed" ? raw.status : null;
  if (!kind) reasons.add("checks-mismatch");
  if (!scenario) reasons.add("invalid-field");
  if (!SHA256_RE.test(checksum)) reasons.add("checksum-mismatch");
  if (!status) reasons.add("invalid-field");
  if (!kind || !scenario || !device || !SHA256_RE.test(checksum) || !status)
    return null;
  return {
    kind,
    scenario,
    device,
    checksum,
    status,
    detail: typeof raw.detail === "string" ? raw.detail : "",
  };
}

function normalizeFinding(
  raw: unknown,
  reasons: Set<VisualReviewRefusalReason>,
): VisualReviewFinding | null {
  if (!isPlainObject(raw)) {
    reasons.add("findings-invalid");
    return null;
  }
  const severity =
    typeof raw.severity === "string" &&
    (REVIEW_SEVERITIES as readonly string[]).includes(raw.severity)
      ? (raw.severity as ReviewSeverity)
      : null;
  const referenceRaw = isPlainObject(raw.reference) ? raw.reference : {};
  const referenceId =
    nonEmptyString(raw.referenceId) ?? nonEmptyString(referenceRaw.referenceId) ??
    nonEmptyString(referenceRaw.id);
  const referenceVersion =
    positiveInteger(raw.referenceVersion) ??
    positiveInteger(referenceRaw.referenceVersion) ??
    positiveInteger(referenceRaw.version);
  const referenceChecksum =
    nonEmptyString(raw.referenceChecksum) ??
    nonEmptyString(referenceRaw.checksum) ??
    undefined;
  const device = normalizeDevice(raw.device, reasons);
  const scenario = nonEmptyString(raw.scenario);
  const deviation =
    nonEmptyString(raw.deviation) ?? nonEmptyString(raw.description);
  const evidence = nonEmptyString(raw.evidence);
  if (!severity || !referenceId || !referenceVersion || !device || !scenario || !deviation || !evidence) {
    reasons.add("findings-invalid");
    return null;
  }
  if (referenceChecksum && !SHA256_RE.test(referenceChecksum)) {
    reasons.add("findings-invalid");
    return null;
  }
  return {
    severity,
    referenceId,
    referenceVersion,
    ...(referenceChecksum ? { referenceChecksum } : {}),
    device,
    scenario,
    deviation,
    evidence,
  };
}

export function isBlockingVisualReviewFinding(
  finding: Pick<VisualReviewFinding, "severity">,
): boolean {
  return (VISUAL_REVIEW_BLOCKING_SEVERITIES as readonly string[]).includes(
    finding.severity,
  );
}

export function redactVisualReviewFindings(
  findings: readonly VisualReviewFinding[],
  knownSecrets: readonly (string | null | undefined)[] = [],
): VisualReviewFinding[] {
  return findings.map((finding) => ({
    ...finding,
    deviation: redactSensitiveText(finding.deviation, knownSecrets),
    evidence: redactSensitiveText(finding.evidence, knownSecrets),
  }));
}

export function visualFindingsToReviewFindings(
  findings: readonly VisualReviewFinding[],
): ReviewFinding[] {
  return findings.map((finding) => ({
    severity: finding.severity,
    file: `visual:${finding.scenario}`,
    line: null,
    description: `${finding.deviation} (referência ${finding.referenceId} v${finding.referenceVersion}, dispositivo ${finding.device.name} ${finding.device.viewportWidth}×${finding.device.viewportHeight}, cenário ${finding.scenario})`,
    evidence: finding.evidence,
  }));
}

function reviewFindingKey(finding: ReviewFinding): string {
  return JSON.stringify([
    finding.severity,
    finding.file,
    finding.line,
    finding.description,
    finding.evidence,
  ]);
}

export function mergeVisualFindingsIntoReviewDecision(input: {
  verdict: ReviewVerdict;
  findings: readonly ReviewFinding[];
  visualFindings: readonly VisualReviewFinding[];
}): { verdict: ReviewVerdict; findings: ReviewFinding[] } {
  const findings: ReviewFinding[] = [];
  const seen = new Set<string>();
  for (const finding of [
    ...input.findings,
    ...visualFindingsToReviewFindings(input.visualFindings),
  ]) {
    const key = reviewFindingKey(finding);
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({ ...finding });
  }
  const verdict: ReviewVerdict =
    input.visualFindings.length > 0 ? "findings" : input.verdict;
  return { verdict, findings };
}

export function validateVisualReviewDecision(
  raw: unknown,
): VisualReviewDecisionValidation {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid visual review decision: missing",
    };
  }
  const reasons = new Set<VisualReviewRefusalReason>();
  const verdict =
    typeof raw.verdict === "string" &&
    (REVIEW_VERDICTS as readonly string[]).includes(raw.verdict)
      ? (raw.verdict as ReviewVerdict)
      : null;
  if (!verdict) reasons.add("invalid");
  const rawFindings = raw.findings === undefined ? [] : raw.findings;
  const findings: VisualReviewFinding[] = [];
  if (!Array.isArray(rawFindings)) {
    reasons.add("findings-invalid");
  } else {
    for (const entry of rawFindings) {
      const finding = normalizeFinding(entry, reasons);
      if (finding) findings.push(finding);
    }
  }
  if (verdict === "findings" && findings.length === 0 && !reasons.has("findings-invalid"))
    reasons.add("findings-missing");
  if (
    verdict === "approved" &&
    findings.some((finding) => isBlockingVisualReviewFinding(finding))
  )
    reasons.add("blocking-finding");
  const ordered = orderedReasons(reasons);
  if (ordered.length > 0) {
    return {
      ok: false,
      reasons: ordered,
      error: `invalid visual review decision: ${ordered.join(", ")}`,
    };
  }
  return { ok: true, decision: { verdict: verdict!, findings } };
}

function canonicalBinding(
  review: Omit<VisualReviewArtifact, "bindingChecksum">,
): string {
  return JSON.stringify({
    version: review.version,
    kind: review.kind,
    sourceRunId: review.sourceRunId,
    baseRef: review.baseRef,
    baseCommit: review.baseCommit,
    evaluatedCommit: review.evaluatedCommit,
    reviewer: {
      runId: review.reviewer.runId,
      runnerId: review.reviewer.runnerId,
      role: review.reviewer.role,
      harness: review.reviewer.harness,
      agent: review.reviewer.agent,
    },
    references: review.references.map((reference) => ({
      referenceId: reference.referenceId,
      referenceVersion: reference.referenceVersion,
      projectId: reference.projectId,
      scenario: reference.scenario,
      device: reference.device,
      source: reference.source,
      sourceKind: reference.sourceKind,
      format: reference.format,
      width: reference.width,
      height: reference.height,
      checksum: reference.checksum,
    })),
    captures: review.captures.map((capture) => ({
      evidenceId: capture.evidenceId,
      runId: capture.runId,
      scenario: capture.scenario,
      device: capture.device,
      steps: capture.steps,
      expectedResult: capture.expectedResult,
      observedResult: capture.observedResult,
      format: capture.format,
      width: capture.width,
      height: capture.height,
      bytes: capture.bytes,
      checksum: capture.checksum,
      role: capture.role,
      baseRef: capture.baseRef,
      baseCommit: capture.baseCommit,
      evaluatedCommit: capture.evaluatedCommit,
      referenceId: capture.referenceId,
      referenceVersion: capture.referenceVersion,
      referenceChecksum: capture.referenceChecksum,
    })),
    checks: review.checks.map((check) => ({
      kind: check.kind,
      scenario: check.scenario,
      device: check.device,
      checksum: check.checksum,
      status: check.status,
      detail: check.detail,
    })),
    verdict: review.verdict,
    findings: review.findings.map((finding) => ({
      severity: finding.severity,
      referenceId: finding.referenceId,
      referenceVersion: finding.referenceVersion,
      referenceChecksum: finding.referenceChecksum ?? null,
      device: finding.device,
      scenario: finding.scenario,
      deviation: finding.deviation,
      evidence: finding.evidence,
    })),
  });
}

export function visualReviewBindingChecksum(
  review: Omit<VisualReviewArtifact, "bindingChecksum">,
): string {
  return sha256(canonicalBinding(review));
}

function expectedReferenceFor(
  scenario: VisualCaptureScenario,
  references: readonly VisualReviewReference[],
): VisualReviewReference | undefined {
  return references.find(
    (reference) =>
      reference.scenario === scenario.scenario &&
      sameDevice(reference.device, scenario.device),
  );
}

function referenceMetadata(
  reference: VisualReviewReference,
): Record<string, unknown> {
  return {
    version: 1,
    projectId: reference.projectId,
    scenario: reference.scenario,
    source: reference.source,
    sourceKind: reference.sourceKind,
    device: reference.device,
    format: reference.format,
    width: reference.width,
    height: reference.height,
    bytes: 0,
    checksum: reference.checksum,
  };
}

export function validateVisualReviewArtifact(
  raw: unknown,
  context: VisualReviewValidationContext = {},
): VisualReviewValidation {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing"],
      error: errorMessage(["missing"]),
    };
  }
  const reasons = new Set<VisualReviewRefusalReason>();
  let serialized = "";
  try {
    serialized = JSON.stringify(raw);
  } catch {
    serialized = "";
  }
  if (serialized && containsSensitiveText(serialized, context.knownSecrets))
    reasons.add("secret-detected");

  if (raw.version !== VISUAL_REVIEW_VERSION || raw.kind !== VISUAL_REVIEW_ARTIFACT_KIND)
    reasons.add("invalid");

  const sourceRunId =
    typeof raw.sourceRunId === "string" ? raw.sourceRunId.trim() : "";
  const baseRef = typeof raw.baseRef === "string" ? raw.baseRef.trim() : "";
  const baseCommit =
    typeof raw.baseCommit === "string" ? raw.baseCommit.trim() : "";
  const evaluatedCommit =
    typeof raw.evaluatedCommit === "string"
      ? raw.evaluatedCommit.trim()
      : "";
  if (!sourceRunId) reasons.add("missing-binding");
  if (!baseRef || baseRef.length > 512 || !BASE_REF_RE.test(baseRef))
    reasons.add("missing-binding");
  if (!isGitCommitSha(baseCommit)) reasons.add("missing-binding");
  if (!isGitCommitSha(evaluatedCommit)) reasons.add("missing-binding");

  const identity = validateReviewIdentity(raw.reviewer);
  if (!identity.ok) reasons.add("identity-invalid");
  const reviewer = identity.ok ? identity.identity : null;
  if (reviewer && reviewer.role !== "reviewer")
    reasons.add("identity-invalid");

  const references: VisualReviewReference[] = [];
  if (!Array.isArray(raw.references) || raw.references.length === 0) {
    reasons.add("reference-missing");
  } else {
    const seen = new Set<string>();
    for (const entry of raw.references) {
      const reference = normalizeReference(entry, reasons);
      if (!reference) continue;
      const key = `${reference.referenceId}:${reference.referenceVersion}`;
      if (seen.has(key)) {
        reasons.add("invalid-field");
        continue;
      }
      seen.add(key);
      if (
        context.projectId !== undefined &&
        context.projectId !== null &&
        reference.projectId !== context.projectId
      )
        reasons.add("reference-mismatch");
      references.push(reference);
    }
  }

  const captures: VisualReviewCapture[] = [];
  if (!Array.isArray(raw.captures) || raw.captures.length === 0) {
    reasons.add("missing-capture");
  } else {
    const seen = new Set<string>();
    for (const entry of raw.captures) {
      const capture = normalizeCapture(entry, reasons);
      if (!capture) continue;
      if (seen.has(capture.evidenceId)) {
        reasons.add("invalid-field");
        continue;
      }
      seen.add(capture.evidenceId);
      captures.push(capture);
    }
  }

  const checks: VisualReviewCheck[] = [];
  if (!Array.isArray(raw.checks) || raw.checks.length === 0) {
    reasons.add("checks-missing");
  } else {
    for (const entry of raw.checks) {
      const check = normalizeCheck(entry, reasons);
      if (check) checks.push(check);
    }
  }

  const requiredChecks = context.requiredChecks ?? VISUAL_REVIEW_REQUIRED_CHECKS;
  for (const capture of captures) {
    for (const kind of requiredChecks) {
      const matching = checks.filter(
        (check) =>
          check.kind === kind &&
          check.scenario === capture.scenario &&
          sameDevice(check.device, capture.device) &&
          check.checksum === capture.checksum,
      );
      if (matching.length === 0) {
        reasons.add("checks-missing");
        continue;
      }
      if (matching.some((check) => check.status !== "passed"))
        reasons.add("checks-failed");
      if (matching.length > 1 && matching.some((check) => check.status === "failed"))
        reasons.add("checks-mismatch");
    }
  }
  for (const check of checks) {
    const belongs = captures.some(
      (capture) =>
        capture.scenario === check.scenario &&
        sameDevice(capture.device, check.device) &&
        capture.checksum === check.checksum,
    );
    if (!belongs) reasons.add("checks-mismatch");
  }

  let contract: VisualCaptureContract | null = null;
  if (context.captureContract) {
    const validation = validateVisualCaptureContract(context.captureContract);
    if (validation.ok) contract = validation.contract;
    else reasons.add("contract-mismatch");
  }

  if (context.expectedReferences) {
    const requiredScenarios: VisualCaptureScenario[] = contract
      ? contract.scenarios
      : context.expectedReferences.map((reference) => ({
          scenario: reference.scenario,
          device: reference.device,
          steps: [],
          expectedResult: "",
        }));
    for (const scenario of requiredScenarios) {
      const expected = context.expectedReferences.find(
        (reference) =>
          reference.scenario === scenario.scenario &&
          sameDevice(reference.device, scenario.device),
      );
      if (!expected) {
        reasons.add("reference-missing");
        continue;
      }
      const matched = references.find(
        (reference) =>
          reference.referenceId === expected.referenceId &&
          reference.referenceVersion === expected.referenceVersion &&
          reference.scenario === expected.scenario &&
          sameDevice(reference.device, expected.device) &&
          reference.checksum === expected.checksum &&
          reference.projectId === expected.projectId &&
          reference.source === expected.source &&
          reference.sourceKind === expected.sourceKind &&
          reference.format === expected.format &&
          reference.width === expected.width &&
          reference.height === expected.height,
      );
      if (!matched) {
        reasons.add("reference-mismatch");
        continue;
      }
      if (!expected.bytes || expected.bytes.byteLength === 0) {
        reasons.add("missing-image");
        reasons.add("reference-mismatch");
      } else {
        const metadata = {
          ...referenceMetadata(expected),
          bytes: expected.bytes.byteLength,
        };
        const refValidation = validateApprovedReference(
          { metadata, bytes: expected.bytes },
          { expectedProjectId: context.projectId },
        );
        if (!refValidation.ok) {
          addEvidenceReasons(reasons, refValidation.reasons, "reference-mismatch");
          reasons.add("reference-mismatch");
        }
      }
    }
  }

  for (const capture of captures) {
    const reference = references.find(
      (entry) =>
        entry.referenceId === capture.referenceId &&
        entry.referenceVersion === capture.referenceVersion &&
        entry.scenario === capture.scenario &&
        sameDevice(entry.device, capture.device),
    );
    if (!reference) {
      reasons.add("reference-missing");
      continue;
    }
    if (
      reference.checksum !== capture.referenceChecksum ||
      reference.checksum !== capture.referenceChecksum
    )
      reasons.add("reference-mismatch");
    if (capture.runId !== sourceRunId || capture.baseRef !== baseRef || capture.baseCommit !== baseCommit || capture.evaluatedCommit !== evaluatedCommit)
      reasons.add("binding-mismatch");
  }

  if (contract) {
    for (const scenario of contract.scenarios) {
      const matched = captures.some(
        (capture) =>
          scenarioMatchesEvidence(scenario, capture) &&
          capture.runId === sourceRunId &&
          capture.baseRef === baseRef &&
          capture.baseCommit === baseCommit &&
          capture.evaluatedCommit === evaluatedCommit,
      );
      if (!matched) {
        reasons.add("missing-capture");
        reasons.add("coverage-incomplete");
      }
    }
  }

  if (context.persistedEvidence) {
    for (const capture of captures) {
      const backed = context.persistedEvidence.some(
        (persisted) => persisted.id === capture.evidenceId,
      );
      if (!backed) reasons.add("invalid-capture");
    }
    for (const persisted of context.persistedEvidence) {
      if (persisted.bytes === undefined) {
        reasons.add("missing-image");
        reasons.add("invalid-capture");
      }
      const validation = validateVisualEvidence(
        { metadata: persisted.metadata, bytes: persisted.bytes },
        {
          expected: {
            runId: sourceRunId,
            baseRef,
            baseCommit,
            evaluatedCommit,
          },
          knownSecrets: context.knownSecrets,
        },
      );
      if (!validation.ok) {
        addEvidenceReasons(reasons, validation.reasons);
        reasons.add("invalid-capture");
      }
      if (contract) {
        const contractMatch = validateVisualEvidenceAgainstContract(
          persisted.metadata,
          contract,
        );
        if (!contractMatch.ok) {
          reasons.add("contract-mismatch");
          reasons.add("invalid-capture");
        }
      }
      const capture = captures.find(
        (entry) => entry.evidenceId === persisted.id,
      );
      if (!capture) {
        reasons.add("invalid-capture");
        continue;
      }
      const metadata = persisted.metadata;
      if (
        capture.checksum !== metadata.checksum ||
        capture.width !== metadata.width ||
        capture.height !== metadata.height ||
        capture.format !== metadata.format ||
        capture.scenario !== metadata.scenario ||
        capture.runId !== metadata.runId ||
        capture.baseRef !== metadata.baseRef ||
        capture.baseCommit !== metadata.baseCommit ||
        capture.evaluatedCommit !== metadata.evaluatedCommit ||
        !sameDevice(capture.device, metadata.device) ||
        capture.steps.join("\n") !== metadata.steps.join("\n") ||
        capture.expectedResult !== metadata.expectedResult ||
        capture.observedResult !== metadata.observedResult
      ) {
        if (capture.checksum !== metadata.checksum)
          reasons.add("checksum-mismatch");
        if (
          capture.width !== metadata.width ||
          capture.height !== metadata.height
        )
          reasons.add("dimensions-mismatch");
        if (capture.format !== metadata.format) reasons.add("format-mismatch");
        if (
          capture.runId !== metadata.runId ||
          capture.baseRef !== metadata.baseRef ||
          capture.baseCommit !== metadata.baseCommit ||
          capture.evaluatedCommit !== metadata.evaluatedCommit
        )
          reasons.add("binding-mismatch");
        reasons.add("invalid-capture");
      }
    }
  }

  const verdict =
    typeof raw.verdict === "string" &&
    (REVIEW_VERDICTS as readonly string[]).includes(raw.verdict)
      ? (raw.verdict as ReviewVerdict)
      : null;
  if (!verdict) reasons.add("invalid");
  const findings: VisualReviewFinding[] = [];
  const rawFindings = raw.findings === undefined ? [] : raw.findings;
  if (!Array.isArray(rawFindings)) {
    reasons.add("findings-invalid");
  } else {
    for (const entry of rawFindings) {
      const finding = normalizeFinding(entry, reasons);
      if (!finding) continue;
      const reference = references.find(
        (item) =>
          item.referenceId === finding.referenceId &&
          item.referenceVersion === finding.referenceVersion &&
          item.scenario === finding.scenario &&
          sameDevice(item.device, finding.device),
      );
      if (!reference) {
        reasons.add("findings-invalid");
        reasons.add("reference-mismatch");
        continue;
      }
      if (
        finding.referenceChecksum &&
        finding.referenceChecksum !== reference.checksum
      ) {
        reasons.add("findings-invalid");
        reasons.add("reference-mismatch");
        continue;
      }
      const captureMatches = captures.some(
        (capture) =>
          capture.scenario === finding.scenario &&
          sameDevice(capture.device, finding.device) &&
          capture.referenceId === finding.referenceId &&
          capture.referenceVersion === finding.referenceVersion,
      );
      if (!captureMatches) {
        reasons.add("findings-invalid");
        continue;
      }
      findings.push({
        ...finding,
        referenceChecksum: reference.checksum,
      });
    }
  }
  if (verdict === "findings" && findings.length === 0 && !reasons.has("findings-invalid"))
    reasons.add("findings-missing");
  if (
    verdict === "approved" &&
    findings.some((finding) => isBlockingVisualReviewFinding(finding))
  )
    reasons.add("blocking-finding");

  const expected = context.expectedBinding;
  if (expected) {
    if (
      expected.sourceRunId !== undefined &&
      expected.sourceRunId !== sourceRunId
    )
      reasons.add("binding-mismatch");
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
      expected.evaluatedCommit !== undefined &&
      expected.evaluatedCommit !== evaluatedCommit
    )
      reasons.add("evaluated-commit-mismatch");
  }

  if (reviewer && context.expectedReviewer) {
    const expectedReviewer = context.expectedReviewer;
    if (
      expectedReviewer.runId !== undefined &&
      reviewer.runId !== expectedReviewer.runId
    )
      reasons.add("reviewer-run-mismatch");
    if (
      (expectedReviewer.runnerId !== undefined &&
        reviewer.runnerId !== expectedReviewer.runnerId) ||
      (expectedReviewer.harness !== undefined &&
        reviewer.harness !== expectedReviewer.harness) ||
      (expectedReviewer.agent !== undefined &&
        reviewer.agent !== expectedReviewer.agent)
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

  const baseReview: Omit<VisualReviewArtifact, "bindingChecksum"> = {
    version: VISUAL_REVIEW_VERSION,
    kind: VISUAL_REVIEW_ARTIFACT_KIND,
    sourceRunId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    reviewer: reviewer ?? {
      runId: "",
      runnerId: "",
      role: "reviewer",
      harness: "",
      agent: "",
    },
    references,
    captures,
    checks,
    verdict: (verdict ?? "approved") as ReviewVerdict,
    findings,
  };
  const expectedChecksum = visualReviewBindingChecksum(baseReview);
  if (
    typeof raw.bindingChecksum !== "string" ||
    !SHA256_RE.test(raw.bindingChecksum) ||
    raw.bindingChecksum !== expectedChecksum
  )
    reasons.add("binding-checksum-mismatch");

  const ordered = orderedReasons(reasons);
  if (ordered.length > 0) {
    return { ok: false, reasons: ordered, error: errorMessage(ordered) };
  }
  const review: VisualReviewArtifact = {
    ...baseReview,
    bindingChecksum: expectedChecksum,
  };
  return {
    ok: true,
    review,
    summary: summarizeVisualReview(review),
  };
}

export function summarizeVisualReview(
  review: VisualReviewArtifact,
): VisualReviewSummary {
  return {
    version: review.version,
    kind: review.kind,
    sourceRunId: review.sourceRunId,
    baseRef: review.baseRef,
    baseCommit: review.baseCommit,
    evaluatedCommit: review.evaluatedCommit,
    reviewer: { ...review.reviewer },
    references: review.references.map((reference) => ({
      ...reference,
      device: { ...reference.device },
    })),
    captures: review.captures.map((capture) => ({
      ...capture,
      device: { ...capture.device },
      steps: [...capture.steps],
    })),
    checks: review.checks.map((check) => ({
      ...check,
      device: { ...check.device },
    })),
    verdict: review.verdict,
    findingsCount: review.findings.length,
    findings: review.findings.map((finding) => ({
      ...finding,
      device: { ...finding.device },
    })),
    bindingChecksum: review.bindingChecksum,
  };
}

export function createVisualReviewArtifact(
  input: VisualReviewInput,
): VisualReviewArtifact {
  const baseReview: Omit<VisualReviewArtifact, "bindingChecksum"> = {
    version: VISUAL_REVIEW_VERSION,
    kind: VISUAL_REVIEW_ARTIFACT_KIND,
    sourceRunId: input.sourceRunId,
    baseRef: input.baseRef,
    baseCommit: input.baseCommit,
    evaluatedCommit: input.evaluatedCommit,
    reviewer: {
      runId: input.reviewer.runId,
      runnerId: input.reviewer.runnerId,
      role: input.reviewer.role,
      harness: input.reviewer.harness,
      agent: input.reviewer.agent,
    },
    references: input.references.map((reference) => ({
      ...reference,
      device: { ...reference.device },
    })),
    captures: input.captures.map((capture) => ({
      ...capture,
      device: { ...capture.device },
      steps: [...capture.steps],
    })),
    checks: input.checks.map((check) => ({
      ...check,
      device: { ...check.device },
    })),
    verdict: input.verdict,
    findings: (input.findings ?? []).map((finding) => ({
      ...finding,
      device: { ...finding.device },
    })),
  };
  const bindingChecksum = visualReviewBindingChecksum(baseReview);
  const validated = validateVisualReviewArtifact({
    ...baseReview,
    bindingChecksum,
  });
  if (!validated.ok) throw new Error(validated.error);
  return validated.review;
}

export function parseVisualReviewArtifact(
  content: string,
  context: VisualReviewValidationContext = {},
): VisualReviewValidation {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    return {
      ok: false,
      reasons: ["invalid"],
      error: errorMessage(["invalid"]),
    };
  }
  return validateVisualReviewArtifact(parsed, context);
}

export interface VisualReviewValidityFacts {
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  validity?: VisualReviewValidityState;
  staleReason?: VisualReviewStaleReason | null;
  references?: readonly VisualReviewReference[];
}

export interface VisualReviewReferenceChange {
  scenario: string;
  device: VisualEvidenceDevice;
  previousReferenceId: string;
  previousReferenceVersion: number;
  previousChecksum: string;
  currentReferenceId: string;
  currentReferenceVersion: number;
  currentChecksum: string;
}

export interface VisualReviewMissingReference {
  scenario: string;
  device: VisualEvidenceDevice;
}

export interface VisualReviewValidityDecision {
  validity: VisualReviewValidityState;
  stale: boolean;
  reasons: VisualReviewStaleReason[];
  staleReason: VisualReviewStaleReason | null;
  proofBase: { ref: string; commit: string };
  currentBase: { ref: string; commit: string } | null;
  expectedEvaluatedCommit: string | null;
  referenceChanges: VisualReviewReferenceChange[];
  missingReferences: VisualReviewMissingReference[];
}

export function evaluateVisualReviewValidity(input: {
  visualReview: VisualReviewValidityFacts;
  currentBase: CurrentProjectBase | null;
  expectedEvaluatedCommit?: string | null;
  currentReferences?: readonly VisualReviewReference[];
}): VisualReviewValidityDecision {
  const review = input.visualReview;
  const reasons = new Set<VisualReviewStaleReason>();
  if (review.validity === "stale") {
    if (
      review.staleReason &&
      (VISUAL_REVIEW_STALE_REASONS as readonly string[]).includes(
        review.staleReason,
      )
    )
      reasons.add(review.staleReason);
    else reasons.add("base-advanced");
  }
  if (input.currentBase) {
    if (review.baseCommit !== input.currentBase.commit)
      reasons.add("base-advanced");
    if (review.baseRef !== input.currentBase.ref)
      reasons.add("base-ref-mismatch");
  }
  const expectedEvaluatedCommit =
    typeof input.expectedEvaluatedCommit === "string" &&
    isGitCommitSha(input.expectedEvaluatedCommit)
      ? input.expectedEvaluatedCommit
      : null;
  if (
    expectedEvaluatedCommit !== null &&
    review.evaluatedCommit !== expectedEvaluatedCommit
  )
    reasons.add("evaluated-commit-mismatch");

  const referenceChanges: VisualReviewReferenceChange[] = [];
  const missingReferences: VisualReviewMissingReference[] = [];
  if (input.currentReferences) {
    const seen = new Set<string>();
    for (const reference of review.references ?? []) {
      const key = `${reference.scenario}\u0000${reference.device.name}\u0000${reference.device.viewportWidth}x${reference.device.viewportHeight}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const current = input.currentReferences.find(
        (candidate) =>
          candidate.scenario === reference.scenario &&
          sameDevice(candidate.device, reference.device),
      );
      if (!current) {
        missingReferences.push({
          scenario: reference.scenario,
          device: { ...reference.device },
        });
        continue;
      }
      if (
        current.referenceId !== reference.referenceId ||
        current.referenceVersion !== reference.referenceVersion ||
        current.checksum !== reference.checksum
      ) {
        reasons.add("reference-version-changed");
        referenceChanges.push({
          scenario: reference.scenario,
          device: { ...reference.device },
          previousReferenceId: reference.referenceId,
          previousReferenceVersion: reference.referenceVersion,
          previousChecksum: reference.checksum,
          currentReferenceId: current.referenceId,
          currentReferenceVersion: current.referenceVersion,
          currentChecksum: current.checksum,
        });
      }
    }
  }

  const orderedReasons = VISUAL_REVIEW_STALE_REASONS.filter((reason) =>
    reasons.has(reason),
  );
  const stale = orderedReasons.length > 0;
  return {
    validity: stale ? "stale" : "current",
    stale,
    reasons: orderedReasons,
    staleReason: orderedReasons[0] ?? null,
    proofBase: { ref: review.baseRef, commit: review.baseCommit },
    currentBase: input.currentBase
      ? { ref: input.currentBase.ref, commit: input.currentBase.commit }
      : null,
    expectedEvaluatedCommit,
    referenceChanges,
    missingReferences,
  };
}

export interface VisualReviewLineView {
  status?: unknown;
  verdict?: unknown;
  evaluatedCommit?: unknown;
  baseRef?: unknown;
  baseCommit?: unknown;
  reviewer?: unknown;
  references?: unknown;
  captures?: unknown;
  checks?: unknown;
  findings?: unknown;
  rejectionReasons?: unknown;
  validity?: unknown;
  staleReason?: unknown;
}

function display(value: unknown, fallback = "—"): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return value.trim() ? value : fallback;
  return String(value);
}

function shortCommit(value: unknown): string {
  return typeof value === "string" && value
    ? value.slice(0, 12)
    : "—";
}

function deviceLabel(raw: unknown): string {
  const device = isPlainObject(raw) ? raw : {};
  const ratio =
    typeof device.pixelRatio === "number" && device.pixelRatio > 0
      ? ` @${device.pixelRatio}x`
      : "";
  return `${display(device.name)} ${display(device.viewportWidth, "?")}×${display(device.viewportHeight, "?")}${ratio}`;
}

export function formatVisualReviewFindingLine(finding: unknown): string {
  const raw = isPlainObject(finding) ? finding : {};
  return [
    `achado ${display(raw.severity)}`,
    `referência v${display(raw.referenceVersion, "?")} ${display(raw.referenceId)}`,
    `dispositivo ${deviceLabel(raw.device)}`,
    `cenário ${display(raw.scenario)}`,
    `desvio ${display(raw.deviation)}`,
    `evidência ${display(raw.evidence)}`,
  ].join(" · ");
}

export function formatVisualReviewLine(
  review?: VisualReviewLineView | null,
): string {
  if (!review) return "Revisão visual: —";
  const status = display(review.verdict ?? review.status ?? "scheduled");
  const parts = [`Revisão visual: ${status}`];
  if (typeof review.validity === "string" && review.validity)
    parts.push(`validade ${review.validity}`);
  if (typeof review.staleReason === "string" && review.staleReason)
    parts.push(`motivo ${review.staleReason}`);
  if (typeof review.evaluatedCommit === "string" && review.evaluatedCommit)
    parts.push(`avaliado ${shortCommit(review.evaluatedCommit)}`);
  if (typeof review.baseRef === "string" && review.baseRef)
    parts.push(
      `base ${review.baseRef}@${shortCommit(review.baseCommit)}`,
    );
  const reviewer = isPlainObject(review.reviewer) ? review.reviewer : null;
  if (reviewer) {
    const actor = [reviewer.harness, reviewer.agent]
      .filter((value): value is string => typeof value === "string" && !!value)
      .join("/");
    parts.push(
      `revisor ${display(reviewer.runnerId)}${actor ? ` (${actor})` : ""}`,
    );
  }
  if (Array.isArray(review.references))
    parts.push(`referências ${review.references.length}`);
  if (Array.isArray(review.captures))
    parts.push(`capturas ${review.captures.length}`);
  if (Array.isArray(review.checks) && review.checks.length > 0) {
    const passed = review.checks.filter(
      (check) => isPlainObject(check) && check.status === "passed",
    ).length;
    parts.push(`verificações ${passed}/${review.checks.length}`);
  }
  if (Array.isArray(review.findings))
    parts.push(`achados ${review.findings.length}`);
  if (
    Array.isArray(review.rejectionReasons) &&
    review.rejectionReasons.length > 0
  )
    parts.push(
      `motivos ${review.rejectionReasons.filter((r): r is string => typeof r === "string").join(", ")}`,
    );
  return parts.join(" · ");
}
