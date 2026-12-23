import { describe, expect, test } from "bun:test";
import type {
  VisualReviewFinding,
  VisualReviewReference,
} from "@software-factory/core";
import type {
  ApprovedReferenceRecord,
  FactoryStore,
  RunRecord,
  RunReviewRecord,
  RunVisualReviewRecord,
  VisualEvidenceRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const sourceRunId = "22222222-2222-4222-8222-222222222222";
const reviewRunId = "11111111-1111-4111-8111-111111111111";
const projectId = "fixture";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);

const scenario = "checkout com carrinho válido";
const device = {
  name: "desktop-chrome",
  viewportWidth: 1440,
  viewportHeight: 900,
  pixelRatio: 1,
};

const captureContract = {
  version: 1 as const,
  kind: "visual-capture-contract" as const,
  scenarios: [
    {
      scenario,
      device,
      steps: ["abrir catálogo", "adicionar item"],
      expectedResult: "resumo do pedido visível",
    },
  ],
};

const evidence: VisualEvidenceRecord = {
  id: "55555555-2222-4333-8444-555555555555",
  projectId,
  createdAt: "2026-12-18T12:00:01.000Z",
  version: 1,
  runId: sourceRunId,
  baseRef,
  baseCommit,
  evaluatedCommit,
  scenario,
  steps: ["abrir catálogo", "adicionar item"],
  expectedResult: "resumo do pedido visível",
  observedResult: "resumo visível",
  device,
  format: "image/png",
  width: 640,
  height: 480,
  bytes: 1234,
  checksum: "c".repeat(64),
  role: "original",
  derivatives: [],
};

function referenceRecord(
  referenceVersion: number,
  checksum: string,
): ApprovedReferenceRecord {
  return {
    id: `reference-${referenceVersion}`,
    referenceVersion,
    createdAt: `2026-12-18T12:0${referenceVersion}:00.000Z`,
    version: 1,
    projectId,
    scenario,
    source: `https://design.exemplo.fixture/v${referenceVersion}`,
    sourceKind: "prototype",
    device,
    format: "image/png",
    width: 640,
    height: 480,
    bytes: 1234,
    checksum,
  };
}

const references = [
  referenceRecord(1, "d".repeat(64)),
  referenceRecord(2, "e".repeat(64)),
];

const referencesView: VisualReviewReference[] = references.map((reference) => ({
  referenceId: reference.id,
  referenceVersion: reference.referenceVersion,
  projectId: reference.projectId,
  scenario: reference.scenario,
  device: reference.device,
  source: reference.source,
  sourceKind: reference.sourceKind,
  format: reference.format,
  width: reference.width,
  height: reference.height,
  checksum: reference.checksum,
}));

const finding: VisualReviewFinding = {
  severity: "high",
  referenceId: "reference-2",
  referenceVersion: 2,
  referenceChecksum: "e".repeat(64),
  device,
  scenario,
  deviation: "botão de pagamento ausente",
  evidence: `captura 640×480 sha256 ${"c".repeat(64)}`,
};

const visualReview: RunVisualReviewRecord = {
  id: "66666666-2222-4333-8444-555555555555",
  reviewRunId,
  sourceRunId,
  projectId,
  status: "findings",
  baseRef,
  baseCommit,
  evaluatedCommit,
  reviewer: {
    runId: reviewRunId,
    runnerId: "review-runner",
    role: "reviewer",
    harness: "opencode",
    agent: "opencode-go/reviewer#low",
  },
  references: referencesView,
  captures: [
    {
      evidenceId: evidence.id,
      runId: sourceRunId,
      scenario,
      device,
      steps: evidence.steps,
      expectedResult: evidence.expectedResult,
      observedResult: evidence.observedResult,
      format: "image/png",
      width: 640,
      height: 480,
      bytes: 1234,
      checksum: "c".repeat(64),
      role: "original",
      baseRef,
      baseCommit,
      evaluatedCommit,
      referenceId: "reference-2",
      referenceVersion: 2,
      referenceChecksum: "e".repeat(64),
    },
  ],
  checks: [],
  verdict: "findings",
  findings: [finding],
  bindingChecksum: "f".repeat(64),
  artifactChecksum: "9".repeat(64),
  rejectionReasons: [],
  failure: null,
  validity: "current",
  staleReason: null,
  staleDetails: {},
  invalidatedAt: null,
  invalidatedByCommit: null,
  createdAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:00:02.000Z",
};

const runReview: RunReviewRecord = {
  id: "33333333-1111-4111-8111-111111111111",
  reviewRunId,
  sourceRunId,
  projectId,
  status: "findings",
  baseRef,
  baseCommit,
  evaluatedCommit,
  diffChecksum: "d".repeat(64),
  sourceContextChecksum: "c".repeat(64),
  sourceDeliveryChecksum: "e".repeat(64),
  reviewer: visualReview.reviewer,
  verdict: "findings",
  findings: [
    {
      severity: "high",
      file: `visual:${scenario}`,
      line: null,
      description: "botão de pagamento ausente",
      evidence: finding.evidence,
    },
  ],
  checks: [],
  evidence: [],
  bindingChecksum: "2".repeat(64),
  artifactChecksum: "4".repeat(64),
  rejectionReasons: [],
  failure: null,
  createdAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:00:02.000Z",
};

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: reviewRunId,
    projectId,
    task: "automated-review",
    ticketRef: "TICKET-88",
    prompt: "review",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "review-runner",
    result: { baseCommit, baseRef },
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

class VisualReviewStore {
  run = makeRun();
  sourceRun = makeRun({
    id: sourceRunId,
    task: "implement",
    assignedRunner: "implement-runner",
    ticketRef: "VISUAL-REVIEW",
    result: { baseCommit, baseRef, commitSha: evaluatedCommit },
    visualCaptureContract: captureContract,
  });
  refs = references;
  linkedReview: RunReviewRecord | null = runReview;
  visual = visualReview;
  evidence = [evidence];

  async getRun(id: string) {
    if (id === this.run.id) return structuredClone(this.run);
    if (id === this.sourceRun.id) return structuredClone(this.sourceRun);
    if (id === sourceRunId) return structuredClone(this.sourceRun);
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
  async getVisualReviewForRun(id: string) {
    if (!this.visual) return null;
    return id === this.visual.reviewRunId || id === this.visual.sourceRunId
      ? structuredClone(this.visual)
      : null;
  }
  async listVisualReviews() {
    return this.visual ? [structuredClone(this.visual)] : [];
  }
  async listRuns() {
    return [structuredClone(this.run), structuredClone(this.sourceRun)];
  }
  async listVisualEvidence(runId?: string) {
    return runId === undefined || runId === sourceRunId
      ? this.evidence.map((item) => structuredClone(item))
      : [];
  }
  async listApprovedReferences(filter: {
    projectId: string;
    scenario?: string;
    deviceName?: string;
    viewportWidth?: number;
    viewportHeight?: number;
  }) {
    return this.refs
      .filter(
        (record) =>
          record.projectId === filter.projectId &&
          (filter.scenario === undefined ||
            record.scenario === filter.scenario) &&
          (filter.deviceName === undefined ||
            record.device.name === filter.deviceName) &&
          (filter.viewportWidth === undefined ||
            record.device.viewportWidth === filter.viewportWidth) &&
          (filter.viewportHeight === undefined ||
            record.device.viewportHeight === filter.viewportHeight),
      )
      .map((record) => structuredClone(record));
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

describe("orchestrator visual review API", () => {
  test("exposes visual review verdict, references, captures and findings by source or review run", async () => {
    const store = new VisualReviewStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const byReview = await request(
      handler,
      `/api/runs/${reviewRunId}/visual-review`,
    );
    expect(byReview.status).toBe(200);
    expect(byReview.body).toMatchObject({
      reviewRunId,
      sourceRunId,
      status: "findings",
      verdict: "findings",
      baseRef,
      baseCommit,
      evaluatedCommit,
      reviewer: { runnerId: "review-runner", agent: "opencode-go/reviewer#low" },
    });
    expect(byReview.body.references[1]).toMatchObject({
      referenceId: "reference-2",
      referenceVersion: 2,
    });
    expect(byReview.body.captures[0]).toMatchObject({
      width: 640,
      height: 480,
      scenario,
      device,
      checksum: "c".repeat(64),
      baseCommit,
      evaluatedCommit,
    });
    expect(byReview.body.findings[0]).toMatchObject({
      severity: "high",
      referenceId: "reference-2",
      referenceVersion: 2,
      device,
      scenario,
      deviation: "botão de pagamento ausente",
    });
    const bySource = await request(
      handler,
      `/api/runs/${sourceRunId}/visual-review`,
    );
    expect(bySource.status).toBe(200);
    expect(bySource.body.reviewRunId).toBe(reviewRunId);

    const detail = await request(handler, `/api/runs/${sourceRunId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.visualReview).toMatchObject({
      reviewRunId,
      status: "findings",
      findings: [{ referenceVersion: 2, scenario }],
    });
    const list = await request(handler, "/api/runs");
    expect(list.status).toBe(200);
    const listed = list.body.find(
      (entry: { id: string }) => entry.id === sourceRunId,
    );
    expect(listed.visualReview).toMatchObject({
      reviewRunId,
      verdict: "findings",
    });
  });

  test("returns the visual review context with latest approved reference versions and persisted captures", async () => {
    const store = new VisualReviewStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const review = await request(handler, `/api/runs/${reviewRunId}/review`);
    expect(review.status).toBe(200);
    expect(review.body.visualReview).toMatchObject({
      reviewRunId,
      status: "findings",
      findings: [{ referenceVersion: 2 }],
    });
    expect(review.body.visualReviewContext).toMatchObject({
      sourceRunId,
      projectId,
      captureContract,
      missingReferences: [],
    });
    expect(review.body.visualReviewContext.references).toHaveLength(1);
    expect(review.body.visualReviewContext.references[0]).toMatchObject({
      referenceId: "reference-2",
      referenceVersion: 2,
    });
    expect(review.body.visualReviewContext.evidence[0]).toMatchObject({
      id: evidence.id,
      width: 640,
      height: 480,
      scenario,
      checksum: "c".repeat(64),
    });

    store.refs = [references[0]!];
    const partial = await request(
      handler,
      `/api/runs/${reviewRunId}/review`,
    );
    expect(partial.body.visualReviewContext.references[0].referenceVersion).toBe(
      1,
    );
    store.refs = [];
    const missing = await request(
      handler,
      `/api/runs/${reviewRunId}/review`,
    );
    expect(missing.body.visualReviewContext.references).toEqual([]);
    expect(missing.body.visualReviewContext.missingReferences).toEqual([
      scenario,
    ]);
  });

  test("returns 404 when the run or visual review does not exist", async () => {
    const store = new VisualReviewStore();
    store.visual = null as unknown as RunVisualReviewRecord;
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const missing = await request(
      handler,
      `/api/runs/${sourceRunId}/visual-review`,
    );
    expect(missing.status).toBe(404);
    const unknown = await request(
      handler,
      `/api/runs/missing/visual-review`,
    );
    expect(unknown.status).toBe(404);
  });
});
