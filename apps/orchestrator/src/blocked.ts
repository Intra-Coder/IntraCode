import { createHash } from "node:crypto";
import { redactSensitiveText } from "@software-factory/core";
import {
  renderBlockedComment,
  type GitHubClientAdapter,
} from "@software-factory/github";
import type { FactoryStore, RunRecord } from "@software-factory/store";

function hashKey(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function recordCommentEvent(
  store: FactoryStore,
  runId: string,
  type: string,
  data: Record<string, unknown>,
  idempotencyKey: string,
): Promise<void> {
  try {
    await store.addEvent(runId, type, data, idempotencyKey);
  } catch {
    // Audit event failure after comment publication bookkeeping is best effort.
  }
}

export function sanitizeJsonValue(
  value: unknown,
  knownSecrets: readonly (string | null | undefined)[],
): unknown {
  if (typeof value === "string") return redactSensitiveText(value, knownSecrets);
  if (Array.isArray(value))
    return value.map((entry) => sanitizeJsonValue(entry, knownSecrets));
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = sanitizeJsonValue(entry, knownSecrets);
    }
    return result;
  }
  return value;
}

function blockedReason(run: RunRecord): string {
  if (typeof run.error === "string" && run.error.trim()) return run.error.trim();
  if (run.result && typeof run.result === "object" && !Array.isArray(run.result)) {
    const reason = (run.result as Record<string, unknown>).reason;
    if (typeof reason === "string" && reason.trim()) return reason.trim();
  }
  return "Run bloqueado";
}

export function inspectionUrl(
  runId: string,
  env: Record<string, string | undefined>,
): string {
  const base = (
    env.FACTORY_ORCHESTRATOR_URL?.trim() || "http://127.0.0.1:4310"
  ).replace(/\/+$/, "");
  return `${base}/api/runs/${runId}`;
}

export async function publishBlockedComment(
  store: FactoryStore,
  adapter: GitHubClientAdapter,
  run: RunRecord,
  env: Record<string, string | undefined>,
): Promise<void> {
  if (!run.issueRepository || run.issueNumber === null) return;
  const repository = run.issueRepository;
  const issueNumber = run.issueNumber;
  const existing = await store.getBlockedCommentPublication(run.id);
  if (existing?.status === "published") {
    if (existing.commentId) {
      await recordCommentEvent(
        store,
        run.id,
        "blocked.comment_published",
        {
          runId: run.id,
          projectId: run.projectId,
          repository,
          issueNumber,
          commentId: existing.commentId,
        },
        `blocked-comment:${run.id}:published:${existing.commentId}`,
      );
    }
    return;
  }
  const token = env.FACTORY_GITHUB_TOKEN;
  const reason = redactSensitiveText(blockedReason(run), [token]);
  const body = redactSensitiveText(
    renderBlockedComment({
      runId: run.id,
      task: run.task,
      reason,
      inspectUrl: inspectionUrl(run.id, env),
    }),
    [token],
  );
  let comment: { id: string };
  try {
    comment = await adapter.createComment({
      repository,
      issueNumber,
      body,
    });
  } catch (error) {
    const message = redactSensitiveText(
      error instanceof Error ? error.message : String(error),
      [token],
    );
    try {
      await store.saveBlockedCommentPublication({
        runId: run.id,
        projectId: run.projectId,
        repository,
        issueNumber,
        status: "failed",
        error: message,
      });
    } catch {
      // Publication failure bookkeeping must not fail the status transition.
    }
    await recordCommentEvent(
      store,
      run.id,
      "blocked.comment_failed",
      {
        runId: run.id,
        projectId: run.projectId,
        repository,
        issueNumber,
        error: message,
        reason: "publish-failed",
      },
      `blocked-comment:${run.id}:failed:${hashKey(message)}`,
    );
    return;
  }
  try {
    await store.saveBlockedCommentPublication({
      runId: run.id,
      projectId: run.projectId,
      repository,
      issueNumber,
      status: "published",
      commentId: comment.id,
    });
  } catch {
    // Bookkeeping failure after a published comment must not fail the Run transition.
  }
  await recordCommentEvent(
    store,
    run.id,
    "blocked.comment_published",
    {
      runId: run.id,
      projectId: run.projectId,
      repository,
      issueNumber,
      commentId: comment.id,
    },
    `blocked-comment:${run.id}:published:${comment.id}`,
  );
}
