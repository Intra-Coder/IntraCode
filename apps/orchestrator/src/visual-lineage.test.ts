import { describe, expect, test } from "bun:test";
import type {
  FactoryStore,
  RunRecord,
  RunReviewRecord,
  RunReworkRecord,
  RunVisualReviewRecord,
  VisualEvidenceRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const rootRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
const reworkRunId = "33333333-3333-4333-8333-333333333333";
const nextReviewRunId = "44444444-4444-4444-8444-444444444444";
const projectId = "fixture";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const reviewedCommit = "b".repeat(40);
const reworkCommit = "c".repeat(40);
const oldChecksum = "d".repeat(64);
const newChecksum = "e".repeat(64);
const scenario = "checkout com carrinho válido";
const device = {
  name: "desktop-chrome",
  viewportWidth: 1440,
  viewportHeight: 900,
  pixelRatio: 1,
};
const steps = ["abrir catálogo", "adicionar item", "abrir checkout"];
const expectedResult = "resumo do pedido visível";
const captureContract = {
  version: 1 as const,
  kind: "visual-capture-contract" as const,
  scenarios: [
    {
      scenario,
      device,
      steps,
      expectedResult,
    },
  ],
};

function makeRun(overrides: Partial<RunRecord>): RunRecord {
  return {
    id: rootRunId,
    projectId,
    task: "implement",
    ticketRef: "TICKET-96",
    prompt: "interface",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "implement-runner",
    result: {
      baseRef,
      baseCommit,
      model: "producer/model#low",
      codeDelivery: { commitSha: reviewedCommit },
    },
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
  makeRun({
    id: rootRunId,
    visualCaptureContract: captureContract,
  }),
  makeRun({
    id: reviewRunId,
    task: "automated-review",
    assignedRunner: "review-runner",
    result: {
      baseRef,
      baseCommit,
      commitSha: reviewedCommit,
      model: "review/model#low",
    },
    visualCaptureContract: null,
  }),
  makeRun({
    id: reworkRunId,
    task: "rework",
    assignedRunner: "rework-runner",
    result: {
      baseRef,
      baseCommit,
      commitSha: reworkCommit,
      model: "rework/model#low",
      codeDelivery: { commitSha: reworkCommit },
    },
    previousRunId: rootRunId,
    lineageKind: "rework",
    visualCaptureContract: captureContract,
  }),
  makeRun({
    id: nextReviewRunId,
    task: "automated-review",
    assignedRunner: "review-runner",
    result: {
      baseRef,
      baseCommit,
      commitSha: reworkCommit,
      model: "review/model#low",
    },
    visualCaptureContract: null,
  }),
];

const oldEvidence: VisualEvidenceRecord = {
  id: "55555555-2222-4333-8444-555555555555",
  projectId,
  createdAt: "2026-12-18T12:00:01.000Z",
  version: 1,
  runId: rootRunId,
  baseRef,
  baseCommit,
  evaluatedCommit: reviewedCommit,
  scenario,
  steps,
  expectedResult,
  observedResult: "resumo antigo",
  device,
  format: "image/png",
  width: 640,
  height: 480,
  bytes: 1200,
  checksum: oldChecksum,
  role: "original",
  derivatives: [],
};

const newEvidence: VisualEvidenceRecord = {
  ...oldEvidence,
  id: "66666666-2222-4333-8444-555555555555",
  createdAt: "2026-12-18T12:00:06.000Z",
  runId: reworkRunId,
  evaluatedCommit: reworkCommit,
  observedResult: "resumo corrigido",
  checksum: newChecksum,
};

const referenceView = {
  referenceId: "reference-1",
  referenceVersion: 1,
  projectId,
  scenario,
  device,
  source: "https://design.exemplo.fixture/v1",
  sourceKind: "prototype" as const,
  format: "image/png" as const,
  width: 640,
  height: 480,
  checksum: "f".repeat(64),
};

const reviews: RunReviewRecord[] = [
  {
    id: "aaaaaaaa-1111-4111-8111-111111111111",
    reviewRunId,
    sourceRunId: rootRunId,
    projectId,
    status: "findings",
    baseRef,
    baseCommit,
    evaluatedCommit: reviewedCommit,
    diffChecksum: "1".repeat(64),
    sourceContextChecksum: "2".repeat(64),
    sourceDeliveryChecksum: "3".repeat(64),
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
        file: `visual:${scenario}`,
        line: null,
        description: "botão de pagamento ausente",
        evidence: `captura 640×480 sha256 ${oldChecksum}`,
      },
    ],
    checks: [],
    evidence: [],
    bindingChecksum: "4".repeat(64),
    artifactChecksum: "5".repeat(64),
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T12:00:03.000Z",
    updatedAt: "2026-12-18T12:00:03.000Z",
  },
  {
    id: "bbbbbbbb-1111-4111-8111-111111111111",
    reviewRunId: nextReviewRunId,
    sourceRunId: reworkRunId,
    projectId,
    status: "approved",
    baseRef,
    baseCommit,
    evaluatedCommit: reworkCommit,
    diffChecksum: "6".repeat(64),
    sourceContextChecksum: "7".repeat(64),
    sourceDeliveryChecksum: "8".repeat(64),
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
    bindingChecksum: "9".repeat(64),
    artifactChecksum: "0".repeat(64),
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T12:00:07.000Z",
    updatedAt: "2026-12-18T12:00:07.000Z",
  },
];

const reworks: RunReworkRecord[] = [
  {
    version: 1,
    id: "cccccccc-1111-4111-8111-111111111111",
    reviewRunId,
    sourceRunId: rootRunId,
    reworkRunId,
    projectId,
    status: "completed",
    attempt: 1,
    maxAttempts: 2,
    baseRef,
    baseCommit,
    evaluatedCommit: reviewedCommit,
    findings: reviews[0]!.findings,
    branchOwnerRunId: rootRunId,
    commitSha: reworkCommit,
    createdAt: "2026-12-18T12:00:04.000Z",
    updatedAt: "2026-12-18T12:00:05.000Z",
  },
];

function visualReview(
  overrides: Partial<RunVisualReviewRecord>,
): RunVisualReviewRecord {
  return {
    id: "dddddddd-1111-4111-8111-111111111111",
    reviewRunId,
    sourceRunId: rootRunId,
    projectId,
    status: "findings",
    baseRef,
    baseCommit,
    evaluatedCommit: reviewedCommit,
    reviewer: {
      runId: reviewRunId,
      runnerId: "review-runner",
      role: "reviewer",
      harness: "opencode",
      agent: "review/model#low",
    },
    references: [referenceView],
    captures: [
      {
        evidenceId: oldEvidence.id,
        runId: oldEvidence.runId,
        scenario,
        device,
        steps,
        expectedResult,
        observedResult: oldEvidence.observedResult,
        format: "image/png",
        width: 640,
        height: 480,
        bytes: oldEvidence.bytes,
        checksum: oldChecksum,
        role: "original",
        baseRef,
        baseCommit,
        evaluatedCommit: reviewedCommit,
        referenceId: referenceView.referenceId,
        referenceVersion: 1,
        referenceChecksum: referenceView.checksum,
      },
    ],
    checks: ["format", "dimensions", "checksum", "binding"].map((kind) => ({
      kind: kind as "format" | "dimensions" | "checksum" | "binding",
      scenario,
      device,
      checksum: oldChecksum,
      status: "passed" as const,
      detail: "ok",
    })),
    verdict: "findings",
    findings: [
      {
        severity: "high",
        referenceId: referenceView.referenceId,
        referenceVersion: 1,
        referenceChecksum: referenceView.checksum,
        device,
        scenario,
        deviation: "botão de pagamento ausente",
        evidence: `captura 640×480 sha256 ${oldChecksum}`,
      },
    ],
    bindingChecksum: "1".repeat(64),
    artifactChecksum: "2".repeat(64),
    rejectionReasons: [],
    failure: null,
    validity: "current",
    staleReason: null,
    staleDetails: {},
    invalidatedAt: null,
    invalidatedByCommit: null,
    createdAt: "2026-12-18T12:00:03.000Z",
    updatedAt: "2026-12-18T12:00:03.000Z",
    ...overrides,
  };
}

const visualReviews: RunVisualReviewRecord[] = [
  visualReview({
    validity: "stale",
    staleReason: "evaluated-commit-mismatch",
    staleDetails: {
      reason: "evaluated-commit-mismatch",
      previousEvaluatedCommit: reviewedCommit,
      currentEvaluatedCommit: reworkCommit,
      reworkRunId,
    },
    invalidatedAt: "2026-12-18T12:00:05.000Z",
    invalidatedByCommit: reworkCommit,
  }),
  visualReview({
    id: "eeeeeeee-1111-4111-8111-111111111111",
    reviewRunId: nextReviewRunId,
    sourceRunId: reworkRunId,
    status: "approved",
    evaluatedCommit: reworkCommit,
    captures: [
      {
        evidenceId: newEvidence.id,
        runId: newEvidence.runId,
        scenario,
        device,
        steps,
        expectedResult,
        observedResult: newEvidence.observedResult,
        format: "image/png",
        width: 640,
        height: 480,
        bytes: newEvidence.bytes,
        checksum: newChecksum,
        role: "original",
        baseRef,
        baseCommit,
        evaluatedCommit: reworkCommit,
        referenceId: referenceView.referenceId,
        referenceVersion: 1,
        referenceChecksum: referenceView.checksum,
      },
    ],
    checks: ["format", "dimensions", "checksum", "binding"].map((kind) => ({
      kind: kind as "format" | "dimensions" | "checksum" | "binding",
      scenario,
      device,
      checksum: newChecksum,
      status: "passed" as const,
      detail: "ok",
    })),
    verdict: "approved",
    findings: [],
    bindingChecksum: "3".repeat(64),
    artifactChecksum: "4".repeat(64),
    validity: "current",
    staleReason: null,
    staleDetails: {},
    invalidatedAt: null,
    invalidatedByCommit: null,
    createdAt: "2026-12-18T12:00:07.000Z",
    updatedAt: "2026-12-18T12:00:07.000Z",
  }),
];

class VisualLineageStore {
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
  async listRunPublications() {
    return [];
  }
  async listVisualReviews() {
    return structuredClone(visualReviews);
  }
  async getVisualReviewForRun(id: string) {
    const review = visualReviews.find(
      (entry) => entry.reviewRunId === id || entry.sourceRunId === id,
    );
    return review ? structuredClone(review) : null;
  }
  async listVisualEvidence(runId?: string) {
    const all = [oldEvidence, newEvidence];
    return structuredClone(
      runId ? all.filter((entry) => entry.runId === runId) : all,
    );
  }
  async listApprovedReferences() {
    return [];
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
  async reconcileSharedResources() {
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
  }
  async listCapacityReservations() {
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
  async getProject() {
    return null;
  }
  async listProofs() {
    return [];
  }
  async listRunProofs() {
    return [];
  }
  async getRunPublication() {
    return null;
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

describe("orchestrator visual rework lineage API", () => {
  test("shows finding→Rework→new capture→new visual review lineage across views", async () => {
    const handler = createOrchestratorFetch(
      new VisualLineageStore() as unknown as FactoryStore,
      {},
    );
    for (const runId of [rootRunId, reworkRunId, nextReviewRunId]) {
      const response = await request(handler, `/api/runs/${runId}/lineage`);
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        runId,
        rootRunId,
        attempts: { used: 1, max: 2, exhausted: false },
      });
      expect(response.body.steps.map((step: { kind: string }) => step.kind)).toEqual([
        "review",
        "rework",
        "capture",
        "review",
      ]);
      expect(response.body.steps[0]).toMatchObject({
        kind: "review",
        runId: reviewRunId,
        sourceRunId: rootRunId,
        verdict: "findings",
        visualReview: {
          status: "findings",
          verdict: "findings",
          validity: "stale",
          staleReason: "evaluated-commit-mismatch",
          invalidatedByCommit: reworkCommit,
        },
      });
      expect(response.body.steps[0].visualReview.captures[0]).toMatchObject({
        evidenceId: oldEvidence.id,
        checksum: oldChecksum,
        evaluatedCommit: reviewedCommit,
      });
      expect(response.body.steps[1]).toMatchObject({
        kind: "rework",
        runId: reworkRunId,
        status: "completed",
        commitSha: reworkCommit,
        visualCaptureContract: captureContract,
      });
      expect(response.body.steps[1].captures).toHaveLength(1);
      expect(response.body.steps[1].captures[0]).toMatchObject({
        id: newEvidence.id,
        runId: reworkRunId,
        evaluatedCommit: reworkCommit,
        checksum: newChecksum,
      });
      expect(response.body.steps[2]).toMatchObject({
        kind: "capture",
        id: newEvidence.id,
        evidenceId: newEvidence.id,
        runId: reworkRunId,
        scenario,
        device,
        format: "image/png",
        width: 640,
        height: 480,
        checksum: newChecksum,
        baseRef,
        baseCommit,
        evaluatedCommit: reworkCommit,
        role: "original",
      });
      expect(response.body.steps[3]).toMatchObject({
        kind: "review",
        runId: nextReviewRunId,
        sourceRunId: reworkRunId,
        verdict: "approved",
        visualReview: {
          status: "approved",
          verdict: "approved",
          validity: "current",
          references: [{ referenceId: referenceView.referenceId, referenceVersion: 1 }],
        },
      });
      expect(response.body.steps[3].visualReview.captures[0]).toMatchObject({
        evidenceId: newEvidence.id,
        checksum: newChecksum,
        evaluatedCommit: reworkCommit,
      });
    }

    const detail = await request(handler, `/api/runs/${rootRunId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.lineage.steps.map((step: { kind: string }) => step.kind)).toEqual([
      "review",
      "rework",
      "capture",
      "review",
    ]);

    const rework = await request(handler, `/api/runs/${rootRunId}/rework`);
    expect(rework.status).toBe(200);
    expect(rework.body.captures).toHaveLength(1);
    expect(rework.body.captures[0]).toMatchObject({
      id: newEvidence.id,
      checksum: newChecksum,
      evaluatedCommit: reworkCommit,
    });
    expect(rework.body.visualCaptureContract).toEqual(captureContract);
    expect(rework.body.lineage.steps).toHaveLength(4);
  });
});
