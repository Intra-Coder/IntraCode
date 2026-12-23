import { createHash } from "node:crypto";
import { isGitCommitSha, isPlainObject } from "./context";

export const INTEGRATION_VALIDATION_ARTIFACT_KIND = "integration-validation";
export const INTEGRATION_VALIDATION_VERSION = 1;

export const INTEGRATION_VALIDATION_VERDICTS = ["valid", "conflict"] as const;
export type IntegrationValidationVerdict =
  (typeof INTEGRATION_VALIDATION_VERDICTS)[number];

export const INTEGRATION_VALIDATION_REQUIRED_EVIDENCE = [
  "report",
  "run-summary",
] as const;

export const INTEGRATION_VALIDATION_REFUSAL_REASONS = [
  "missing",
  "invalid",
  "missing-binding",
  "binding-mismatch",
  "evaluated-commit-mismatch",
  "base-mismatch",
  "run-mismatch",
  "conflict-files-invalid",
  "evidence-missing",
  "evidence-corrupt",
  "binding-checksum-mismatch",
] as const;

export type IntegrationValidationRefusalReason =
  (typeof INTEGRATION_VALIDATION_REFUSAL_REASONS)[number];

export interface IntegrationValidationEvidence {
  kind: string;
  checksum: string;
  bytes: number;
}

export interface IntegrationValidationArtifact {
  version: 1;
  validationRunId: string;
  sourceRunId: string;
  reviewRunId: string | null;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef: string | null;
  sourceBaseCommit: string | null;
  verdict: IntegrationValidationVerdict;
  conflictFiles: string[];
  composedTree: string | null;
  alreadyIntegrated: boolean;
  evidence: IntegrationValidationEvidence[];
  bindingChecksum: string;
}

export interface IntegrationValidationInput {
  validationRunId: string;
  sourceRunId: string;
  reviewRunId?: string | null;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef?: string | null;
  sourceBaseCommit?: string | null;
  verdict: IntegrationValidationVerdict;
  conflictFiles?: readonly string[];
  composedTree?: string | null;
  alreadyIntegrated?: boolean;
  evidence: IntegrationValidationEvidence[];
}

export interface IntegrationValidationSummary {
  version: 1;
  validationRunId: string;
  sourceRunId: string;
  reviewRunId: string | null;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef: string | null;
  sourceBaseCommit: string | null;
  verdict: IntegrationValidationVerdict;
  conflictFiles: string[];
  composedTree: string | null;
  alreadyIntegrated: boolean;
  evidence: IntegrationValidationEvidence[];
  bindingChecksum: string;
}

export interface IntegrationValidationExpectedBinding {
  validationRunId?: string;
  sourceRunId?: string;
  reviewRunId?: string | null;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  sourceBaseRef?: string | null;
  sourceBaseCommit?: string | null;
}

export interface IntegrationValidationValidationContext {
  expectedBinding?: IntegrationValidationExpectedBinding;
  persistedEvidence?: Readonly<Record<string, string>>;
}

export type IntegrationValidationValidation =
  | {
      ok: true;
      validation: IntegrationValidationArtifact;
      summary: IntegrationValidationSummary;
    }
  | {
      ok: false;
      reasons: IntegrationValidationRefusalReason[];
      error: string;
    };

const SHA256_RE = /^[a-f0-9]{64}$/;
const BASE_REF_RE = /^[^\s\x00-\x1f\x7f]+$/;
const CONFLICT_PATH_RE = /^[^\s\x00-\x1f\x7f]+$/;

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

function orderedReasons(
  reasons: Set<IntegrationValidationRefusalReason>,
): IntegrationValidationRefusalReason[] {
  return INTEGRATION_VALIDATION_REFUSAL_REASONS.filter((reason) =>
    reasons.has(reason),
  );
}

function validConflictFile(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const file = value.trim();
  if (!file || file.length > 512 || !CONFLICT_PATH_RE.test(file)) return null;
  if (file.startsWith("/") || file.includes("\\")) return null;
  const segments = file.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".."))
    return null;
  return file;
}

function normalizeEvidence(raw: unknown): IntegrationValidationEvidence | null {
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

function canonicalBinding(
  validation: Omit<IntegrationValidationArtifact, "bindingChecksum">,
): string {
  return JSON.stringify({
    version: validation.version,
    validationRunId: validation.validationRunId,
    sourceRunId: validation.sourceRunId,
    reviewRunId: validation.reviewRunId,
    baseRef: validation.baseRef,
    baseCommit: validation.baseCommit,
    evaluatedCommit: validation.evaluatedCommit,
    sourceBaseRef: validation.sourceBaseRef,
    sourceBaseCommit: validation.sourceBaseCommit,
    verdict: validation.verdict,
    conflictFiles: validation.conflictFiles,
    composedTree: validation.composedTree,
    alreadyIntegrated: validation.alreadyIntegrated,
    evidence: validation.evidence.map((entry) => ({
      kind: entry.kind,
      checksum: entry.checksum,
      bytes: entry.bytes,
    })),
  });
}

export function integrationValidationBindingChecksum(
  validation: Omit<IntegrationValidationArtifact, "bindingChecksum">,
): string {
  return sha256(canonicalBinding(validation));
}

export function summarizeIntegrationValidation(
  validation: IntegrationValidationArtifact,
): IntegrationValidationSummary {
  return {
    version: validation.version,
    validationRunId: validation.validationRunId,
    sourceRunId: validation.sourceRunId,
    reviewRunId: validation.reviewRunId,
    baseRef: validation.baseRef,
    baseCommit: validation.baseCommit,
    evaluatedCommit: validation.evaluatedCommit,
    sourceBaseRef: validation.sourceBaseRef,
    sourceBaseCommit: validation.sourceBaseCommit,
    verdict: validation.verdict,
    conflictFiles: [...validation.conflictFiles],
    composedTree: validation.composedTree,
    alreadyIntegrated: validation.alreadyIntegrated,
    evidence: validation.evidence.map((entry) => ({ ...entry })),
    bindingChecksum: validation.bindingChecksum,
  };
}

function nullableString(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  return typeof raw === "string" ? raw.trim() : "";
}

export function validateIntegrationValidationArtifact(
  raw: unknown,
  context: IntegrationValidationValidationContext = {},
): IntegrationValidationValidation {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid integration validation artifact: missing",
    };
  }
  const reasons = new Set<IntegrationValidationRefusalReason>();
  if (raw.version !== INTEGRATION_VALIDATION_VERSION) reasons.add("invalid");

  const validationRunId =
    typeof raw.validationRunId === "string" ? raw.validationRunId.trim() : "";
  const sourceRunId =
    typeof raw.sourceRunId === "string" ? raw.sourceRunId.trim() : "";
  if (!validationRunId || !sourceRunId) reasons.add("missing-binding");
  if (!validationRunId) reasons.add("run-mismatch");
  const reviewRunId = nullableString(raw.reviewRunId);
  if (reviewRunId === "") {
    reasons.add("invalid");
  }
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

  const sourceBaseRef = nullableString(raw.sourceBaseRef);
  if (
    sourceBaseRef !== null &&
    (!sourceBaseRef ||
      sourceBaseRef.length > 512 ||
      !BASE_REF_RE.test(sourceBaseRef))
  )
    reasons.add("invalid");
  const sourceBaseCommit = nullableString(raw.sourceBaseCommit);
  if (sourceBaseCommit !== null && !isGitCommitSha(sourceBaseCommit))
    reasons.add("invalid");

  const verdict =
    typeof raw.verdict === "string" &&
    (INTEGRATION_VALIDATION_VERDICTS as readonly string[]).includes(raw.verdict)
      ? (raw.verdict as IntegrationValidationVerdict)
      : null;
  if (!verdict) reasons.add("invalid");

  const conflictFiles: string[] = [];
  if (raw.conflictFiles !== undefined && !Array.isArray(raw.conflictFiles)) {
    reasons.add("conflict-files-invalid");
  } else if (Array.isArray(raw.conflictFiles)) {
    const seen = new Set<string>();
    for (const entry of raw.conflictFiles) {
      const normalized = validConflictFile(entry);
      if (!normalized || seen.has(normalized)) {
        reasons.add("conflict-files-invalid");
        continue;
      }
      seen.add(normalized);
      conflictFiles.push(normalized);
    }
  }
  if (verdict === "valid" && conflictFiles.length > 0)
    reasons.add("conflict-files-invalid");
  if (verdict === "conflict" && conflictFiles.length === 0)
    reasons.add("conflict-files-invalid");

  const composedTreeRaw = nullableString(raw.composedTree);
  const composedTree =
    composedTreeRaw && /^[a-f0-9]{40}$/.test(composedTreeRaw)
      ? composedTreeRaw
      : null;
  if (composedTreeRaw !== null && !composedTree) reasons.add("invalid");
  if (verdict === "valid" && !composedTree) reasons.add("invalid");

  const alreadyIntegrated = raw.alreadyIntegrated === true;
  if (
    raw.alreadyIntegrated !== undefined &&
    typeof raw.alreadyIntegrated !== "boolean"
  )
    reasons.add("invalid");
  if (
    alreadyIntegrated &&
    (verdict === "conflict" || conflictFiles.length > 0)
  )
    reasons.add("conflict-files-invalid");

  const evidence: IntegrationValidationEvidence[] = [];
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
      evidence.push(normalized);
    }
    for (const required of INTEGRATION_VALIDATION_REQUIRED_EVIDENCE) {
      if (!kinds.has(required)) reasons.add("evidence-missing");
    }
  }

  const expected = context.expectedBinding;
  if (expected) {
    if (
      expected.validationRunId !== undefined &&
      expected.validationRunId !== validationRunId
    )
      reasons.add("run-mismatch");
    if (
      expected.sourceRunId !== undefined &&
      expected.sourceRunId !== sourceRunId
    )
      reasons.add("binding-mismatch");
    if (
      expected.reviewRunId !== undefined &&
      expected.reviewRunId !== reviewRunId
    )
      reasons.add("binding-mismatch");
    if (expected.baseRef !== undefined && expected.baseRef !== baseRef)
      reasons.add("base-mismatch");
    if (expected.baseCommit !== undefined && expected.baseCommit !== baseCommit)
      reasons.add("base-mismatch");
    if (
      expected.evaluatedCommit !== undefined &&
      expected.evaluatedCommit !== evaluatedCommit
    )
      reasons.add("evaluated-commit-mismatch");
    if (
      expected.sourceBaseRef !== undefined &&
      expected.sourceBaseRef !== sourceBaseRef
    )
      reasons.add("binding-mismatch");
    if (
      expected.sourceBaseCommit !== undefined &&
      expected.sourceBaseCommit !== sourceBaseCommit
    )
      reasons.add("binding-mismatch");
  }

  if (context.persistedEvidence) {
    for (const entry of evidence) {
      const persisted = context.persistedEvidence[entry.kind];
      if (typeof persisted !== "string") reasons.add("evidence-missing");
      else if (persisted !== entry.checksum) reasons.add("evidence-corrupt");
    }
  }

  const baseValidation: Omit<IntegrationValidationArtifact, "bindingChecksum"> = {
    version: INTEGRATION_VALIDATION_VERSION,
    validationRunId,
    sourceRunId,
    reviewRunId: reviewRunId || null,
    baseRef,
    baseCommit,
    evaluatedCommit,
    sourceBaseRef: sourceBaseRef || null,
    sourceBaseCommit: sourceBaseCommit || null,
    verdict: verdict ?? "valid",
    conflictFiles,
    composedTree,
    alreadyIntegrated,
    evidence,
  };
  const expectedChecksum = integrationValidationBindingChecksum(baseValidation);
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
      error: `invalid integration validation artifact: ${ordered.join(", ")}`,
    };
  }
  const validation: IntegrationValidationArtifact = {
    ...baseValidation,
    bindingChecksum: expectedChecksum,
  };
  return {
    ok: true,
    validation,
    summary: summarizeIntegrationValidation(validation),
  };
}

export function createIntegrationValidationArtifact(
  input: IntegrationValidationInput,
): IntegrationValidationArtifact {
  const conflictFiles = [...new Set(input.conflictFiles ?? [])].sort((left, right) =>
    left.localeCompare(right),
  );
  const baseValidation: Omit<IntegrationValidationArtifact, "bindingChecksum"> = {
    version: INTEGRATION_VALIDATION_VERSION,
    validationRunId: input.validationRunId,
    sourceRunId: input.sourceRunId,
    reviewRunId: input.reviewRunId ?? null,
    baseRef: input.baseRef,
    baseCommit: input.baseCommit,
    evaluatedCommit: input.evaluatedCommit,
    sourceBaseRef: input.sourceBaseRef ?? null,
    sourceBaseCommit: input.sourceBaseCommit ?? null,
    verdict: input.verdict,
    conflictFiles,
    composedTree: input.composedTree ?? null,
    alreadyIntegrated: input.alreadyIntegrated === true,
    evidence: input.evidence.map((entry) => ({ ...entry })),
  };
  const bindingChecksum = integrationValidationBindingChecksum(baseValidation);
  const validated = validateIntegrationValidationArtifact({
    ...baseValidation,
    bindingChecksum,
  });
  if (!validated.ok) throw new Error(validated.error);
  return validated.validation;
}

export function parseIntegrationValidationArtifact(
  content: string,
  context: IntegrationValidationValidationContext = {},
): IntegrationValidationValidation {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    return {
      ok: false,
      reasons: ["invalid"],
      error: "invalid integration validation artifact: invalid",
    };
  }
  return validateIntegrationValidationArtifact(parsed, context);
}
