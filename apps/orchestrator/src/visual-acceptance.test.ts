import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import {
  createVisualCaptureContract,
  createVisualEvidenceMetadata,
  type VisualEvidenceMetadata,
} from "@software-factory/core";
import type {
  ApprovedReferenceRecord,
  FactoryStore,
  ProjectBaseObservationResult,
  ProjectBaseSnapshot,
  ProjectRecord,
  ProofRecord,
  RunRecord,
  RunReviewRecord,
  RunVisualReviewRecord,
  VisualEvidenceOriginalRecord,
  VisualEvidenceRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const sourceRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
const projectId = "fixture";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const advancedCommit = "c".repeat(40);
const scenario = "checkout com carrinho válido";
const device = {
  name: "desktop-chrome",
  viewportWidth: 1440,
  viewportHeight: 900,
  pixelRatio: 1,
};
const steps = ["abrir catálogo", "adicionar item", "abrir checkout"];
const expectedResult = "resumo do pedido visível";
const observedResult = "resumo visível";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function makePng(width: number, height: number, variant = 0): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1)
    raw[row * (width * 4 + 1) + 1] = (row + variant) % 256;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const bytes = makePng(640, 480, 3);
const checksum = createHash("sha256").update(bytes).digest("hex");
const referenceBytesOne = makePng(640, 480, 41);
const referenceBytesTwo = makePng(640, 480, 42);
const captureContract = createVisualCaptureContract({
  version: 1,
  scenarios: [{ scenario, device, steps, expectedResult }],
});
const evidenceMetadata = createVisualEvidenceMetadata({
  bytes,
  runId: sourceRunId,
  baseRef,
  baseCommit,
  evaluatedCommit,
  scenario,
  steps,
  expectedResult,
  observedResult,
  device,
});

const evidenceRecord: VisualEvidenceRecord = {
  id: "55555555-2222-4333-8444-555555555555",
  projectId,
  createdAt: "2026-12-18T12:00:01.000Z",
  ...evidenceMetadata,
};

const referenceOne: ApprovedReferenceRecord = {
  id: "reference-1",
  referenceVersion: 1,
  createdAt: "2026-12-18T12:00:00.000Z",
  version: 1,
  projectId,
  scenario,
  source: "https://design.exemplo.fixture/v1",
  sourceKind: "prototype",
  device,
  format: "image/png",
  width: 640,
  height: 480,
  bytes: referenceBytesOne.byteLength,
  checksum: createHash("sha256").update(referenceBytesOne).digest("hex"),
};
const referenceTwo: ApprovedReferenceRecord = {
  ...referenceOne,
  id: "reference-2",
  referenceVersion: 2,
  createdAt: "2026-12-18T12:01:00.000Z",
  source: "https://design.exemplo.fixture/v2",
  bytes: referenceBytesTwo.byteLength,
  checksum: createHash("sha256").update(referenceBytesTwo).digest("hex"),
};

function referenceView(reference: ApprovedReferenceRecord) {
  return {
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
  };
}

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: sourceRunId,
    projectId,
    task: "implement",
    ticketRef: "TICKET-92",
    prompt: "interface",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "producer-runner",
    result: {
      baseRef,
      baseCommit,
      model: "producer/model#low",
      codeDelivery: { commitSha: evaluatedCommit },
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
    visualCaptureContract: captureContract,
    ...overrides,
  };
}

const sourceRun = makeRun();
const reviewRun = makeRun({
  id: reviewRunId,
  task: "automated-review",
  assignedRunner: "review-runner",
  result: {
    baseRef,
    baseCommit,
    commitSha: evaluatedCommit,
    model: "review/model#low",
  },
  visualCaptureContract: null,
});

const proof = (
  runId: string,
  kind: ProofRecord["kind"],
): ProofRecord => ({
  id: `${kind}-${runId}`,
  runId,
  projectId,
  kind,
  baseRef,
  baseCommit,
  evaluatedCommit,
  evidence: [{ kind: "run-summary", checksum: "1".repeat(64) }],
  validity: "current",
  staleReason: null,
  staleDetails: {},
  invalidatedAt: null,
  invalidatedByCommit: null,
  createdAt: "2026-12-18T12:00:02.000Z",
  updatedAt: "2026-12-18T12:00:02.000Z",
});

const runReview: RunReviewRecord = {
  id: "33333333-1111-4111-8111-111111111111",
  reviewRunId,
  sourceRunId,
  projectId,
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
  checks: [],
  evidence: [],
  bindingChecksum: "2".repeat(64),
  artifactChecksum: "3".repeat(64),
  rejectionReasons: [],
  failure: null,
  createdAt: "2026-12-18T12:00:02.000Z",
  updatedAt: "2026-12-18T12:00:02.000Z",
};

function makeVisualReview(
  overrides: Partial<RunVisualReviewRecord> = {},
): RunVisualReviewRecord {
  return {
    id: "66666666-2222-4333-8444-555555555555",
    reviewRunId,
    sourceRunId,
    projectId,
    status: "approved",
    baseRef,
    baseCommit,
    evaluatedCommit,
    reviewer: runReview.reviewer,
    references: [referenceView(referenceOne)],
    captures: [
      {
        evidenceId: evidenceRecord.id,
        runId: sourceRunId,
        scenario,
        device,
        steps,
        expectedResult,
        observedResult,
        format: "image/png",
        width: 640,
        height: 480,
        bytes: bytes.byteLength,
        checksum,
        role: "original",
        baseRef,
        baseCommit,
        evaluatedCommit,
        referenceId: referenceOne.id,
        referenceVersion: referenceOne.referenceVersion,
        referenceChecksum: referenceOne.checksum,
      },
    ],
    checks: ["format", "dimensions", "checksum", "binding"].map((kind) => ({
      kind: kind as "format" | "dimensions" | "checksum" | "binding",
      scenario,
      device,
      checksum,
      status: "passed" as const,
      detail: "ok",
    })),
    verdict: "approved",
    findings: [],
    bindingChecksum: "4".repeat(64),
    artifactChecksum: "5".repeat(64),
    rejectionReasons: [],
    failure: null,
    validity: "current",
    staleReason: null,
    staleDetails: {},
    invalidatedAt: null,
    invalidatedByCommit: null,
    createdAt: "2026-12-18T12:00:00.000Z",
    updatedAt: "2026-12-18T12:00:03.000Z",
    ...overrides,
  };
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: projectId,
    name: "Fixture",
    repoPath: "/repo",
    gitRemote: "/remote.git",
    baseBranch: "dev",
    policy: { autonomy: 4, allowedModels: ["producer/model#low"] },
    github: { repository: "acme/app" },
    baseSnapshot: {
      ref: baseRef,
      commit: baseCommit,
      observedAt: "2026-12-18T12:00:00.000Z",
    },
    createdAt: "2026-12-18T12:00:00.000Z",
    ...overrides,
  };
}

class VisualAcceptanceStore {
  runs = new Map<string, RunRecord>([
    [sourceRun.id, structuredClone(sourceRun)],
    [reviewRun.id, structuredClone(reviewRun)],
  ]);
  project = makeProject();
  proofs: ProofRecord[] = [
    proof(sourceRunId, "delivery"),
    proof(sourceRunId, "verification"),
    proof(reviewRunId, "review"),
  ];
  review: RunReviewRecord = runReview;
  visualReview: RunVisualReviewRecord | null = makeVisualReview();
  references: ApprovedReferenceRecord[] = [referenceOne];
  evidence: VisualEvidenceRecord[] = [evidenceRecord];
  evidenceBytes: Map<string, Uint8Array> = new Map([
    [evidenceRecord.id, bytes],
  ]);
  referenceBytes: Map<string, Uint8Array> = new Map([
    [referenceOne.id, referenceBytesOne],
    [referenceTwo.id, referenceBytesTwo],
  ]);
  evidenceOriginalCalls = 0;
  referenceOriginalCalls = 0;
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
  }> = [];

  async getRun(id: string) {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }
  async listRuns() {
    return [...this.runs.values()].map((run) => structuredClone(run));
  }
  async getProject(id: string) {
    return id === this.project.id ? structuredClone(this.project) : null;
  }
  async listProjects() {
    return [structuredClone(this.project)];
  }
  async listRunProofs(runId: string) {
    return structuredClone(
      this.proofs.filter((entry) => entry.runId === runId),
    );
  }
  async listProofs() {
    return structuredClone(this.proofs);
  }
  async listRunReviews() {
    return [structuredClone(this.review)];
  }
  async getRunReviewForRun(id: string) {
    return id === this.review.reviewRunId || id === this.review.sourceRunId
      ? structuredClone(this.review)
      : null;
  }
  async listRunReworks() {
    return [];
  }
  async getRunReworkForRun() {
    return null;
  }
  async getRunPublication() {
    return null;
  }
  async listRunPublications() {
    return [];
  }
  async listVisualReviews() {
    return this.visualReview ? [structuredClone(this.visualReview)] : [];
  }
  async getVisualReviewForRun(id: string) {
    return this.visualReview &&
      (this.visualReview.reviewRunId === id ||
        this.visualReview.sourceRunId === id)
      ? structuredClone(this.visualReview)
      : null;
  }
  async listVisualEvidence(runId?: string) {
    return runId === undefined || runId === sourceRunId
      ? this.evidence.map((entry) => structuredClone(entry))
      : [];
  }
  async getVisualEvidenceOriginal(
    runId: string,
    evidenceId: string,
  ): Promise<VisualEvidenceOriginalRecord | null> {
    this.evidenceOriginalCalls += 1;
    const record = this.evidence.find(
      (entry) => entry.runId === runId && entry.id === evidenceId,
    );
    const originalBytes = this.evidenceBytes.get(evidenceId);
    if (!record || !originalBytes) return null;
    return {
      record: structuredClone(record),
      bytes: Buffer.from(originalBytes),
    };
  }
  async listApprovedReferences(filter: {
    projectId: string;
    scenario?: string;
    deviceName?: string;
    viewportWidth?: number;
    viewportHeight?: number;
  }) {
    return this.references
      .filter(
        (reference) =>
          reference.projectId === filter.projectId &&
          (filter.scenario === undefined ||
            reference.scenario === filter.scenario) &&
          (filter.deviceName === undefined ||
            reference.device.name === filter.deviceName) &&
          (filter.viewportWidth === undefined ||
            reference.device.viewportWidth === filter.viewportWidth) &&
          (filter.viewportHeight === undefined ||
            reference.device.viewportHeight === filter.viewportHeight),
      )
      .map((reference) => structuredClone(reference));
  }
  async getApprovedReferenceOriginal(referenceId: string) {
    this.referenceOriginalCalls += 1;
    const record = this.references.find(
      (reference) => reference.id === referenceId,
    );
    const original = this.referenceBytes.get(referenceId);
    if (!record || !original) return null;
    return {
      record: structuredClone(record),
      bytes: Buffer.from(original),
    };
  }
  async observeProjectBase(input: {
    projectId: string;
    ref: string;
    commit: string;
  }): Promise<ProjectBaseObservationResult | null> {
    if (input.projectId !== this.project.id) return null;
    const previous = this.project.baseSnapshot ?? null;
    const base: ProjectBaseSnapshot = {
      ref: input.ref,
      commit: input.commit,
      observedAt: "2026-12-18T12:00:05.000Z",
    };
    this.project = { ...this.project, baseSnapshot: base };
    return {
      projectId: input.projectId,
      base,
      previousBase: previous
        ? { ref: previous.ref, commit: previous.commit }
        : null,
      changed:
        !previous ||
        previous.ref !== input.ref ||
        previous.commit !== input.commit,
      invalidated: [],
    };
  }
  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
  ) {
    this.events.push({ runId, type, data });
  }
  async getEvents(id?: string) {
    return this.events
      .filter((event) => id === undefined || event.runId === id)
      .map((event, index) => ({
        id: String(index + 1),
        runId: event.runId,
        type: event.type,
        data: event.data,
        createdAt: "2026-12-18T12:00:05.000Z",
      }));
  }
  async listArtifacts() {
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
      projects: [structuredClone(this.project)],
      runners: [],
      recentRuns: [...this.runs.values()].map((run) => ({
        ...structuredClone(run),
        proofs: structuredClone(
          this.proofs.filter((entry) => entry.runId === run.id),
        ),
      })),
      recentTriggers: [],
      proofs: structuredClone(this.proofs),
    };
  }
  async listRunners() {
    return [];
  }
  async getReconciliationState() {
    return null;
  }
  async listCapacityReservations() {
    return [];
  }
  async listOffers() {
    return [];
  }
  async getTrigger() {
    return null;
  }
  async getSlice() {
    return null;
  }
  async listSlices() {
    return [];
  }
  async getDecompositionPublication() {
    return null;
  }
  async reconcile() {
    return { changed: false };
  }
  async listRunQueues() {
    return [];
  }
  async listQueueRegimes() {
    return [];
  }
}

function handlerFor(store: VisualAcceptanceStore) {
  return createOrchestratorFetch(store as unknown as FactoryStore, {}, {
    observeBase: async () =>
      store.project.baseSnapshot
        ? {
            ref: store.project.baseSnapshot.ref,
            commit: store.project.baseSnapshot.commit,
          }
        : null,
  });
}

async function request(
  handler: (request: Request) => Promise<Response>,
  method: "GET" | "POST",
  pathname: string,
  body?: unknown,
) {
  const response = await handler(
    new Request(`http://127.0.0.1:4310${pathname}`, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    }),
  );
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

describe("interface acceptance gate and visual review obsolescence API", () => {
  test("accepts an interface delivery with a current approved visual review, valid captures and covered scenarios", async () => {
    const store = new VisualAcceptanceStore();
    const handler = handlerFor(store);
    const envelope = await request(
      handler,
      "GET",
      `/api/runs/${sourceRunId}/proofs`,
    );
    expect(envelope.status).toBe(200);
    expect(envelope.body.acceptance).toMatchObject({
      allowed: true,
      state: "delivery-accepted",
      stateLabel: "Entrega aceita",
      visualReview: {
        required: true,
        allowed: true,
        validity: "current",
        staleReason: null,
        reviewRunId,
        verdict: "approved",
        missingScenarios: [],
      },
    });
    const accepted = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/acceptance`,
      {},
    );
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({
      accepted: true,
      state: "delivery-accepted",
      visualReview: {
        required: true,
        allowed: true,
        validity: "current",
      },
    });
    const granted = store.events.find(
      (event) => event.type === "acceptance.granted",
    );
    expect(granted?.data.visualReview).toMatchObject({
      required: true,
      allowed: true,
      validity: "current",
    });

    const detail = await request(handler, "GET", `/api/runs/${sourceRunId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.acceptance.visualReview).toMatchObject({
      allowed: true,
      validity: "current",
    });
    expect(detail.body.visualReview).toMatchObject({
      validity: "current",
      staleReason: null,
    });
    const list = await request(handler, "GET", "/api/runs");
    expect(list.status).toBe(200);
    const listed = list.body.find(
      (entry: { id: string }) => entry.id === sourceRunId,
    );
    expect(listed.acceptance.visualReview.allowed).toBe(true);
    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    const recent = status.body.recentRuns.find(
      (entry: { id: string }) => entry.id === sourceRunId,
    );
    expect(recent.acceptance.visualReview.allowed).toBe(true);
  });

  test("blocks acceptance when the visual review is missing, has findings, is stale by base or by reference version", async () => {
    const missing = new VisualAcceptanceStore();
    missing.visualReview = null;
    const missingResponse = await request(
      handlerFor(missing),
      "POST",
      `/api/runs/${sourceRunId}/acceptance`,
      {},
    );
    expect(missingResponse.status).toBe(409);
    expect(missingResponse.body.accepted).toBe(false);
    expect(missingResponse.body.state).toBe("delivery-persisted");
    expect(missingResponse.body.reasons).toContain("missing-visual-review");
    expect(missingResponse.body.visualReview).toMatchObject({
      allowed: false,
      reasons: ["missing-visual-review"],
    });

    const findings = new VisualAcceptanceStore();
    findings.visualReview = makeVisualReview({
      status: "findings",
      verdict: "findings",
      findings: [
        {
          severity: "high",
          referenceId: referenceOne.id,
          referenceVersion: referenceOne.referenceVersion,
          referenceChecksum: referenceOne.checksum,
          device,
          scenario,
          deviation: "botão ausente",
          evidence: "captura",
        },
      ],
    });
    const findingsResponse = await request(
      handlerFor(findings),
      "POST",
      `/api/runs/${sourceRunId}/acceptance`,
      {},
    );
    expect(findingsResponse.status).toBe(409);
    expect(findingsResponse.body.requiredAction).toBe("rework");
    expect(findingsResponse.body.reasons).toContain(
      "visual-review-not-approved",
    );

    const staleReference = new VisualAcceptanceStore();
    staleReference.references = [referenceOne, referenceTwo];
    const staleReferenceResponse = await request(
      handlerFor(staleReference),
      "POST",
      `/api/runs/${sourceRunId}/acceptance`,
      {},
    );
    expect(staleReferenceResponse.status).toBe(409);
    expect(staleReferenceResponse.body.reasons).toContain(
      "visual-review-stale",
    );
    expect(staleReferenceResponse.body.visualReview).toMatchObject({
      validity: "stale",
      staleReason: "reference-version-changed",
      staleReasons: ["reference-version-changed"],
    });
    expect(staleReferenceResponse.body.requiredAction).toBe("rework");

    const staleBase = new VisualAcceptanceStore();
    staleBase.project = makeProject({
      baseSnapshot: {
        ref: baseRef,
        commit: advancedCommit,
        observedAt: "2026-12-18T12:00:05.000Z",
      },
    });
    staleBase.proofs = staleBase.proofs.map((entry) => ({
      ...entry,
      baseCommit,
    }));
    const staleBaseResponse = await request(
      handlerFor(staleBase),
      "POST",
      `/api/runs/${sourceRunId}/acceptance`,
      {},
    );
    expect(staleBaseResponse.status).toBe(409);
    expect(staleBaseResponse.body.reasons).toContain("visual-review-stale");
    expect(staleBaseResponse.body.visualReview).toMatchObject({
      validity: "stale",
      staleReason: "base-advanced",
    });
    const refused = staleBase.events.find(
      (event) => event.type === "acceptance.refused",
    );
    expect(refused?.data.visualReview).toMatchObject({
      validity: "stale",
      staleReason: "base-advanced",
    });
  });

  test("refuses missing or corrupt reference bytes while list/status summaries avoid rereading original bytes", async () => {
    const missing = new VisualAcceptanceStore();
    missing.referenceBytes.delete(referenceOne.id);
    const missingResponse = await request(
      handlerFor(missing),
      "POST",
      `/api/runs/${sourceRunId}/acceptance`,
      {},
    );
    expect(missingResponse.status).toBe(409);
    expect(missingResponse.body.reasons).toContain(
      "visual-review-reference-mismatch",
    );
    expect(missingResponse.body.visualReview.issues).toContain("missing-image");

    const corrupt = new VisualAcceptanceStore();
    corrupt.referenceBytes.set(referenceOne.id, makePng(640, 480, 77));
    const corruptResponse = await request(
      handlerFor(corrupt),
      "POST",
      `/api/runs/${sourceRunId}/acceptance`,
      {},
    );
    expect(corruptResponse.status).toBe(409);
    expect(corruptResponse.body.reasons).toContain(
      "visual-review-reference-mismatch",
    );
    expect(corruptResponse.body.visualReview.issues).toContain(
      "checksum-mismatch",
    );

    const store = new VisualAcceptanceStore();
    const handler = handlerFor(store);
    const list = await request(handler, "GET", "/api/runs");
    expect(list.status).toBe(200);
    expect(
      list.body.find((entry: { id: string }) => entry.id === sourceRunId)
        .acceptance.visualReview.allowed,
    ).toBe(true);
    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(
      status.body.recentRuns.find(
        (entry: { id: string }) => entry.id === sourceRunId,
      ).acceptance.visualReview.allowed,
    ).toBe(true);
    expect(store.evidenceOriginalCalls).toBe(0);
    expect(store.referenceOriginalCalls).toBe(0);
    const detail = await request(handler, "GET", `/api/runs/${sourceRunId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.acceptance.visualReview.allowed).toBe(true);
    expect(store.evidenceOriginalCalls).toBe(1);
    expect(store.referenceOriginalCalls).toBe(1);
  });

  test("blocks acceptance when capture bytes are missing or invalid", async () => {
    const missingImage = new VisualAcceptanceStore();
    missingImage.evidenceBytes.clear();
    const missingResponse = await request(
      handlerFor(missingImage),
      "POST",
      `/api/runs/${sourceRunId}/acceptance`,
      {},
    );
    expect(missingResponse.status).toBe(409);
    expect(missingResponse.body.reasons).toContain(
      "visual-review-captures-invalid",
    );
    expect(missingResponse.body.visualReview.issues).toContain(
      "missing-image",
    );

    const wrongChecksum = new VisualAcceptanceStore();
    wrongChecksum.evidenceBytes.set(
      evidenceRecord.id,
      makePng(640, 480, 9),
    );
    const wrongResponse = await request(
      handlerFor(wrongChecksum),
      "POST",
      `/api/runs/${sourceRunId}/acceptance`,
      {},
    );
    expect(wrongResponse.status).toBe(409);
    expect(wrongResponse.body.reasons).toContain(
      "visual-review-captures-invalid",
    );
    expect(wrongResponse.body.visualReview.issues).toContain(
      "checksum-mismatch",
    );
  });
});
