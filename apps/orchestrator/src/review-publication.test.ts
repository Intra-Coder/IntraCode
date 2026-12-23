import { describe, expect, test } from "bun:test";
import { parseReviewComment } from "@software-factory/github";
import type {
  FactoryStore,
  ProjectRecord,
  ReviewPublicationRecord,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
} from "@software-factory/store";
import { publishReviewVerdict } from "./review-publication";

const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const sourceRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";

function makeRun(overrides: Partial<RunRecord>): RunRecord {
  return {
    id: reviewRunId,
    projectId: "fixture",
    task: "automated-review",
    ticketRef: "TICKET-44",
    prompt: "review secret prompt",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "review-runner",
    result: { baseRef, baseCommit, commitSha: evaluatedCommit },
    error: null,
    selection: null,
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    progressSeq: 0,
    fencingToken: 1,
    createdAt: "2026-12-18T12:00:00.000Z",
    startedAt: "2026-12-18T12:00:01.000Z",
    finishedAt: "2026-12-18T12:00:02.000Z",
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

const sourceRun = makeRun({
  id: sourceRunId,
  task: "implement",
  assignedRunner: "producer-runner",
  issueNumber: 44,
  issueRepository: "acme/app",
  result: {
    model: "producer/model#low",
    codeDelivery: { commitSha: evaluatedCommit },
  },
});
const reviewRun = makeRun({});

const review: RunReviewRecord = {
  id: "aaaaaaaa-1111-4111-8111-111111111111",
  reviewRunId,
  sourceRunId,
  projectId: "fixture",
  status: "approved",
  baseRef,
  baseCommit,
  evaluatedCommit,
  diffChecksum: "d".repeat(64),
  sourceContextChecksum: "e".repeat(64),
  sourceDeliveryChecksum: "f".repeat(64),
  reviewer: {
    runId: reviewRunId,
    runnerId: "review-runner",
    role: "reviewer",
    harness: "opencode",
    agent: "review/model#low",
  },
  verdict: "approved",
  findings: [],
  checks: [
    {
      name: "implemented-file",
      command: "test -f implemented.txt",
      source: "runner",
      status: "passed",
      exitCode: 0,
      timedOut: false,
      outputChecksum: "1".repeat(64),
      durationMs: 4,
    },
  ],
  evidence: [{ kind: "diff", checksum: "d".repeat(64), bytes: 12 }],
  bindingChecksum: "2".repeat(64),
  artifactChecksum: "3".repeat(64),
  rejectionReasons: [],
  failure: null,
  createdAt: "2026-12-18T12:00:03.000Z",
  updatedAt: "2026-12-18T12:00:03.000Z",
};

const project: ProjectRecord = {
  id: "fixture",
  name: "Fixture",
  repoPath: "/repo",
  gitRemote: "/remote.git",
  baseBranch: "dev",
  policy: {},
  github: { repository: "acme/app" },
  createdAt: "2026-12-18T00:00:00.000Z",
};

class PublicationStore {
  runs = new Map<string, RunRecord>([
    [sourceRun.id, structuredClone(sourceRun)],
    [reviewRun.id, structuredClone(reviewRun)],
  ]);
  review = structuredClone(review);
  publication: RunPublicationRecord | null = null;
  reviewPublication: ReviewPublicationRecord | null = null;
  events: Array<{ runId: string | null; type: string; data: Record<string, unknown>; key?: string }> = [];
  private keys = new Set<string>();

  async getRun(id: string) {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }
  async getProject(id: string) {
    return id === project.id ? structuredClone(project) : null;
  }
  async getRunReviewForRun(id: string) {
    return id === this.review.reviewRunId || id === this.review.sourceRunId
      ? structuredClone(this.review)
      : null;
  }
  async getRunPublication(id: string) {
    return this.publication?.runId === id
      ? structuredClone(this.publication)
      : null;
  }
  async getReviewPublication(id: string) {
    return this.reviewPublication?.reviewRunId === id
      ? structuredClone(this.reviewPublication)
      : null;
  }
  async getRunReworkForRun() {
    return null;
  }
  async claimReviewPublication(input: any) {
    const existing = this.reviewPublication;
    if (existing?.status === "published" && existing.commentId)
      return { claimed: false, record: structuredClone(existing) };
    if (existing?.status === "publishing") {
      const staleAfterMs =
        typeof input.staleAfterMs === "number" ? input.staleAfterMs : 60_000;
      const age = Date.now() - Date.parse(existing.updatedAt);
      if (age < staleAfterMs)
        return { claimed: false, record: structuredClone(existing) };
    }
    this.reviewPublication = {
      reviewRunId: input.reviewRunId,
      sourceRunId: input.sourceRunId,
      projectId: input.projectId,
      repository: input.repository,
      targetType: input.targetType,
      targetNumber: input.targetNumber,
      prUrl: input.prUrl ?? null,
      commitSha: input.commitSha,
      verdict: input.verdict,
      status: "publishing",
      commentId: null,
      error: null,
      updatedAt: new Date().toISOString(),
    };
    return { claimed: true, record: structuredClone(this.reviewPublication) };
  }
  async saveReviewPublication(input: any) {
    this.reviewPublication = {
      reviewRunId: input.reviewRunId,
      sourceRunId: input.sourceRunId,
      projectId: input.projectId,
      repository: input.repository,
      targetType: input.targetType,
      targetNumber: input.targetNumber,
      prUrl: input.prUrl ?? null,
      commitSha: input.commitSha,
      verdict: input.verdict,
      status: input.status,
      commentId: input.commentId ?? this.reviewPublication?.commentId ?? null,
      error: input.error ?? null,
      updatedAt: "2026-12-18T12:00:04.000Z",
    };
    return structuredClone(this.reviewPublication);
  }
  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ) {
    if (idempotencyKey) {
      if (this.keys.has(idempotencyKey)) return;
      this.keys.add(idempotencyKey);
    }
    this.events.push({ runId, type, data, key: idempotencyKey });
  }
}

function fakeAdapter(options: { fail?: boolean } = {}) {
  const comments: Array<{
    id: string;
    repository: string;
    issueNumber: number;
    body: string;
  }> = [];
  let nextId = 1;
  const adapter = {
    async createComment(input: {
      repository: string;
      issueNumber: number;
      body: string;
    }) {
      if (options.fail) throw new Error("GitHub API failed with token secret-token");
      const comment = { id: `comment-${nextId++}`, ...input };
      comments.push(comment);
      return { id: comment.id };
    },
    async listIssueComments(input: {
      repository: string;
      issueNumber: number;
    }) {
      return comments
        .filter(
          (comment) =>
            comment.repository === input.repository &&
            comment.issueNumber === input.issueNumber,
        )
        .map((comment) => ({
          id: comment.id,
          author: "fixture",
          body: comment.body,
        }));
    },
  };
  return { adapter: adapter as any, comments };
}

describe("review verdict publication to PR/Issue", () => {
  test("publishes approved verdict to the draft PR bound to the exact reviewed commit and is idempotent", async () => {
    const store = new PublicationStore();
    store.publication = {
      runId: sourceRunId,
      projectId: "fixture",
      repository: "acme/app",
      branch: `factory/run/${sourceRunId}`,
      branchOwnerRunId: sourceRunId,
      baseBranch: "dev",
      baseSha: baseCommit,
      commitSha: evaluatedCommit,
      status: "published",
      remoteCommitSha: evaluatedCommit,
      prNumber: 42,
      prUrl: "https://github.example/acme/app/pull/42",
      forcePush: false,
      reason: null,
      error: null,
      createdAt: "2026-12-18T12:00:02.000Z",
      updatedAt: "2026-12-18T12:00:03.000Z",
    };
    const { adapter, comments } = fakeAdapter();
    const published = await publishReviewVerdict({
      store: store as unknown as FactoryStore,
      adapter,
      reviewRun,
      env: {
        FACTORY_GITHUB_TOKEN: "secret-token",
        FACTORY_ORCHESTRATOR_URL: "http://127.0.0.1:4310",
      },
    });
    expect(published).toMatchObject({
      reviewRunId,
      sourceRunId,
      targetType: "pull-request",
      targetNumber: 42,
      commitSha: evaluatedCommit,
      status: "published",
      commentId: "comment-1",
    });
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({
      repository: "acme/app",
      issueNumber: 42,
    });
    expect(comments[0]!.body).toContain(evaluatedCommit);
    expect(comments[0]!.body).toContain("approved");
    expect(comments[0]!.body).toContain("review-runner");
    expect(comments[0]!.body).toContain("implemented-file");
    expect(comments[0]!.body).not.toContain("secret-token");
    expect(comments[0]!.body).not.toContain("secret prompt");
    expect(parseReviewComment(comments[0]!.body)).toEqual({
      reviewRunId,
      sourceRunId,
      evaluatedCommit,
    });
    const publishedEvents = store.events.filter(
      (event) => event.type === "review.comment_published",
    );
    expect(publishedEvents).toHaveLength(2);
    expect(publishedEvents[0]!.data).toMatchObject({
      targetType: "pull-request",
      targetNumber: 42,
      commitSha: evaluatedCommit,
      verdict: "approved",
      commentId: "comment-1",
    });
    expect(JSON.stringify(store.events)).not.toContain("secret-token");

    const repeated = await publishReviewVerdict({
      store: store as unknown as FactoryStore,
      adapter,
      reviewRun,
      env: { FACTORY_GITHUB_TOKEN: "secret-token" },
    });
    expect(repeated?.commentId).toBe("comment-1");
    expect(comments).toHaveLength(1);
    expect(
      store.events.filter(
        (event) => event.type === "review.comment_published",
      ),
    ).toHaveLength(2);
  });

  test("falls back to the linked Issue when there is no matching PR publication", async () => {
    const store = new PublicationStore();
    store.publication = {
      runId: sourceRunId,
      projectId: "fixture",
      repository: "acme/app",
      branch: `factory/run/${sourceRunId}`,
      branchOwnerRunId: sourceRunId,
      baseBranch: "dev",
      baseSha: baseCommit,
      commitSha: "c".repeat(40),
      status: "published",
      remoteCommitSha: "c".repeat(40),
      prNumber: 42,
      prUrl: "https://github.example/acme/app/pull/42",
      forcePush: false,
      reason: null,
      error: null,
      createdAt: "2026-12-18T12:00:02.000Z",
      updatedAt: "2026-12-18T12:00:03.000Z",
    };
    const { adapter, comments } = fakeAdapter();
    const published = await publishReviewVerdict({
      store: store as unknown as FactoryStore,
      adapter,
      reviewRun,
      env: {},
    });
    expect(published).toMatchObject({
      targetType: "issue",
      targetNumber: 44,
    });
    expect(comments).toHaveLength(1);
    expect(comments[0]!.issueNumber).toBe(44);
    expect(comments[0]!.body).toContain(evaluatedCommit);
  });

  test("is idempotent under concurrent publication claims and resumes a crashed publishing state without duplicate comments", async () => {
    const store = new PublicationStore();
    const { adapter, comments } = fakeAdapter();
    const [first, second] = await Promise.all([
      publishReviewVerdict({
        store: store as unknown as FactoryStore,
        adapter,
        reviewRun,
        env: { FACTORY_GITHUB_TOKEN: "secret-token" },
      }),
      publishReviewVerdict({
        store: store as unknown as FactoryStore,
        adapter,
        reviewRun,
        env: { FACTORY_GITHUB_TOKEN: "secret-token" },
      }),
    ]);
    expect(comments).toHaveLength(1);
    const record = await store.getReviewPublication(reviewRunId);
    expect(record?.status).toBe("published");
    expect(record?.commentId).toBe("comment-1");
    expect(first?.reviewRunId).toBe(reviewRunId);
    expect(second?.reviewRunId).toBe(reviewRunId);

    // Simulate a crash after the external comment was created but before the
    // publication record was saved: the stale claim is reclaimed and the
    // existing marker comment is reused instead of posting a duplicate.
    store.reviewPublication = {
      reviewRunId,
      sourceRunId,
      projectId: "fixture",
      repository: "acme/app",
      targetType: "issue",
      targetNumber: 44,
      prUrl: null,
      commitSha: evaluatedCommit,
      verdict: "approved",
      status: "publishing",
      commentId: null,
      error: null,
      updatedAt: "2020-01-01T00:00:00.000Z",
    };
    const resumed = await publishReviewVerdict({
      store: store as unknown as FactoryStore,
      adapter,
      reviewRun,
      env: { FACTORY_GITHUB_TOKEN: "secret-token" },
    });
    expect(comments).toHaveLength(1);
    expect(resumed?.status).toBe("published");
    expect(resumed?.commentId).toBe("comment-1");
  });

  test("updates target columns when a retry publishes to a newly available PR", async () => {
    const store = new PublicationStore();
    const failing = fakeAdapter({ fail: true });
    const failed = await publishReviewVerdict({
      store: store as unknown as FactoryStore,
      adapter: failing.adapter,
      reviewRun,
      env: { FACTORY_GITHUB_TOKEN: "secret-token" },
    });
    expect(failed).toMatchObject({
      status: "failed",
      targetType: "issue",
      targetNumber: 44,
    });
    store.publication = {
      runId: sourceRunId,
      projectId: "fixture",
      repository: "acme/app",
      branch: `factory/run/${sourceRunId}`,
      branchOwnerRunId: sourceRunId,
      baseBranch: "dev",
      baseSha: baseCommit,
      commitSha: evaluatedCommit,
      status: "published",
      remoteCommitSha: evaluatedCommit,
      prNumber: 42,
      prUrl: "https://github.example/acme/app/pull/42",
      forcePush: false,
      reason: null,
      error: null,
      createdAt: "2026-12-18T12:00:02.000Z",
      updatedAt: "2026-12-18T12:00:03.000Z",
    };
    const working = fakeAdapter();
    const published = await publishReviewVerdict({
      store: store as unknown as FactoryStore,
      adapter: working.adapter,
      reviewRun,
      env: { FACTORY_GITHUB_TOKEN: "secret-token" },
    });
    expect(published).toMatchObject({
      status: "published",
      targetType: "pull-request",
      targetNumber: 42,
      prUrl: "https://github.example/acme/app/pull/42",
      commentId: "comment-1",
    });
    expect(store.reviewPublication).toMatchObject({
      targetType: "pull-request",
      targetNumber: 42,
    });
  });

  test("records sanitized failure and does not leak secrets", async () => {
    const store = new PublicationStore();
    const { adapter } = fakeAdapter({ fail: true });
    const published = await publishReviewVerdict({
      store: store as unknown as FactoryStore,
      adapter,
      reviewRun,
      env: { FACTORY_GITHUB_TOKEN: "secret-token" },
    });
    expect(published).toMatchObject({
      status: "failed",
      error: "GitHub API failed with token [redacted]",
    });
    const failed = store.events.filter(
      (event) => event.type === "review.comment_failed",
    );
    expect(failed).toHaveLength(2);
    expect(JSON.stringify(failed)).not.toContain("secret-token");
  });
});
