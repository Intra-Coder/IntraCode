import { describe, expect, test } from "bun:test";
import type { FactoryStore, RunRecord, RunReviewRecord } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const runId = "11111111-1111-4111-8111-111111111111";
const sourceRunId = "22222222-2222-4222-8222-222222222222";

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: runId,
    projectId: "fixture",
    task: "automated-review",
    ticketRef: "TICKET-42",
    prompt: "review",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "review-runner",
    result: { baseCommit: "b".repeat(40), baseRef: "refs/remotes/origin/dev" },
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

const review: RunReviewRecord = {
  id: "33333333-1111-4111-8111-111111111111",
  reviewRunId: runId,
  sourceRunId,
  projectId: "fixture",
  status: "approved",
  baseRef: "refs/remotes/origin/dev",
  baseCommit: "a".repeat(40),
  evaluatedCommit: "b".repeat(40),
  diffChecksum: "d".repeat(64),
  sourceContextChecksum: "c".repeat(64),
  sourceDeliveryChecksum: "e".repeat(64),
  reviewer: {
    runId,
    runnerId: "review-runner",
    role: "reviewer",
    harness: "opencode",
    agent: "opencode-go/review#low",
  },
  verdict: "approved",
  findings: [],
  checks: [
    {
      name: "unit",
      command: "bun test",
      source: "runner",
      status: "passed",
      exitCode: 0,
      timedOut: false,
      outputChecksum: "1".repeat(64),
      durationMs: 4,
    },
  ],
  evidence: [
    { kind: "diff", checksum: "d".repeat(64), bytes: 10 },
    { kind: "report", checksum: "f".repeat(64), bytes: 10 },
    { kind: "run-summary", checksum: "9".repeat(64), bytes: 10 },
    { kind: "source-context", checksum: "c".repeat(64), bytes: 0 },
    { kind: "source-delivery", checksum: "e".repeat(64), bytes: 0 },
  ],
  bindingChecksum: "2".repeat(64),
  artifactChecksum: "4".repeat(64),
  rejectionReasons: [],
  failure: null,
  createdAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:00:02.000Z",
};

class ReviewStore {
  run = makeRun();
  linkedReview: RunReviewRecord | null = review;
  async getRun(id: string) {
    if (id === this.run.id) return structuredClone(this.run);
    if (id === sourceRunId)
      return makeRun({ id: sourceRunId, task: "implement", assignedRunner: "implement-runner" });
    return null;
  }
  async getRunReviewForRun(id: string) {
    if (!this.linkedReview) return null;
    return id === this.run.id || id === this.linkedReview.sourceRunId
      ? structuredClone(this.linkedReview)
      : null;
  }
  async listRunReviews() {
    return this.linkedReview ? [structuredClone(this.linkedReview)] : [];
  }
  async listRuns() {
    return [structuredClone(this.run)];
  }
  async reconcileSharedResources() {
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
  }
  async listArtifacts() {
    return [];
  }
  async getEvents() {
    return [];
  }
  async getRunContextArtifact() {
    return null;
  }
  async getRunContextLifecycle() {
    return {
      packagedChecksum: null,
      finalizedChecksum: null,
      previousChecksum: null,
      finalized: false,
      packagedEvent: false,
      finalizedEvent: false,
      malformed: false,
    };
  }
}

async function request(
  handler: (request: Request) => Promise<Response>,
  pathname: string,
) {
  const response = await handler(
    new Request(`http://127.0.0.1:4310${pathname}`),
  );
  return { status: response.status, body: await response.json() };
}

describe("orchestrator review API", () => {
  test("exposes review identity and exact binding by review or source run", async () => {
    const store = new ReviewStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const byReview = await request(handler, `/api/runs/${runId}/review`);
    expect(byReview.status).toBe(200);
    expect(byReview.body).toMatchObject({
      reviewRunId: runId,
      sourceRunId,
      status: "approved",
      verdict: "approved",
      baseRef: "refs/remotes/origin/dev",
      baseCommit: "a".repeat(40),
      evaluatedCommit: "b".repeat(40),
      diffChecksum: "d".repeat(64),
      reviewer: {
        runId,
        runnerId: "review-runner",
        role: "reviewer",
        harness: "opencode",
        agent: "opencode-go/review#low",
      },
    });
    const bySource = await request(
      handler,
      `/api/runs/${sourceRunId}/review`,
    );
    expect(bySource.status).toBe(200);
    expect(bySource.body.reviewRunId).toBe(runId);

    const detail = await request(handler, `/api/runs/${runId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.review).toMatchObject({
      reviewRunId: runId,
      sourceRunId,
      reviewer: { runnerId: "review-runner" },
    });
    expect(detail.body.review.evaluatedCommit).toBe("b".repeat(40));

    const list = await request(handler, "/api/runs");
    expect(list.status).toBe(200);
    expect(list.body[0].review).toMatchObject({
      reviewRunId: runId,
      sourceRunId,
    });
  });

  test("returns 404 when a run or its review does not exist", async () => {
    const store = new ReviewStore();
    store.linkedReview = null;
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const missing = await request(handler, `/api/runs/${runId}/review`);
    expect(missing.status).toBe(404);
    const unknownRun = await request(handler, "/api/runs/missing/review");
    expect(unknownRun.status).toBe(404);
  });
});
