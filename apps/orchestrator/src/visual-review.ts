import type {
  ApprovedReferenceRecord,
  FactoryStore,
  RunRecord,
  RunVisualReviewRecord,
  VisualEvidenceRecord,
} from "@software-factory/store";
import {
  validateVisualCaptureContract,
  visualEvidenceDeviceMatches,
  type VisualCaptureContract,
  type VisualEvidenceDevice,
} from "@software-factory/core";
import { resolveRunCaptureContract } from "./visual-evidence";

export async function getLinkedVisualReview(
  store: FactoryStore,
  runId: string,
): Promise<RunVisualReviewRecord | null> {
  if (typeof store.getVisualReviewForRun === "function")
    return store.getVisualReviewForRun(runId);
  if (typeof store.listVisualReviews === "function") {
    const reviews = await store.listVisualReviews();
    return (
      reviews.find(
        (review) =>
          review.reviewRunId === runId || review.sourceRunId === runId,
      ) ?? null
    );
  }
  return null;
}

export async function listAllVisualReviews(
  store: FactoryStore,
): Promise<RunVisualReviewRecord[]> {
  return typeof store.listVisualReviews === "function"
    ? store.listVisualReviews()
    : [];
}

export function mapVisualReviewsByRun(
  records: readonly RunVisualReviewRecord[],
): Map<string, RunVisualReviewRecord> {
  const map = new Map<string, RunVisualReviewRecord>();
  for (const record of records) {
    map.set(record.reviewRunId, record);
    map.set(record.sourceRunId, record);
  }
  return map;
}

export interface VisualReviewContextView {
  sourceRunId: string;
  projectId: string;
  captureContract: VisualCaptureContract;
  references: Array<
    ApprovedReferenceRecord & {
      referenceId: string;
    }
  >;
  evidence: VisualEvidenceRecord[];
  missingReferences: string[];
}

export function referenceMatchesScenario(
  reference: Pick<ApprovedReferenceRecord, "scenario" | "device">,
  scenario: { scenario: string; device: VisualEvidenceDevice },
): boolean {
  return (
    reference.scenario === scenario.scenario &&
    visualEvidenceDeviceMatches(scenario.device, reference.device)
  );
}

export async function buildVisualReviewContextView(
  store: FactoryStore,
  sourceRun: RunRecord,
): Promise<VisualReviewContextView | null> {
  const captureContract = resolveRunCaptureContract(sourceRun);
  if (!captureContract) return null;
  const parsed = validateVisualCaptureContract(captureContract);
  if (!parsed.ok) return null;
  const contract = parsed.contract;
  const evidence =
    typeof store.listVisualEvidence === "function"
      ? await store.listVisualEvidence(sourceRun.id)
      : [];
  const references: VisualReviewContextView["references"] = [];
  const missingReferences: string[] = [];
  for (const scenario of contract.scenarios) {
    const candidates =
      typeof store.listApprovedReferences === "function"
        ? await store.listApprovedReferences({
            projectId: sourceRun.projectId,
            scenario: scenario.scenario,
            deviceName: scenario.device.name,
            viewportWidth: scenario.device.viewportWidth,
            viewportHeight: scenario.device.viewportHeight,
          })
        : [];
    const matching = (candidates as ApprovedReferenceRecord[]).filter(
      (reference) => referenceMatchesScenario(reference, scenario),
    );
    if (matching.length === 0) {
      missingReferences.push(scenario.scenario);
      continue;
    }
    const latest = matching.reduce((best, current) =>
      current.referenceVersion > best.referenceVersion ? current : best,
    );
    references.push({ ...latest, referenceId: latest.id });
  }
  return {
    sourceRunId: sourceRun.id,
    projectId: sourceRun.projectId,
    captureContract: contract,
    references,
    evidence,
    missingReferences,
  };
}
