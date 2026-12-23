import {
  evaluateProofReadiness,
  type CurrentProjectBase,
  type ProofReadinessDecision,
  type ProofReadinessProof,
  type ProofReadinessReason,
  type ProofReviewFacts,
} from "./proofs";
import { TERMINAL_RUN_STATUSES, type RunStatus } from "./types";
import { isPlainObject } from "./context";
import { validateApprovedReference } from "./approved-reference";
import { containsSensitiveText } from "./redaction";
import {
  VISUAL_EVIDENCE_ALLOWED_FORMATS,
  VISUAL_EVIDENCE_MIN_HEIGHT,
  VISUAL_EVIDENCE_MIN_WIDTH,
  normalizeVisualEvidenceDevice,
  validateVisualEvidence,
  visualEvidenceDeviceMatches,
  type VisualEvidenceDevice,
  type VisualEvidenceMetadata,
  type VisualEvidenceRefusalReason,
} from "./visual-evidence";
import {
  VISUAL_CAPTURE_CONTRACT_REFUSAL_REASONS,
  validateVisualCaptureContract,
  validateVisualEvidenceAgainstContract,
  type VisualCaptureContract,
  type VisualCaptureScenario,
} from "./visual-capture";
import {
  isBlockingVisualReviewFinding,
  VISUAL_REVIEW_REQUIRED_CHECKS,
  evaluateVisualReviewValidity,
  type VisualReviewCapture,
  type VisualReviewCheck,
  type VisualReviewFinding,
  type VisualReviewPersistedEvidence,
  type VisualReviewExpectedReference,
  type VisualReviewReference,
  type VisualReviewReferenceChange,
  type VisualReviewMissingReference,
  type VisualReviewStaleReason,
  type VisualReviewValidityState,
} from "./visual-review";

export const ACCEPTANCE_STATES = [
  "run-closed",
  "delivery-persisted",
  "delivery-integrated",
  "delivery-accepted",
  "delivery-published",
] as const;

export type AcceptanceState = (typeof ACCEPTANCE_STATES)[number];

export const ACCEPTANCE_STATE_LABELS: Record<AcceptanceState, string> = {
  "run-closed": "Run encerrado",
  "delivery-persisted": "Entrega persistida",
  "delivery-integrated": "Entrega integrada",
  "delivery-accepted": "Entrega aceita",
  "delivery-published": "Entrega publicada",
};

export const ACCEPTANCE_IMPLEMENTED_STATES: readonly AcceptanceState[] = [
  "run-closed",
  "delivery-persisted",
  "delivery-integrated",
  "delivery-accepted",
  "delivery-published",
];

const IMPLEMENTED_STATE_SET = new Set<AcceptanceState>(
  ACCEPTANCE_IMPLEMENTED_STATES,
);

export const VISUAL_REVIEW_ACCEPTANCE_REASONS = [
  "missing-visual-review",
  "visual-review-not-approved",
  "visual-review-stale",
  "visual-review-captures-invalid",
  "visual-review-coverage-incomplete",
  "visual-review-reference-mismatch",
] as const;

export type VisualReviewAcceptanceReason =
  (typeof VISUAL_REVIEW_ACCEPTANCE_REASONS)[number];

export interface VisualReviewAcceptanceFacts {
  reviewRunId?: string | null;
  sourceRunId?: string | null;
  status?: string | null;
  verdict?: "approved" | "findings" | null;
  validity?: VisualReviewValidityState;
  staleReason?: VisualReviewStaleReason | null;
  staleDetails?: Record<string, unknown>;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  references?: readonly VisualReviewReference[];
  captures?: readonly VisualReviewCapture[];
  checks?: readonly VisualReviewCheck[];
  findings?: readonly VisualReviewFinding[];
  rejectionReasons?: readonly string[];
}

export interface VisualReviewAcceptanceGate {
  required: boolean;
  allowed: boolean;
  reasons: VisualReviewAcceptanceReason[];
  issues: string[];
  missingScenarios: string[];
  validity: VisualReviewValidityState | null;
  staleReason: VisualReviewStaleReason | null;
  staleReasons: VisualReviewStaleReason[];
  referenceChanges: VisualReviewReferenceChange[];
  missingReferences: VisualReviewMissingReference[];
  reviewRunId: string | null;
  status: string | null;
  verdict: "approved" | "findings" | null;
  requiredAction: "new-execution" | "rework" | null;
  error: string | null;
}

function sameDevice(
  expected: VisualEvidenceDevice,
  actual: VisualEvidenceDevice,
): boolean {
  return visualEvidenceDeviceMatches(expected, actual);
}

function orderedGateReasons(
  reasons: Set<VisualReviewAcceptanceReason>,
): VisualReviewAcceptanceReason[] {
  return VISUAL_REVIEW_ACCEPTANCE_REASONS.filter((reason) =>
    reasons.has(reason),
  );
}

function tighteningScenarioMatches(
  capture: {
    scenario?: unknown;
    device?: unknown;
    steps?: unknown;
    expectedResult?: unknown;
  },
  scenario: VisualCaptureScenario,
): boolean {
  if (capture.scenario !== scenario.scenario) return false;
  if (!isPlainObject(capture.device)) return false;
  const device = normalizeVisualEvidenceDevice(capture.device).device;
  if (!device || !sameDevice(scenario.device, device)) return false;
  if (
    !Array.isArray(capture.steps) ||
    capture.steps.length !== scenario.steps.length ||
    capture.steps.some((step, index) => step !== scenario.steps[index])
  )
    return false;
  return capture.expectedResult === scenario.expectedResult;
}

function approvedReferenceMetadata(reference: VisualReviewExpectedReference) {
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
    bytes: reference.bytes?.byteLength ?? 0,
    checksum: reference.checksum,
  };
}

export function evaluateVisualReviewAcceptance(input: {
  captureContract: VisualCaptureContract;
  sourceRunId: string;
  visualReview?: VisualReviewAcceptanceFacts | null;
  currentBase: CurrentProjectBase | null;
  expectedEvaluatedCommit?: string | null;
  currentReferences?: readonly VisualReviewExpectedReference[];
  persistedEvidence?: readonly VisualReviewPersistedEvidence[];
  knownSecrets?: readonly (string | null | undefined)[];
  verificationMode?: "full" | "metadata";
}): VisualReviewAcceptanceGate {
  const verificationMode = input.verificationMode ?? "full";
  const reasons = new Set<VisualReviewAcceptanceReason>();
  const issues: string[] = [];
  const addIssue = (issue: string) => {
    if (issue && !issues.includes(issue)) issues.push(issue);
  };
  const markCaptureInvalid = (issue: string) => {
    addIssue(issue);
    reasons.add("visual-review-captures-invalid");
  };
  const missingScenarios: string[] = [];

  const contractValidation = validateVisualCaptureContract(
    input.captureContract,
  );
  const contract = contractValidation.ok
    ? contractValidation.contract
    : null;
  if (!contract) {
    markCaptureInvalid("contract-mismatch");
  }

  const visualReview = input.visualReview ?? null;
  if (!visualReview) {
    reasons.add("missing-visual-review");
    addIssue("missing-visual-review");
    const ordered = orderedGateReasons(reasons);
    return {
      required: true,
      allowed: false,
      reasons: ordered,
      issues,
      missingScenarios: contract
        ? contract.scenarios.map((scenario) => scenario.scenario)
        : [],
      validity: null,
      staleReason: null,
      staleReasons: [],
      referenceChanges: [],
      missingReferences: [],
      reviewRunId: null,
      status: null,
      verdict: null,
      requiredAction: "new-execution",
      error: `acceptance refused: ${ordered.join(", ")}; required action: new-execution`,
    };
  }

  const status = typeof visualReview.status === "string" ? visualReview.status : null;
  const verdict =
    visualReview.verdict === "approved" || visualReview.verdict === "findings"
      ? visualReview.verdict
      : null;
  const findings = Array.isArray(visualReview.findings)
    ? visualReview.findings
    : [];
  const hasBlockingFinding = findings.some((finding) =>
    isBlockingVisualReviewFinding(finding),
  );
  if (hasBlockingFinding) addIssue("blocking-finding");
  if (visualReview.sourceRunId && visualReview.sourceRunId !== input.sourceRunId) {
    markCaptureInvalid("binding-mismatch");
  }
  const approved =
    status === "approved" && verdict === "approved" && !hasBlockingFinding;
  if (!approved) {
    reasons.add("visual-review-not-approved");
    if (!visualReview.verdict && !visualReview.status) addIssue("missing");
  }

  const validity = evaluateVisualReviewValidity({
    visualReview: {
      baseRef:
        typeof visualReview.baseRef === "string" ? visualReview.baseRef : "",
      baseCommit:
        typeof visualReview.baseCommit === "string"
          ? visualReview.baseCommit
          : "",
      evaluatedCommit:
        typeof visualReview.evaluatedCommit === "string"
          ? visualReview.evaluatedCommit
          : "",
      validity: visualReview.validity,
      staleReason: visualReview.staleReason,
      references: visualReview.references ?? [],
    },
    currentBase: input.currentBase,
    expectedEvaluatedCommit: input.expectedEvaluatedCommit,
    currentReferences: input.currentReferences,
  });
  if (validity.stale) {
    reasons.add("visual-review-stale");
    for (const reason of validity.reasons) addIssue(`stale:${reason}`);
  }
  if (validity.missingReferences.length > 0) {
    reasons.add("visual-review-reference-mismatch");
    addIssue("reference-missing");
  }

  const evidenceById = new Map<string, VisualReviewPersistedEvidence>();
  for (const evidence of input.persistedEvidence ?? []) {
    evidenceById.set(evidence.id, evidence);
  }
  const captures = Array.isArray(visualReview.captures)
    ? visualReview.captures
    : [];
  const checks = Array.isArray(visualReview.checks)
    ? visualReview.checks
    : [];
  const references = Array.isArray(visualReview.references)
    ? visualReview.references
    : [];

  if (contract) {
    for (const scenario of contract.scenarios) {
      const matchingCaptures = captures.filter((capture) =>
        tighteningScenarioMatches(capture, scenario),
      );
      if (matchingCaptures.length === 0) {
        missingScenarios.push(scenario.scenario);
        reasons.add("visual-review-coverage-incomplete");
        markCaptureInvalid("missing-capture");
      }
      for (const capture of matchingCaptures) {
        if (capture.role !== "original") {
          markCaptureInvalid("derivative-not-original");
        }
        const persisted = evidenceById.get(capture.evidenceId);
        if (!persisted) {
          markCaptureInvalid("missing-image");
          markCaptureInvalid("invalid-capture");
          continue;
        }
        const rawMetadata = persisted.metadata as unknown;
        const metadata = isPlainObject(rawMetadata) ? rawMetadata : {};
        if (!isPlainObject(rawMetadata)) {
          markCaptureInvalid("missing-metadata");
        }
        let serialized = "";
        try {
          serialized = JSON.stringify(rawMetadata);
        } catch {
          serialized = "";
        }
        if (
          serialized &&
          containsSensitiveText(serialized, input.knownSecrets)
        )
          markCaptureInvalid("secret-detected");

        const expected = {
          runId: input.sourceRunId,
          baseRef:
            typeof visualReview.baseRef === "string" ? visualReview.baseRef : "",
          baseCommit:
            typeof visualReview.baseCommit === "string"
              ? visualReview.baseCommit
              : "",
          evaluatedCommit:
            typeof visualReview.evaluatedCommit === "string"
              ? visualReview.evaluatedCommit
              : "",
        };

        const evidenceValidation = validateVisualEvidence(
          {
            metadata: rawMetadata,
            bytes: persisted.bytes,
          },
          {
            expected,
            knownSecrets: input.knownSecrets,
          },
        );
        if (!evidenceValidation.ok) {
          for (const reason of evidenceValidation.reasons) {
            if (
              verificationMode === "metadata" &&
              persisted.bytes === undefined &&
              reason === "missing-image"
            )
              continue;
            markCaptureInvalid(reason);
          }
        }
        if (isPlainObject(rawMetadata)) {
          const contractMatch = validateVisualEvidenceAgainstContract(
            rawMetadata as unknown as VisualEvidenceMetadata,
            contract,
          );
          if (!contractMatch.ok) {
            for (const reason of contractMatch.reasons)
              markCaptureInvalid(reason);
          }
        }

        if (capture.runId !== input.sourceRunId)
          markCaptureInvalid("binding-mismatch");
        if (
          capture.baseRef !== visualReview.baseRef ||
          capture.baseCommit !== visualReview.baseCommit ||
          capture.evaluatedCommit !== visualReview.evaluatedCommit
        )
          markCaptureInvalid("binding-mismatch");
        if (metadata.runId !== undefined && capture.runId !== metadata.runId)
          markCaptureInvalid("binding-mismatch");
        if (
          metadata.baseRef !== undefined &&
          (capture.baseRef !== metadata.baseRef ||
            capture.baseCommit !== metadata.baseCommit ||
            capture.evaluatedCommit !== metadata.evaluatedCommit)
        )
          markCaptureInvalid("binding-mismatch");
        if (capture.checksum !== metadata.checksum)
          markCaptureInvalid("checksum-mismatch");
        if (
          capture.width !== metadata.width ||
          capture.height !== metadata.height
        )
          markCaptureInvalid("dimensions-mismatch");
        if (capture.format !== metadata.format)
          markCaptureInvalid("format-mismatch");
        if (
          capture.scenario !== metadata.scenario ||
          !isPlainObject(metadata.device) ||
          !isPlainObject(capture.device) ||
          !sameDevice(
            capture.device as VisualEvidenceDevice,
            metadata.device as unknown as VisualEvidenceDevice,
          )
        )
          markCaptureInvalid("contract-mismatch");
        const metadataSteps: unknown[] | null = Array.isArray(metadata.steps)
          ? (metadata.steps as unknown[])
          : null;
        if (
          !metadataSteps ||
          capture.steps.length !== metadataSteps.length ||
          capture.steps.some(
            (step: string, index: number) =>
              step !== metadataSteps[index],
          )
        )
          markCaptureInvalid("invalid-capture");
        if (
          capture.expectedResult !== metadata.expectedResult ||
          capture.observedResult !== metadata.observedResult
        )
          markCaptureInvalid("invalid-capture");
        if (
          !VISUAL_EVIDENCE_ALLOWED_FORMATS.includes(
            capture.format as (typeof VISUAL_EVIDENCE_ALLOWED_FORMATS)[number],
          )
        )
          markCaptureInvalid("unsupported-format");
        if (
          capture.width < VISUAL_EVIDENCE_MIN_WIDTH ||
          capture.height < VISUAL_EVIDENCE_MIN_HEIGHT
        )
          markCaptureInvalid("dimensions-too-small");

        for (const checkKind of VISUAL_REVIEW_REQUIRED_CHECKS) {
          const matchingChecks = checks.filter(
            (check) =>
              check.kind === checkKind &&
              check.scenario === capture.scenario &&
              isPlainObject(check.device) &&
              isPlainObject(capture.device) &&
              sameDevice(
                check.device as VisualEvidenceDevice,
                capture.device as VisualEvidenceDevice,
              ) &&
              check.checksum === capture.checksum,
          );
          if (matchingChecks.length === 0) {
            markCaptureInvalid("checks-missing");
          } else if (
            matchingChecks.some((check) => check.status !== "passed")
          ) {
            markCaptureInvalid("checks-failed");
          }
        }
      }

      if (input.currentReferences) {
        const factReference = references.find(
          (reference) =>
            reference.scenario === scenario.scenario &&
            sameDevice(reference.device, scenario.device),
        );
        const currentReference = input.currentReferences.find(
          (reference) =>
            reference.scenario === scenario.scenario &&
            sameDevice(reference.device, scenario.device),
        );
        if (!factReference || !currentReference) {
          reasons.add("visual-review-reference-mismatch");
          addIssue("reference-missing");
        } else if (
          factReference.referenceId !== currentReference.referenceId ||
          factReference.referenceVersion !==
            currentReference.referenceVersion ||
          factReference.checksum !== currentReference.checksum
        ) {
          reasons.add("visual-review-stale");
          addIssue("reference-version-changed");
        } else if (verificationMode === "full") {
          const bytes = currentReference.bytes;
          if (!bytes || bytes.byteLength === 0) {
            reasons.add("visual-review-reference-mismatch");
            addIssue("missing-image");
          } else {
            const validation = validateApprovedReference(
              {
                metadata: approvedReferenceMetadata(currentReference),
                bytes,
              },
              {
                expectedProjectId: currentReference.projectId,
                knownSecrets: input.knownSecrets,
              },
            );
            if (!validation.ok) {
              reasons.add("visual-review-reference-mismatch");
              for (const reason of validation.reasons) addIssue(reason);
            }
          }
        }
      }
    }
  }

  const ordered = orderedGateReasons(reasons);
  const allowed = ordered.length === 0;
  let requiredAction: "new-execution" | "rework" | null = null;
  if (!allowed) {
    if (
      reasons.has("visual-review-stale") ||
      (reasons.has("visual-review-not-approved") &&
        (verdict === "findings" ||
          status === "findings" ||
          status === "approved"))
    ) {
      requiredAction = "rework";
    } else {
      requiredAction = "new-execution";
    }
  }
  return {
    required: true,
    allowed,
    reasons: ordered,
    issues,
    missingScenarios,
    validity: validity.validity,
    staleReason: validity.staleReason,
    staleReasons: validity.reasons,
    referenceChanges: validity.referenceChanges,
    missingReferences: validity.missingReferences,
    reviewRunId:
      typeof visualReview.reviewRunId === "string"
        ? visualReview.reviewRunId
        : null,
    status,
    verdict,
    requiredAction,
    error: allowed
      ? null
      : `acceptance refused: ${ordered.join(", ")}; required action: ${requiredAction}`,
  };
}

export type AcceptanceReason =
  | ProofReadinessReason
  | VisualReviewAcceptanceReason;

export interface AcceptanceStateEntry {
  state: AcceptanceState;
  label: string;
  achieved: boolean;
  implemented: boolean;
  reason: string | null;
}

export interface AcceptanceIntegrationFacts {
  status?: string | null;
  branch?: string | null;
  baseRef?: string | null;
  baseCommit?: string | null;
  evaluatedCommit?: string | null;
  integratedCommit?: string | null;
}

export interface AcceptancePublicationFacts {
  status?: string | null;
  environment?: string | null;
  evaluatedCommit?: string | null;
  operationId?: string | null;
}

export interface AcceptanceDecision
  extends Omit<ProofReadinessDecision, "reasons"> {
  reasons: AcceptanceReason[];
  state: AcceptanceState | null;
  stateLabel: string | null;
  states: AcceptanceStateEntry[];
  review: ProofReviewFacts | null;
  integration: AcceptanceIntegrationFacts | null;
  environmentPublication: AcceptancePublicationFacts | null;
  visualReview: VisualReviewAcceptanceGate | null;
}

export function evaluateAcceptanceState(input: {
  runStatus: string;
  proofs: readonly ProofReadinessProof[];
  currentBase: CurrentProjectBase | null;
  expectedEvaluatedCommit?: string | null;
  review?: ProofReviewFacts | null;
  integration?: AcceptanceIntegrationFacts | null;
  environmentPublication?: AcceptancePublicationFacts | null;
  sourceRunId?: string | null;
  captureContract?: VisualCaptureContract | null;
  visualReview?: VisualReviewAcceptanceFacts | null;
  currentReferences?: readonly VisualReviewExpectedReference[];
  persistedEvidence?: readonly VisualReviewPersistedEvidence[];
  knownSecrets?: readonly (string | null | undefined)[];
  verificationMode?: "full" | "metadata";
}): AcceptanceDecision {
  const readiness = evaluateProofReadiness({
    mode: "acceptance",
    proofs: input.proofs,
    currentBase: input.currentBase,
    expectedEvaluatedCommit: input.expectedEvaluatedCommit,
    review: input.review ?? null,
  });
  const visualGate = input.captureContract
    ? evaluateVisualReviewAcceptance({
        captureContract: input.captureContract,
        sourceRunId: input.sourceRunId ?? input.visualReview?.sourceRunId ?? "",
        visualReview: input.visualReview ?? null,
        currentBase: input.currentBase,
        expectedEvaluatedCommit: input.expectedEvaluatedCommit,
        currentReferences: input.currentReferences,
        persistedEvidence: input.persistedEvidence,
        knownSecrets: input.knownSecrets,
        verificationMode: input.verificationMode,
      })
    : null;
  const closed = (TERMINAL_RUN_STATUSES as readonly string[]).includes(
    input.runStatus,
  );
  const succeeded = input.runStatus === "succeeded";
  const persisted =
    succeeded &&
    input.proofs.some((proof) => proof.kind === "delivery");
  const integration = input.integration ?? null;
  const integrationEvaluatedCommit =
    typeof integration?.evaluatedCommit === "string"
      ? integration.evaluatedCommit.trim()
      : "";
  const expectedCommit =
    typeof input.expectedEvaluatedCommit === "string" &&
    input.expectedEvaluatedCommit.trim()
      ? input.expectedEvaluatedCommit.trim()
      : null;
  const integrationCommitMismatch =
    integration !== null &&
    integrationEvaluatedCommit.length > 0 &&
    expectedCommit !== null &&
    integrationEvaluatedCommit !== expectedCommit;
  const integrated =
    succeeded &&
    persisted &&
    integration !== null &&
    integration.status === "integrated" &&
    integrationEvaluatedCommit.length > 0 &&
    !integrationCommitMismatch;
  let allowed = readiness.allowed && succeeded;
  let reasons: AcceptanceReason[] = [...readiness.reasons];
  let requiredAction = readiness.requiredAction;
  if (visualGate && !visualGate.allowed) {
    allowed = false;
    for (const reason of visualGate.reasons)
      if (!reasons.includes(reason)) reasons.push(reason);
    requiredAction =
      readiness.requiredAction === "rework" ||
      visualGate.requiredAction === "rework"
        ? "rework"
        : (readiness.requiredAction ??
          visualGate.requiredAction ??
          "new-execution");
  }
  if (!succeeded) {
    allowed = false;
    if (!reasons.includes("run-not-succeeded"))
      reasons = ["run-not-succeeded", ...reasons];
    requiredAction = "new-execution";
  }
  const environmentPublication = input.environmentPublication ?? null;
  const publicationCommit =
    typeof environmentPublication?.evaluatedCommit === "string"
      ? environmentPublication.evaluatedCommit.trim()
      : "";
  const publicationCommitMismatch =
    environmentPublication !== null &&
    publicationCommit.length > 0 &&
    expectedCommit !== null &&
    publicationCommit !== expectedCommit;
  const published =
    succeeded &&
    persisted &&
    environmentPublication !== null &&
    environmentPublication.status === "published" &&
    publicationCommit.length > 0 &&
    !publicationCommitMismatch;
  const staleVisual =
    visualGate && visualGate.validity === "stale" && visualGate.staleReason
      ? `; visual review: ${visualGate.validity} (${visualGate.staleReason})`
      : "";
  const error = allowed
    ? null
    : `acceptance refused: ${reasons.join(", ")}${staleVisual}; required action: ${requiredAction}`;
  const accepted = allowed;
  const state: AcceptanceState | null = published
    ? "delivery-published"
    : accepted
      ? "delivery-accepted"
      : integrated
        ? "delivery-integrated"
        : persisted
          ? "delivery-persisted"
          : closed
            ? "run-closed"
            : null;
  const stateAchieved: Record<AcceptanceState, boolean> = {
    "run-closed": closed,
    "delivery-persisted": persisted,
    "delivery-integrated": integrated,
    "delivery-accepted": accepted,
    "delivery-published": published,
  };
  const achievedReason = (candidate: AcceptanceState): string | null => {
    if (!IMPLEMENTED_STATE_SET.has(candidate)) return "not-implemented";
    if (stateAchieved[candidate]) return null;
    if (candidate === "run-closed") return "run-open";
    if (candidate === "delivery-persisted") return "delivery-missing";
    if (candidate === "delivery-integrated")
      return !succeeded
        ? "run-not-succeeded"
        : integrationCommitMismatch
          ? "integration-commit-mismatch"
          : "integration-missing";
    if (candidate === "delivery-published")
      return !succeeded
        ? "run-not-succeeded"
        : publicationCommitMismatch
          ? "publication-commit-mismatch"
          : "publication-missing";
    return reasons.join(",") || "refused";
  };
  const states: AcceptanceStateEntry[] = ACCEPTANCE_STATES.map((candidate) => ({
    state: candidate,
    label: ACCEPTANCE_STATE_LABELS[candidate],
    achieved: IMPLEMENTED_STATE_SET.has(candidate)
      ? stateAchieved[candidate]
      : false,
    implemented: IMPLEMENTED_STATE_SET.has(candidate),
    reason: achievedReason(candidate),
  }));
  return {
    ...readiness,
    allowed,
    reasons,
    requiredAction,
    error,
    state,
    stateLabel: state ? ACCEPTANCE_STATE_LABELS[state] : null,
    states,
    review: input.review ?? null,
    integration,
    environmentPublication,
    visualReview: visualGate,
  };
}

export type { RunStatus };
