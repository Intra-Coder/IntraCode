import crypto from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import { insertIdempotentEvent } from "./events";
import {
  REWORK_STATUSES,
  buildReworkRequest,
  buildRunLineage,
  buildTriggerOrigin,
  decideRework,
  deriveReviewIdentity,
  isGitCommitSha,
  isPlainObject,
  mergeVisualFindingsIntoReviewDecision,
  redactSensitiveText,
  leftNothingToRestore,
  rehydrateCleanBaseProof,
  rehydrateCodeRestorationProof,
  resolveReworkAttemptLimit,
  type CleanBaseProof,
  type ReviewArtifact,
  type ReviewFinding,
  type ReworkRequest,
  type ReworkStatus,
} from "@software-factory/core";
import type { StoredReviewSuccess } from "./reviews";
import {
  jsonbOrNull,
  projectFactsFromRow,
  runFactsFromRow,
  runProjectFactsFromRow,
  triggerFactsFromRow,
} from "./lineage";
import { invalidateVisualReviewsForReworkInTransaction } from "./visual-reviews";

export type RunReworkStatus = ReworkStatus;

export interface RunReworkRecord {
  version: 1;
  id: string;
  reviewRunId: string;
  sourceRunId: string;
  reworkRunId: string | null;
  projectId: string;
  status: RunReworkStatus;
  attempt: number;
  maxAttempts: number;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  findings: ReviewFinding[];
  branchOwnerRunId: string;
  commitSha: string | null;
  createdAt: string;
  updatedAt: string;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function asFindings(value: unknown): ReviewFinding[] {
  return Array.isArray(value) ? (value as ReviewFinding[]) : [];
}

export function rowToRunRework(row: QueryResultRow): RunReworkRecord {
  return {
    version: 1,
    id: String(row.id),
    reviewRunId: String(row.review_run_id),
    sourceRunId: String(row.source_run_id),
    reworkRunId:
      typeof row.rework_run_id === "string" ? row.rework_run_id : null,
    projectId: String(row.project_id),
    status: (REWORK_STATUSES as readonly string[]).includes(row.status)
      ? (row.status as RunReworkStatus)
      : "scheduled",
    attempt: Number(row.attempt),
    maxAttempts: Number(row.max_attempts),
    baseRef: String(row.base_ref),
    baseCommit: String(row.base_commit),
    evaluatedCommit: String(row.evaluated_commit),
    findings: asFindings(row.findings),
    branchOwnerRunId: String(row.branch_owner_run_id),
    commitSha: typeof row.commit_sha === "string" ? row.commit_sha : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

interface SourceRunRow {
  id: string;
  project_id: string;
  task: string;
  ticket_ref?: string;
  priority?: number;
  requirements?: unknown;
  model_tier?: string;
  trigger_id?: string | null;
  issue_number?: number | null;
  issue_id?: string | null;
  issue_repository?: string | null;
  issue_author?: string | null;
  slice_id?: string | null;
  result?: unknown;
  previous_run_id?: string | null;
}

export type PreparedReworkDecision =
  | { action: "none" }
  | {
      action: "schedule";
      request: ReworkRequest;
      attempt: number;
      maxAttempts: number;
      sourceRun: SourceRunRow;
      /** Proof the Rework starts from, or null when the lineage has none. */
      proof: { restoration: unknown } | { cleanBase: CleanBaseProof } | null;
    }
  | {
      action: "exhausted";
      attempt: number;
      maxAttempts: number;
      reviewRunId: string;
      sourceRunId: string;
      projectId: string;
      baseRef: string;
      baseCommit: string;
      evaluatedCommit: string;
      findings: ReviewFinding[];
      branchOwnerRunId: string;
    };

export function renderReworkPrompt(input: {
  request: ReworkRequest;
  sourceTask: string;
  ticketRef: string;
  knownSecrets?: readonly (string | null | undefined)[];
}): string {
  const secrets = input.knownSecrets ?? [];
  const findingLines = input.request.findings
    .map(
      (finding, index) =>
        `${index + 1}. [${finding.severity}] ${redactSensitiveText(finding.file, secrets)}:${finding.line ?? "—"} — ${redactSensitiveText(finding.description, secrets)} (evidência: ${redactSensitiveText(finding.evidence, secrets)})`,
    )
    .join("\n");
  const text = `Task rework. Corrija somente os achados delimitados abaixo na worktree isolada do Run e produza um novo commit com evidências. Não faça push.
Origem: Automated review ${input.request.reviewRunId} do Run ${input.request.sourceRunId} (task ${input.sourceTask}, ticket ${input.ticketRef}).
Vínculo exato: base ${input.request.baseRef}@${input.request.baseCommit}; commit avaliado ${input.request.evaluatedCommit}; tentativa ${input.request.attempt}/${input.request.maxAttempts}.
Achados delimitados (${input.request.findings.length}):
${findingLines}`;
  return redactSensitiveText(text, secrets);
}

/**
 * A delivered Run that started from a clean base leaves no work to restore;
 * its Rework starts from the published commit on that same base.
 */
async function resolveInheritedCleanBase(
  client: PoolClient,
  sourceRun: SourceRunRow,
  baseCommit: string,
): Promise<CleanBaseProof | null> {
  const lineage = await client.query(
    `WITH RECURSIVE lineage AS (
       SELECT id, previous_run_id, status, result, 1 AS depth FROM runs WHERE id = $1
       UNION
       SELECT r.id, r.previous_run_id, r.status, r.result, l.depth + 1
       FROM runs r JOIN lineage l ON r.id = l.previous_run_id
       WHERE l.depth < 200
     )
     SELECT id, status, result FROM lineage ORDER BY depth`,
    [sourceRun.id],
  );
  let inherited: CleanBaseProof | null = null;
  for (const row of lineage.rows) {
    const result = isPlainObject(row.result) ? row.result : {};
    if (
      result.restoration !== undefined &&
      !leftNothingToRestore({ status: String(row.status), result })
    )
      return null;
    const proof = rehydrateCleanBaseProof(result.cleanBase);
    if (!inherited && proof && proof.baseCommit === baseCommit)
      inherited = proof;
  }
  return inherited;
}

async function resolveInheritedRestoration(
  client: PoolClient,
  sourceRun: SourceRunRow,
  baseCommit: string,
): Promise<unknown | null> {
  let current: SourceRunRow | null = sourceRun;
  const visited = new Set<string>();
  for (let depth = 0; depth < 50 && current; depth += 1) {
    if (visited.has(current.id)) break;
    visited.add(current.id);
    const result = isPlainObject(current.result) ? current.result : null;
    const raw = result?.restoration;
    if (raw !== undefined) {
      const proof = rehydrateCodeRestorationProof(raw);
      if (
        proof &&
        proof.verified &&
        proof.expectedBaseCommit === baseCommit &&
        proof.observation?.baseCommit === baseCommit
      ) {
        return raw;
      }
    }
    const previousId: string | null =
      typeof current.previous_run_id === "string"
        ? current.previous_run_id
        : null;
    if (!previousId) break;
    const previous: { rows: SourceRunRow[] } = await client.query(
      "SELECT * FROM runs WHERE id = $1",
      [previousId],
    );
    current = previous.rows[0] ?? null;
  }
  return null;
}

/**
 * Read-only part of the review→Rework decision. It must run before the review
 * Run status is updated so an exhausted cycle can close that Run as blocked
 * atomically instead of leaving it succeeded and scheduling work out of band.
 */
export async function prepareReworkDecision(
  client: PoolClient,
  reviewRunRow: { id: string; project_id: string },
  validation: StoredReviewSuccess,
): Promise<PreparedReworkDecision> {
  const visualFindings =
    validation.visualReview?.ok === true &&
    validation.visualReview.summary.verdict === "findings"
      ? validation.visualReview.summary.findings
      : [];
  const effectiveDecision = mergeVisualFindingsIntoReviewDecision({
    verdict: validation.artifact.verdict,
    findings: validation.artifact.findings,
    visualFindings,
  });
  const effectiveReview: ReviewArtifact = {
    ...validation.artifact,
    verdict: effectiveDecision.verdict,
    findings: effectiveDecision.findings,
  };
  const summary = {
    ...validation.summary,
    verdict: effectiveDecision.verdict,
    findings: effectiveDecision.findings,
    findingsCount: effectiveDecision.findings.length,
  };
  if (summary.verdict !== "findings") return { action: "none" };
  const review = validation.review;
  const sourceResult = await client.query(
    "SELECT * FROM runs WHERE id = $1",
    [review.sourceRunId],
  );
  const sourceRun = sourceResult.rows[0] as SourceRunRow | undefined;
  if (!sourceRun) return { action: "none" };
  const projectResult = await client.query(
    "SELECT policy FROM projects WHERE id = $1",
    [review.projectId],
  );
  const policy = isPlainObject(projectResult.rows[0]?.policy)
    ? (projectResult.rows[0].policy as Record<string, unknown>)
    : {};
  const maxAttempts = resolveReworkAttemptLimit(policy);
  const previousResult = await client.query(
    `SELECT * FROM run_reworks
     WHERE rework_run_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [sourceRun.id],
  );
  const previous = previousResult.rows[0]
    ? rowToRunRework(previousResult.rows[0])
    : null;
  const branchOwnerRunId = previous?.branchOwnerRunId ?? sourceRun.id;
  const disposition = decideRework({
    verdict: summary.verdict,
    previousAttempt: previous?.attempt ?? null,
    maxAttempts,
  });
  if (disposition.action === "exhausted") {
    return {
      action: "exhausted",
      attempt: disposition.attempt,
      maxAttempts: disposition.maxAttempts,
      reviewRunId: String(reviewRunRow.id),
      sourceRunId: review.sourceRunId,
      projectId: review.projectId,
      baseRef: review.baseRef,
      baseCommit: review.baseCommit,
      evaluatedCommit: review.evaluatedCommit,
      findings: summary.findings,
      branchOwnerRunId,
    };
  }
  if (disposition.action !== "schedule") return { action: "none" };
  const request = buildReworkRequest({
    reviewRunId: String(reviewRunRow.id),
    sourceRunId: review.sourceRunId,
    review: effectiveReview,
    attempt: disposition.attempt,
    maxAttempts: disposition.maxAttempts,
    branchOwnerRunId,
  });
  const restoration = await resolveInheritedRestoration(
    client,
    sourceRun,
    request.baseCommit,
  );
  const cleanBase =
    restoration === null
      ? await resolveInheritedCleanBase(client, sourceRun, request.baseCommit)
      : null;
  return {
    action: "schedule",
    request,
    attempt: disposition.attempt,
    maxAttempts: disposition.maxAttempts,
    sourceRun,
    proof:
      restoration !== null ? { restoration } : cleanBase ? { cleanBase } : null,
  };
}

export async function recordPreparedReworkDecisionInTransaction(
  client: PoolClient,
  decision: PreparedReworkDecision,
): Promise<RunReworkRecord | null> {
  if (decision.action === "none") return null;
  if (decision.action === "exhausted") {
    const existing = await client.query(
      "SELECT * FROM run_reworks WHERE review_run_id = $1 FOR UPDATE",
      [decision.reviewRunId],
    );
    if (existing.rows[0]) return rowToRunRework(existing.rows[0]);
    const id = crypto.randomUUID();
    const inserted = await client.query(
      `INSERT INTO run_reworks
        (id, review_run_id, source_run_id, rework_run_id, project_id, status,
         attempt, max_attempts, base_ref, base_commit, evaluated_commit,
         findings, branch_owner_run_id)
       VALUES ($1, $2, $3, NULL, $4, 'exhausted', $5, $6, $7, $8, $9, $10::jsonb, $11)
       RETURNING *`,
      [
        id,
        decision.reviewRunId,
        decision.sourceRunId,
        decision.projectId,
        decision.attempt,
        decision.maxAttempts,
        decision.baseRef,
        decision.baseCommit,
        decision.evaluatedCommit,
        JSON.stringify(decision.findings),
        decision.branchOwnerRunId,
      ],
    );
    const record = rowToRunRework(inserted.rows[0]);
    const data = {
      reworkId: record.id,
      reviewRunId: record.reviewRunId,
      sourceRunId: record.sourceRunId,
      reworkRunId: null,
      projectId: record.projectId,
      status: "exhausted",
      attempt: record.attempt,
      maxAttempts: record.maxAttempts,
      baseRef: record.baseRef,
      baseCommit: record.baseCommit,
      evaluatedCommit: record.evaluatedCommit,
      findingsCount: record.findings.length,
      findings: record.findings,
      reason: "rework-limit-exhausted",
      blockedForHuman: true,
    };
    for (const runId of [record.reviewRunId, record.sourceRunId]) {
      await insertIdempotentEvent(client, {
        runId,
        type: "rework.exhausted",
        data,
        idempotencyKey: `rework:${runId}:exhausted:${record.reviewRunId}`,
      });
    }
    return record;
  }

  const existing = await client.query(
    "SELECT * FROM run_reworks WHERE review_run_id = $1 FOR UPDATE",
    [decision.request.reviewRunId],
  );
  if (existing.rows[0]) return rowToRunRework(existing.rows[0]);
  const reworkRunId = crypto.randomUUID();
  const reworkId = crypto.randomUUID();
  const source = decision.sourceRun;
  const prompt = renderReworkPrompt({
    request: decision.request,
    sourceTask: String(source.task ?? "implement"),
    ticketRef: String(source.ticket_ref ?? ""),
  });
  const initialResult = decision.proof ? JSON.stringify(decision.proof) : null;
  const projectResult = await client.query(
    "SELECT * FROM projects WHERE id = $1",
    [source.project_id],
  );
  const projectFacts = projectResult.rows[0]
    ? projectFactsFromRow(projectResult.rows[0])
    : runProjectFactsFromRow(source as unknown as Record<string, unknown>);
  const sourceRunFacts = runFactsFromRow(
    source as unknown as Record<string, unknown>,
    projectFacts,
  );
  let sourceTriggerFacts: ReturnType<typeof triggerFactsFromRow> | null = null;
  if (source.trigger_id) {
    const sourceTriggerResult = await client.query(
      "SELECT * FROM triggers WHERE id = $1",
      [source.trigger_id],
    );
    if (sourceTriggerResult.rows[0])
      sourceTriggerFacts = triggerFactsFromRow(sourceTriggerResult.rows[0]);
  }
  const origin = buildTriggerOrigin({
    kind: "automation",
    source: "rework-schedule",
    actorId: "orchestrator",
    surface: "system",
    sourceRunId: source.id,
    sourceTriggerId: source.trigger_id ?? null,
    repository: source.issue_repository ?? projectFacts.gitRemote ?? null,
    task: "rework",
  });
  const runLineage = buildRunLineage({
    runId: reworkRunId,
    task: "rework",
    origin,
    lineageKind: "rework",
    project: projectFacts,
    triggerId: source.trigger_id ?? null,
    sourceTrigger: sourceTriggerFacts,
    sourceRun: sourceRunFacts,
  });
  const insertedRun = await client.query(
    `INSERT INTO runs
      (id, project_id, task, ticket_ref, prompt, status, priority, requirements,
       model_tier, trigger_id, issue_number, issue_id, issue_repository,
       issue_author, slice_id, previous_run_id, lineage_kind, result, origin, lineage,
       project_name, project_base_branch, project_policy, base_ref, base_commit,
       visual_capture_contract)
     SELECT $1, r.project_id, 'rework', r.ticket_ref, $2, 'queued', r.priority,
       r.requirements, r.model_tier, r.trigger_id, r.issue_number, r.issue_id,
       r.issue_repository, r.issue_author, r.slice_id, r.id, 'rework', $3::jsonb, $7::jsonb, $8::jsonb,
       p.name, p.base_branch, p.policy, $4, $5, r.visual_capture_contract
     FROM runs r JOIN projects p ON p.id = r.project_id
     WHERE r.id = $6
     RETURNING *`,
    [
      reworkRunId,
      prompt,
      initialResult,
      decision.request.baseRef,
      decision.request.baseCommit,
      source.id,
      jsonbOrNull(origin),
      jsonbOrNull(runLineage),
    ],
  );
  if (!insertedRun.rows[0])
    throw new Error("source run disappeared while scheduling rework");
  const inserted = await client.query(
    `INSERT INTO run_reworks
      (id, review_run_id, source_run_id, rework_run_id, project_id, status,
       attempt, max_attempts, base_ref, base_commit, evaluated_commit,
       findings, branch_owner_run_id)
     VALUES ($1, $2, $3, $4, $5, 'scheduled', $6, $7, $8, $9, $10, $11::jsonb, $12)
     RETURNING *`,
    [
      reworkId,
      decision.request.reviewRunId,
      decision.request.sourceRunId,
      reworkRunId,
      source.project_id,
      decision.attempt,
      decision.maxAttempts,
      decision.request.baseRef,
      decision.request.baseCommit,
      decision.request.evaluatedCommit,
      JSON.stringify(decision.request.findings),
      decision.request.branchOwnerRunId,
    ],
  );
  const record = rowToRunRework(inserted.rows[0]);
  const runRow = insertedRun.rows[0];
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.created', $2)",
    [
      reworkRunId,
      {
        task: "rework",
        ticketRef: runRow.ticket_ref,
        requirements: runRow.requirements,
        modelTier: runRow.model_tier,
        previousRunId: source.id,
        lineageKind: "rework",
        reviewRunId: record.reviewRunId,
        sourceRunId: record.sourceRunId,
        reworkId: record.id,
        attempt: record.attempt,
        maxAttempts: record.maxAttempts,
        baseRef: record.baseRef,
        baseCommit: record.baseCommit,
        evaluatedCommit: record.evaluatedCommit,
        findingsCount: record.findings.length,
        origin,
        lineage: runLineage,
      },
    ],
  );
  const data = {
    reworkId: record.id,
    reviewRunId: record.reviewRunId,
    sourceRunId: record.sourceRunId,
    reworkRunId,
    projectId: record.projectId,
    status: "scheduled",
    attempt: record.attempt,
    maxAttempts: record.maxAttempts,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    evaluatedCommit: record.evaluatedCommit,
    findingsCount: record.findings.length,
    findings: record.findings,
    branchOwnerRunId: record.branchOwnerRunId,
  };
  for (const runId of [reworkRunId, record.reviewRunId, record.sourceRunId]) {
    await insertIdempotentEvent(client, {
      runId,
      type: "rework.scheduled",
      data,
      idempotencyKey: `rework:${runId}:scheduled:${reworkRunId}`,
    });
  }
  return record;
}

export async function recordReworkRunOutcomeInTransaction(
  client: PoolClient,
  runRow: {
    id: string;
    task?: unknown;
    assigned_runner?: unknown;
    attempts?: unknown;
    result?: unknown;
  },
  status: string,
  result: Record<string, unknown> | undefined,
): Promise<RunReworkRecord | null> {
  if (runRow.task !== "rework") return null;
  const existing = await client.query(
    "SELECT * FROM run_reworks WHERE rework_run_id = $1 FOR UPDATE",
    [runRow.id],
  );
  if (!existing.rows[0]) return null;
  const current = rowToRunRework(existing.rows[0]);
  const nextStatus: RunReworkStatus =
    status === "succeeded"
      ? "completed"
      : status === "failed"
        ? "failed"
        : status === "blocked"
          ? "blocked"
          : current.status;
  if (nextStatus === "scheduled") return current;
  let commitSha: string | null = current.commitSha;
  if (status === "succeeded" && isPlainObject(result)) {
    const summary = isPlainObject(result.codeDelivery)
      ? result.codeDelivery
      : null;
    if (summary && isGitCommitSha(summary.commitSha))
      commitSha = summary.commitSha;
    else if (isGitCommitSha(result.commitSha))
      commitSha = result.commitSha;
  }
  if (current.status === nextStatus && current.commitSha === commitSha)
    return current;
  const updated = await client.query(
    `UPDATE run_reworks
     SET status = $2, commit_sha = COALESCE($3, commit_sha), updated_at = now()
     WHERE rework_run_id = $1
     RETURNING *`,
    [runRow.id, nextStatus, commitSha],
  );
  if (!updated.rows[0]) return null;
  const record = rowToRunRework(updated.rows[0]);
  if (
    nextStatus === "completed" ||
    nextStatus === "failed" ||
    nextStatus === "blocked"
  ) {
    const author = deriveReviewIdentity({
      runId: String(runRow.id),
      runnerId: runRow.assigned_runner,
      role: "corrector",
      attempts: runRow.attempts,
      result: runRow.result,
    });
    const artifactRows = await client.query(
      `SELECT kind, checksum FROM artifacts
       WHERE run_id = $1
         AND content IS NOT NULL
         AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')
         AND kind IN ('report', 'run-summary', 'code-delivery')
       ORDER BY kind`,
      [runRow.id],
    );
    const evidence = artifactRows.rows.map((row: QueryResultRow) => ({
      kind: String(row.kind),
      checksum: String(row.checksum),
    }));
    const data = {
      reworkId: record.id,
      reworkRunId: record.reworkRunId,
      reviewRunId: record.reviewRunId,
      sourceRunId: record.sourceRunId,
      projectId: record.projectId,
      status: record.status,
      attempt: record.attempt,
      maxAttempts: record.maxAttempts,
      baseRef: record.baseRef,
      baseCommit: record.baseCommit,
      evaluatedCommit: record.evaluatedCommit,
      commitSha: record.commitSha,
      branchOwnerRunId: record.branchOwnerRunId,
      author,
      reworkAuthor: author,
      evidence,
    };
    for (const runId of [
      String(runRow.id),
      record.reviewRunId,
      record.sourceRunId,
    ]) {
      await insertIdempotentEvent(client, {
        runId,
        type: `rework.${nextStatus}`,
        data,
        idempotencyKey: `rework:${runId}:${nextStatus}:${record.id}`,
      });
    }
  }
  if (nextStatus === "completed" && commitSha) {
    await invalidateVisualReviewsForReworkInTransaction(client, {
      projectId: record.projectId,
      sourceRunId: record.sourceRunId,
      reworkRunId: String(runRow.id),
      commit: commitSha,
    });
  }
  return record;
}
