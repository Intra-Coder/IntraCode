import {
  deriveReviewIdentity,
  evaluateAcceptanceState,
  isPlainObject,
  redactSensitiveText,
  type AcceptanceDecision,
  type AcceptanceIntegrationFacts,
  type AcceptancePublicationFacts,
  type ProofReadinessProof,
  type ProofReviewFacts,
  type ReviewIdentity,
  type VisualCaptureContract,
  type VisualEvidenceMetadata,
  type VisualReviewAcceptanceFacts,
  type VisualReviewExpectedReference,
  type VisualReviewPersistedEvidence,
  type VisualReviewReference,
} from "@software-factory/core";
import type {
  ApprovedReferenceRecord,
  FactoryStore,
  ProjectRecord,
  ProofRecord,
  RunEnvironmentPublicationRecord,
  RunIntegrationRecord,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
  RunReworkRecord,
  RunVisualReviewRecord,
  VisualEvidenceRecord,
} from "@software-factory/store";
import { projectCurrentBase, expectedEvaluatedCommit } from "./proofs";
import type { ReworkLineageContext } from "./reworks";
import { resolveRunCaptureContract } from "./visual-evidence";
import {
  getLinkedVisualReview,
  referenceMatchesScenario,
} from "./visual-review";

export const ACCEPTANCE_REQUIRED_KINDS = [
  "delivery",
  "verification",
  "review",
] as const;

export function acceptanceReviewFacts(
  review: RunReviewRecord | null,
): ProofReviewFacts | null {
  if (!review) return null;
  return {
    reviewRunId: review.reviewRunId,
    status: review.status,
    verdict: review.verdict,
    baseRef: review.baseRef,
    baseCommit: review.baseCommit,
    evaluatedCommit: review.evaluatedCommit,
    reviewer: review.reviewer,
  };
}

export function acceptanceProofsForRun(input: {
  runId: string;
  linkedReview: RunReviewRecord | null;
  runProofs: readonly ProofRecord[];
  reviewProofs?: readonly ProofRecord[];
}): ProofRecord[] {
  const proofs = [...input.runProofs];
  if (
    input.linkedReview &&
    input.linkedReview.reviewRunId !== input.runId &&
    !proofs.some((proof) => proof.kind === "review" && proof.runId === input.linkedReview!.reviewRunId)
  ) {
    for (const proof of input.reviewProofs ?? []) {
      if (proof.kind === "review" && proof.runId === input.linkedReview.reviewRunId)
        proofs.push(proof);
    }
  }
  return proofs;
}

function toReadinessProof(proof: ProofRecord): ProofReadinessProof {
  return {
    id: proof.id,
    kind: proof.kind,
    baseRef: proof.baseRef,
    baseCommit: proof.baseCommit,
    evaluatedCommit: proof.evaluatedCommit,
    validity: proof.validity,
    staleReason: proof.staleReason,
  };
}

export function acceptanceIntegrationFacts(
  integration: RunIntegrationRecord | AcceptanceIntegrationFacts | null | undefined,
): AcceptanceIntegrationFacts | null {
  if (!integration) return null;
  return {
    status: integration.status ?? null,
    branch: integration.branch ?? null,
    baseRef: integration.baseRef ?? null,
    baseCommit: integration.baseCommit ?? null,
    evaluatedCommit: integration.evaluatedCommit ?? null,
    integratedCommit: integration.integratedCommit ?? null,
  };
}

export function acceptanceEnvironmentPublicationFacts(
  publication:
    | RunEnvironmentPublicationRecord
    | AcceptancePublicationFacts
    | null
    | undefined,
): AcceptancePublicationFacts | null {
  if (!publication) return null;
  return {
    status: publication.status ?? null,
    environment: publication.environment ?? null,
    evaluatedCommit: publication.evaluatedCommit ?? null,
    operationId: publication.operationId ?? null,
  };
}

export function visualReviewAcceptanceFacts(
  record: RunVisualReviewRecord,
): VisualReviewAcceptanceFacts {
  return {
    reviewRunId: record.reviewRunId,
    sourceRunId: record.sourceRunId,
    status: record.status,
    verdict: record.verdict,
    validity: record.validity ?? "current",
    staleReason: record.staleReason ?? null,
    staleDetails: record.staleDetails ?? {},
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    evaluatedCommit: record.evaluatedCommit,
    references: record.references,
    captures: record.captures,
    checks: record.checks,
    findings: record.findings,
    rejectionReasons: record.rejectionReasons,
  };
}

export interface AcceptanceVisualContext {
  captureContract: VisualCaptureContract | null;
  visualReview: RunVisualReviewRecord | null;
  currentReferences: VisualReviewExpectedReference[];
  persistedEvidence: VisualReviewPersistedEvidence[];
  verificationMode: "full" | "metadata";
}

export interface LoadAcceptanceVisualContextOptions {
  mode?: "full" | "metadata";
  visualReview?: RunVisualReviewRecord | null;
  visualEvidence?: readonly VisualEvidenceRecord[];
  approvedReferences?: readonly ApprovedReferenceRecord[];
}

function visualEvidenceMetadataFromRecord(
  record: VisualEvidenceRecord,
): VisualEvidenceMetadata {
  return {
    version: record.version,
    runId: record.runId,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    evaluatedCommit: record.evaluatedCommit,
    scenario: record.scenario,
    steps: [...record.steps],
    expectedResult: record.expectedResult,
    observedResult: record.observedResult,
    device: { ...record.device },
    format: record.format,
    width: record.width,
    height: record.height,
    bytes: record.bytes,
    checksum: record.checksum,
    role: "original",
  };
}

export async function loadAcceptanceVisualContext(
  store: FactoryStore,
  run: RunRecord,
  options: LoadAcceptanceVisualContextOptions = {},
): Promise<AcceptanceVisualContext> {
  const mode = options.mode ?? "full";
  const captureContract = resolveRunCaptureContract(run);
  if (!captureContract) {
    return {
      captureContract: null,
      visualReview: null,
      currentReferences: [],
      persistedEvidence: [],
      verificationMode: mode,
    };
  }
  let visualReview: RunVisualReviewRecord | null = null;
  if ("visualReview" in options) {
    visualReview = options.visualReview ?? null;
  } else {
    try {
      visualReview = await getLinkedVisualReview(store, run.id);
    } catch {
      visualReview = null;
    }
  }
  let approvedReferences: readonly ApprovedReferenceRecord[] =
    options.approvedReferences ?? [];
  if (
    !("approvedReferences" in options) &&
    typeof store.listApprovedReferences === "function"
  ) {
    try {
      approvedReferences = (await store.listApprovedReferences({
        projectId: run.projectId,
      })) as ApprovedReferenceRecord[];
    } catch {
      approvedReferences = [];
    }
  }
  const currentReferences: VisualReviewExpectedReference[] = [];
  for (const scenario of captureContract.scenarios) {
    const matching = approvedReferences.filter((reference) =>
      referenceMatchesScenario(reference, scenario),
    );
    if (matching.length === 0) continue;
    const latest = matching.reduce((best, current) =>
      current.referenceVersion > best.referenceVersion ? current : best,
    );
    let bytes: Uint8Array | undefined;
    if (
      mode === "full" &&
      typeof store.getApprovedReferenceOriginal === "function"
    ) {
      try {
        const original = await store.getApprovedReferenceOriginal(latest.id);
        bytes = original?.bytes;
      } catch {
        bytes = undefined;
      }
    }
    currentReferences.push({
      referenceId: latest.id,
      referenceVersion: latest.referenceVersion,
      projectId: latest.projectId,
      scenario: latest.scenario,
      device: { ...latest.device },
      source: latest.source,
      sourceKind: latest.sourceKind,
      format: latest.format,
      width: latest.width,
      height: latest.height,
      checksum: latest.checksum,
      ...(bytes ? { bytes } : {}),
    });
  }
  let evidence: readonly VisualEvidenceRecord[] = options.visualEvidence ?? [];
  if (
    !("visualEvidence" in options) &&
    typeof store.listVisualEvidence === "function"
  ) {
    try {
      evidence = await store.listVisualEvidence(run.id);
    } catch {
      evidence = [];
    }
  }
  const persistedEvidence: VisualReviewPersistedEvidence[] = [];
  for (const record of evidence) {
    let bytes: Uint8Array | undefined;
    if (
      mode === "full" &&
      typeof store.getVisualEvidenceOriginal === "function"
    ) {
      try {
        const original = await store.getVisualEvidenceOriginal(
          run.id,
          record.id,
        );
        bytes = original?.bytes;
      } catch {
        bytes = undefined;
      }
    }
    persistedEvidence.push({
      id: record.id,
      metadata: visualEvidenceMetadataFromRecord(record),
      bytes,
    });
  }
  return {
    captureContract,
    visualReview,
    currentReferences,
    persistedEvidence,
    verificationMode: mode,
  };
}

export function evaluateAcceptanceForRun(input: {
  run: RunRecord;
  project: ProjectRecord | null;
  proofs: readonly ProofRecord[];
  linkedReview: RunReviewRecord | null;
  publication?: { commitSha?: unknown } | null;
  integration?: RunIntegrationRecord | AcceptanceIntegrationFacts | null;
  environmentPublication?:
    | RunEnvironmentPublicationRecord
    | AcceptancePublicationFacts
    | null;
  captureContract?: VisualCaptureContract | null;
  visualReview?: RunVisualReviewRecord | null;
  currentReferences?: readonly VisualReviewExpectedReference[];
  persistedEvidence?: readonly VisualReviewPersistedEvidence[];
  knownSecrets?: readonly (string | null | undefined)[];
  verificationMode?: "full" | "metadata";
}): AcceptanceDecision {
  const captureContract =
    input.captureContract !== undefined
      ? input.captureContract
      : resolveRunCaptureContract(input.run);
  return evaluateAcceptanceState({
    runStatus: input.run.status,
    proofs: input.proofs.map(toReadinessProof),
    currentBase: projectCurrentBase(input.project),
    expectedEvaluatedCommit: expectedEvaluatedCommit(
      input.run,
      input.publication ?? null,
    ),
    review: acceptanceReviewFacts(input.linkedReview),
    integration: acceptanceIntegrationFacts(input.integration),
    environmentPublication: acceptanceEnvironmentPublicationFacts(
      input.environmentPublication,
    ),
    sourceRunId: input.run.id,
    captureContract,
    visualReview: input.visualReview
      ? visualReviewAcceptanceFacts(input.visualReview)
      : null,
    currentReferences: input.currentReferences,
    persistedEvidence: input.persistedEvidence,
    knownSecrets: input.knownSecrets,
    verificationMode: input.verificationMode,
  });
}

export interface AcceptanceAuditEvidence {
  kind: string;
  checksum: string;
  runId: string | null;
}

export interface AcceptanceAudit {
  runId: string;
  projectId: string;
  commit: string | null;
  baseRef: string | null;
  baseCommit: string | null;
  reviewRunId: string | null;
  reviewVerdict: string | null;
  reworkRunId: string | null;
  producer: ReviewIdentity | null;
  reviewer: ReviewIdentity | null;
  reworkAuthor: ReviewIdentity | null;
  evidence: AcceptanceAuditEvidence[];
}

function runIdentity(
  run: RunRecord,
  role: ReviewIdentity["role"],
  knownSecrets: readonly (string | null | undefined)[],
): ReviewIdentity {
  const derived = deriveReviewIdentity({
    runId: run.id,
    runnerId: run.assignedRunner,
    role,
    result: run.result,
  });
  return {
    ...derived,
    runnerId: redactSensitiveText(derived.runnerId, knownSecrets),
    harness: redactSensitiveText(derived.harness, knownSecrets),
    agent: redactSensitiveText(derived.agent, knownSecrets),
  };
}

function deliveredCommitFromRun(run: RunRecord): string | null {
  const result = isPlainObject(run.result) ? run.result : {};
  const codeDelivery = isPlainObject(result.codeDelivery)
    ? result.codeDelivery
    : null;
  const publication = isPlainObject(result.publication)
    ? result.publication
    : null;
  for (const candidate of [
    codeDelivery?.commitSha,
    publication?.commitSha,
    result.commitSha,
  ]) {
    if (typeof candidate === "string" && candidate.trim())
      return candidate.trim();
  }
  return null;
}

function producedCommitInLineage(input: {
  candidate: RunRecord;
  targetCommit: string | null;
  proofs: readonly ProofRecord[];
}): boolean {
  if (!input.targetCommit) return false;
  if (deliveredCommitFromRun(input.candidate) === input.targetCommit)
    return true;
  return input.proofs.some(
    (proof) =>
      proof.kind === "delivery" &&
      proof.runId === input.candidate.id &&
      proof.evaluatedCommit === input.targetCommit,
  );
}

function lineageChain(
  run: RunRecord,
  lineage: ReworkLineageContext | undefined,
): RunRecord[] {
  const chain: RunRecord[] = [];
  const seen = new Set<string>();
  let current: RunRecord | undefined = run;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    chain.push(current);
    current = current.previousRunId
      ? lineage?.runsById.get(current.previousRunId)
      : undefined;
  }
  return chain;
}

export function buildAcceptanceAudit(input: {
  run: RunRecord;
  project?: ProjectRecord | null;
  proofs: readonly ProofRecord[];
  linkedReview: RunReviewRecord | null;
  publication?: RunPublicationRecord | { commitSha?: unknown } | null;
  lineage?: ReworkLineageContext;
  knownSecrets?: readonly (string | null | undefined)[];
}): AcceptanceAudit {
  const secrets = input.knownSecrets ?? [];
  const chain = lineageChain(input.run, input.lineage);
  const commit =
    input.linkedReview?.evaluatedCommit ??
    expectedEvaluatedCommit(input.run, input.publication ?? null) ??
    input.proofs.find((proof) => proof.kind === "delivery")?.evaluatedCommit ??
    input.proofs[0]?.evaluatedCommit ??
    null;
  const producerCandidates = chain.filter(
    (candidate) =>
      candidate.task === "implement" ||
      candidate.task === "ratchet" ||
      candidate.task === "explore",
  );
  const producerRun =
    producerCandidates.find((candidate) =>
      producedCommitInLineage({
        candidate,
        targetCommit: commit,
        proofs: input.proofs,
      }),
    ) ??
    producerCandidates[0] ??
    input.run;
  const chainRework = chain.find((candidate) => candidate.task === "rework");
  let reworkRun: RunRecord | null = chainRework ?? null;
  if (!reworkRun && input.lineage) {
    const rows = input.lineage.reworks
      .filter(
        (row) =>
          row.branchOwnerRunId === producerRun.id && row.reworkRunId !== null,
      )
      .sort((left, right) =>
        left.createdAt === right.createdAt
          ? left.id.localeCompare(right.id)
          : left.createdAt.localeCompare(right.createdAt),
      );
    const latest = rows.at(-1);
    if (latest?.reworkRunId)
      reworkRun = input.lineage.runsById.get(latest.reworkRunId) ?? null;
  }
  const rawReviewer = input.linkedReview?.reviewer ?? null;
  const reviewer: ReviewIdentity | null = rawReviewer
    ? {
        runId: rawReviewer.runId,
        runnerId: redactSensitiveText(rawReviewer.runnerId, secrets),
        role: rawReviewer.role,
        harness: redactSensitiveText(rawReviewer.harness, secrets),
        agent: redactSensitiveText(rawReviewer.agent, secrets),
      }
    : null;
  const baseRef =
    input.linkedReview?.baseRef ??
    input.project?.baseSnapshot?.ref ??
    input.proofs[0]?.baseRef ??
    null;
  const baseCommit =
    input.linkedReview?.baseCommit ??
    input.project?.baseSnapshot?.commit ??
    input.proofs[0]?.baseCommit ??
    null;
  const evidence: AcceptanceAuditEvidence[] = [];
  const seenEvidence = new Set<string>();
  const addEvidence = (
    kind: string,
    checksum: string,
    runId: string | null,
  ) => {
    const key = `${kind}:${checksum}`;
    if (seenEvidence.has(key)) return;
    seenEvidence.add(key);
    evidence.push({ kind, checksum, runId });
  };
  for (const proof of input.proofs) {
    for (const entry of proof.evidence)
      addEvidence(entry.kind, entry.checksum, proof.runId);
  }
  if (input.linkedReview) {
    for (const entry of input.linkedReview.evidence)
      addEvidence(entry.kind, entry.checksum, input.linkedReview.reviewRunId);
    if (input.linkedReview.artifactChecksum)
      addEvidence(
        "review",
        input.linkedReview.artifactChecksum,
        input.linkedReview.reviewRunId,
      );
  }
  return {
    runId: input.run.id,
    projectId: input.run.projectId,
    commit,
    baseRef,
    baseCommit,
    reviewRunId: input.linkedReview?.reviewRunId ?? null,
    reviewVerdict: input.linkedReview?.verdict ?? null,
    reworkRunId: reworkRun?.id ?? null,
    producer: runIdentity(producerRun, "producer", secrets),
    reviewer,
    reworkAuthor: reworkRun
      ? runIdentity(reworkRun, "corrector", secrets)
      : null,
    evidence,
  };
}
