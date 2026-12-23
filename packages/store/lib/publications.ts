import type { Pool, QueryResultRow } from "pg";
import {
  canTransitionPublication,
  type PublicationStatus,
  runPublicationBranch,
  taskChangeNature,
  type TaskKind,
} from "@software-factory/core";
import { isUuidValue } from "./operations";
import { StoreError } from "./store-error";

export interface SliceRecord {
  id: string;
  projectId: string;
  runId: string;
  repository: string | null;
  issueNumber: number | null;
  key: string;
  title: string;
  description: string;
  dependencies: string[];
  readinessCriteria: string[];
  paths: string[];
  githubIssueNumber: number | null;
  githubIssueId: string | null;
  githubLinkedAt: string | null;
  implementRunIds: string[];
  createdAt: string;
}

export interface DecompositionPublicationRecord {
  runId: string;
  projectId: string;
  repository: string;
  issueNumber: number;
  mode: string;
  status: string;
  externalId: string | null;
  error: string | null;
  updatedAt: string;
}

export interface BlockedCommentPublicationRecord {
  runId: string;
  projectId: string;
  repository: string;
  issueNumber: number;
  status: string;
  commentId: string | null;
  error: string | null;
  updatedAt: string;
}

export interface ReviewPublicationRecord {
  reviewRunId: string;
  sourceRunId: string;
  projectId: string;
  repository: string;
  targetType: "pull-request" | "issue";
  targetNumber: number;
  prUrl: string | null;
  commitSha: string;
  verdict: string;
  status: string;
  commentId: string | null;
  error: string | null;
  updatedAt: string;
}

export interface RunPublicationRecord {
  runId: string;
  projectId: string;
  repository: string | null;
  branch: string;
  branchOwnerRunId: string | null;
  baseBranch: string;
  baseSha: string;
  commitSha: string;
  status: string;
  remoteCommitSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  forcePush: boolean;
  reason: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SaveRunPublicationInput {
  runId: string;
  runnerId: string;
  repository: string | null;
  branch: string;
  branchOwnerRunId?: string | null;
  baseBranch: string;
  baseSha: string;
  commitSha: string;
  status: string;
  remoteCommitSha?: string | null;
  prNumber?: number | null;
  prUrl?: string | null;
  forcePush?: boolean;
  reason?: string | null;
  error?: string | null;
}

function rowToSlice(row: QueryResultRow): SliceRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    runId: row.run_id,
    repository: row.repository ?? null,
    issueNumber: row.issue_number ?? null,
    key: row.slice_key,
    title: row.title,
    description: row.description,
    dependencies: row.dependencies ?? [],
    readinessCriteria: row.readiness_criteria ?? [],
    paths: row.paths ?? [],
    githubIssueNumber: row.github_issue_number ?? null,
    githubIssueId: row.github_issue_id ?? null,
    githubLinkedAt: row.github_linked_at ?? null,
    implementRunIds: row.implement_run_ids ?? [],
    createdAt: row.created_at,
  };
}

function rowToPublication(row: QueryResultRow): DecompositionPublicationRecord {
  return {
    runId: row.run_id,
    projectId: row.project_id,
    repository: row.repository,
    issueNumber: row.issue_number,
    mode: row.mode,
    status: row.status,
    externalId: row.external_id ?? null,
    error: row.error ?? null,
    updatedAt: row.updated_at,
  };
}

function rowToBlockedPublication(
  row: QueryResultRow,
): BlockedCommentPublicationRecord {
  return {
    runId: row.run_id,
    projectId: row.project_id,
    repository: row.repository,
    issueNumber: row.issue_number,
    status: row.status,
    commentId: row.comment_id ?? null,
    error: row.error ?? null,
    updatedAt: row.updated_at,
  };
}

function rowToReviewPublication(row: QueryResultRow): ReviewPublicationRecord {
  return {
    reviewRunId: String(row.review_run_id),
    sourceRunId: String(row.source_run_id),
    projectId: String(row.project_id),
    repository: String(row.repository),
    targetType: row.target_type === "issue" ? "issue" : "pull-request",
    targetNumber: Number(row.target_number),
    prUrl: typeof row.pr_url === "string" ? row.pr_url : null,
    commitSha: String(row.commit_sha),
    verdict: String(row.verdict),
    status: String(row.status),
    commentId: typeof row.comment_id === "string" ? row.comment_id : null,
    error: typeof row.error === "string" ? row.error : null,
    updatedAt: row.updated_at,
  };
}

function rowToRunPublication(row: QueryResultRow): RunPublicationRecord {
  return {
    runId: row.run_id,
    projectId: row.project_id,
    repository: row.repository ?? null,
    branch: row.branch,
    branchOwnerRunId:
      typeof row.branch_owner_run_id === "string"
        ? row.branch_owner_run_id
        : null,
    baseBranch: row.base_branch,
    baseSha: row.base_sha,
    commitSha: row.commit_sha,
    status: row.status,
    remoteCommitSha: row.remote_commit_sha ?? null,
    prNumber: row.pr_number ?? null,
    prUrl: row.pr_url ?? null,
    forcePush: row.force_push === true,
    reason: row.reason ?? null,
    error: row.error ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getBlockedCommentPublication(
  pool: Pool,
  runId: string,
): Promise<BlockedCommentPublicationRecord | null> {
  const result = await pool.query(
    "SELECT * FROM blocked_comment_publications WHERE run_id = $1",
    [runId],
  );
  return result.rows[0] ? rowToBlockedPublication(result.rows[0]) : null;
}

export async function saveBlockedCommentPublication(
  pool: Pool,
  input: {
    runId: string;
    projectId: string;
    repository: string;
    issueNumber: number;
    status: string;
    commentId?: string | null;
    error?: string | null;
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO blocked_comment_publications
        (run_id, project_id, repository, issue_number, status, comment_id, error, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (run_id) DO UPDATE SET
         status = EXCLUDED.status,
         comment_id = EXCLUDED.comment_id,
         error = EXCLUDED.error,
         updated_at = now()`,
    [
      input.runId,
      input.projectId,
      input.repository,
      input.issueNumber,
      input.status,
      input.commentId ?? null,
      input.error ?? null,
    ],
  );
}

export async function getReviewPublication(
  pool: Pool,
  reviewRunId: string,
): Promise<ReviewPublicationRecord | null> {
  const result = await pool.query(
    "SELECT * FROM review_publications WHERE review_run_id = $1",
    [reviewRunId],
  );
  return result.rows[0] ? rowToReviewPublication(result.rows[0]) : null;
}

export async function listReviewPublications(
  pool: Pool,
): Promise<ReviewPublicationRecord[]> {
  const result = await pool.query(
    "SELECT * FROM review_publications ORDER BY updated_at ASC, review_run_id ASC",
  );
  return result.rows.map(rowToReviewPublication);
}

export async function claimReviewPublication(
  pool: Pool,
  input: {
    reviewRunId: string;
    sourceRunId: string;
    projectId: string;
    repository: string;
    targetType: "pull-request" | "issue";
    targetNumber: number;
    prUrl?: string | null;
    commitSha: string;
    verdict: string;
    staleAfterMs?: number;
  },
): Promise<{ claimed: boolean; record: ReviewPublicationRecord }> {
  const staleAfterMs =
    typeof input.staleAfterMs === "number" &&
    Number.isFinite(input.staleAfterMs) &&
    input.staleAfterMs >= 0
      ? input.staleAfterMs
      : 60_000;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `review-publication:${input.reviewRunId}`,
    ]);
    const existingResult = await client.query(
      "SELECT * FROM review_publications WHERE review_run_id = $1 FOR UPDATE",
      [input.reviewRunId],
    );
    const existingRow = existingResult.rows[0];
    if (existingRow) {
      const existing = rowToReviewPublication(existingRow);
      if (existing.status === "published" && existing.commentId) {
        await client.query("COMMIT");
        return { claimed: false, record: existing };
      }
      if (existing.status === "publishing") {
        const fresh = await client.query(
          `SELECT ($2::timestamptz > now() - ($3::double precision * interval '1 millisecond')) AS fresh`,
          [new Date(existing.updatedAt), staleAfterMs],
        );
        if (fresh.rows[0]?.fresh === true) {
          await client.query("COMMIT");
          return { claimed: false, record: existing };
        }
      }
      const updated = await client.query(
        `UPDATE review_publications
           SET source_run_id = $2,
               project_id = $3,
               repository = $4,
               target_type = $5,
               target_number = $6,
               pr_url = $7,
               commit_sha = $8,
               verdict = $9,
               status = 'publishing',
               comment_id = NULL,
               error = NULL,
               updated_at = now()
           WHERE review_run_id = $1
           RETURNING *`,
        [
          input.reviewRunId,
          input.sourceRunId,
          input.projectId,
          input.repository,
          input.targetType,
          input.targetNumber,
          input.prUrl ?? null,
          input.commitSha,
          input.verdict,
        ],
      );
      await client.query("COMMIT");
      return {
        claimed: true,
        record: rowToReviewPublication(updated.rows[0]),
      };
    }
    const inserted = await client.query(
      `INSERT INTO review_publications
          (review_run_id, source_run_id, project_id, repository, target_type,
           target_number, pr_url, commit_sha, verdict, status, comment_id, error, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'publishing', NULL, NULL, now())
         RETURNING *`,
      [
        input.reviewRunId,
        input.sourceRunId,
        input.projectId,
        input.repository,
        input.targetType,
        input.targetNumber,
        input.prUrl ?? null,
        input.commitSha,
        input.verdict,
      ],
    );
    await client.query("COMMIT");
    return {
      claimed: true,
      record: rowToReviewPublication(inserted.rows[0]),
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function saveReviewPublication(
  pool: Pool,
  input: {
    reviewRunId: string;
    sourceRunId: string;
    projectId: string;
    repository: string;
    targetType: "pull-request" | "issue";
    targetNumber: number;
    prUrl?: string | null;
    commitSha: string;
    verdict: string;
    status: string;
    commentId?: string | null;
    error?: string | null;
  },
): Promise<ReviewPublicationRecord> {
  const result = await pool.query(
    `INSERT INTO review_publications
        (review_run_id, source_run_id, project_id, repository, target_type,
         target_number, pr_url, commit_sha, verdict, status, comment_id, error, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())
       ON CONFLICT (review_run_id) DO UPDATE SET
         source_run_id = EXCLUDED.source_run_id,
         project_id = EXCLUDED.project_id,
         repository = EXCLUDED.repository,
         target_type = EXCLUDED.target_type,
         target_number = EXCLUDED.target_number,
         pr_url = EXCLUDED.pr_url,
         commit_sha = EXCLUDED.commit_sha,
         verdict = EXCLUDED.verdict,
         status = EXCLUDED.status,
         comment_id = COALESCE(EXCLUDED.comment_id, review_publications.comment_id),
         error = EXCLUDED.error,
         updated_at = now()
       RETURNING *`,
    [
      input.reviewRunId,
      input.sourceRunId,
      input.projectId,
      input.repository,
      input.targetType,
      input.targetNumber,
      input.prUrl ?? null,
      input.commitSha,
      input.verdict,
      input.status,
      input.commentId ?? null,
      input.error ?? null,
    ],
  );
  return rowToReviewPublication(result.rows[0]);
}

export async function getRunPublication(
  pool: Pool,
  runId: string,
): Promise<RunPublicationRecord | null> {
  if (!isUuidValue(runId)) return null;
  const result = await pool.query(
    "SELECT * FROM run_publications WHERE run_id = $1",
    [runId],
  );
  return result.rows[0] ? rowToRunPublication(result.rows[0]) : null;
}

export async function listRunPublications(
  pool: Pool,
  runIds?: string[],
): Promise<RunPublicationRecord[]> {
  const result =
    runIds && runIds.length > 0
      ? await pool.query(
          "SELECT * FROM run_publications WHERE run_id = ANY($1::uuid[]) ORDER BY created_at ASC",
          [runIds],
        )
      : runIds
        ? { rows: [] }
        : await pool.query(
            "SELECT * FROM run_publications ORDER BY created_at ASC",
          );
  return result.rows.map(rowToRunPublication);
}

export async function saveRunPublication(
  pool: Pool,
  input: SaveRunPublicationInput,
): Promise<RunPublicationRecord> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const runResult = await client.query(
      "SELECT id, project_id, task, status, assigned_runner FROM runs WHERE id = $1 FOR UPDATE",
      [input.runId],
    );
    const run = runResult.rows[0];
    if (
      !run ||
      run.assigned_runner !== input.runnerId ||
      !["assigned", "running"].includes(run.status)
    )
      throw new StoreError(
        "publication-rejected",
        "run not active for this runner",
      );
    if (taskChangeNature(run.task as TaskKind) !== "write")
      throw new StoreError(
        "publication-rejected",
        "only write tasks can publish code",
      );
    const existingResult = await client.query(
      "SELECT * FROM run_publications WHERE run_id = $1 FOR UPDATE",
      [input.runId],
    );
    const existing = existingResult.rows[0]
      ? rowToRunPublication(existingResult.rows[0])
      : null;
    if (!["prepared", "pushed", "published", "failed"].includes(input.status))
      throw new StoreError(
        "publication-rejected",
        "invalid publication status",
      );
    const runIdPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const branchOwnerRunId =
      input.branchOwnerRunId ?? existing?.branchOwnerRunId ?? run.id;
    if (!runIdPattern.test(branchOwnerRunId))
      throw new StoreError(
        "publication-rejected",
        "invalid publication branch owner",
      );
    let expectedBranch: string;
    try {
      expectedBranch = runPublicationBranch(branchOwnerRunId);
    } catch {
      throw new StoreError(
        "publication-rejected",
        "invalid publication branch owner",
      );
    }
    if (input.branch !== expectedBranch)
      throw new StoreError(
        "publication-rejected",
        "publication branch does not match lineage owner",
      );
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `publication-branch:${input.repository ?? ""}:${input.branch}`,
    ]);
    if (branchOwnerRunId !== run.id) {
      if (run.task !== "rework")
        throw new StoreError(
          "publication-rejected",
          "shared publication branch requires rework lineage",
        );
      const reworkRow = await client.query(
        "SELECT * FROM run_reworks WHERE rework_run_id = $1 FOR UPDATE",
        [run.id],
      );
      if (
        !reworkRow.rows[0] ||
        String(reworkRow.rows[0].branch_owner_run_id) !== branchOwnerRunId
      )
        throw new StoreError(
          "publication-rejected",
          "shared publication branch requires rework lineage",
        );
    }
    const otherBranch = await client.query(
      `SELECT run_id, branch_owner_run_id FROM run_publications
         WHERE repository = $1 AND branch = $2 AND run_id <> $3
         LIMIT 1`,
      [input.repository, input.branch, input.runId],
    );
    if (otherBranch.rows[0]) {
      const otherOwner =
        typeof otherBranch.rows[0].branch_owner_run_id === "string"
          ? otherBranch.rows[0].branch_owner_run_id
          : String(otherBranch.rows[0].run_id);
      if (otherOwner !== branchOwnerRunId)
        throw new StoreError(
          "publication-conflict",
          "publication branch belongs to another Run lineage",
        );
    }
    if (existing) {
      if (
        existing.branch !== input.branch ||
        existing.commitSha !== input.commitSha ||
        existing.baseSha !== input.baseSha ||
        existing.baseBranch !== input.baseBranch ||
        (existing.branchOwnerRunId !== null &&
          existing.branchOwnerRunId !== undefined &&
          existing.branchOwnerRunId !== branchOwnerRunId) ||
        (existing.repository !== null &&
          input.repository !== null &&
          existing.repository !== input.repository)
      )
        throw new StoreError(
          "publication-conflict",
          "publication link changed",
        );
      if (
        !canTransitionPublication(
          existing.status as PublicationStatus,
          input.status as PublicationStatus,
        )
      )
        throw new StoreError(
          "publication-rejected",
          `invalid publication transition ${existing.status} -> ${input.status}`,
        );
    } else if (input.status === "pushed" || input.status === "published") {
      throw new StoreError(
        "publication-rejected",
        "prepared link required before push",
      );
    }
    if (
      (input.status === "pushed" || input.status === "published") &&
      input.remoteCommitSha !== input.commitSha
    )
      throw new StoreError(
        "publication-rejected",
        "remote commit does not match persisted commit",
      );
    if (input.status === "published") {
      if (!existing || existing.status === "prepared")
        throw new StoreError(
          "publication-rejected",
          "push verification required before PR",
        );
      if (
        !Number.isSafeInteger(input.prNumber ?? null) ||
        (input.prNumber ?? 0) < 1 ||
        typeof input.prUrl !== "string" ||
        !input.prUrl.trim()
      )
        throw new StoreError(
          "publication-rejected",
          "prNumber and prUrl are required",
        );
    }
    const remoteCommitSha =
      input.remoteCommitSha ?? existing?.remoteCommitSha ?? null;
    const prNumber = input.prNumber ?? existing?.prNumber ?? null;
    const prUrl = input.prUrl ?? existing?.prUrl ?? null;
    const forcePush = input.forcePush === true || existing?.forcePush === true;
    const reason =
      input.status === "failed"
        ? (input.reason ?? existing?.reason ?? null)
        : null;
    const error = input.status === "failed" ? (input.error ?? null) : null;
    const result = await client.query(
      `INSERT INTO run_publications
          (run_id, project_id, repository, branch, branch_owner_run_id, base_branch, base_sha, commit_sha,
           status, remote_commit_sha, pr_number, pr_url, force_push, reason, error, updated_at)
         VALUES ($1,$2,$3,$4,$15,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,now())
         ON CONFLICT (run_id) DO UPDATE SET
           repository = EXCLUDED.repository,
           branch = EXCLUDED.branch,
           branch_owner_run_id = EXCLUDED.branch_owner_run_id,
           base_branch = EXCLUDED.base_branch,
           base_sha = EXCLUDED.base_sha,
           commit_sha = EXCLUDED.commit_sha,
           status = EXCLUDED.status,
           remote_commit_sha = EXCLUDED.remote_commit_sha,
           pr_number = EXCLUDED.pr_number,
           pr_url = EXCLUDED.pr_url,
           force_push = EXCLUDED.force_push,
           reason = EXCLUDED.reason,
           error = EXCLUDED.error,
           updated_at = now()
         RETURNING *`,
      [
        input.runId,
        run.project_id,
        input.repository,
        input.branch,
        input.baseBranch,
        input.baseSha,
        input.commitSha,
        input.status,
        remoteCommitSha,
        prNumber,
        prUrl,
        forcePush,
        reason,
        error,
        branchOwnerRunId,
      ],
    );
    await client.query("COMMIT");
    return rowToRunPublication(result.rows[0]);
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    if (error instanceof StoreError) throw error;
    if ((error as { code?: string }).code === "23505")
      throw new StoreError(
        "publication-conflict",
        "publication branch already linked",
      );
    throw error;
  } finally {
    client.release();
  }
}

export async function listSlices(
  pool: Pool,
  options: {
    projectId?: string;
    runId?: string;
    repository?: string;
    issueNumber?: number;
    limit?: number;
  } = {},
): Promise<SliceRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`s.project_id = $${params.length}`);
  }
  if (options.runId) {
    params.push(options.runId);
    conditions.push(`s.run_id = $${params.length}`);
  }
  if (options.repository) {
    params.push(options.repository);
    conditions.push(`s.repository = $${params.length}`);
  }
  if (options.issueNumber !== undefined) {
    params.push(options.issueNumber);
    conditions.push(`s.issue_number = $${params.length}`);
  }
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 200), 1), 500);
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT s.*, COALESCE(array_agg(r.id ORDER BY r.created_at) FILTER (WHERE r.id IS NOT NULL), '{}') AS implement_run_ids
       FROM decomposition_slices s
       LEFT JOIN runs r ON r.slice_id = s.id
       ${where}
       GROUP BY s.id
       ORDER BY s.created_at ASC, s.slice_key ASC
       LIMIT $${params.length}`,
    params,
  );
  return result.rows.map(rowToSlice);
}

export async function getSlice(
  pool: Pool,
  id: string,
): Promise<SliceRecord | null> {
  if (!isUuidValue(id)) return null;
  const result = await pool.query(
    `SELECT s.*, COALESCE(array_agg(r.id ORDER BY r.created_at) FILTER (WHERE r.id IS NOT NULL), '{}') AS implement_run_ids
       FROM decomposition_slices s
       LEFT JOIN runs r ON r.slice_id = s.id
       WHERE s.id = $1
       GROUP BY s.id`,
    [id],
  );
  return result.rows[0] ? rowToSlice(result.rows[0]) : null;
}

export async function setSliceGitHubIssue(
  pool: Pool,
  sliceId: string,
  issue: { number: number; id: string },
): Promise<void> {
  await pool.query(
    `UPDATE decomposition_slices
       SET github_issue_number = $2, github_issue_id = $3
       WHERE id = $1`,
    [sliceId, issue.number, issue.id],
  );
}

export async function markSliceLinked(
  pool: Pool,
  sliceId: string,
): Promise<void> {
  await pool.query(
    `UPDATE decomposition_slices SET github_linked_at = now() WHERE id = $1`,
    [sliceId],
  );
}

export async function getDecompositionPublication(
  pool: Pool,
  runId: string,
): Promise<DecompositionPublicationRecord | null> {
  const result = await pool.query(
    "SELECT * FROM decomposition_publications WHERE run_id = $1",
    [runId],
  );
  return result.rows[0] ? rowToPublication(result.rows[0]) : null;
}

export async function saveDecompositionPublication(
  pool: Pool,
  input: {
    runId: string;
    projectId: string;
    repository: string;
    issueNumber: number;
    mode: string;
    status: string;
    externalId?: string | null;
    error?: string | null;
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO decomposition_publications
        (run_id, project_id, repository, issue_number, mode, status, external_id, error, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
       ON CONFLICT (run_id) DO UPDATE SET
         mode = EXCLUDED.mode,
         status = EXCLUDED.status,
         external_id = EXCLUDED.external_id,
         error = EXCLUDED.error,
         updated_at = now()`,
    [
      input.runId,
      input.projectId,
      input.repository,
      input.issueNumber,
      input.mode,
      input.status,
      input.externalId ?? null,
      input.error ?? null,
    ],
  );
}
