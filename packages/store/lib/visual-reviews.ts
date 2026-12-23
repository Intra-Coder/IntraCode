import type { PoolClient, QueryResultRow } from "pg";
import {
  VISUAL_REVIEW_ARTIFACT_KIND,
  VISUAL_REVIEW_STALE_REASONS,
  isPlainObject,
  visualEvidenceDeviceMatches,
  parseVisualReviewArtifact,
  summarizeVisualReview,
  validateVisualCaptureContract,
  validateVisualReviewArtifact,
  type ReviewIdentity,
  type ReviewRefusalReason,
  type VisualCaptureContract,
  type VisualReviewArtifact,
  type VisualReviewCapture,
  type VisualReviewCheck,
  type VisualReviewExpectedReference,
  type VisualReviewFinding,
  type VisualReviewPersistedEvidence,
  type VisualReviewReference,
  type VisualReviewReferenceChange,
  type VisualReviewStaleReason,
  type VisualReviewSummary,
  type VisualReviewValidationContext,
  type VisualReviewValidityState,
  type VisualEvidenceDevice,
} from "@software-factory/core";
import { insertIdempotentEvent } from "./events";
import {
  rowToApprovedReference,
  type ApprovedReferenceRecord,
} from "./approved-reference";
import { rowToVisualEvidence, visualEvidenceMetadata } from "./visual-evidence";
import { sameJson } from "./same-json";

export type RunVisualReviewStatus =
  | "scheduled"
  | "approved"
  | "findings"
  | "invalid"
  | "environment-failure"
  | "failed";

export interface RunVisualReviewRecord {
  id: string;
  reviewRunId: string;
  sourceRunId: string;
  projectId: string;
  status: RunVisualReviewStatus;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  reviewer: ReviewIdentity | null;
  references: VisualReviewReference[];
  captures: VisualReviewCapture[];
  checks: VisualReviewCheck[];
  verdict: "approved" | "findings" | null;
  findings: VisualReviewFinding[];
  bindingChecksum: string | null;
  artifactChecksum: string | null;
  rejectionReasons: string[];
  failure: Record<string, unknown> | null;
  validity: VisualReviewValidityState;
  staleReason: VisualReviewStaleReason | null;
  staleDetails: Record<string, unknown>;
  invalidatedAt: string | null;
  invalidatedByCommit: string | null;
  createdAt: string;
  updatedAt: string;
}

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function parseJsonObject(value: unknown): Record<string, unknown> | null {
  return isPlainObject(value) ? value : null;
}

function normalizeStaleReason(value: unknown): VisualReviewStaleReason | null {
  return typeof value === "string" &&
    (VISUAL_REVIEW_STALE_REASONS as readonly string[]).includes(value)
    ? (value as VisualReviewStaleReason)
    : null;
}

const VISUAL_REVIEW_STATUSES: readonly RunVisualReviewStatus[] = [
  "scheduled",
  "approved",
  "findings",
  "invalid",
  "environment-failure",
  "failed",
];

export function rowToRunVisualReview(
  row: QueryResultRow,
): RunVisualReviewRecord {
  const status = VISUAL_REVIEW_STATUSES.includes(
    row.status as RunVisualReviewStatus,
  )
    ? (row.status as RunVisualReviewStatus)
    : "scheduled";
  return {
    id: String(row.id),
    reviewRunId: String(row.review_run_id),
    sourceRunId: String(row.source_run_id),
    projectId: String(row.project_id),
    status,
    baseRef: String(row.base_ref),
    baseCommit: String(row.base_commit),
    evaluatedCommit: String(row.evaluated_commit),
    reviewer: parseJsonObject(row.reviewer) as unknown as ReviewIdentity | null,
    references: asArray<VisualReviewReference>(row.references_data),
    captures: asArray<VisualReviewCapture>(row.captures),
    checks: asArray<VisualReviewCheck>(row.checks),
    verdict:
      row.verdict === "approved" || row.verdict === "findings"
        ? (row.verdict as "approved" | "findings")
        : null,
    findings: asArray<VisualReviewFinding>(row.findings),
    bindingChecksum:
      typeof row.binding_checksum === "string" ? row.binding_checksum : null,
    artifactChecksum:
      typeof row.artifact_checksum === "string" ? row.artifact_checksum : null,
    rejectionReasons: asArray<string>(row.rejection_reasons),
    failure: parseJsonObject(row.failure),
    validity: row.validity === "stale" ? "stale" : "current",
    staleReason: normalizeStaleReason(row.stale_reason),
    staleDetails: parseJsonObject(row.stale_details) ?? {},
    invalidatedAt: row.invalidated_at ? toIso(row.invalidated_at) : null,
    invalidatedByCommit:
      typeof row.invalidated_by_commit === "string"
        ? row.invalidated_by_commit
        : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function visualReviewEventData(
  record: RunVisualReviewRecord,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    visualReviewId: record.id,
    reviewRunId: record.reviewRunId,
    sourceRunId: record.sourceRunId,
    projectId: record.projectId,
    status: record.status,
    verdict: record.verdict,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    evaluatedCommit: record.evaluatedCommit,
    bindingChecksum: record.bindingChecksum,
    artifactChecksum: record.artifactChecksum,
    reviewer: record.reviewer,
    references: record.references,
    captures: record.captures,
    checks: record.checks,
    findingsCount: record.findings.length,
    findings: record.findings,
    rejectionReasons: record.rejectionReasons,
    failure: record.failure,
    validity: record.validity,
    staleReason: record.staleReason,
    staleDetails: record.staleDetails,
    invalidatedAt: record.invalidatedAt,
    invalidatedByCommit: record.invalidatedByCommit,
    ...extra,
  };
}

function scheduledEventData(input: {
  visualReviewId: string;
  reviewRunId: string;
  sourceRunId: string;
  projectId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
}): Record<string, unknown> {
  return {
    visualReviewId: input.visualReviewId,
    reviewRunId: input.reviewRunId,
    sourceRunId: input.sourceRunId,
    projectId: input.projectId,
    status: "scheduled",
    baseRef: input.baseRef,
    baseCommit: input.baseCommit,
    evaluatedCommit: input.evaluatedCommit,
  };
}

export async function createScheduledVisualReviewInTransaction(
  client: PoolClient,
  input: {
    reviewRunId: string;
    sourceRunId: string;
    projectId: string;
    baseRef: string;
    baseCommit: string;
    evaluatedCommit: string;
  },
): Promise<RunVisualReviewRecord> {
  const id = crypto.randomUUID();
  const inserted = await client.query(
    `INSERT INTO visual_reviews
      (id, review_run_id, source_run_id, project_id, status,
       base_ref, base_commit, evaluated_commit)
     VALUES ($1, $2, $3, $4, 'scheduled', $5, $6, $7)
     RETURNING *`,
    [
      id,
      input.reviewRunId,
      input.sourceRunId,
      input.projectId,
      input.baseRef,
      input.baseCommit,
      input.evaluatedCommit,
    ],
  );
  const record = rowToRunVisualReview(inserted.rows[0]);
  const data = scheduledEventData({
    visualReviewId: record.id,
    reviewRunId: record.reviewRunId,
    sourceRunId: record.sourceRunId,
    projectId: record.projectId,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    evaluatedCommit: record.evaluatedCommit,
  });
  for (const runId of [record.reviewRunId, record.sourceRunId]) {
    await insertIdempotentEvent(client, {
      runId,
      type: "visual-review.scheduled",
      data,
      idempotencyKey: `visual-review:${runId}:scheduled:${record.reviewRunId}`,
    });
  }
  return record;
}

export async function cloneScheduledVisualReviewInTransaction(
  client: PoolClient,
  input: {
    previousReviewRunId: string;
    reviewRunId: string;
    sourceRunId: string;
  },
): Promise<RunVisualReviewRecord | null> {
  const previousResult = await client.query(
    "SELECT * FROM visual_reviews WHERE review_run_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1",
    [input.previousReviewRunId],
  );
  if (!previousResult.rows[0]) return null;
  const previous = rowToRunVisualReview(previousResult.rows[0]);
  const id = crypto.randomUUID();
  const inserted = await client.query(
    `INSERT INTO visual_reviews
      (id, review_run_id, source_run_id, project_id, status,
       base_ref, base_commit, evaluated_commit)
     VALUES ($1, $2, $3, $4, 'scheduled', $5, $6, $7)
     RETURNING *`,
    [
      id,
      input.reviewRunId,
      previous.sourceRunId ?? input.sourceRunId,
      previous.projectId,
      previous.baseRef,
      previous.baseCommit,
      previous.evaluatedCommit,
    ],
  );
  const record = rowToRunVisualReview(inserted.rows[0]);
  const data = scheduledEventData({
    visualReviewId: record.id,
    reviewRunId: record.reviewRunId,
    sourceRunId: record.sourceRunId,
    projectId: record.projectId,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    evaluatedCommit: record.evaluatedCommit,
  });
  for (const runId of [record.reviewRunId, record.sourceRunId]) {
    await insertIdempotentEvent(client, {
      runId,
      type: "visual-review.scheduled",
      data,
      idempotencyKey: `visual-review:${runId}:scheduled:${record.reviewRunId}`,
    });
  }
  return record;
}

export interface StoredVisualReviewSuccess {
  ok: true;
  record: RunVisualReviewRecord;
  artifact: VisualReviewArtifact;
  summary: VisualReviewSummary;
  artifactChecksum: string;
  producers: ReviewIdentity[];
}

export interface StoredVisualReviewFailure {
  ok: false;
  record: RunVisualReviewRecord | null;
  reasons: ReviewRefusalReason[];
  error: string;
  artifactChecksum: string | null;
  reviewer: ReviewIdentity | null;
  producers: ReviewIdentity[];
}

export type StoredVisualReviewValidation =
  | StoredVisualReviewSuccess
  | StoredVisualReviewFailure;

interface VisualSourceRow {
  id: string;
  project_id: string;
  task: string;
  assigned_runner: string | null;
  attempts: unknown;
  result: unknown;
  previous_run_id?: string | null;
  base_ref?: unknown;
  base_commit?: unknown;
  visual_capture_contract?: unknown;
}

function sameVisualSummary(
  raw: unknown,
  summary: VisualReviewSummary,
): boolean {
  if (!isPlainObject(raw)) return false;
  if (
    raw.version !== summary.version ||
    raw.kind !== summary.kind ||
    raw.sourceRunId !== summary.sourceRunId ||
    raw.baseRef !== summary.baseRef ||
    raw.baseCommit !== summary.baseCommit ||
    raw.evaluatedCommit !== summary.evaluatedCommit ||
    raw.verdict !== summary.verdict ||
    raw.bindingChecksum !== summary.bindingChecksum ||
    raw.findingsCount !== summary.findingsCount
  )
    return false;
  return (
    sameJson(raw.references, summary.references) &&
    sameJson(raw.captures, summary.captures) &&
    sameJson(raw.checks, summary.checks) &&
    sameJson(raw.findings, summary.findings)
  );
}

export async function validateStoredVisualReviewForRun(
  client: PoolClient,
  runRow: VisualSourceRow,
  sourceRow: VisualSourceRow,
  result: unknown,
  input: {
    producers: ReviewIdentity[];
    expectedReviewer: Partial<
      Pick<ReviewIdentity, "runId" | "runnerId" | "harness" | "agent">
    >;
  },
): Promise<StoredVisualReviewValidation> {
  const reviewResult = await client.query(
    "SELECT * FROM visual_reviews WHERE review_run_id = $1 FOR UPDATE",
    [runRow.id],
  );
  if (!reviewResult.rows[0]) {
    return {
      ok: false,
      record: null,
      reasons: ["missing"],
      error: "invalid visual review artifact: missing",
      artifactChecksum: null,
      reviewer: null,
      producers: input.producers,
    };
  }
  const record = rowToRunVisualReview(reviewResult.rows[0]);
  const artifactResult = await client.query(
    `SELECT content, checksum FROM artifacts
     WHERE run_id = $1 AND kind = $2
       AND content IS NOT NULL
       AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
    [String(runRow.id), VISUAL_REVIEW_ARTIFACT_KIND],
  );
  const content = artifactResult.rows[0]?.content;
  const artifactChecksum =
    typeof artifactResult.rows[0]?.checksum === "string"
      ? String(artifactResult.rows[0].checksum)
      : null;
  if (typeof content !== "string") {
    return {
      ok: false,
      record,
      reasons: ["missing"],
      error: "invalid visual review artifact: missing",
      artifactChecksum,
      reviewer: null,
      producers: input.producers,
    };
  }
  const parsed = parseVisualReviewArtifact(content);
  if (!parsed.ok) {
    return {
      ok: false,
      record,
      reasons: parsed.reasons,
      error: parsed.error,
      artifactChecksum,
      reviewer: null,
      producers: input.producers,
    };
  }
  const structuralReview = parsed.review;
  const contractValidation = validateVisualCaptureContract(
    sourceRow.visual_capture_contract,
  );
  if (!contractValidation.ok) {
    return {
      ok: false,
      record,
      reasons: ["contract-mismatch"],
      error: "invalid visual review artifact: contract-mismatch",
      artifactChecksum,
      reviewer: structuralReview.reviewer,
      producers: input.producers,
    };
  }
  const contract: VisualCaptureContract = contractValidation.contract;

  const evidenceResult = await client.query(
    `SELECT v.*, b.bytes AS original_bytes
     FROM visual_evidence v
     LEFT JOIN visual_evidence_bytes b ON b.evidence_id = v.id
     WHERE v.run_id = $1
     ORDER BY v.created_at, v.id`,
    [sourceRow.id],
  );
  const persistedEvidence: VisualReviewPersistedEvidence[] = evidenceResult.rows.map(
    (row: QueryResultRow) => {
      const evidenceRecord = rowToVisualEvidence(row);
      const rawBytes = row.original_bytes;
      const bytes =
        rawBytes === null || rawBytes === undefined
          ? undefined
          : Buffer.isBuffer(rawBytes)
            ? rawBytes
            : Buffer.from(rawBytes);
      return {
        id: String(row.id),
        metadata: visualEvidenceMetadata(evidenceRecord),
        bytes,
      };
    },
  );

  const expectedReferences: VisualReviewExpectedReference[] = [];
  for (const scenario of contract.scenarios) {
    const referenceResult = await client.query(
      `SELECT r.*, b.bytes AS original_bytes
       FROM approved_references r
       LEFT JOIN approved_reference_bytes b ON b.reference_id = r.id
       WHERE r.project_id = $1 AND r.scenario = $2
         AND r.device_name = $3 AND r.viewport_width = $4 AND r.viewport_height = $5
       ORDER BY r.reference_version DESC, r.id DESC
       LIMIT 1`,
      [
        String(runRow.project_id),
        scenario.scenario,
        scenario.device.name,
        scenario.device.viewportWidth,
        scenario.device.viewportHeight,
      ],
    );
    const row = referenceResult.rows[0];
    if (!row) continue;
    const reference = rowToApprovedReference(row);
    const rawBytes = row.original_bytes;
    const bytes =
      rawBytes === null || rawBytes === undefined
        ? undefined
        : Buffer.isBuffer(rawBytes)
          ? rawBytes
          : Buffer.from(rawBytes);
    expectedReferences.push({
      referenceId: reference.id,
      referenceVersion: reference.referenceVersion,
      projectId: reference.projectId,
      scenario: reference.scenario,
      device: { ...reference.device },
      source: reference.source,
      sourceKind: reference.sourceKind,
      format: reference.format,
      width: reference.width,
      height: reference.height,
      checksum: reference.checksum,
      bytes,
    });
  }

  const context: VisualReviewValidationContext = {
    expectedBinding: {
      sourceRunId: record.sourceRunId || sourceRow.id,
      baseRef: record.baseRef,
      baseCommit: record.baseCommit,
      evaluatedCommit: record.evaluatedCommit,
    },
    projectId: String(runRow.project_id),
    captureContract: contract,
    expectedReferences,
    persistedEvidence,
    producers: input.producers,
    expectedReviewer: { ...input.expectedReviewer, runId: String(runRow.id) },
  };
  const validated = validateVisualReviewArtifact(structuralReview, context);
  const reasons = new Set<string>(validated.ok ? [] : validated.reasons);
  if (structuralReview.reviewer.runId !== String(runRow.id))
    reasons.add("reviewer-run-mismatch");
  if (record.sourceRunId !== String(sourceRow.id))
    reasons.add("binding-mismatch");
  if (
    structuralReview.sourceRunId !== String(sourceRow.id) ||
    structuralReview.baseRef !== record.baseRef ||
    structuralReview.baseCommit !== record.baseCommit ||
    structuralReview.evaluatedCommit !== record.evaluatedCommit
  )
    reasons.add("binding-mismatch");
  const summary = validated.ok
    ? validated.summary
    : summarizeVisualReview(structuralReview);
  const resultSummary = isPlainObject(result) ? result.visualReview : null;
  if (resultSummary !== undefined && resultSummary !== null && !sameVisualSummary(resultSummary, summary))
    reasons.add("invalid");
  if (reasons.size > 0) {
    const ordered = [
      ...new Set(
        parseVisualReviewRefusalOrder(structuralReview, reasons),
      ),
    ];
    const finalReasons = (ordered.length > 0 ? ordered : ["invalid"]) as ReviewRefusalReason[];
    return {
      ok: false,
      record,
      reasons: finalReasons,
      error: `invalid visual review artifact: ${finalReasons.join(", ")}`,
      artifactChecksum,
      reviewer: structuralReview.reviewer,
      producers: input.producers,
    };
  }
  return {
    ok: true,
    record,
    artifact: (validated as { ok: true; review: VisualReviewArtifact }).review,
    summary: (validated as { ok: true; summary: VisualReviewSummary }).summary,
    artifactChecksum: artifactChecksum!,
    producers: input.producers,
  };
}

// Orders refusal reasons deterministically using the core union while staying
// tolerant of any string that came from visual validation.
function parseVisualReviewRefusalOrder(
  _artifact: VisualReviewArtifact,
  reasons: Set<string>,
): string[] {
  const known = [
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
  ];
  const ordered = known.filter((reason) => reasons.has(reason));
  const unknown = [...reasons].filter((reason) => !known.includes(reason));
  return [...ordered, ...unknown];
}

export async function recordVisualReviewOutcomeInTransaction(
  client: PoolClient,
  validation: StoredVisualReviewSuccess,
): Promise<RunVisualReviewRecord> {
  const summary = validation.summary;
  const updated = await client.query(
    `UPDATE visual_reviews
     SET status = $2,
         reviewer = $3::jsonb,
         verdict = $2,
         references_data = $4::jsonb,
         captures = $5::jsonb,
         checks = $6::jsonb,
         findings = $7::jsonb,
         binding_checksum = $8,
         artifact_checksum = $9,
         rejection_reasons = '[]'::jsonb,
         updated_at = now()
     WHERE review_run_id = $1
     RETURNING *`,
    [
      validation.record.reviewRunId,
      summary.verdict,
      JSON.stringify(summary.reviewer),
      JSON.stringify(summary.references),
      JSON.stringify(summary.captures),
      JSON.stringify(summary.checks),
      JSON.stringify(summary.findings),
      summary.bindingChecksum,
      validation.artifactChecksum,
    ],
  );
  const record = rowToRunVisualReview(updated.rows[0]);
  const data = visualReviewEventData(record, {
    producers: validation.producers,
    producer: validation.producers.find((entry) => entry.role === "producer") ?? null,
    reworkAuthor:
      validation.producers.find((entry) => entry.role === "corrector") ?? null,
  });
  for (const runId of [record.reviewRunId, record.sourceRunId]) {
    await insertIdempotentEvent(client, {
      runId,
      type: "visual-review.recorded",
      data,
      idempotencyKey: `visual-review:${runId}:recorded:${validation.artifactChecksum}`,
    });
    if (summary.verdict === "approved") {
      await insertIdempotentEvent(client, {
        runId,
        type: "visual-review.approved",
        data,
        idempotencyKey: `visual-review:${runId}:approved:${validation.artifactChecksum}`,
      });
    } else {
      await insertIdempotentEvent(client, {
        runId,
        type: "visual-review.findings",
        data,
        idempotencyKey: `visual-review:${runId}:findings:${validation.artifactChecksum}`,
      });
    }
  }
  return record;
}

export async function recordVisualReviewRejectionInTransaction(
  client: PoolClient,
  validation: StoredVisualReviewFailure,
): Promise<RunVisualReviewRecord | null> {
  if (!validation.record) return null;
  const reviewRunId = validation.record.reviewRunId;
  if (!reviewRunId) return null;
  const reasons = validation.reasons.map(String);
  const updated = await client.query(
    `UPDATE visual_reviews
     SET status = 'invalid',
         reviewer = COALESCE($2::jsonb, reviewer),
         verdict = NULL,
         findings = '[]'::jsonb,
         artifact_checksum = COALESCE($3, artifact_checksum),
         rejection_reasons = $4::jsonb,
         updated_at = now()
     WHERE review_run_id = $1
     RETURNING *`,
    [
      reviewRunId,
      validation.reviewer ? JSON.stringify(validation.reviewer) : null,
      validation.artifactChecksum,
      JSON.stringify(reasons),
    ],
  );
  if (!updated.rows[0]) return null;
  const record = rowToRunVisualReview(updated.rows[0]);
  return finishVisualRejectionEvent(client, record, reasons);
}

export async function recordScheduledVisualReviewInvalidInTransaction(
  client: PoolClient,
  input: {
    reviewRunId: string;
    reasons: readonly string[];
    artifactChecksum?: string | null;
    reviewer?: ReviewIdentity | null;
  },
): Promise<RunVisualReviewRecord | null> {
  const updated = await client.query(
    `UPDATE visual_reviews
     SET status = 'invalid',
         reviewer = COALESCE($2::jsonb, reviewer),
         verdict = NULL,
         findings = '[]'::jsonb,
         artifact_checksum = COALESCE($3, artifact_checksum),
         rejection_reasons = $4::jsonb,
         updated_at = now()
     WHERE review_run_id = $1 AND status IN ('scheduled')
     RETURNING *`,
    [
      input.reviewRunId,
      input.reviewer ? JSON.stringify(input.reviewer) : null,
      input.artifactChecksum ?? null,
      JSON.stringify([...input.reasons]),
    ],
  );
  if (!updated.rows[0]) return null;
  const record = rowToRunVisualReview(updated.rows[0]);
  return finishVisualRejectionEvent(client, record, [...input.reasons]);
}

async function finishVisualRejectionEvent(
  client: PoolClient,
  record: RunVisualReviewRecord,
  reasons: readonly string[],
): Promise<RunVisualReviewRecord> {
  const data = visualReviewEventData(record, { reasons: [...reasons] });
  const keySuffix = `${reasons.join("+")}:${record.artifactChecksum ?? "none"}`;
  for (const runId of [record.reviewRunId, record.sourceRunId]) {
    await insertIdempotentEvent(client, {
      runId,
      type: "visual-review.rejected",
      data,
      idempotencyKey: `visual-review:${runId}:rejected:${keySuffix}`,
    });
  }
  return record;
}

export async function recordVisualReviewRunFailureInTransaction(
  client: PoolClient,
  runRow: VisualSourceRow,
  failure: Record<string, unknown> | null,
): Promise<RunVisualReviewRecord | null> {
  const existing = await client.query(
    "SELECT * FROM visual_reviews WHERE review_run_id = $1 FOR UPDATE",
    [runRow.id],
  );
  if (!existing.rows[0]) return null;
  const existingRecord = rowToRunVisualReview(existing.rows[0]);
  if (
    existingRecord.status === "approved" ||
    existingRecord.status === "findings" ||
    existingRecord.status === "invalid"
  )
    return existingRecord;
  const effectiveFailure: Record<string, unknown> =
    failure ?? { category: "functional", cause: "blocked" };
  const category =
    typeof effectiveFailure.category === "string"
      ? effectiveFailure.category
      : "functional";
  const status: RunVisualReviewStatus =
    category === "environment" ? "environment-failure" : "failed";
  const updated = await client.query(
    `UPDATE visual_reviews
     SET status = $2,
         failure = $3::jsonb,
         findings = '[]'::jsonb,
         updated_at = now()
     WHERE review_run_id = $1
     RETURNING *`,
    [String(runRow.id), status, JSON.stringify(effectiveFailure)],
  );
  if (!updated.rows[0]) return null;
  const record = rowToRunVisualReview(updated.rows[0]);
  const type =
    status === "environment-failure"
      ? "visual-review.environment_failed"
      : "visual-review.failed";
  const data = visualReviewEventData(record, { failure: effectiveFailure });
  const cause =
    typeof effectiveFailure.cause === "string"
      ? effectiveFailure.cause
      : "unknown";
  for (const runId of [record.reviewRunId, record.sourceRunId]) {
    await insertIdempotentEvent(client, {
      runId,
      type,
      data,
      idempotencyKey: `visual-review:${runId}:${type}:${category}:${cause}`,
    });
  }
  return record;
}

function sameVisualReviewDevice(
  left: { name?: unknown; viewportWidth?: unknown; viewportHeight?: unknown; pixelRatio?: unknown },
  right: { name?: unknown; viewportWidth?: unknown; viewportHeight?: unknown; pixelRatio?: unknown },
): boolean {
  return visualEvidenceDeviceMatches(
    left as unknown as VisualEvidenceDevice,
    right as unknown as VisualEvidenceDevice,
  );
}

export async function invalidateVisualReviewsForReworkInTransaction(
  client: PoolClient,
  input: {
    projectId: string;
    sourceRunId: string;
    reworkRunId: string;
    commit: string;
  },
): Promise<RunVisualReviewRecord[]> {
  const rows = await client.query(
    `SELECT * FROM visual_reviews
     WHERE project_id = $1
       AND source_run_id::text = $2
       AND evaluated_commit <> $3
       AND validity = 'current'
     ORDER BY created_at, id
     FOR UPDATE`,
    [input.projectId, input.sourceRunId, input.commit],
  );
  const invalidated: RunVisualReviewRecord[] = [];
  for (const row of rows.rows) {
    const previous = rowToRunVisualReview(row);
    const reason: VisualReviewStaleReason = "evaluated-commit-mismatch";
    const staleDetails = {
      reason,
      previousEvaluatedCommit: previous.evaluatedCommit,
      currentEvaluatedCommit: input.commit,
      reworkRunId: input.reworkRunId,
      reviewRunId: previous.reviewRunId,
      sourceRunId: previous.sourceRunId,
    };
    const updated = await client.query(
      `UPDATE visual_reviews
       SET validity = 'stale',
           stale_reason = $2,
           stale_details = $3::jsonb,
           invalidated_at = now(),
           invalidated_by_commit = $4,
           updated_at = now()
       WHERE id = $1 AND validity = 'current'
       RETURNING *`,
      [previous.id, reason, JSON.stringify(staleDetails), input.commit],
    );
    if (!updated.rows[0]) continue;
    const record = rowToRunVisualReview(updated.rows[0]);
    const data = visualReviewEventData(record, {
      reason,
      staleReason: reason,
      previousEvaluatedCommit: previous.evaluatedCommit,
      currentEvaluatedCommit: input.commit,
      invalidatedByCommit: input.commit,
      reworkRunId: input.reworkRunId,
    });
    for (const runId of [record.reviewRunId, record.sourceRunId]) {
      await insertIdempotentEvent(client, {
        runId,
        type: "visual-review.invalidated",
        data,
        idempotencyKey: `visual-review:${runId}:invalidated:rework:${record.id}:${input.commit}`,
      });
    }
    invalidated.push(record);
  }
  return invalidated;
}

export async function invalidateVisualReviewsForBaseInTransaction(
  client: PoolClient,
  input: { projectId: string; ref: string; commit: string },
): Promise<RunVisualReviewRecord[]> {
  const rows = await client.query(
    `SELECT * FROM visual_reviews
     WHERE project_id = $1
       AND validity = 'current'
       AND (base_ref <> $2 OR base_commit <> $3)
     ORDER BY created_at, id
     FOR UPDATE`,
    [input.projectId, input.ref, input.commit],
  );
  const invalidated: RunVisualReviewRecord[] = [];
  for (const row of rows.rows) {
    const previous = rowToRunVisualReview(row);
    const reason: VisualReviewStaleReason =
      previous.baseCommit !== input.commit
        ? "base-advanced"
        : "base-ref-mismatch";
    const staleDetails = {
      reason,
      previousBaseRef: previous.baseRef,
      previousBaseCommit: previous.baseCommit,
      currentBaseRef: input.ref,
      currentBaseCommit: input.commit,
      reviewRunId: previous.reviewRunId,
      sourceRunId: previous.sourceRunId,
      evaluatedCommit: previous.evaluatedCommit,
    };
    const updated = await client.query(
      `UPDATE visual_reviews
       SET validity = 'stale',
           stale_reason = $2,
           stale_details = $3::jsonb,
           invalidated_at = now(),
           invalidated_by_commit = $4,
           updated_at = now()
       WHERE id = $1 AND validity = 'current'
       RETURNING *`,
      [previous.id, reason, JSON.stringify(staleDetails), input.commit],
    );
    if (!updated.rows[0]) continue;
    const record = rowToRunVisualReview(updated.rows[0]);
    const data = visualReviewEventData(record, {
      reason,
      staleReason: reason,
      previousBaseRef: previous.baseRef,
      previousBaseCommit: previous.baseCommit,
      currentBaseRef: input.ref,
      currentBaseCommit: input.commit,
      invalidatedByCommit: input.commit,
    });
    for (const runId of [record.reviewRunId, record.sourceRunId]) {
      await insertIdempotentEvent(client, {
        runId,
        type: "visual-review.invalidated",
        data,
        idempotencyKey: `visual-review:${runId}:invalidated:base:${record.id}:${reason}:${input.ref}:${input.commit}`,
      });
    }
    invalidated.push(record);
  }
  return invalidated;
}

export async function invalidateVisualReviewsForReferenceInTransaction(
  client: PoolClient,
  input: { projectId: string; reference: ApprovedReferenceRecord },
): Promise<RunVisualReviewRecord[]> {
  const reference = input.reference;
  const rows = await client.query(
    `SELECT * FROM visual_reviews
     WHERE project_id = $1
       AND validity = 'current'
       AND status IN ('approved', 'findings')
     ORDER BY created_at, id
     FOR UPDATE`,
    [input.projectId],
  );
  const invalidated: RunVisualReviewRecord[] = [];
  for (const row of rows.rows) {
    const previous = rowToRunVisualReview(row);
    const changes: VisualReviewReferenceChange[] = [];
    for (const used of previous.references) {
      if (
        used.scenario !== reference.scenario ||
        !sameVisualReviewDevice(used.device, reference.device)
      )
        continue;
      if (
        used.referenceId === reference.id &&
        used.referenceVersion === reference.referenceVersion &&
        used.checksum === reference.checksum
      )
        continue;
      changes.push({
        scenario: used.scenario,
        device: { ...used.device },
        previousReferenceId: used.referenceId,
        previousReferenceVersion: used.referenceVersion,
        previousChecksum: used.checksum,
        currentReferenceId: reference.id,
        currentReferenceVersion: reference.referenceVersion,
        currentChecksum: reference.checksum,
      });
    }
    if (changes.length === 0) continue;
    const first = changes[0]!;
    const reason: VisualReviewStaleReason = "reference-version-changed";
    const staleDetails = {
      reason,
      scenario: first.scenario,
      device: first.device,
      previousReferenceId: first.previousReferenceId,
      previousReferenceVersion: first.previousReferenceVersion,
      previousReferenceChecksum: first.previousChecksum,
      currentReferenceId: first.currentReferenceId,
      currentReferenceVersion: first.currentReferenceVersion,
      currentReferenceChecksum: first.currentChecksum,
      referenceChanges: changes,
      invalidatedByReferenceId: reference.id,
      invalidatedByReferenceVersion: reference.referenceVersion,
      reviewRunId: previous.reviewRunId,
      sourceRunId: previous.sourceRunId,
      evaluatedCommit: previous.evaluatedCommit,
    };
    const updated = await client.query(
      `UPDATE visual_reviews
       SET validity = 'stale',
           stale_reason = $2,
           stale_details = $3::jsonb,
           invalidated_at = now(),
           updated_at = now()
       WHERE id = $1 AND validity = 'current'
       RETURNING *`,
      [previous.id, reason, JSON.stringify(staleDetails)],
    );
    if (!updated.rows[0]) continue;
    const record = rowToRunVisualReview(updated.rows[0]);
    const data = visualReviewEventData(record, {
      reason,
      staleReason: reason,
      referenceChanges: changes,
      scenario: first.scenario,
      device: first.device,
      previousReferenceId: first.previousReferenceId,
      previousReferenceVersion: first.previousReferenceVersion,
      previousReferenceChecksum: first.previousChecksum,
      currentReferenceId: first.currentReferenceId,
      currentReferenceVersion: first.currentReferenceVersion,
      currentReferenceChecksum: first.currentChecksum,
      invalidatedByReferenceId: reference.id,
      invalidatedByReferenceVersion: reference.referenceVersion,
    });
    for (const runId of [record.reviewRunId, record.sourceRunId]) {
      await insertIdempotentEvent(client, {
        runId,
        type: "visual-review.invalidated",
        data,
        idempotencyKey: `visual-review:${runId}:invalidated:reference:${record.id}:${reference.id}:${reference.referenceVersion}`,
      });
    }
    invalidated.push(record);
  }
  return invalidated;
}
