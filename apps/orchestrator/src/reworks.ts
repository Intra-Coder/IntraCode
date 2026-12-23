import {
  resolveReworkAttemptLimit,
  type ReviewFinding,
  type ReviewIdentity,
  type VisualCaptureContract,
} from "@software-factory/core";
import type {
  FactoryStore,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
  RunReworkRecord,
  RunVisualReviewRecord,
  VisualEvidenceRecord,
} from "@software-factory/store";

export interface LineageReviewStep {
  kind: "review";
  runId: string;
  sourceRunId: string;
  status: string;
  verdict: string | null;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  findings: ReviewFinding[];
  findingsCount: number;
  reviewer: ReviewIdentity | null;
  visualReview: RunVisualReviewRecord | null;
  createdAt: string;
}

export interface LineageReworkStep {
  kind: "rework";
  runId: string | null;
  reviewRunId: string;
  sourceRunId: string;
  status: string;
  attempt: number;
  maxAttempts: number;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  commitSha: string | null;
  branchOwnerRunId: string;
  publication: RunPublicationRecord | null;
  findings: ReviewFinding[];
  findingsCount: number;
  captures: VisualEvidenceRecord[];
  visualCaptureContract: VisualCaptureContract | null;
  createdAt: string;
}

export interface LineageCaptureStep extends VisualEvidenceRecord {
  kind: "capture";
  evidenceId: string;
}

export type ReworkLineageStep =
  | LineageReviewStep
  | LineageReworkStep
  | LineageCaptureStep;

export interface ReworkLineageView {
  runId: string;
  rootRunId: string | null;
  attempts: { used: number; max: number; exhausted: boolean };
  steps: ReworkLineageStep[];
}

export interface ReworkLineageContext {
  runsById: Map<string, RunRecord>;
  reviews: RunReviewRecord[];
  reworks: RunReworkRecord[];
  publications: RunPublicationRecord[];
  visualReviews: RunVisualReviewRecord[];
  visualEvidence: VisualEvidenceRecord[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function loadReworkLineageContext(
  store: FactoryStore,
  seed: {
    runs?: RunRecord[];
    reviews?: RunReviewRecord[];
    reworks?: RunReworkRecord[];
    publications?: RunPublicationRecord[];
    visualReviews?: RunVisualReviewRecord[];
    visualEvidence?: VisualEvidenceRecord[];
  } = {},
): Promise<ReworkLineageContext> {
  const candidate = store as FactoryStore & {
    listRunReviews?: () => Promise<RunReviewRecord[]>;
    listRunReworks?: () => Promise<RunReworkRecord[]>;
    listRunPublications?: () => Promise<RunPublicationRecord[]>;
    listVisualReviews?: () => Promise<RunVisualReviewRecord[]>;
    listVisualEvidence?: (runId?: string) => Promise<VisualEvidenceRecord[]>;
  };
  const listRuns =
    typeof store.listRuns === "function"
      ? () => store.listRuns(500)
      : () => Promise.resolve([] as RunRecord[]);
  const [
    listedRuns,
    reviews,
    reworks,
    publications,
    visualReviews,
    visualEvidence,
  ] = await Promise.all([
    seed.runs ? Promise.resolve(seed.runs) : listRuns(),
    seed.reviews
      ? Promise.resolve(seed.reviews)
      : typeof candidate.listRunReviews === "function"
        ? candidate.listRunReviews()
        : Promise.resolve([]),
    seed.reworks
      ? Promise.resolve(seed.reworks)
      : typeof candidate.listRunReworks === "function"
        ? candidate.listRunReworks()
        : Promise.resolve([]),
    seed.publications
      ? Promise.resolve(seed.publications)
      : typeof candidate.listRunPublications === "function"
        ? candidate.listRunPublications()
        : Promise.resolve([]),
    seed.visualReviews
      ? Promise.resolve(seed.visualReviews)
      : typeof candidate.listVisualReviews === "function"
        ? candidate.listVisualReviews()
        : Promise.resolve([]),
    seed.visualEvidence
      ? Promise.resolve(seed.visualEvidence)
      : typeof candidate.listVisualEvidence === "function"
        ? candidate.listVisualEvidence()
        : Promise.resolve([]),
  ]);
  const runsById = new Map<string, RunRecord>();
  for (const run of listedRuns ?? []) runsById.set(run.id, run);
  for (const run of seed.runs ?? []) runsById.set(run.id, run);
  return {
    runsById,
    reviews: reviews ?? [],
    reworks: reworks ?? [],
    publications: publications ?? [],
    visualReviews: visualReviews ?? [],
    visualEvidence: visualEvidence ?? [],
  };
}

export function addRunToLineageContext(
  context: ReworkLineageContext,
  run: RunRecord,
): void {
  context.runsById.set(run.id, run);
}

function reworkCommitSha(
  row: RunReworkRecord,
  publication: RunPublicationRecord | null,
  run: RunRecord | undefined,
): string | null {
  if (row.commitSha) return row.commitSha;
  if (publication?.commitSha) return publication.commitSha;
  if (run && isRecord(run.result)) {
    const summary = isRecord(run.result.codeDelivery)
      ? run.result.codeDelivery
      : null;
    if (summary && typeof summary.commitSha === "string")
      return summary.commitSha;
    if (typeof run.result.commitSha === "string") return run.result.commitSha;
  }
  return null;
}

export function lineageForRun(
  context: ReworkLineageContext,
  runId: string,
): ReworkLineageView | null {
  const run = context.runsById.get(runId) ?? null;
  const reviewByReviewRun = new Map(
    context.reviews.map((review) => [review.reviewRunId, review]),
  );
  const reviewBySourceRun = new Map<string, RunReviewRecord>();
  for (const review of context.reviews) {
    reviewBySourceRun.set(review.sourceRunId, review);
  }
  const reworkByReviewRun = new Map(
    context.reworks.map((row) => [row.reviewRunId, row]),
  );
  const reworkByReworkRun = new Map<string, RunReworkRecord>();
  for (const row of context.reworks) {
    if (row.reworkRunId) reworkByReworkRun.set(row.reworkRunId, row);
  }
  const publicationByRunId = new Map(
    context.publications.map((publication) => [
      publication.runId,
      publication,
    ]),
  );
  const visualReviewByReviewRun = new Map(
    context.visualReviews.map((visualReview) => [
      visualReview.reviewRunId,
      visualReview,
    ]),
  );
  const visualEvidenceByRun = new Map<string, VisualEvidenceRecord[]>();
  for (const evidence of context.visualEvidence) {
    const entries = visualEvidenceByRun.get(evidence.runId) ?? [];
    entries.push(evidence);
    visualEvidenceByRun.set(evidence.runId, entries);
  }
  for (const entries of visualEvidenceByRun.values()) {
    entries.sort((left, right) =>
      left.createdAt === right.createdAt
        ? left.id.localeCompare(right.id)
        : left.createdAt.localeCompare(right.createdAt),
    );
  }

  let initialReview: RunReviewRecord | null = null;
  let initialRework: RunReworkRecord | null = null;
  if (run?.task === "automated-review") {
    initialReview = reviewByReviewRun.get(runId) ?? null;
  } else if (run?.task === "rework") {
    initialRework = reworkByReworkRun.get(runId) ?? null;
    initialReview = initialRework
      ? (reviewByReviewRun.get(initialRework.reviewRunId) ?? null)
      : (reviewBySourceRun.get(runId) ?? null);
  } else {
    initialReview = reviewBySourceRun.get(runId) ?? null;
  }
  if (!initialReview && initialRework) {
    initialReview = reviewByReviewRun.get(initialRework.reviewRunId) ?? null;
  }
  if (!initialReview && !initialRework) {
    if (!run) return null;
    const maxAttempts = resolveReworkAttemptLimit(
      run.projectSnapshot?.policy ?? {},
    );
    return {
      runId,
      rootRunId: null,
      attempts: { used: 0, max: maxAttempts, exhausted: false },
      steps: [],
    };
  }

  // Walk backwards to the earliest findings review of the same lineage.
  const seenBack = new Set<string>();
  let earliest = initialReview;
  while (earliest && !seenBack.has(earliest.reviewRunId)) {
    seenBack.add(earliest.reviewRunId);
    const prior = reworkByReworkRun.get(earliest.sourceRunId);
    if (!prior) break;
    const priorReview = reviewByReviewRun.get(prior.reviewRunId);
    if (!priorReview) break;
    earliest = priorReview;
  }

  const steps: ReworkLineageStep[] = [];
  const rows: RunReworkRecord[] = [];
  const visited = new Set<string>();
  let current = earliest;
  while (current && !visited.has(current.reviewRunId)) {
    visited.add(current.reviewRunId);
    steps.push({
      kind: "review",
      runId: current.reviewRunId,
      sourceRunId: current.sourceRunId,
      status: current.status,
      verdict: current.verdict,
      baseRef: current.baseRef,
      baseCommit: current.baseCommit,
      evaluatedCommit: current.evaluatedCommit,
      findings: current.findings,
      findingsCount: current.findings.length,
      reviewer: current.reviewer,
      visualReview: visualReviewByReviewRun.get(current.reviewRunId) ?? null,
      createdAt: current.createdAt,
    });
    const row = reworkByReviewRun.get(current.reviewRunId);
    if (!row) break;
    rows.push(row);
    const reworkRun = row.reworkRunId
      ? context.runsById.get(row.reworkRunId)
      : undefined;
    const publication = row.reworkRunId
      ? (publicationByRunId.get(row.reworkRunId) ?? null)
      : null;
    const captures = row.reworkRunId
      ? (visualEvidenceByRun.get(row.reworkRunId) ?? [])
      : [];
    steps.push({
      kind: "rework",
      runId: row.reworkRunId,
      reviewRunId: row.reviewRunId,
      sourceRunId: row.sourceRunId,
      status: row.status,
      attempt: row.attempt,
      maxAttempts: row.maxAttempts,
      baseRef: row.baseRef,
      baseCommit: row.baseCommit,
      evaluatedCommit: row.evaluatedCommit,
      commitSha: reworkCommitSha(row, publication, reworkRun),
      branchOwnerRunId: row.branchOwnerRunId,
      publication,
      findings: row.findings,
      findingsCount: row.findings.length,
      captures,
      visualCaptureContract: reworkRun?.visualCaptureContract ?? null,
      createdAt: row.createdAt,
    });
    for (const capture of captures) {
      steps.push({
        kind: "capture",
        ...capture,
        evidenceId: capture.id,
      });
    }
    if (!row.reworkRunId) break;
    const next = reviewBySourceRun.get(row.reworkRunId);
    if (!next) break;
    current = next;
  }

  const latestRow = rows.at(-1) ?? initialRework;
  const maxAttempts =
    latestRow?.maxAttempts ??
    resolveReworkAttemptLimit(run?.projectSnapshot?.policy ?? {});
  const used = rows.filter((row) => row.reworkRunId !== null).length;
  const exhausted = rows.some((row) => row.status === "exhausted");
  const rootRunId =
    earliest?.sourceRunId ??
    initialRework?.branchOwnerRunId ??
    initialRework?.sourceRunId ??
    null;
  return {
    runId,
    rootRunId,
    attempts: { used, max: maxAttempts, exhausted },
    steps,
  };
}

export function reworkForRun(
  context: ReworkLineageContext,
  run: RunRecord,
): RunReworkRecord | null {
  if (run.task === "rework") {
    const row = context.reworks.find((entry) => entry.reworkRunId === run.id);
    if (row) return row;
  }
  if (run.task === "automated-review") {
    const row = context.reworks.find(
      (entry) => entry.reviewRunId === run.id,
    );
    if (row) return row;
  }
  const bySource = context.reworks
    .filter((entry) => entry.sourceRunId === run.id)
    .sort((left, right) =>
      left.createdAt === right.createdAt
        ? left.id.localeCompare(right.id)
        : left.createdAt.localeCompare(right.createdAt),
    );
  return bySource.at(-1) ?? null;
}

export function enrichReworkRecord(
  context: ReworkLineageContext,
  row: RunReworkRecord,
): RunReworkRecord & {
  publication: RunPublicationRecord | null;
  captures: VisualEvidenceRecord[];
  visualCaptureContract: VisualCaptureContract | null;
} {
  const publication = row.reworkRunId
    ? (context.publications.find(
        (entry) => entry.runId === row.reworkRunId,
      ) ?? null)
    : null;
  const reworkRun = row.reworkRunId
    ? context.runsById.get(row.reworkRunId)
    : undefined;
  const captures = row.reworkRunId
    ? context.visualEvidence
        .filter((entry) => entry.runId === row.reworkRunId)
        .sort((left, right) =>
          left.createdAt === right.createdAt
            ? left.id.localeCompare(right.id)
            : left.createdAt.localeCompare(right.createdAt),
        )
    : [];
  return {
    ...row,
    publication,
    captures,
    visualCaptureContract: reworkRun?.visualCaptureContract ?? null,
  };
}
