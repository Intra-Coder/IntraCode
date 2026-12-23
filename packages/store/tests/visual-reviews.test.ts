import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { deflateSync } from "node:zlib";
import {
  createApprovedReferenceMetadata,
  createVisualCaptureContract,
  createVisualEvidenceMetadata,
  createVisualReviewArtifact,
  type ReviewIdentity,
  type VisualReviewFinding,
} from "@software-factory/core";
import {
  prepareReworkDecision,
  validateStoredVisualReviewForRun,
} from "../index";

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

const sha256 = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

const projectId = "fixture";
const sourceRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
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
const contract = createVisualCaptureContract({
  version: 1,
  scenarios: [
    {
      scenario,
      device,
      steps: ["abrir catálogo", "adicionar item"],
      expectedResult: "resumo do pedido visível",
    },
  ],
});
const steps = contract.scenarios[0]!.steps;
const expectedResult = contract.scenarios[0]!.expectedResult;

const reviewer: ReviewIdentity = {
  runId: reviewRunId,
  runnerId: "review-runner",
  role: "reviewer",
  harness: "opencode",
  agent: "review/model#low",
};
const producer: ReviewIdentity = {
  runId: sourceRunId,
  runnerId: "implement-runner",
  role: "producer",
  harness: "opencode",
  agent: "producer/model#low",
};

function fixture() {
  const evidenceId = "55555555-2222-4333-8444-555555555555";
  const evidenceBytes = makePng(640, 480, 1);
  const evidenceMetadata = createVisualEvidenceMetadata({
    bytes: evidenceBytes,
    runId: sourceRunId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    scenario,
    steps,
    expectedResult,
    observedResult: "resumo visível",
    device,
  });
  const referenceId = "66666666-2222-4333-8444-555555555555";
  const referenceBytes = makePng(640, 480, 2);
  const referenceMetadata = createApprovedReferenceMetadata({
    bytes: referenceBytes,
    projectId,
    scenario,
    source: "https://design.exemplo.fixture/v1",
    sourceKind: "prototype",
    device,
  });
  const capture = {
    evidenceId,
    runId: sourceRunId,
    scenario,
    device,
    steps,
    expectedResult,
    observedResult: evidenceMetadata.observedResult,
    format: evidenceMetadata.format,
    width: evidenceMetadata.width,
    height: evidenceMetadata.height,
    bytes: evidenceMetadata.bytes,
    checksum: evidenceMetadata.checksum,
    role: "original" as const,
    baseRef,
    baseCommit,
    evaluatedCommit,
    referenceId,
    referenceVersion: 1,
    referenceChecksum: referenceMetadata.checksum,
  };
  const checks = ["format", "dimensions", "checksum", "binding"].map(
    (kind) => ({
      kind: kind as "format" | "dimensions" | "checksum" | "binding",
      scenario,
      device,
      checksum: evidenceMetadata.checksum,
      status: "passed" as const,
      detail: `${kind} ok`,
    }),
  );
  const input = (
    verdict: "approved" | "findings",
    findings: VisualReviewFinding[] = [],
  ) => ({
    sourceRunId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    reviewer,
    references: [
      {
        referenceId,
        referenceVersion: 1,
        projectId,
        scenario,
        device,
        source: referenceMetadata.source,
        sourceKind: referenceMetadata.sourceKind,
        format: referenceMetadata.format,
        width: referenceMetadata.width,
        height: referenceMetadata.height,
        checksum: referenceMetadata.checksum,
      },
    ],
    captures: [capture],
    checks,
    verdict,
    findings,
  });
  const artifact = createVisualReviewArtifact(input("approved"));
  const artifactContent = `${JSON.stringify(artifact, null, 2)}\n`;
  const reviewRow = {
    id: "77777777-2222-4333-8444-555555555555",
    review_run_id: reviewRunId,
    source_run_id: sourceRunId,
    project_id: projectId,
    status: "scheduled",
    base_ref: baseRef,
    base_commit: baseCommit,
    evaluated_commit: evaluatedCommit,
    reviewer: null,
    references_data: [],
    captures: [],
    checks: [],
    verdict: null,
    findings: [],
    binding_checksum: null,
    artifact_checksum: null,
    rejection_reasons: [],
    failure: null,
    validity: "current",
    stale_reason: null,
    stale_details: {},
    invalidated_at: null,
    invalidated_by_commit: null,
    created_at: "2026-12-18T12:00:00.000Z",
    updated_at: "2026-12-18T12:00:00.000Z",
  };
  const evidenceRow = {
    id: evidenceId,
    run_id: sourceRunId,
    project_id: projectId,
    created_at: "2026-12-18T12:00:01.000Z",
    scenario,
    device_name: device.name,
    viewport_width: device.viewportWidth,
    viewport_height: device.viewportHeight,
    format: evidenceMetadata.format,
    width: evidenceMetadata.width,
    height: evidenceMetadata.height,
    bytes: evidenceMetadata.bytes,
    checksum: evidenceMetadata.checksum,
    base_ref: baseRef,
    base_commit: baseCommit,
    evaluated_commit: evaluatedCommit,
    metadata: evidenceMetadata,
    original_bytes: evidenceBytes,
  };
  const referenceRow = {
    id: referenceId,
    project_id: projectId,
    scenario,
    device_name: device.name,
    viewport_width: device.viewportWidth,
    viewport_height: device.viewportHeight,
    reference_version: 1,
    source: referenceMetadata.source,
    source_kind: referenceMetadata.sourceKind,
    format: referenceMetadata.format,
    width: referenceMetadata.width,
    height: referenceMetadata.height,
    bytes: referenceMetadata.bytes,
    checksum: referenceMetadata.checksum,
    metadata: referenceMetadata,
    created_at: "2026-12-18T12:00:00.000Z",
    original_bytes: referenceBytes,
  };
  const reviewRunRow = {
    id: reviewRunId,
    project_id: projectId,
    task: "automated-review",
    assigned_runner: "review-runner",
    attempts: [],
    result: { model: "review/model#low" },
    previous_run_id: null,
    base_ref: baseRef,
    base_commit: baseCommit,
    visual_capture_contract: null,
  };
  const sourceRunRow = {
    id: sourceRunId,
    project_id: projectId,
    task: "implement",
    assigned_runner: "implement-runner",
    attempts: [],
    result: { model: "producer/model#low" },
    previous_run_id: null,
    base_ref: baseRef,
    base_commit: baseCommit,
    visual_capture_contract: contract,
  };
  return {
    input,
    artifact,
    artifactContent,
    reviewRow,
    evidenceRow,
    referenceRow,
    reviewRunRow,
    sourceRunRow,
  };
}

class VisualReviewClient {
  queries: string[] = [];
  constructor(
    private readonly data: ReturnType<typeof fixture>,
    private readonly overrides: {
      evidenceBytes?: unknown;
      referenceBytes?: unknown;
    } = {},
  ) {}
  async query(
    input: string | { text: string; values?: unknown[] },
  ) {
    const text = typeof input === "string" ? input : input.text;
    const sql = text.replace(/\s+/g, " ").trim();
    this.queries.push(sql);
    if (/SELECT \* FROM visual_reviews WHERE review_run_id = \$1 FOR UPDATE/i.test(sql))
      return { rows: [this.data.reviewRow], rowCount: 1 };
    if (/SELECT content, checksum FROM artifacts/i.test(sql)) {
      const content = this.data.artifactContent;
      return {
        rows: [{ content, checksum: sha256(content) }],
        rowCount: 1,
      };
    }
    if (/FROM visual_evidence v/i.test(sql)) {
      return {
        rows: [
          {
            ...this.data.evidenceRow,
            original_bytes:
              this.overrides.evidenceBytes !== undefined
                ? this.overrides.evidenceBytes
                : this.data.evidenceRow.original_bytes,
          },
        ],
        rowCount: 1,
      };
    }
    if (/FROM approved_references r/i.test(sql)) {
      return {
        rows: [
          {
            ...this.data.referenceRow,
            original_bytes:
              this.overrides.referenceBytes !== undefined
                ? this.overrides.referenceBytes
                : this.data.referenceRow.original_bytes,
          },
        ],
        rowCount: 1,
      };
    }
    if (/SELECT \* FROM runs WHERE id = \$1/i.test(sql))
      return { rows: [this.data.sourceRunRow], rowCount: 1 };
    if (/SELECT policy FROM projects WHERE id = \$1/i.test(sql))
      return {
        rows: [{ policy: { autonomy: 4, allowedModels: [], maxReworkAttempts: 2 } }],
        rowCount: 1,
      };
    if (/FROM run_reworks/i.test(sql))
      return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  }
}

async function validate(
  overrides: { evidenceBytes?: unknown; referenceBytes?: unknown } = {},
  producers: ReviewIdentity[] = [producer],
  useApprovedWithAdvisory = false,
) {
  const data = fixture();
  let artifactContent = data.artifactContent;
  let result: Record<string, unknown> = {};
  if (useApprovedWithAdvisory) {
    const artifact = createVisualReviewArtifact(
      data.input("approved", [
        {
          severity: "low",
          referenceId: "66666666-2222-4333-8444-555555555555",
          referenceVersion: 1,
          device,
          scenario,
          deviation: "espaçamento levemente divergente",
          evidence: "captura 640×480",
          referenceChecksum: sha256(makePng(640, 480, 2)),
        },
      ]),
    );
    artifactContent = `${JSON.stringify(artifact, null, 2)}\n`;
    result = {
      visualReview: {
        ...artifact,
        findingsCount: 1,
        sourceRunId,
      },
    };
  }
  const client = new VisualReviewClient(
    { ...data, artifactContent },
    overrides,
  );
  const validation = await validateStoredVisualReviewForRun(
    client as unknown as PoolClient,
    data.reviewRunRow,
    data.sourceRunRow,
    result,
    {
      producers,
      expectedReviewer: {
        runId: reviewRunId,
        runnerId: reviewer.runnerId,
        harness: reviewer.harness,
        agent: reviewer.agent,
      },
    },
  );
  return { validation, client, data };
}

describe("stored visual review validation", () => {
  test("accepts an independent approved review with valid reference and capture bytes", async () => {
    const { validation } = await validate();
    expect(validation.ok).toBe(true);
  });

  test("rejects self-approval by a producer or corrector identity", async () => {
    const { validation } = await validate({}, [
      { ...producer, runId: reviewRunId },
    ]);
    expect(validation.ok).toBe(false);
    if (!validation.ok) {
      expect(validation.reasons).toContain("self-approval");
      expect(validation.reasons).toContain("identity-not-independent");
    }
  });

  test("rejects missing or corrupt reference bytes", async () => {
    const missing = await validate({ referenceBytes: null });
    expect(missing.validation.ok).toBe(false);
    if (!missing.validation.ok) {
      expect(missing.validation.reasons).toContain("missing-image");
      expect(missing.validation.reasons).toContain("reference-mismatch");
    }
    const corrupt = await validate({
      referenceBytes: makePng(640, 480, 9),
    });
    expect(corrupt.validation.ok).toBe(false);
    if (!corrupt.validation.ok)
      expect(corrupt.validation.reasons).toContain("checksum-mismatch");
  });

  test("rejects invalid persisted capture bytes", async () => {
    const { validation } = await validate({
      evidenceBytes: makePng(640, 480, 8),
    });
    expect(validation.ok).toBe(false);
    if (!validation.ok) {
      expect(validation.reasons).toContain("checksum-mismatch");
      expect(validation.reasons).toContain("invalid-capture");
    }
  });

  test("approved review with non-blocking advisory findings does not schedule Rework", async () => {
    const { validation, client, data } = await validate(
      {},
      [producer],
      true,
    );
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(validation.summary.verdict).toBe("approved");
    expect(validation.summary.findingsCount).toBe(1);
    const visualReviewValidation = {
      ok: true as const,
      record: validation.record,
      artifact: validation.artifact,
      summary: validation.summary,
      artifactChecksum: validation.artifactChecksum,
      producers: validation.producers,
    };
    const reviewValidation = {
      ok: true as const,
      review: {
        id: "88888888-2222-4333-8444-555555555555",
        reviewRunId,
        sourceRunId,
        projectId,
        status: "approved" as const,
        baseRef,
        baseCommit,
        evaluatedCommit,
        diffChecksum: "d".repeat(64),
        sourceContextChecksum: "e".repeat(64),
        sourceDeliveryChecksum: "f".repeat(64),
        reviewer,
        verdict: "approved" as const,
        findings: [],
        checks: [],
        evidence: [],
        bindingChecksum: "1".repeat(64),
        artifactChecksum: "2".repeat(64),
        rejectionReasons: [],
        failure: null,
        createdAt: "2026-12-18T12:00:00.000Z",
        updatedAt: "2026-12-18T12:00:00.000Z",
      },
      artifact: {
        version: 1 as const,
        sourceRunId,
        baseRef,
        baseCommit,
        evaluatedCommit,
        diff: "",
        diffChecksum: "d".repeat(64),
        checks: [],
        evidence: [],
        reviewer,
        verdict: "approved" as const,
        findings: [],
        bindingChecksum: "1".repeat(64),
      },
      summary: {
        version: 1 as const,
        sourceRunId,
        baseRef,
        baseCommit,
        evaluatedCommit,
        diffChecksum: "d".repeat(64),
        checks: [],
        evidence: [],
        reviewer,
        verdict: "approved" as const,
        findingsCount: 0,
        findings: [],
        bindingChecksum: "1".repeat(64),
      },
      artifactChecksum: "2".repeat(64),
      sourceRunId,
      sourceContextChecksum: "e".repeat(64),
      sourceDeliveryChecksum: "f".repeat(64),
      producers: [producer],
      visualReview: visualReviewValidation,
    };
    const decision = await prepareReworkDecision(
      client as unknown as PoolClient,
      { id: reviewRunId, project_id: projectId },
      reviewValidation as never,
    );
    expect(decision.action).toBe("none");
    expect(data.sourceRunRow.id).toBe(sourceRunId);
  });
});
