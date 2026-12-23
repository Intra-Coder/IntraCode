import { createHash } from "node:crypto";
import {
  REPOSITORY_NAME_PATTERN,
  isPlainObject,
  redactSensitiveText,
} from "@software-factory/core";
import {
  parseReviewComment,
  renderReviewComment,
  type GitHubClientAdapter,
} from "@software-factory/github";
import type {
  FactoryStore,
  ProjectRecord,
  ReviewPublicationRecord,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
} from "@software-factory/store";
import { inspectionUrl } from "./blocked";

function hashKey(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

type ReviewPublicationStore = FactoryStore;

async function resolveReviewRecord(
  store: ReviewPublicationStore,
  reviewRunId: string,
): Promise<RunReviewRecord | null> {
  const review = await store.getRunReviewForRun(reviewRunId);
  if (review && review.reviewRunId === reviewRunId) return review;
  return null;
}

function configuredRepository(project: ProjectRecord | null): string | null {
  if (!project || !isPlainObject(project.github)) return null;
  const repository = project.github.repository;
  if (typeof repository !== "string") return null;
  const trimmed = repository.trim();
  return REPOSITORY_NAME_PATTERN.test(trimmed) ? trimmed : null;
}

export interface ReviewPublicationTarget {
  repository: string;
  targetType: "pull-request" | "issue";
  targetNumber: number;
  prUrl: string | null;
}

export function resolveReviewPublicationTarget(input: {
  sourceRun: RunRecord;
  project: ProjectRecord | null;
  publication: RunPublicationRecord | null;
  evaluatedCommit: string;
}): ReviewPublicationTarget | null {
  const repository = configuredRepository(input.project);
  const publication = input.publication;
  if (
    publication &&
    publication.status === "published" &&
    publication.prNumber !== null &&
    publication.commitSha === input.evaluatedCommit
  ) {
    const targetRepository = publication.repository ?? repository;
    if (
      typeof targetRepository === "string" &&
      REPOSITORY_NAME_PATTERN.test(targetRepository)
    )
      return {
        repository: targetRepository,
        targetType: "pull-request",
        targetNumber: publication.prNumber,
        prUrl: publication.prUrl,
      };
  }
  if (
    input.sourceRun.issueRepository &&
    REPOSITORY_NAME_PATTERN.test(input.sourceRun.issueRepository) &&
    typeof input.sourceRun.issueNumber === "number" &&
    Number.isSafeInteger(input.sourceRun.issueNumber) &&
    input.sourceRun.issueNumber > 0
  )
    return {
      repository: input.sourceRun.issueRepository,
      targetType: "issue",
      targetNumber: input.sourceRun.issueNumber,
      prUrl: null,
    };
  return null;
}

async function emitCommentEvent(
  store: FactoryStore,
  runId: string,
  type: string,
  data: Record<string, unknown>,
  idempotencyKey: string,
): Promise<void> {
  await store.addEvent(runId, type, data, idempotencyKey);
}

export async function publishReviewVerdict(input: {
  store: FactoryStore;
  adapter: GitHubClientAdapter;
  reviewRun: RunRecord;
  env?: Record<string, string | undefined>;
}): Promise<ReviewPublicationRecord | null> {
  if (input.reviewRun.task !== "automated-review") return null;
  const store = input.store as ReviewPublicationStore;
  const env = input.env ?? {};
  const token = env.FACTORY_GITHUB_TOKEN;
  const secrets = [token];
  const review = await resolveReviewRecord(store, input.reviewRun.id);
  if (
    !review ||
    (review.status !== "approved" && review.status !== "findings") ||
    !review.verdict
  )
    return null;
  const sourceRun = await store.getRun(review.sourceRunId);
  if (!sourceRun) return null;
  const project = await store.getProject(sourceRun.projectId);
  const publication = await store.getRunPublication(sourceRun.id);
  const target = resolveReviewPublicationTarget({
    sourceRun,
    project,
    publication,
    evaluatedCommit: review.evaluatedCommit,
  });
  if (!target) return null;

  const baseData = {
    reviewRunId: review.reviewRunId,
    sourceRunId: review.sourceRunId,
    projectId: review.projectId,
    repository: target.repository,
    targetType: target.targetType,
    targetNumber: target.targetNumber,
    prUrl: target.prUrl,
    commitSha: review.evaluatedCommit,
    evaluatedCommit: review.evaluatedCommit,
    verdict: review.verdict,
    reviewer: review.reviewer,
    findingsCount: review.findings.length,
  };

  const reworkRow = await store.getRunReworkForRun(sourceRun.id);
  const rework =
    reworkRow &&
    (reworkRow.reworkRunId === sourceRun.id ||
      reworkRow.sourceRunId === sourceRun.id)
      ? {
          attempt: reworkRow.attempt,
          maxAttempts: reworkRow.maxAttempts,
          reworkRunId: reworkRow.reworkRunId,
          commitSha: reworkRow.commitSha,
        }
      : null;
  const body = renderReviewComment({
    reviewRunId: review.reviewRunId,
    sourceRunId: review.sourceRunId,
    status: review.status,
    verdict: review.verdict,
    baseRef: review.baseRef,
    baseCommit: review.baseCommit,
    evaluatedCommit: review.evaluatedCommit,
    diffChecksum: review.diffChecksum,
    reviewer: review.reviewer,
    checks: review.checks,
    findings: review.findings,
    evidence: review.evidence,
    orchestratorUrl: env.FACTORY_ORCHESTRATOR_URL ?? "http://127.0.0.1:4310",
    rework,
    knownSecrets: secrets,
  });
  const staleAfterMs = Number(
    env.FACTORY_REVIEW_PUBLICATION_STALE_MS ?? "60000",
  );
  const claim = await store.claimReviewPublication({
    reviewRunId: review.reviewRunId,
    sourceRunId: review.sourceRunId,
    projectId: review.projectId,
    repository: target.repository,
    targetType: target.targetType,
    targetNumber: target.targetNumber,
    prUrl: target.prUrl,
    commitSha: review.evaluatedCommit,
    verdict: review.verdict,
    ...(Number.isFinite(staleAfterMs) && staleAfterMs >= 0
      ? { staleAfterMs }
      : {}),
  });
  if (!claim.claimed) {
    if (claim.record.status === "published" && claim.record.commentId) {
      for (const runId of [review.reviewRunId, review.sourceRunId]) {
        await emitCommentEvent(
          store,
          runId,
          "review.comment_published",
          { ...baseData, commentId: claim.record.commentId },
          `review-comment:${runId}:published:${review.reviewRunId}:${claim.record.commentId}`,
        );
      }
    }
    return claim.record;
  }
  const persistedTarget = claim.record;
  try {
    let commentId: string | null = null;
    if (typeof input.adapter.listIssueComments === "function") {
      const comments = await input.adapter.listIssueComments({
        repository: persistedTarget.repository,
        issueNumber: persistedTarget.targetNumber,
      });
      const existing = comments.find((comment) => {
        const marker = parseReviewComment(comment.body);
        return (
          marker?.reviewRunId === review.reviewRunId &&
          marker.sourceRunId === review.sourceRunId &&
          marker.evaluatedCommit === review.evaluatedCommit
        );
      });
      if (existing) commentId = existing.id;
    }
    if (!commentId) {
      const comment = await input.adapter.createComment({
        repository: persistedTarget.repository,
        issueNumber: persistedTarget.targetNumber,
        body,
      });
      commentId = comment.id;
    }
    const record = await store.saveReviewPublication({
      reviewRunId: review.reviewRunId,
      sourceRunId: review.sourceRunId,
      projectId: review.projectId,
      repository: persistedTarget.repository,
      targetType:
        persistedTarget.targetType === "pull-request" ? "pull-request" : "issue",
      targetNumber: persistedTarget.targetNumber,
      prUrl: persistedTarget.prUrl,
      commitSha: review.evaluatedCommit,
      verdict: review.verdict,
      status: "published",
      commentId,
    });
    const data = { ...baseData, commentId };
    for (const runId of [review.reviewRunId, review.sourceRunId]) {
      await emitCommentEvent(
        store,
        runId,
        "review.comment_published",
        data,
        `review-comment:${runId}:published:${review.reviewRunId}:${commentId}`,
      );
    }
    return record;
  } catch (error) {
    const message = redactSensitiveText(
      error instanceof Error ? error.message : String(error),
      secrets,
    );
    const record = await store.saveReviewPublication({
      reviewRunId: review.reviewRunId,
      sourceRunId: review.sourceRunId,
      projectId: review.projectId,
      repository: persistedTarget.repository,
      targetType:
        persistedTarget.targetType === "pull-request" ? "pull-request" : "issue",
      targetNumber: persistedTarget.targetNumber,
      prUrl: persistedTarget.prUrl,
      commitSha: review.evaluatedCommit,
      verdict: review.verdict,
      status: "failed",
      error: message,
    });
    const data = {
      ...baseData,
      reason: "publish-failed",
      error: message,
    };
    for (const runId of [review.reviewRunId, review.sourceRunId]) {
      await emitCommentEvent(
        store,
        runId,
        "review.comment_failed",
        data,
        `review-comment:${runId}:failed:${review.reviewRunId}:${hashKey(message)}`,
      );
    }
    return record;
  }
}
