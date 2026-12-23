import {
  VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT,
  VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH,
  createVisualEvidenceThumbnailMetadata,
  evaluateVisualCaptureCoverage,
  isGitCommitSha,
  isPlainObject,
  parseCodeDeliveryArtifact,
  taskChangeNature,
  validateVisualCaptureContract,
  validateVisualEvidenceAgainstContract,
  validateVisualEvidenceThumbnail,
  type VisualCaptureContract,
  type VisualCaptureCoverage,
  type VisualEvidenceBinding,
  type VisualEvidenceMetadata,
  type VisualEvidenceRefusalReason,
  type VisualEvidenceThumbnailMetadata,
} from "@software-factory/core";
import type { FactoryStore, RunRecord } from "@software-factory/store";

export interface VisualCaptureCoverageView {
  required: number;
  covered: number;
  missingScenarios: string[];
  complete: boolean;
  reasons: string[];
}

export function visualCaptureCoverageView(
  coverage: VisualCaptureCoverage,
): VisualCaptureCoverageView {
  return {
    required: coverage.covered.length + coverage.missing.length,
    covered: coverage.covered.length,
    missingScenarios: coverage.missing.map((scenario) => scenario.scenario),
    complete: coverage.ok,
    reasons: [...coverage.reasons],
  };
}

export function resolveRunCaptureContract(
  run: Pick<RunRecord, "visualCaptureContract">,
): VisualCaptureContract | null {
  if (!run.visualCaptureContract) return null;
  const parsed = validateVisualCaptureContract(run.visualCaptureContract);
  return parsed.ok ? parsed.contract : null;
}

export function checkVisualEvidenceAgainstRunContract(
  metadata: VisualEvidenceMetadata,
  contract: VisualCaptureContract | null,
): { ok: true } | { ok: false; reasons: VisualEvidenceRefusalReason[]; error: string } {
  if (!contract) return { ok: true };
  const match = validateVisualEvidenceAgainstContract(metadata, contract);
  if (match.ok) return { ok: true };
  return {
    ok: false,
    reasons: match.reasons,
    error: match.error ?? "invalid visual evidence: contract-mismatch",
  };
}

export function runVisualCaptureCoverage(
  contract: VisualCaptureContract,
  evidence: readonly Pick<
    VisualEvidenceMetadata,
    | "runId"
    | "baseRef"
    | "baseCommit"
    | "evaluatedCommit"
    | "scenario"
    | "device"
    | "steps"
    | "expectedResult"
  >[],
  expected?: VisualEvidenceBinding | null,
): VisualCaptureCoverage {
  return evaluateVisualCaptureCoverage(
    contract,
    evidence,
    expected ? { expected } : {},
  );
}

export async function generateVisualEvidenceThumbnail(
  bytes: Uint8Array,
  originalChecksum: string,
): Promise<{ bytes: Buffer; metadata: VisualEvidenceThumbnailMetadata }> {
  const encoded = await new Bun.Image(Buffer.from(bytes))
    .resize(
      VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH,
      VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT,
      { fit: "inside", withoutEnlargement: true },
    )
    .png({ compressionLevel: 6 })
    .bytes();
  const thumbnailBytes = Buffer.from(encoded);
  const metadata = createVisualEvidenceThumbnailMetadata({
    bytes: thumbnailBytes,
    originalChecksum,
  });
  const validation = validateVisualEvidenceThumbnail(
    { metadata, bytes: thumbnailBytes },
    { expected: { derivedFrom: originalChecksum } },
  );
  if (!validation.ok) throw new Error(validation.error);
  return { bytes: thumbnailBytes, metadata: validation.metadata };
}

export function decodeVisualEvidenceBase64(value: unknown): Buffer | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return null;
  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.byteLength === 0) return null;
  if (decoded.toString("base64") !== trimmed) return null;
  return decoded;
}

export async function resolveRunVisualEvidenceBinding(
  store: FactoryStore,
  run: RunRecord,
): Promise<VisualEvidenceBinding | null> {
  const result = isPlainObject(run.result) ? run.result : {};
  const snapshotRef =
    typeof run.baseSnapshot?.ref === "string" &&
    run.baseSnapshot.ref.length > 0
      ? run.baseSnapshot.ref
      : typeof result.baseRef === "string" && result.baseRef.length > 0
        ? result.baseRef
        : null;
  let baseRef = snapshotRef;
  if (!baseRef && typeof store.getProject === "function") {
    try {
      const project = await store.getProject(run.projectId);
      if (project && typeof project.baseBranch === "string" && project.baseBranch)
        baseRef = `refs/remotes/origin/${project.baseBranch}`;
    } catch {
      // Project lookup is best effort for the base ref fallback.
    }
  }
  const baseCommit = isGitCommitSha(run.baseSnapshot?.commit)
    ? run.baseSnapshot.commit
    : isGitCommitSha(result.baseCommit)
      ? result.baseCommit
      : null;
  if (!baseRef || !baseCommit) return null;
  let evaluatedCommit: string | null = null;
  if (typeof store.recover === "function") {
    try {
      const delivery = await store.recover(run.id, "code-delivery");
      if (
        typeof delivery?.content === "string" &&
        typeof delivery?.checksum === "string"
      ) {
        const parsed = parseCodeDeliveryArtifact(delivery.content);
        if (
          parsed.ok &&
          parsed.contract.runId === run.id &&
          parsed.contract.baseSha === baseCommit
        )
          evaluatedCommit = parsed.contract.commitSha;
      }
    } catch {
      // Missing or corrupt delivery falls back to the run result.
    }
  }
  if (!evaluatedCommit)
    evaluatedCommit = isGitCommitSha(result.commitSha)
      ? result.commitSha
      : null;
  if (
    !evaluatedCommit &&
    isPlainObject(result.codeDelivery) &&
    isGitCommitSha(result.codeDelivery.commitSha)
  )
    evaluatedCommit = result.codeDelivery.commitSha;
  if (
    !evaluatedCommit &&
    typeof run.task === "string" &&
    taskChangeNature(run.task as Parameters<typeof taskChangeNature>[0]) !==
      "write"
  )
    evaluatedCommit = baseCommit;
  if (!evaluatedCommit) return null;
  return {
    runId: run.id,
    baseRef,
    baseCommit,
    evaluatedCommit,
  };
}

export async function recordVisualEvidenceRejectedEvent(
  store: FactoryStore,
  input: {
    runId: string;
    reasons: readonly VisualEvidenceRefusalReason[];
    runnerId?: string | null;
    missingScenarios?: readonly string[];
  },
): Promise<void> {
  if (typeof store.addEvent !== "function") return;
  try {
    await store.addEvent(input.runId, "visual-evidence.rejected", {
      runId: input.runId,
      reasons: [...input.reasons],
      ...(input.missingScenarios
        ? { missingScenarios: [...input.missingScenarios] }
        : {}),
      validation: { ok: false },
    });
  } catch {
    // Rejection auditing must not hide the deterministic validation response.
  }
}
