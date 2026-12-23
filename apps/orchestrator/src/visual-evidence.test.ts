import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import {
  VISUAL_EVIDENCE_THUMBNAIL_KIND,
  VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT,
  VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH,
  createCodeDeliveryContract,
  createVisualEvidenceMetadata,
  inspectImageBytes,
  validateVisualEvidenceThumbnail,
  type VisualEvidenceMetadata,
  type VisualEvidenceThumbnailMetadata,
} from "@software-factory/core";
import type {
  FactoryStore,
  RunRecord,
  VisualEvidenceRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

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

function makePng(width: number, height: number): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1)
    raw[row * (width * 4 + 1) + 1] = row % 256;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const runId = "11111111-2222-4333-8444-555555555555";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const runnerId = "visual-runner";

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: runId,
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-84",
    prompt: "implement interface",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: runnerId,
    result: {
      baseRef,
      baseCommit,
      commitSha: evaluatedCommit,
      model: "producer/model#low",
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
    finishedAt: null,
    previousRunId: null,
    lineageKind: null,
    baseSnapshot: { ref: baseRef, commit: baseCommit },
    ...overrides,
  };
}

function validMetadata(
  bytes: Uint8Array,
  overrides: Partial<VisualEvidenceMetadata> = {},
): VisualEvidenceMetadata {
  return {
    ...createVisualEvidenceMetadata({
      bytes,
      runId,
      baseRef,
      baseCommit,
      evaluatedCommit,
      scenario: "checkout com carrinho",
      steps: ["abrir catálogo", "adicionar item", "abrir checkout"],
      expectedResult: "resumo do pedido visível",
      observedResult: "resumo do pedido renderizado",
      device: {
        name: "desktop-chrome",
        viewportWidth: 1440,
        viewportHeight: 900,
        pixelRatio: 1,
      },
    }),
    ...overrides,
  };
}

class VisualEvidenceApiStore {
  run: RunRecord;
  records: VisualEvidenceRecord[] = [];
  originals = new Map<string, Buffer>();
  derivatives: Array<
    VisualEvidenceThumbnailMetadata & {
      id: string;
      evidenceId: string;
      runId: string;
      projectId: string;
      createdAt: string;
    }
  > = [];
  derivativeBytes = new Map<string, Buffer>();
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  fencingAllowed = true;
  codeDelivery: { runId: string; content: string; checksum: string } | null =
    null;
  recordCalls: Array<{
    runId: string;
    runnerId: string;
    fencingToken: number;
    metadata: VisualEvidenceMetadata;
    bytes: Buffer;
  }> = [];

  async recover(runId: string, kind: string) {
    if (
      kind !== "code-delivery" ||
      !this.codeDelivery ||
      this.codeDelivery.runId !== runId
    )
      return undefined;
    return {
      content: this.codeDelivery.content,
      checksum: this.codeDelivery.checksum,
    };
  }

  constructor(run: RunRecord = makeRun()) {
    this.run = run;
  }

  async getRun(id: string) {
    return id === this.run.id ? structuredClone(this.run) : null;
  }

  async listRuns() {
    return [structuredClone(this.run)];
  }

  async verifyFencingToken(
    id: string,
    presentedToken: unknown,
    options: { operation: string; runnerId?: string | null },
  ) {
    if (!this.fencingAllowed)
      return {
        ok: false as const,
        status: 409 as const,
        error: "stale fencing token",
        reason: "stale-token" as const,
        currentFencingToken: 2,
        currentRunnerId: this.run.assignedRunner,
      };
    if (id !== this.run.id)
      return { ok: false as const, status: 404 as const, error: "run not found" };
    return {
      ok: true as const,
      run: structuredClone(this.run),
      fencingToken: typeof presentedToken === "number" ? presentedToken : 0,
    };
  }

  async recordVisualEvidence(input: {
    runId: string;
    runnerId: string;
    fencingToken: number;
    metadata: VisualEvidenceMetadata;
    bytes: Uint8Array;
  }) {
    this.recordCalls.push({
      ...input,
      bytes: Buffer.from(input.bytes),
    });
    const record: VisualEvidenceRecord = {
      id: crypto.randomUUID(),
      projectId: this.run.projectId,
      createdAt: new Date().toISOString(),
      ...input.metadata,
    };
    this.records.push(structuredClone(record));
    this.originals.set(record.id, Buffer.from(input.bytes));
    return structuredClone(record);
  }

  private attachDerivatives(record: VisualEvidenceRecord) {
    return {
      ...structuredClone(record),
      derivatives: this.derivatives
        .filter((entry) => entry.evidenceId === record.id)
        .map((entry) => structuredClone(entry)),
    };
  }

  async listVisualEvidence(forRunId?: string) {
    return this.records
      .filter((record) => !forRunId || record.runId === forRunId)
      .map((record) => this.attachDerivatives(record));
  }

  async getVisualEvidence(forRunId: string, evidenceId: string) {
    const record = this.records.find(
      (entry) => entry.runId === forRunId && entry.id === evidenceId,
    );
    return record ? this.attachDerivatives(record) : null;
  }

  async getVisualEvidenceOriginal(forRunId: string, evidenceId: string) {
    const record = this.records.find(
      (entry) => entry.runId === forRunId && entry.id === evidenceId,
    );
    const bytes = this.originals.get(evidenceId);
    if (!record || !bytes) return null;
    return { record: structuredClone(record), bytes: Buffer.from(bytes) };
  }

  async recordVisualEvidenceDerivative(input: {
    runId: string;
    evidenceId: string;
    metadata: VisualEvidenceThumbnailMetadata;
    bytes: Uint8Array;
  }) {
    const original = this.records.find(
      (entry) =>
        entry.runId === input.runId && entry.id === input.evidenceId,
    );
    if (!original)
      throw Object.assign(
        new Error("visual evidence not found"),
        { code: "visual-evidence-derivative-rejected" },
      );
    const validation = validateVisualEvidenceThumbnail(
      { metadata: input.metadata, bytes: input.bytes },
      { expected: { derivedFrom: original.checksum } },
    );
    if (!validation.ok)
      throw Object.assign(new Error(validation.error), {
        code: "visual-evidence-derivative-rejected",
      });
    const existing = this.derivatives.find(
      (entry) =>
        entry.evidenceId === input.evidenceId &&
        entry.kind === validation.metadata.kind,
    );
    if (existing) return structuredClone(existing);
    const record = {
      id: crypto.randomUUID(),
      evidenceId: input.evidenceId,
      runId: input.runId,
      projectId: original.projectId,
      createdAt: new Date().toISOString(),
      ...validation.metadata,
    };
    this.derivatives.push(structuredClone(record));
    this.derivativeBytes.set(record.id, Buffer.from(input.bytes));
    await this.addEvent(input.runId, "visual-evidence.derived", {
      evidenceId: input.evidenceId,
      derivativeId: record.id,
      kind: record.kind,
      role: record.role,
      original: record.original,
      derivedFrom: record.derivedFrom,
      format: record.format,
      width: record.width,
      height: record.height,
      bytes: record.bytes,
      checksum: record.checksum,
    });
    return structuredClone(record);
  }

  async getVisualEvidenceDerivativeContent(
    runId: string,
    evidenceId: string,
    kind: string,
  ) {
    const record = this.derivatives.find(
      (entry) =>
        entry.runId === runId &&
        entry.evidenceId === evidenceId &&
        entry.kind === kind,
    );
    const bytes = record ? this.derivativeBytes.get(record.id) : undefined;
    if (!record || !bytes) return null;
    return { record: structuredClone(record), bytes: Buffer.from(bytes) };
  }

  async addEvent(
    id: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ) {
    this.events.push({ runId: id, type, data, idempotencyKey });
  }
}

function createHandler(
  store: VisualEvidenceApiStore,
  env: Record<string, string | undefined> = {},
) {
  return createOrchestratorFetch(store as unknown as FactoryStore, env);
}

async function postEvidence(
  handler: (request: Request) => Promise<Response>,
  body: unknown,
): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await handler(
    new Request(`http://127.0.0.1:4310/api/runs/${runId}/visual-evidence`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return {
    status: response.status,
    body: await response.json(),
    headers: response.headers,
  };
}

describe("visual evidence API", () => {
  test("binds rework captures to the new commit from code-delivery instead of the reviewed commit", async () => {
    const newCommit = "c".repeat(40);
    const store = new VisualEvidenceApiStore(
      makeRun({
        task: "rework",
        result: {
          baseRef,
          baseCommit,
          commitSha: evaluatedCommit,
          model: "rework/model#low",
        },
      }),
    );
    const diff = "diff --git a/implemented.txt b/implemented.txt\n+fixed\n";
    const contract = createCodeDeliveryContract({
      runId,
      task: "rework",
      baseSha: baseCommit,
      commitSha: newCommit,
      diff,
      checks: [
        {
          name: "implemented-file",
          command: "test -f implemented.txt",
          source: "runner",
          status: "passed",
          exitCode: 0,
          timedOut: false,
          outputChecksum: "1".repeat(64),
          durationMs: 1,
        },
      ],
      evidence: [
        {
          kind: "diff",
          checksum: createHash("sha256").update(diff).digest("hex"),
          bytes: Buffer.byteLength(diff),
        },
        { kind: "report", checksum: "3".repeat(64), bytes: 1 },
        { kind: "run-summary", checksum: "4".repeat(64), bytes: 1 },
      ],
    });
    const content = JSON.stringify(contract);
    store.codeDelivery = {
      runId,
      content,
      checksum: createHash("sha256").update(content).digest("hex"),
    };
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes, { evaluatedCommit: newCommit });
    const handler = createHandler(store);
    const accepted = await postEvidence(handler, {
      runnerId,
      fencingToken: 1,
      metadata,
      contentBase64: Buffer.from(bytes).toString("base64"),
    });
    expect(accepted.status).toBe(201);
    expect(accepted.body.evaluatedCommit).toBe(newCommit);
    expect(store.recordCalls).toHaveLength(1);
    expect(store.recordCalls[0]!.metadata.evaluatedCommit).toBe(newCommit);
  });

  test("stores a valid original image and returns metadata and exact bytes without the runner", async () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const store = new VisualEvidenceApiStore();
    const handler = createHandler(store);
    const created = await postEvidence(handler, {
      runnerId,
      fencingToken: 1,
      metadata,
      contentBase64: Buffer.from(bytes).toString("base64"),
    });
    expect(created.status).toBe(201);
    expect(created.body.id).toBeString();
    expect(created.body.runId).toBe(runId);
    expect(created.body.scenario).toBe(metadata.scenario);
    expect(created.body.device).toEqual(metadata.device);
    expect(created.body.width).toBe(640);
    expect(created.body.height).toBe(480);
    expect(created.body.checksum).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    expect(created.body.baseRef).toBe(baseRef);
    expect(created.body.baseCommit).toBe(baseCommit);
    expect(created.body.evaluatedCommit).toBe(evaluatedCommit);
    expect(created.body.contentBase64).toBeUndefined();
    expect(store.recordCalls).toHaveLength(1);
    expect(store.recordCalls[0]!.bytes.equals(Buffer.from(bytes))).toBe(true);

    const evidenceId = created.body.id as string;
    const listedResponse = await handler(
      new Request(
        `http://127.0.0.1:4310/api/runs/${runId}/visual-evidence`,
      ),
    );
    expect(listedResponse.status).toBe(200);
    const listed = (await listedResponse.json()) as VisualEvidenceRecord[];
    expect(listed).toHaveLength(1);
    expect(listed[0]!.checksum).toBe(metadata.checksum);

    const metadataResponse = await handler(
      new Request(
        `http://127.0.0.1:4310/api/runs/${runId}/visual-evidence/${evidenceId}`,
      ),
    );
    expect(metadataResponse.status).toBe(200);
    expect(await metadataResponse.json()).toMatchObject({
      id: evidenceId,
      scenario: metadata.scenario,
      steps: metadata.steps,
      expectedResult: metadata.expectedResult,
      observedResult: metadata.observedResult,
      device: metadata.device,
      format: "image/png",
      width: 640,
      height: 480,
      checksum: metadata.checksum,
      baseRef,
      baseCommit,
      evaluatedCommit,
    });

    // Simulate the original Runner being gone after persisting the evidence.
    store.run = {
      ...store.run,
      assignedRunner: null,
      status: "failed",
      result: { reason: "host-lost", reconciled: true },
    };
    const originalResponse = await handler(
      new Request(
        `http://127.0.0.1:4310/api/runs/${runId}/visual-evidence/${evidenceId}/original`,
      ),
    );
    expect(originalResponse.status).toBe(200);
    expect(originalResponse.headers.get("content-type")).toBe("image/png");
    expect(originalResponse.headers.get("x-content-sha256")).toBe(
      metadata.checksum,
    );
    const recovered = Buffer.from(await originalResponse.arrayBuffer());
    expect(recovered.equals(Buffer.from(bytes))).toBe(true);
    expect(recovered.byteLength).toBe(metadata.bytes);
  });

  test("attaches visual evidence metadata to the runs list without the original runner", async () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const store = new VisualEvidenceApiStore();
    const handler = createHandler(store);
    const created = await postEvidence(handler, {
      runnerId,
      fencingToken: 1,
      metadata,
      contentBase64: Buffer.from(bytes).toString("base64"),
    });
    expect(created.status).toBe(201);
    store.run = {
      ...store.run,
      assignedRunner: null,
      status: "failed",
      result: { reason: "host-lost", reconciled: true },
    };
    const listResponse = await handler(
      new Request("http://127.0.0.1:4310/api/runs"),
    );
    expect(listResponse.status).toBe(200);
    const runs = (await listResponse.json()) as Array<Record<string, any>>;
    expect(runs).toHaveLength(1);
    expect(runs[0]!.visualEvidence).toHaveLength(1);
    expect(runs[0]!.visualEvidence[0]).toMatchObject({
      id: created.body.id,
      width: 640,
      height: 480,
      scenario: metadata.scenario,
      device: metadata.device,
      checksum: metadata.checksum,
      baseRef,
      baseCommit,
      evaluatedCommit,
    });
  });

  test("rejects missing metadata, invalid dimensions/checksum/type/size/derivative and binding mismatch without storing", async () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const encoded = Buffer.from(bytes).toString("base64");
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    const cases: Array<{
      name: string;
      metadata: unknown;
      expectedReason: string;
    }> = [
      {
        name: "missing metadata",
        metadata: undefined,
        expectedReason: "missing-metadata",
      },
      {
        name: "missing scenario",
        metadata: { ...metadata, scenario: "" },
        expectedReason: "missing-field",
      },
      {
        name: "unsupported format",
        metadata: { ...metadata, format: "image/gif" },
        expectedReason: "unsupported-format",
      },
      {
        name: "dimensions mismatch",
        metadata: { ...metadata, width: 286, height: 174 },
        expectedReason: "dimensions-mismatch",
      },
      {
        name: "checksum invalid",
        metadata: { ...metadata, checksum: "0".repeat(64) },
        expectedReason: "checksum-mismatch",
      },
      {
        name: "derivative as original",
        metadata: { ...metadata, role: "thumbnail" },
        expectedReason: "derivative-not-original",
      },
      {
        name: "size over limit",
        metadata: {
          ...metadata,
          bytes: 10 * 1024 * 1024 + 1,
        },
        expectedReason: "size-exceeded",
      },
      {
        name: "binding mismatch",
        metadata: { ...metadata, evaluatedCommit: "c".repeat(40) },
        expectedReason: "binding-mismatch",
      },
      {
        name: "secret in metadata",
        metadata: { ...metadata, scenario: `token ${secret}` },
        expectedReason: "secret-detected",
      },
    ];
    for (const entry of cases) {
      const store = new VisualEvidenceApiStore();
      const handler = createHandler(store, { FACTORY_GITHUB_TOKEN: secret });
      const response = await postEvidence(handler, {
        runnerId,
        fencingToken: 1,
        ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
        contentBase64: encoded,
      });
      expect(response.status, entry.name).toBe(422);
      expect(response.body.reasons, entry.name).toContain(entry.expectedReason);
      expect(store.records, entry.name).toHaveLength(0);
      expect(store.recordCalls, entry.name).toHaveLength(0);
      expect(
        store.events.some((event) => event.type === "visual-evidence.rejected"),
        entry.name,
      ).toBe(true);
      expect(JSON.stringify(store.events), entry.name).not.toContain(secret);
      expect(response.body.reason, entry.name).toBeUndefined();
    }
  });

  test("rejects malformed base64 and stale fencing without storing", async () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const store = new VisualEvidenceApiStore();
    const handler = createHandler(store);
    const badBase64 = await postEvidence(handler, {
      runnerId,
      fencingToken: 1,
      metadata,
      contentBase64: "%%%not-base64%%%",
    });
    expect(badBase64.status).toBe(400);
    expect(store.records).toHaveLength(0);

    store.fencingAllowed = false;
    const stale = await postEvidence(handler, {
      runnerId,
      fencingToken: 1,
      metadata,
      contentBase64: Buffer.from(bytes).toString("base64"),
    });
    expect(stale.status).toBe(409);
    expect(store.records).toHaveLength(0);
    expect(store.recordCalls).toHaveLength(0);
    expect(stale.body.fencing?.reason).toBe("stale-token");
  });

  test("generates a thumbnail on demand as a separate derived artifact while keeping the original byte-exact", async () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const store = new VisualEvidenceApiStore();
    const handler = createHandler(store);
    const created = await postEvidence(handler, {
      runnerId,
      fencingToken: 1,
      metadata,
      contentBase64: Buffer.from(bytes).toString("base64"),
    });
    expect(created.status).toBe(201);
    const evidenceId = created.body.id as string;
    const evidencePath = `http://127.0.0.1:4310/api/runs/${runId}/visual-evidence/${evidenceId}`;

    const thumbnailResponse = await handler(
      new Request(`${evidencePath}/thumbnail`),
    );
    expect(thumbnailResponse.status).toBe(200);
    expect(thumbnailResponse.headers.get("content-type")).toBe("image/png");
    expect(thumbnailResponse.headers.get("x-visual-evidence-role")).toBe(
      "derived",
    );
    expect(thumbnailResponse.headers.get("x-visual-evidence-kind")).toBe(
      "thumbnail",
    );
    expect(thumbnailResponse.headers.get("x-visual-evidence-original")).toBe(
      "false",
    );
    expect(
      thumbnailResponse.headers.get("x-visual-evidence-derived-from"),
    ).toBe(metadata.checksum);
    const thumbnailBytes = Buffer.from(await thumbnailResponse.arrayBuffer());
    const thumbnailChecksum = createHash("sha256")
      .update(thumbnailBytes)
      .digest("hex");
    expect(thumbnailResponse.headers.get("x-content-sha256")).toBe(
      thumbnailChecksum,
    );
    expect(thumbnailChecksum).not.toBe(metadata.checksum);
    expect(thumbnailBytes.equals(Buffer.from(bytes))).toBe(false);
    const inspected = inspectImageBytes(thumbnailBytes);
    expect(inspected.ok).toBe(true);
    if (inspected.ok) {
      expect(inspected.width).toBeLessThanOrEqual(
        VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH,
      );
      expect(inspected.height).toBeLessThanOrEqual(
        VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT,
      );
      expect(inspected.width).toBeLessThan(640);
      expect(inspected.height).toBeLessThan(480);
      expect(thumbnailResponse.headers.get("x-visual-evidence-width")).toBe(
        String(inspected.width),
      );
      expect(thumbnailResponse.headers.get("x-visual-evidence-height")).toBe(
        String(inspected.height),
      );
    }
    expect(store.derivatives).toHaveLength(1);

    const retried = await handler(new Request(`${evidencePath}/thumbnail`));
    expect(retried.status).toBe(200);
    expect(Buffer.from(await retried.arrayBuffer()).equals(thumbnailBytes)).toBe(
      true,
    );
    expect(store.derivatives).toHaveLength(1);

    const metadataResponse = await handler(new Request(evidencePath));
    const record = (await metadataResponse.json()) as Record<string, any>;
    expect(record.role).toBe("original");
    expect(record.checksum).toBe(metadata.checksum);
    expect(record.width).toBe(640);
    expect(record.height).toBe(480);
    expect(record.derivatives).toHaveLength(1);
    expect(record.derivatives[0]).toMatchObject({
      evidenceId,
      kind: "thumbnail",
      role: "derived",
      original: false,
      derivedFrom: metadata.checksum,
      format: "image/png",
      bytes: thumbnailBytes.byteLength,
      checksum: thumbnailChecksum,
    });

    const listResponse = await handler(
      new Request(
        `http://127.0.0.1:4310/api/runs/${runId}/visual-evidence`,
      ),
    );
    const listed = (await listResponse.json()) as Array<Record<string, any>>;
    expect(listed).toHaveLength(1);
    expect(listed[0]!.derivatives).toHaveLength(1);
    expect(listed[0]!.derivatives[0].role).toBe("derived");

    const originalResponse = await handler(
      new Request(`${evidencePath}/original`),
    );
    expect(originalResponse.status).toBe(200);
    expect(originalResponse.headers.get("x-content-sha256")).toBe(
      metadata.checksum,
    );
    expect(
      Buffer.from(await originalResponse.arrayBuffer()).equals(Buffer.from(bytes)),
    ).toBe(true);

    expect(store.events.some((event) => event.type === "visual-evidence.derived"))
      .toBe(true);
  });

  test("refuses a generated thumbnail submitted as original evidence", async () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const store = new VisualEvidenceApiStore();
    const handler = createHandler(store);
    const created = await postEvidence(handler, {
      runnerId,
      fencingToken: 1,
      metadata,
      contentBase64: Buffer.from(bytes).toString("base64"),
    });
    expect(created.status).toBe(201);
    const evidenceId = created.body.id as string;
    const thumbnailResponse = await handler(
      new Request(
        `http://127.0.0.1:4310/api/runs/${runId}/visual-evidence/${evidenceId}/thumbnail`,
      ),
    );
    const thumbnailBytes = Buffer.from(await thumbnailResponse.arrayBuffer());
    const thumbnail = validateVisualEvidenceThumbnail(
      {
        metadata: {
          version: 1,
          kind: VISUAL_EVIDENCE_THUMBNAIL_KIND,
          role: "derived",
          original: false,
          derivedFrom: metadata.checksum,
          format: "image/png",
          width: Number(thumbnailResponse.headers.get("x-visual-evidence-width")),
          height: Number(thumbnailResponse.headers.get("x-visual-evidence-height")),
          bytes: thumbnailBytes.byteLength,
          checksum: createHash("sha256").update(thumbnailBytes).digest("hex"),
        },
        bytes: thumbnailBytes,
      },
      { expected: { derivedFrom: metadata.checksum } },
    );
    expect(thumbnail.ok).toBe(true);
    if (!thumbnail.ok) throw new Error("thumbnail fixture invalid");

    const derivativePost = await postEvidence(handler, {
      runnerId,
      fencingToken: 1,
      metadata: {
        ...metadata,
        ...thumbnail.metadata,
        scenario: metadata.scenario,
        steps: metadata.steps,
        expectedResult: metadata.expectedResult,
        observedResult: metadata.observedResult,
        device: metadata.device,
        runId: metadata.runId,
        baseRef: metadata.baseRef,
        baseCommit: metadata.baseCommit,
        evaluatedCommit: metadata.evaluatedCommit,
      },
      contentBase64: thumbnailBytes.toString("base64"),
    });
    expect(derivativePost.status).toBe(422);
    expect(derivativePost.body.reasons).toContain("derivative-not-original");

    const strippedPost = await postEvidence(handler, {
      runnerId,
      fencingToken: 1,
      metadata: {
        ...metadata,
        width: thumbnail.metadata.width,
        height: thumbnail.metadata.height,
        bytes: thumbnail.metadata.bytes,
        checksum: thumbnail.metadata.checksum,
      },
      contentBase64: thumbnailBytes.toString("base64"),
    });
    expect(strippedPost.status).toBe(422);
    expect(strippedPost.body.reasons).toContain("dimensions-too-small");
    expect(store.records).toHaveLength(1);
    expect(store.recordCalls).toHaveLength(1);
  });

  test("returns 404 for unknown runs or evidence and rejects binding when the run has no evaluated commit", async () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const store = new VisualEvidenceApiStore(
      makeRun({ result: { baseRef, baseCommit } }),
    );
    const handler = createHandler(store);
    const response = await postEvidence(handler, {
      runnerId,
      fencingToken: 1,
      metadata,
      contentBase64: Buffer.from(bytes).toString("base64"),
    });
    expect(response.status).toBe(422);
    expect(response.body.reasons).toContain("binding-mismatch");
    expect(store.records).toHaveLength(0);

    const missingMetadata = await handler(
      new Request(
        `http://127.0.0.1:4310/api/runs/${runId}/visual-evidence/missing`,
      ),
    );
    expect(missingMetadata.status).toBe(404);
    const missingOriginal = await handler(
      new Request(
        `http://127.0.0.1:4310/api/runs/${runId}/visual-evidence/missing/original`,
      ),
    );
    expect(missingOriginal.status).toBe(404);
    const missingThumbnail = await handler(
      new Request(
        `http://127.0.0.1:4310/api/runs/${runId}/visual-evidence/missing/thumbnail`,
      ),
    );
    expect(missingThumbnail.status).toBe(404);
    const missingRun = await handler(
      new Request(
        `http://127.0.0.1:4310/api/runs/99999999-2222-4333-8444-555555555555/visual-evidence`,
      ),
    );
    expect(missingRun.status).toBe(404);
  });
});
