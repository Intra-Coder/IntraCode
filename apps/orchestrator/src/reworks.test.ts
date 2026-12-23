import { describe, expect, test } from "bun:test";
import type {
  FactoryStore,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
  RunReworkRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const implementedCommit = "b".repeat(40);
const reworkCommit = "c".repeat(40);
const implementRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
const reworkRunId = "33333333-3333-4333-8333-333333333333";
const nextReviewRunId = "44444444-4444-4444-8444-444444444444";

function makeRun(overrides: Partial<RunRecord>): RunRecord {
  return {
    id: implementRunId,
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-43",
    prompt: "implement",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "cycle-runner",
    result: null,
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

const runs: RunRecord[] = [
  makeRun({ id: implementRunId, task: "implement" }),
  makeRun({
    id: reviewRunId,
    task: "automated-review",
    assignedRunner: "review-runner",
  }),
  makeRun({
    id: reworkRunId,
    task: "rework",
    previousRunId: implementRunId,
    lineageKind: "rework",
    assignedRunner: "cycle-runner",
    result: {
      codeDelivery: {
        commitSha: reworkCommit,
        baseSha: baseCommit,
      },
    },
  }),
  makeRun({
    id: nextReviewRunId,
    task: "automated-review",
    assignedRunner: "review-runner",
  }),
];

const reviews: RunReviewRecord[] = [
  {
    id: "aaaaaaaa-1111-4111-8111-111111111111",
    reviewRunId,
    sourceRunId: implementRunId,
    projectId: "fixture",
    status: "findings",
    baseRef,
    baseCommit,
    evaluatedCommit: implementedCommit,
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
    verdict: "findings",
    findings: [
      {
        severity: "high",
        file: "src/app.ts",
        line: 10,
        description: "missing fix",
        evidence: "check output",
      },
    ],
    checks: [],
    evidence: [],
    bindingChecksum: "1".repeat(64),
    artifactChecksum: "2".repeat(64),
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T12:00:03.000Z",
    updatedAt: "2026-12-18T12:00:03.000Z",
  },
  {
    id: "bbbbbbbb-1111-4111-8111-111111111111",
    reviewRunId: nextReviewRunId,
    sourceRunId: reworkRunId,
    projectId: "fixture",
    status: "approved",
    baseRef,
    baseCommit,
    evaluatedCommit: reworkCommit,
    diffChecksum: "3".repeat(64),
    sourceContextChecksum: "4".repeat(64),
    sourceDeliveryChecksum: "5".repeat(64),
    reviewer: {
      runId: nextReviewRunId,
      runnerId: "review-runner",
      role: "reviewer",
      harness: "opencode",
      agent: "review/model#low",
    },
    verdict: "approved",
    findings: [],
    checks: [],
    evidence: [],
    bindingChecksum: "6".repeat(64),
    artifactChecksum: "7".repeat(64),
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T12:00:06.000Z",
    updatedAt: "2026-12-18T12:00:06.000Z",
  },
];

const reworks: RunReworkRecord[] = [
  {
    version: 1,
    id: "cccccccc-1111-4111-8111-111111111111",
    reviewRunId,
    sourceRunId: implementRunId,
    reworkRunId,
    projectId: "fixture",
    status: "completed",
    attempt: 1,
    maxAttempts: 2,
    baseRef,
    baseCommit,
    evaluatedCommit: implementedCommit,
    findings: reviews[0]!.findings,
    branchOwnerRunId: implementRunId,
    commitSha: reworkCommit,
    createdAt: "2026-12-18T12:00:04.000Z",
    updatedAt: "2026-12-18T12:00:05.000Z",
  },
];

const publication: RunPublicationRecord = {
  runId: reworkRunId,
  projectId: "fixture",
  repository: "acme/app",
  branch: `factory/run/${implementRunId}`,
  branchOwnerRunId: implementRunId,
  baseBranch: "dev",
  baseSha: baseCommit,
  commitSha: reworkCommit,
  status: "published",
  remoteCommitSha: reworkCommit,
  prNumber: 12,
  prUrl: "https://github.example/acme/app/pull/12",
  forcePush: false,
  reason: null,
  error: null,
  createdAt: "2026-12-18T12:00:05.000Z",
  updatedAt: "2026-12-18T12:00:06.000Z",
};

class ReworkStore {
  async getRun(id: string) {
    const run = runs.find((entry) => entry.id === id);
    return run ? structuredClone(run) : null;
  }
  async listRuns() {
    return structuredClone(runs);
  }
  async getRunReviewForRun(id: string) {
    const review = reviews.find(
      (entry) => entry.reviewRunId === id || entry.sourceRunId === id,
    );
    return review ? structuredClone(review) : null;
  }
  async listRunReviews() {
    return structuredClone(reviews);
  }
  async getRunReworkForRun(id: string) {
    const row = reworks.find(
      (entry) =>
        entry.reviewRunId === id ||
        entry.reworkRunId === id ||
        entry.sourceRunId === id,
    );
    return row ? structuredClone(row) : null;
  }
  async listRunReworks() {
    return structuredClone(reworks);
  }
  async getRunPublication(runId: string) {
    return runId === publication.runId ? structuredClone(publication) : null;
  }
  async listRunPublications() {
    return [structuredClone(publication)];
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
    };
  }
  async getStatusSummary() {
    return {
      recentRuns: structuredClone(runs.slice(0, 2)),
      projects: [],
      runners: [],
      recentTriggers: [],
    };
  }
  async listCapacityReservations() {
    return [];
  }
  async reconcileSharedResources() {
    return {
      expired: 0,
      blockedRuns: [],
      released: 0,
      reconciledRuns: [],
    };
  }
  async listRunners() {
    return [];
  }
  async getReconciliationState() {
    return null;
  }
  async getProject() {
    return null;
  }
  async listProofs() {
    return [];
  }
  async listOffers() {
    return [];
  }
  async getConsumptionObservation() {
    return null;
  }
  async getRunReconciliation() {
    return null;
  }
  async listRunProofs() {
    return [];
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

describe("orchestrator rework lineage API", () => {
  test("exposes finding→Rework→commit→review lineage in detail, list, status and dedicated endpoints", async () => {
    const handler = createOrchestratorFetch(
      new ReworkStore() as unknown as FactoryStore,
      {},
    );
    const rework = await request(handler, `/api/runs/${reviewRunId}/rework`);
    expect(rework.status).toBe(200);
    expect(rework.body).toMatchObject({
      reviewRunId,
      sourceRunId: implementRunId,
      reworkRunId,
      status: "completed",
      attempt: 1,
      maxAttempts: 2,
      baseRef,
      baseCommit,
      evaluatedCommit: implementedCommit,
      commitSha: reworkCommit,
      branchOwnerRunId: implementRunId,
      publication: {
        branch: `factory/run/${implementRunId}`,
        commitSha: reworkCommit,
        prNumber: 12,
      },
    });
    expect(rework.body.findings).toHaveLength(1);

    const byRework = await request(handler, `/api/runs/${reworkRunId}/rework`);
    expect(byRework.status).toBe(200);
    expect(byRework.body.reworkRunId).toBe(reworkRunId);

    const lineage = await request(
      handler,
      `/api/runs/${implementRunId}/lineage`,
    );
    expect(lineage.status).toBe(200);
    expect(lineage.body).toMatchObject({
      runId: implementRunId,
      rootRunId: implementRunId,
      attempts: { used: 1, max: 2, exhausted: false },
    });
    expect(lineage.body.steps).toMatchObject([
      {
        kind: "review",
        runId: reviewRunId,
        sourceRunId: implementRunId,
        verdict: "findings",
        findingsCount: 1,
      },
      {
        kind: "rework",
        runId: reworkRunId,
        reviewRunId,
        sourceRunId: implementRunId,
        status: "completed",
        attempt: 1,
        maxAttempts: 2,
        evaluatedCommit: implementedCommit,
        commitSha: reworkCommit,
        publication: { prNumber: 12, branch: `factory/run/${implementRunId}` },
      },
      {
        kind: "review",
        runId: nextReviewRunId,
        sourceRunId: reworkRunId,
        verdict: "approved",
        evaluatedCommit: reworkCommit,
      },
    ]);

    const detail = await request(handler, `/api/runs/${reworkRunId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.rework).toMatchObject({
      reworkRunId,
      status: "completed",
      commitSha: reworkCommit,
    });
    expect(detail.body.lineage.steps).toHaveLength(3);

    const review = await request(handler, `/api/runs/${reviewRunId}/review`);
    expect(review.status).toBe(200);
    expect(review.body.rework).toMatchObject({
      reworkRunId,
      status: "completed",
    });
    expect(review.body.lineage.steps).toHaveLength(3);

    const list = await request(handler, "/api/runs");
    expect(list.status).toBe(200);
    const listedRework = list.body.find(
      (run: { id: string }) => run.id === reworkRunId,
    );
    expect(listedRework.rework).toMatchObject({ status: "completed" });
    expect(listedRework.lineage.steps).toHaveLength(3);

    const status = await request(handler, "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.recentRuns[1].lineage.steps).toHaveLength(3);
    expect(status.body.recentRuns[1].rework).toMatchObject({
      status: "completed",
    });
  });

  test("returns 404 when a rework or run does not exist", async () => {
    const store = new ReworkStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    expect(
      (await request(handler, "/api/runs/missing/rework")).status,
    ).toBe(404);
    expect(
      (await request(handler, `/api/runs/${reviewRunId}/rework`)).status,
    ).toBe(200);
  });
});
