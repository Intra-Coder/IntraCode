import type { PoolClient, QueryResultRow } from "pg";
import { insertIdempotentEvent } from "./events";
import {
  REVIEW_REFUSAL_REASONS,
  deriveReviewIdentity,
  isPlainObject,
  parseCodeDeliveryArtifact,
  parseReviewArtifact,
  summarizeReview,
  validateReviewArtifact,
  verificationCommandsFromPolicy,
  type RequiredReviewCheck,
  type ReviewArtifact,
  type ReviewCheck,
  type ReviewEvidence,
  type ReviewFinding,
  type ReviewIdentity,
  type ReviewRefusalReason,
  type ReviewRole,
  type ReviewSummary,
  type ReviewVerdict,
} from "@software-factory/core";
import {
  validateStoredVisualReviewForRun,
  type StoredVisualReviewValidation,
} from "./visual-reviews";
import { sameJson } from "./same-json";

export type RunReviewStatus =
  | "scheduled"
  | "approved"
  | "findings"
  | "invalid"
  | "environment-failure"
  | "failed";

export interface RunReviewRecord {
  id: string;
  reviewRunId: string;
  sourceRunId: string;
  branchOwnerRunId?: string | null;
  projectId: string;
  status: RunReviewStatus;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  sourceContextChecksum: string;
  sourceDeliveryChecksum: string;
  reviewer: ReviewIdentity | null;
  verdict: ReviewVerdict | null;
  findings: ReviewFinding[];
  checks: ReviewCheck[];
  evidence: ReviewEvidence[];
  bindingChecksum: string | null;
  artifactChecksum: string | null;
  rejectionReasons: string[];
  failure: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function parseJsonObject(value: unknown): Record<string, unknown> | null {
  if (isPlainObject(value)) return value;
  return null;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function rowToRunReview(row: QueryResultRow): RunReviewRecord {
  return {
    id: String(row.id),
    reviewRunId: String(row.review_run_id),
    sourceRunId: String(row.source_run_id),
    branchOwnerRunId:
      typeof row.branch_owner_run_id === "string"
        ? row.branch_owner_run_id
        : null,
    projectId: String(row.project_id),
    status: (
      [
        "scheduled",
        "approved",
        "findings",
        "invalid",
        "environment-failure",
        "failed",
      ] as RunReviewStatus[]
    ).includes(row.status as RunReviewStatus)
      ? (row.status as RunReviewStatus)
      : "scheduled",
    baseRef: String(row.base_ref),
    baseCommit: String(row.base_commit),
    evaluatedCommit: String(row.evaluated_commit),
    diffChecksum: String(row.diff_checksum),
    sourceContextChecksum: String(row.source_context_checksum),
    sourceDeliveryChecksum: String(row.source_delivery_checksum),
    reviewer: parseJsonObject(row.reviewer) as unknown as ReviewIdentity | null,
    verdict:
      row.verdict === "approved" || row.verdict === "findings"
        ? (row.verdict as ReviewVerdict)
        : null,
    findings: asArray<ReviewFinding>(row.findings),
    checks: asArray<ReviewCheck>(row.checks),
    evidence: asArray<ReviewEvidence>(row.evidence),
    bindingChecksum:
      typeof row.binding_checksum === "string" ? row.binding_checksum : null,
    artifactChecksum:
      typeof row.artifact_checksum === "string" ? row.artifact_checksum : null,
    rejectionReasons: asArray<string>(row.rejection_reasons),
    failure: parseJsonObject(row.failure),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

interface ProducerRunRow {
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

async function identityFromRunRow(
  client: PoolClient,
  row: ProducerRunRow,
  role?: ReviewRole,
): Promise<ReviewIdentity> {
  let summaryModel: string | null = null;
  const attempts = Array.isArray(row.attempts)
    ? row.attempts.filter((entry): entry is string => typeof entry === "string")
    : [];
  const result = isPlainObject(row.result) ? row.result : {};
  const hasDirectModel =
    attempts.some((entry) => entry.trim().length > 0) ||
    (typeof result.model === "string" && result.model.trim().length > 0);
  if (!hasDirectModel) {
    const summary = await client.query(
      `SELECT content FROM artifacts
       WHERE run_id = $1 AND kind = 'run-summary'
         AND content IS NOT NULL
         AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
      [row.id],
    );
    if (typeof summary.rows[0]?.content === "string") {
      try {
        const parsed = JSON.parse(summary.rows[0].content) as unknown;
        if (isPlainObject(parsed) && typeof parsed.model === "string")
          summaryModel = parsed.model.trim();
      } catch {
        // Malformed summaries do not provide agent identity.
      }
    }
  }
  return deriveReviewIdentity({
    runId: String(row.id),
    runnerId: row.assigned_runner,
    role: role ?? (row.task === "rework" ? "corrector" : "producer"),
    attempts: row.attempts,
    result: row.result,
    summaryModel,
  });
}

async function resolveReviewProducers(
  client: PoolClient,
  sourceRun: ProducerRunRow,
  evaluatedCommit: string,
): Promise<ReviewIdentity[]> {
  const identities = new Map<string, ReviewIdentity>();
  const add = async (row: ProducerRunRow) => {
    if (
      row.task !== "implement" &&
      row.task !== "rework" &&
      row.task !== "ratchet"
    )
      return;
    if (!identities.has(row.id))
      identities.set(row.id, await identityFromRunRow(client, row));
  };
  await add(sourceRun);
  let current: ProducerRunRow | null = sourceRun;
  const visited = new Set<string>([sourceRun.id]);
  for (let depth = 0; depth < 50 && current?.previous_run_id; depth += 1) {
    const nextId: string | null =
      typeof current.previous_run_id === "string"
        ? current.previous_run_id
        : null;
    if (!nextId || visited.has(nextId)) break;
    visited.add(nextId);
    const ancestor: { rows: ProducerRunRow[] } = await client.query(
      "SELECT * FROM runs WHERE id = $1",
      [nextId],
    );
    current = ancestor.rows[0] ?? null;
    if (current) await add(current);
  }
  const siblings = await client.query(
    `SELECT r.* FROM runs r
     JOIN artifacts a ON a.run_id = r.id AND a.kind = 'code-delivery'
     WHERE r.project_id = $1
       AND r.task IN ('implement','rework','ratchet')
       AND a.content IS NOT NULL
       AND a.checksum = encode(sha256(convert_to(a.content, 'UTF8')), 'hex')`,
    [sourceRun.project_id],
  );
  for (const row of siblings.rows as ProducerRunRow[]) {
    const artifact = await client.query(
      `SELECT content FROM artifacts
       WHERE run_id = $1 AND kind = 'code-delivery'
         AND content IS NOT NULL
         AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
      [row.id],
    );
    const content = artifact.rows[0]?.content;
    if (typeof content !== "string") continue;
    const parsed = parseCodeDeliveryArtifact(content);
    if (parsed.ok && parsed.contract.commitSha === evaluatedCommit)
      await add(row);
  }
  return [...identities.values()];
}

export interface StoredReviewSuccess {
  ok: true;
  review: RunReviewRecord;
  artifact: ReviewArtifact;
  summary: ReviewSummary;
  artifactChecksum: string;
  sourceRunId: string;
  sourceContextChecksum: string;
  sourceDeliveryChecksum: string;
  producers: ReviewIdentity[];
  visualReview?: StoredVisualReviewValidation | null;
}

export interface StoredReviewFailure {
  ok: false;
  reasons: ReviewRefusalReason[];
  error: string;
  review: RunReviewRecord;
  artifactChecksum: string | null;
  reviewer: ReviewIdentity | null;
  visualReview?: StoredVisualReviewValidation | null;
}

export type StoredReviewValidation =
  | StoredReviewSuccess
  | StoredReviewFailure;

function sameReviewSummary(
  raw: unknown,
  summary: ReviewSummary,
): boolean {
  if (!isPlainObject(raw)) return false;
  if (
    raw.version !== summary.version ||
    raw.sourceRunId !== summary.sourceRunId ||
    raw.baseRef !== summary.baseRef ||
    raw.baseCommit !== summary.baseCommit ||
    raw.evaluatedCommit !== summary.evaluatedCommit ||
    raw.diffChecksum !== summary.diffChecksum ||
    raw.verdict !== summary.verdict ||
    raw.bindingChecksum !== summary.bindingChecksum ||
    raw.findingsCount !== summary.findingsCount ||
    !isPlainObject(raw.reviewer) ||
    raw.reviewer.runId !== summary.reviewer.runId ||
    raw.reviewer.runnerId !== summary.reviewer.runnerId ||
    raw.reviewer.role !== summary.reviewer.role ||
    raw.reviewer.harness !== summary.reviewer.harness ||
    raw.reviewer.agent !== summary.reviewer.agent
  )
    return false;
  return (
    sameJson(raw.checks, summary.checks) &&
    sameJson(raw.evidence, summary.evidence) &&
    sameJson(raw.findings, summary.findings)
  );
}

export async function validateStoredReviewForRun(
  client: PoolClient,
  runRow: ProducerRunRow,
  result: unknown,
): Promise<StoredReviewValidation> {
  const reviewResult = await client.query(
    "SELECT * FROM run_reviews WHERE review_run_id = $1 FOR UPDATE",
    [runRow.id],
  );
  if (!reviewResult.rows[0]) {
    const fallback: RunReviewRecord = {
      id: "",
      reviewRunId: String(runRow.id),
      sourceRunId: "",
      projectId: String(runRow.project_id),
      status: "invalid",
      baseRef: "",
      baseCommit: "",
      evaluatedCommit: "",
      diffChecksum: "",
      sourceContextChecksum: "",
      sourceDeliveryChecksum: "",
      reviewer: null,
      verdict: null,
      findings: [],
      checks: [],
      evidence: [],
      bindingChecksum: null,
      artifactChecksum: null,
      rejectionReasons: ["missing"],
      failure: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid review artifact: missing",
      review: fallback,
      artifactChecksum: null,
      reviewer: null,
    };
  }
  const reviewRow = rowToRunReview(reviewResult.rows[0]);
  const artifactResult = await client.query(
    `SELECT content, checksum FROM artifacts
     WHERE run_id = $1 AND kind = 'review'
       AND content IS NOT NULL
       AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
    [runRow.id],
  );
  const content = artifactResult.rows[0]?.content;
  const artifactChecksum =
    typeof artifactResult.rows[0]?.checksum === "string"
      ? String(artifactResult.rows[0].checksum)
      : null;
  if (typeof content !== "string") {
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid review artifact: missing",
      review: reviewRow,
      artifactChecksum,
      reviewer: null,
    };
  }
  const structural = parseReviewArtifact(content);
  if (!structural.ok) {
    return {
      ok: false,
      reasons: structural.reasons,
      error: structural.error,
      review: reviewRow,
      artifactChecksum,
      reviewer: null,
    };
  }
  const reviewer = structural.review.reviewer;
  const sourceResult = await client.query("SELECT * FROM runs WHERE id = $1", [
    reviewRow.sourceRunId,
  ]);
  const sourceRow = sourceResult.rows[0] as ProducerRunRow | undefined;
  const deliveryResult = await client.query(
    `SELECT content, checksum FROM artifacts
     WHERE run_id = $1 AND kind = 'code-delivery'
       AND content IS NOT NULL
       AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
    [reviewRow.sourceRunId],
  );
  const contextResult = await client.query(
    `SELECT checksum FROM artifacts
     WHERE run_id = $1 AND kind = 'run-context'
       AND content IS NOT NULL
       AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
    [reviewRow.sourceRunId],
  );
  const deliveryContent = deliveryResult.rows[0]?.content;
  const deliveryChecksum =
    typeof deliveryResult.rows[0]?.checksum === "string"
      ? String(deliveryResult.rows[0].checksum)
      : null;
  const contextChecksum =
    typeof contextResult.rows[0]?.checksum === "string"
      ? String(contextResult.rows[0].checksum)
      : null;
  const reviewArtifacts = await client.query(
    `SELECT kind, checksum FROM artifacts
     WHERE run_id = $1 AND kind IN ('report','run-summary')
       AND content IS NOT NULL
       AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
    [runRow.id],
  );
  const reviewChecksums = new Map(
    reviewArtifacts.rows.map((row) => [String(row.kind), String(row.checksum)]),
  );

  const extraReasons: ReviewRefusalReason[] = [];
  if (reviewer.runId !== String(runRow.id))
    extraReasons.push("reviewer-run-mismatch");
  if (!sourceRow) extraReasons.push("missing-binding");
  let deliveryContract: ReturnType<typeof parseCodeDeliveryArtifact> | null =
    null;
  if (typeof deliveryContent === "string") {
    deliveryContract = parseCodeDeliveryArtifact(deliveryContent);
  }
  if (
    !deliveryContract ||
    !deliveryContract.ok ||
    deliveryChecksum === null ||
    deliveryChecksum !== reviewRow.sourceDeliveryChecksum ||
    deliveryContract.contract.runId !== reviewRow.sourceRunId ||
    deliveryContract.contract.baseSha !== reviewRow.baseCommit ||
    deliveryContract.contract.commitSha !== reviewRow.evaluatedCommit ||
    deliveryContract.contract.diffChecksum !== reviewRow.diffChecksum
  )
    extraReasons.push("binding-mismatch");
  if (
    contextChecksum === null ||
    contextChecksum !== reviewRow.sourceContextChecksum
  )
    extraReasons.push("evidence-corrupt");
  const reportChecksum = reviewChecksums.get("report") ?? null;
  const summaryChecksum = reviewChecksums.get("run-summary") ?? null;
  if (!reportChecksum || !summaryChecksum) extraReasons.push("evidence-missing");

  const persistedEvidence: Record<string, string> = {
    diff: reviewRow.diffChecksum,
    ...(reportChecksum ? { report: reportChecksum } : {}),
    ...(summaryChecksum ? { "run-summary": summaryChecksum } : {}),
    ...(contextChecksum ? { "source-context": contextChecksum } : {}),
    ...(deliveryChecksum ? { "source-delivery": deliveryChecksum } : {}),
  };
  const producers = sourceRow
    ? await resolveReviewProducers(
        client,
        sourceRow,
        reviewRow.evaluatedCommit,
      )
    : [];
  const projectResult = await client.query(
    "SELECT policy FROM projects WHERE id = $1",
    [reviewRow.projectId],
  );
  const projectPolicy = isPlainObject(projectResult.rows[0]?.policy)
    ? (projectResult.rows[0].policy as Record<string, unknown>)
    : {};
  const requiredChecks: RequiredReviewCheck[] = [];
  const requiredByName = new Map<string, string | undefined>();
  const addRequiredCheck = (entry: RequiredReviewCheck) => {
    const name = entry.name.trim();
    if (!name) {
      extraReasons.push("checks-missing");
      return;
    }
    const command =
      typeof entry.command === "string" ? entry.command.trim() : undefined;
    if (requiredByName.has(name)) {
      if (requiredByName.get(name) !== command)
        extraReasons.push("checks-mismatch");
      return;
    }
    requiredByName.set(name, command);
    requiredChecks.push({ name, ...(command ? { command } : {}) });
  };
  try {
    for (const command of verificationCommandsFromPolicy(
      projectPolicy,
      reviewRow.baseCommit,
      reviewRow.evaluatedCommit,
    ))
      addRequiredCheck({ name: command.name, command: command.command });
  } catch {
    extraReasons.push("invalid");
  }
  if (deliveryContract?.ok) {
    for (const check of deliveryContract.contract.checks)
      addRequiredCheck({ name: check.name, command: check.command });
  }
  const expectedIdentity = await identityFromRunRow(
    client,
    { ...runRow, task: "automated-review" },
    "reviewer",
  );
  const expectedReviewer: Partial<
    Pick<ReviewIdentity, "runnerId" | "harness" | "agent">
  > = {
    runnerId: expectedIdentity.runnerId,
    harness: expectedIdentity.harness,
    agent: expectedIdentity.agent,
  };
  const validated = validateReviewArtifact(structural.review, {
    expectedBinding: {
      sourceRunId: reviewRow.sourceRunId,
      baseRef: reviewRow.baseRef,
      baseCommit: reviewRow.baseCommit,
      evaluatedCommit: reviewRow.evaluatedCommit,
      diffChecksum: reviewRow.diffChecksum,
    },
    producers,
    persistedEvidence,
    requiredChecks,
    expectedReviewer,
  });
  const reasons = new Set<ReviewRefusalReason>(
    validated.ok ? [] : validated.reasons,
  );
  for (const reason of extraReasons) reasons.add(reason);
  const summary =
    validated.ok && validated.summary
      ? validated.summary
      : summarizeReview(structural.review);
  if (!sameReviewSummary(isPlainObject(result) ? result.review : null, summary))
    reasons.add("invalid");
  if (reasons.size > 0) {
    const finalReasons = REVIEW_REFUSAL_REASONS.filter((reason) =>
      reasons.has(reason),
    );
    return {
      ok: false,
      reasons: finalReasons,
      error: `invalid review artifact: ${finalReasons.join(", ")}`,
      review: reviewRow,
      artifactChecksum,
      reviewer,
    };
  }
  let visualReview: StoredVisualReviewValidation | null = null;
  if (
    sourceRow &&
    sourceRow.visual_capture_contract !== null &&
    sourceRow.visual_capture_contract !== undefined
  ) {
    visualReview = await validateStoredVisualReviewForRun(
      client,
      runRow,
      sourceRow,
      result,
      {
        producers,
        expectedReviewer: {
          ...expectedReviewer,
          runId: String(runRow.id),
        },
      },
    );
    if (!visualReview.ok) {
      const combined = new Set<ReviewRefusalReason>(visualReview.reasons);
      const finalReasons = REVIEW_REFUSAL_REFUSALS_FOR(combined);
      return {
        ok: false,
        reasons: finalReasons,
        error: `invalid visual review artifact: ${finalReasons.join(", ")}`,
        review: reviewRow,
        artifactChecksum,
        reviewer,
        visualReview,
      };
    }
  }
  return {
    ok: true,
    review: reviewRow,
    artifact: (validated as { ok: true; review: ReviewArtifact }).review,
    summary: (validated as { ok: true; summary: ReviewSummary }).summary,
    artifactChecksum: artifactChecksum!,
    sourceRunId: reviewRow.sourceRunId,
    sourceContextChecksum: reviewRow.sourceContextChecksum,
    sourceDeliveryChecksum: reviewRow.sourceDeliveryChecksum,
    producers,
    ...(visualReview ? { visualReview } : {}),
  };
}

function REVIEW_REFUSAL_REFUSALS_FOR(
  reasons: Set<ReviewRefusalReason>,
): ReviewRefusalReason[] {
  const ordered = REVIEW_REFUSAL_REASONS.filter((reason) =>
    reasons.has(reason),
  );
  const unknown = [...reasons].filter(
    (reason) => !(REVIEW_REFUSAL_REASONS as readonly string[]).includes(reason),
  );
  return [...ordered, ...unknown];
}

function reviewEventData(
  record: RunReviewRecord,
  summary: ReviewSummary,
  producers: readonly ReviewIdentity[] = [],
): Record<string, unknown> {
  return {
    reviewId: record.id,
    reviewRunId: record.reviewRunId,
    sourceRunId: record.sourceRunId,
    projectId: record.projectId,
    status: record.status,
    verdict: summary.verdict,
    evaluatedCommit: summary.evaluatedCommit,
    baseRef: summary.baseRef,
    baseCommit: summary.baseCommit,
    diffChecksum: summary.diffChecksum,
    bindingChecksum: summary.bindingChecksum,
    artifactChecksum: record.artifactChecksum,
    sourceContextChecksum: record.sourceContextChecksum,
    sourceDeliveryChecksum: record.sourceDeliveryChecksum,
    reviewer: summary.reviewer,
    findingsCount: summary.findingsCount,
    findings: summary.findings,
    checks: summary.checks,
    evidence: summary.evidence,
    producers: [...producers],
    producer: producers.find((entry) => entry.role === "producer") ?? null,
    reworkAuthor:
      producers.find((entry) => entry.role === "corrector") ?? null,
  };
}

export async function recordReviewOutcomeInTransaction(
  client: PoolClient,
  validation: StoredReviewSuccess,
): Promise<RunReviewRecord> {
  const summary = validation.summary;
  const updated = await client.query(
    `UPDATE run_reviews
     SET status = $2,
         reviewer = $3::jsonb,
         verdict = $2,
         findings = $4::jsonb,
         checks = $5::jsonb,
         evidence = $6::jsonb,
         binding_checksum = $7,
         artifact_checksum = $8,
         rejection_reasons = '[]'::jsonb,
         updated_at = now()
     WHERE review_run_id = $1
     RETURNING *`,
    [
      validation.review.reviewRunId,
      summary.verdict,
      JSON.stringify(summary.reviewer),
      JSON.stringify(summary.findings),
      JSON.stringify(summary.checks),
      JSON.stringify(summary.evidence),
      summary.bindingChecksum,
      validation.artifactChecksum,
    ],
  );
  const record = rowToRunReview(updated.rows[0]);
  const data = reviewEventData(record, summary, validation.producers);
  for (const runId of [record.reviewRunId, record.sourceRunId]) {
    await insertIdempotentEvent(client, {
      runId,
      type: "review.recorded",
      data,
      idempotencyKey: `review:${runId}:recorded:${validation.artifactChecksum}`,
    });
    if (summary.verdict === "approved") {
      await insertIdempotentEvent(client, {
        runId,
        type: "review.approved",
        data,
        idempotencyKey: `review:${runId}:approved:${validation.artifactChecksum}`,
      });
    }
  }
  return record;
}

export async function recordReviewRejectionInTransaction(
  client: PoolClient,
  validation: StoredReviewFailure,
): Promise<RunReviewRecord | null> {
  if (!validation.review.id) return null;
  const updated = await client.query(
    `UPDATE run_reviews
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
      validation.review.reviewRunId,
      validation.reviewer ? JSON.stringify(validation.reviewer) : null,
      validation.artifactChecksum,
      JSON.stringify(validation.reasons),
    ],
  );
  if (!updated.rows[0]) return null;
  const record = rowToRunReview(updated.rows[0]);
  const data = {
    reviewId: record.id,
    reviewRunId: record.reviewRunId,
    sourceRunId: record.sourceRunId,
    projectId: record.projectId,
    status: "invalid",
    reasons: validation.reasons,
    evaluatedCommit: record.evaluatedCommit,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    diffChecksum: record.diffChecksum,
    artifactChecksum: validation.artifactChecksum,
    reviewer: validation.reviewer,
  };
  const keySuffix = `${validation.reasons.join("+")}:${validation.artifactChecksum ?? "none"}`;
  for (const runId of [record.reviewRunId, record.sourceRunId]) {
    await insertIdempotentEvent(client, {
      runId,
      type: "review.rejected",
      data,
      idempotencyKey: `review:${runId}:rejected:${keySuffix}`,
    });
  }
  return record;
}

export async function recordReviewRunFailureInTransaction(
  client: PoolClient,
  runRow: ProducerRunRow,
  failure: Record<string, unknown> | null,
): Promise<RunReviewRecord | null> {
  const existing = await client.query(
    "SELECT * FROM run_reviews WHERE review_run_id = $1 FOR UPDATE",
    [runRow.id],
  );
  if (!existing.rows[0]) return null;
  const existingRecord = rowToRunReview(existing.rows[0]);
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
  const status: RunReviewStatus =
    category === "environment" ? "environment-failure" : "failed";
  const updated = await client.query(
    `UPDATE run_reviews
     SET status = $2,
         failure = $3::jsonb,
         findings = '[]'::jsonb,
         updated_at = now()
     WHERE review_run_id = $1
     RETURNING *`,
    [runRow.id, status, JSON.stringify(effectiveFailure)],
  );
  if (!updated.rows[0]) return null;
  const record = rowToRunReview(updated.rows[0]);
  const data = {
    reviewId: record.id,
    reviewRunId: record.reviewRunId,
    sourceRunId: record.sourceRunId,
    projectId: record.projectId,
    status,
    failure: effectiveFailure,
    evaluatedCommit: record.evaluatedCommit,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    diffChecksum: record.diffChecksum,
    findings: [],
  };
  const type =
    status === "environment-failure" ? "review.environment_failed" : "review.failed";
  const cause =
    typeof effectiveFailure.cause === "string"
      ? effectiveFailure.cause
      : "unknown";
  for (const runId of [record.reviewRunId, record.sourceRunId]) {
    await insertIdempotentEvent(client, {
      runId,
      type,
      data,
      idempotencyKey: `review:${runId}:${type}:${category}:${cause}`,
    });
  }
  return record;
}

export function reviewEventPayload(input: {
  review: RunReviewRecord;
  sourceRunId: string;
  reviewRunId: string;
  status: RunReviewStatus;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  sourceContextChecksum: string;
  sourceDeliveryChecksum: string;
}): Record<string, unknown> {
  return {
    reviewId: input.review.id,
    reviewRunId: input.reviewRunId,
    sourceRunId: input.sourceRunId,
    projectId: input.review.projectId,
    status: input.status,
    evaluatedCommit: input.evaluatedCommit,
    baseRef: input.baseRef,
    baseCommit: input.baseCommit,
    diffChecksum: input.diffChecksum,
    sourceContextChecksum: input.sourceContextChecksum,
    sourceDeliveryChecksum: input.sourceDeliveryChecksum,
  };
}
