import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import {
  RUN_CONTEXT_KIND,
  createCodeDeliveryContract,
  createVisualCaptureContract,
  createVisualEvidenceMetadata,
  type RunContextInput,
  type VisualCaptureContract,
  type VisualEvidenceMetadata,
} from "@software-factory/core";
import type {
  FactoryStore,
  RunContextArtifactRecord,
  RunContextLifecycle,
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
const runnerId = "capture-runner";

function contractInput() {
  return {
    version: 1,
    scenarios: [
      {
        scenario: "checkout com carrinho válido",
        device: {
          name: "desktop-chrome",
          viewportWidth: 1440,
          viewportHeight: 900,
          pixelRatio: 1,
        },
        steps: ["abrir catálogo", "adicionar item", "abrir checkout"],
        expectedResult: "resumo do pedido visível",
      },
      {
        scenario: "checkout vazio",
        device: {
          name: "mobile-safari",
          viewportWidth: 390,
          viewportHeight: 844,
          pixelRatio: 2,
        },
        steps: ["abrir carrinho vazio"],
        expectedResult: "mensagem de carrinho vazio visível",
      },
    ],
  };
}

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: runId,
    projectId: "fixture",
    task: "explore",
    ticketRef: "TICKET-87",
    prompt: "capturar interface",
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

function metadataFor(
  contract: VisualCaptureContract,
  scenarioIndex = 0,
): VisualEvidenceMetadata {
  const scenario = contract.scenarios[scenarioIndex]!;
  const bytes = makePng(640, 480);
  return createVisualEvidenceMetadata({
    bytes,
    runId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    scenario: scenario.scenario,
    steps: scenario.steps,
    expectedResult: scenario.expectedResult,
    observedResult: "resultado observado",
    device: scenario.device,
  });
}

class CaptureApiStore {
  run: RunRecord;
  records: VisualEvidenceRecord[] = [];
  events: Array<{ runId: string | null; type: string; data: Record<string, unknown> }> = [];
  createdRunInputs: Array<Record<string, unknown>> = [];
  statusUpdates: Array<Record<string, unknown>> = [];
  recordCalls: Array<Record<string, unknown>> = [];
  fencingAllowed = true;
  codeDelivery: { content: string; checksum: string } | null = null;

  constructor(run: RunRecord = makeRun()) {
    this.run = run;
  }

  async recover(runId: string, kind: string) {
    if (kind !== "code-delivery" || !this.codeDelivery || runId !== this.run.id)
      return undefined;
    return {
      content: this.codeDelivery.content,
      checksum: this.codeDelivery.checksum,
    };
  }

  async getRun(id: string) {
    return id === this.run.id ? structuredClone(this.run) : null;
  }

  async listRuns() {
    return [structuredClone(this.run)];
  }

  async getProject(id: string) {
    if (id !== this.run.projectId) return null;
    return {
      id: this.run.projectId,
      name: "fixture",
      repoPath: "/tmp/fixture",
      gitRemote: "local",
      baseBranch: "dev",
      policy: {},
      github: {},
      baseSnapshot: null,
    };
  }

  async createRun(input: Record<string, unknown>) {
    this.createdRunInputs.push(structuredClone(input));
    const created = makeRun({
      id: runId,
      projectId: String(input.projectId),
      task: input.task as RunRecord["task"],
      ticketRef: String(input.ticketRef),
      prompt: typeof input.prompt === "string" ? input.prompt : "",
      status: "queued",
      assignedRunner: null,
      result: null,
      visualCaptureContract:
        (input.visualCaptureContract as VisualCaptureContract | undefined) ??
        null,
    });
    this.run = created;
    return structuredClone(created);
  }

  async verifyFencingToken(
    id: string,
    presentedToken: unknown,
    _options: { operation: string; runnerId?: string | null },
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
    this.recordCalls.push({ ...input, bytes: Buffer.from(input.bytes) });
    const record: VisualEvidenceRecord = {
      id: crypto.randomUUID(),
      projectId: this.run.projectId,
      createdAt: new Date().toISOString(),
      ...input.metadata,
    };
    this.records.push(structuredClone(record));
    return structuredClone(record);
  }

  async recordVisualEvidenceBatch(input: {
    runId: string;
    runnerId: string;
    fencingToken: number;
    captures: Array<{
      metadata: VisualEvidenceMetadata;
      bytes: Uint8Array;
    }>;
  }) {
    this.recordCalls.push({
      ...input,
      batch: true,
      captures: input.captures.map((capture) => ({
        metadata: structuredClone(capture.metadata),
        bytes: Buffer.from(capture.bytes),
      })),
    });
    const records = input.captures.map((capture) => {
      const record: VisualEvidenceRecord = {
        id: crypto.randomUUID(),
        projectId: this.run.projectId,
        createdAt: new Date().toISOString(),
        ...capture.metadata,
      };
      return record;
    });
    for (const record of records) this.records.push(structuredClone(record));
    return records.map((record) => structuredClone(record));
  }

  async listVisualEvidence(forRunId?: string) {
    return this.records
      .filter((record) => !forRunId || record.runId === forRunId)
      .map((record) => structuredClone(record));
  }

  async getVisualEvidence(forRunId: string, evidenceId: string) {
    const record = this.records.find(
      (entry) => entry.runId === forRunId && entry.id === evidenceId,
    );
    return record ? structuredClone(record) : null;
  }

  async addEvent(
    id: string | null,
    type: string,
    data: Record<string, unknown>,
  ) {
    this.events.push({ runId: id, type, data });
  }

  async updateRunStatus(
    id: string,
    status: string,
    options: Record<string, unknown>,
  ) {
    this.statusUpdates.push({ id, status, ...options });
    if (id !== this.run.id) return null;
    this.run = {
      ...this.run,
      status: status as RunRecord["status"],
      result:
        options.result && typeof options.result === "object"
          ? (options.result as Record<string, unknown>)
          : this.run.result,
    };
    return structuredClone(this.run);
  }

  async listArtifacts() {
    return [];
  }

  async getEvents() {
    return this.events.map((event) => ({
      ...event,
      id: 1,
      createdAt: new Date().toISOString(),
    }));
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

  async getRunContextArtifact(): Promise<RunContextArtifactRecord | null> {
    return null;
  }

  async getRunContextLifecycle(): Promise<RunContextLifecycle> {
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

  async getRunContextFacts(): Promise<RunContextInput> {
    return {
      run: {
        id: this.run.id,
        task: this.run.task,
        ticketRef: this.run.ticketRef,
        prompt: this.run.prompt,
        createdAt: this.run.createdAt,
      },
      project: {
        id: this.run.projectId,
        name: "fixture",
        baseBranch: "dev",
        policy: {},
      },
      base: { ref: baseRef, commit: baseCommit },
      requirements: this.run.requirements,
    };
  }

  async persistRunContext(
    id: string,
    input: { content: string; checksum: string; version: number; maxBytes?: number },
  ) {
    const record: RunContextArtifactRecord = {
      id: crypto.randomUUID(),
      runId: id,
      kind: RUN_CONTEXT_KIND,
      path: "run-context.json",
      checksum: input.checksum,
      metadata: {
        version: input.version,
        checksum: input.checksum,
        ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
      },
      createdAt: new Date().toISOString(),
      content: input.content,
    };
    return { record, created: true };
  }

  async getRunReviewForRun() {
    return null;
  }

  async listRunReviews() {
    return [];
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

  async getRunPublication() {
    return null;
  }

  async listRunPublications() {
    return [];
  }

  async listProofs() {
    return [];
  }

  async listRunProofs() {
    return [];
  }

  async listRunQueues() {
    return [];
  }

  async listQueueRegimes() {
    return [];
  }

  async reconcileSharedResources() {
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
  }

  async listRunners() {
    return [];
  }

  async getStatusSummary() {
    return {
      recentRuns: [structuredClone(this.run)],
      proofs: [],
      projects: [],
    };
  }
}

function createHandler(store: CaptureApiStore, env: Record<string, string | undefined> = {}) {
  return createOrchestratorFetch(store as unknown as FactoryStore, env);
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
  return { status: response.status, body: await response.json() };
}

describe("visual capture contract API", () => {
  test("validates and stores a capture contract at run creation and exposes it with coverage", async () => {
    const store = new CaptureApiStore();
    const handler = createHandler(store);
    const created = await request(handler, "POST", "/api/runs", {
      projectId: "fixture",
      ticketRef: "TICKET-87",
      task: "explore",
      prompt: "capturar interface",
      captureContract: contractInput(),
    });
    expect(created.status).toBe(201);
    expect(store.createdRunInputs).toHaveLength(1);
    expect(store.createdRunInputs[0]!.visualCaptureContract).toMatchObject({
      version: 1,
      kind: "visual-capture-contract",
      scenarios: [
        { scenario: "checkout com carrinho válido" },
        { scenario: "checkout vazio" },
      ],
    });
    expect(created.body.visualCaptureContract.scenarios).toHaveLength(2);

    const detail = await request(handler, "GET", `/api/runs/${runId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.run.visualCaptureContract.scenarios).toHaveLength(2);
    expect(detail.body.visualCaptureCoverage).toMatchObject({
      required: 2,
      covered: 0,
      missingScenarios: ["checkout com carrinho válido", "checkout vazio"],
      complete: false,
    });

    const list = await request(handler, "GET", "/api/runs");
    expect(list.status).toBe(200);
    expect(list.body[0].visualCaptureContract.scenarios).toHaveLength(2);
    expect(list.body[0].visualCaptureCoverage.required).toBe(2);
  });

  test("refuses invalid or secret-bearing capture contracts without creating a run", async () => {
    const store = new CaptureApiStore();
    const handler = createHandler(store, {
      FACTORY_GITHUB_TOKEN: "capture-secret-token",
    });
    const invalid = await request(handler, "POST", "/api/runs", {
      projectId: "fixture",
      ticketRef: "TICKET-87",
      task: "explore",
      captureContract: { version: 1, scenarios: [] },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.reasons).toContain("empty-scenarios");
    expect(store.createdRunInputs).toHaveLength(0);

    const secretInput = contractInput();
    secretInput.scenarios[0]!.expectedResult = "token capture-secret-token";
    const secret = await request(handler, "POST", "/api/runs", {
      projectId: "fixture",
      ticketRef: "TICKET-87",
      task: "explore",
      captureContract: secretInput,
    });
    expect(secret.status).toBe(400);
    expect(secret.body.reasons).toContain("secret-detected");
    expect(JSON.stringify(secret.body)).not.toContain("capture-secret-token");
    expect(store.createdRunInputs).toHaveLength(0);
  });

  test("refuses visual evidence that does not match the contracted scenario, device, steps or expected result", async () => {
    const contract = createVisualCaptureContract(contractInput());
    const store = new CaptureApiStore(
      makeRun({ visualCaptureContract: contract }),
    );
    const handler = createHandler(store);
    const valid = metadataFor(contract, 0);
    const bytes = makePng(640, 480);
    const encoded = Buffer.from(bytes).toString("base64");

    const mismatch = await request(
      handler,
      "POST",
      `/api/runs/${runId}/visual-evidence`,
      {
        runnerId,
        fencingToken: 1,
        metadata: { ...valid, expectedResult: "resultado divergente" },
        contentBase64: encoded,
      },
    );
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.reasons).toContain("contract-mismatch");
    expect(store.records).toHaveLength(0);
    expect(
      store.events.some((event) => event.type === "visual-evidence.rejected"),
    ).toBe(true);

    const accepted = await request(
      handler,
      "POST",
      `/api/runs/${runId}/visual-evidence`,
      {
        runnerId,
        fencingToken: 1,
        metadata: valid,
        contentBase64: encoded,
      },
    );
    expect(accepted.status).toBe(201);
    expect(store.recordCalls).toHaveLength(1);
  });

  test("refuses succeeded status while a required capture is missing and accepts when coverage is complete", async () => {
    const contract = createVisualCaptureContract(contractInput());
    const store = new CaptureApiStore(
      makeRun({ visualCaptureContract: contract }),
    );
    const handler = createHandler(store);

    const missing = await request(handler, "POST", `/api/runs/${runId}/status`, {
      runnerId,
      fencingToken: 1,
      status: "succeeded",
      result: { baseRef, baseCommit, commitSha: evaluatedCommit },
    });
    expect(missing.status).toBe(422);
    expect(missing.body.reasons).toContain("missing-capture");
    expect(missing.body.missingScenarios).toEqual([
      "checkout com carrinho válido",
      "checkout vazio",
    ]);
    expect(store.statusUpdates).toHaveLength(0);
    expect(
      store.events.some(
        (event) =>
          event.type === "visual-evidence.rejected" &&
          Array.isArray(event.data.reasons) &&
          event.data.reasons.includes("missing-capture"),
      ),
    ).toBe(true);

    const preflight = await request(
      handler,
      "POST",
      `/api/runs/${runId}/status?preflight=1`,
      {
        runnerId,
        fencingToken: 1,
        status: "succeeded",
        result: { baseRef, baseCommit, commitSha: evaluatedCommit },
      },
    );
    expect(preflight.status).toBe(422);
    expect(preflight.body.reasons).toContain("missing-capture");

    const first = metadataFor(contract, 0);
    store.records.push({
      id: crypto.randomUUID(),
      projectId: "fixture",
      createdAt: new Date().toISOString(),
      ...first,
    });
    const partial = await request(handler, "POST", `/api/runs/${runId}/status`, {
      runnerId,
      fencingToken: 1,
      status: "succeeded",
      result: { baseRef, baseCommit, commitSha: evaluatedCommit },
    });
    expect(partial.status).toBe(422);
    expect(partial.body.missingScenarios).toEqual(["checkout vazio"]);

    const second = metadataFor(contract, 1);
    store.records.push({
      id: crypto.randomUUID(),
      projectId: "fixture",
      createdAt: new Date().toISOString(),
      ...second,
    });
    const accepted = await request(handler, "POST", `/api/runs/${runId}/status`, {
      runnerId,
      fencingToken: 1,
      status: "succeeded",
      result: { baseRef, baseCommit, commitSha: evaluatedCommit },
    });
    expect(accepted.status).toBe(200);
    expect(store.statusUpdates).toHaveLength(1);
    expect(store.statusUpdates[0]!.status).toBe("succeeded");
  });

  test("accepts rework captures bound to the new commit from code-delivery while the run result still carries the reviewed commit", async () => {
    const contract = createVisualCaptureContract(contractInput());
    const oldCommit = evaluatedCommit;
    const newCommit = "c".repeat(40);
    const store = new CaptureApiStore(
      makeRun({
        task: "rework",
        visualCaptureContract: contract,
        result: {
          baseRef,
          baseCommit,
          commitSha: oldCommit,
          model: "rework/model#low",
        },
      }),
    );
    const diff = "diff --git a/implemented.txt b/implemented.txt\n+fixed\n";
    const delivery = createCodeDeliveryContract({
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
    store.codeDelivery = {
      content: JSON.stringify(delivery),
      checksum: "9".repeat(64),
    };
    for (const index of [0, 1]) {
      const metadata = {
        ...metadataFor(contract, index),
        evaluatedCommit: newCommit,
      };
      store.records.push({
        id: crypto.randomUUID(),
        projectId: "fixture",
        createdAt: new Date().toISOString(),
        ...metadata,
      });
    }
    const handler = createHandler(store);
    const accepted = await request(handler, "POST", `/api/runs/${runId}/status`, {
      runnerId,
      fencingToken: 1,
      status: "succeeded",
      result: { baseRef, baseCommit, commitSha: newCommit },
    });
    expect(accepted.status).toBe(200);
    expect(store.statusUpdates).toHaveLength(1);
    expect(store.statusUpdates[0]!.status).toBe("succeeded");
  });

  test("delivers visual captures in one atomic batch and refuses the whole batch when any capture is invalid", async () => {
    const contract = createVisualCaptureContract(contractInput());
    const store = new CaptureApiStore(
      makeRun({ visualCaptureContract: contract }),
    );
    const handler = createHandler(store);
    const first = metadataFor(contract, 0);
    const second = metadataFor(contract, 1);
    const bytes = makePng(640, 480);
    const encoded = Buffer.from(bytes).toString("base64");
    const accepted = await request(
      handler,
      "POST",
      `/api/runs/${runId}/visual-evidence/batch`,
      {
        runnerId,
        fencingToken: 1,
        captures: [
          { metadata: first, contentBase64: encoded },
          { metadata: second, contentBase64: encoded },
        ],
      },
    );
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(201);
    expect(accepted.body.records).toHaveLength(2);
    expect(store.records).toHaveLength(2);
    expect(store.recordCalls).toHaveLength(1);
    expect((store.recordCalls[0] as { batch?: boolean }).batch).toBe(true);

    const partialStore = new CaptureApiStore(
      makeRun({ visualCaptureContract: contract }),
    );
    const partialHandler = createHandler(partialStore);
    const refused = await request(
      partialHandler,
      "POST",
      `/api/runs/${runId}/visual-evidence/batch`,
      {
        runnerId,
        fencingToken: 1,
        captures: [
          { metadata: first, contentBase64: encoded },
          {
            metadata: { ...second, expectedResult: "resultado divergente" },
            contentBase64: encoded,
          },
        ],
      },
    );
    expect(refused.status).toBe(422);
    expect(refused.body.reasons).toContain("contract-mismatch");
    expect(partialStore.records).toHaveLength(0);
    expect(partialStore.recordCalls).toHaveLength(0);
  });

  test("binds read-only runs without a produced commit to the base commit", async () => {
    const contract = createVisualCaptureContract(contractInput());
    const readOnlyRun = makeRun({
      task: "explore",
      visualCaptureContract: contract,
      result: {
        baseRef,
        baseCommit,
        model: "producer/model#low",
      },
    });
    const store = new CaptureApiStore(readOnlyRun);
    const handler = createHandler(store);
    for (const index of [0, 1]) {
      const metadata = {
        ...metadataFor(contract, index),
        evaluatedCommit: baseCommit,
      };
      const bytes = makePng(640, 480);
      const posted = await request(
        handler,
        "POST",
        `/api/runs/${runId}/visual-evidence`,
        {
          runnerId,
          fencingToken: 1,
          metadata,
          contentBase64: Buffer.from(bytes).toString("base64"),
        },
      );
      expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    }
    const accepted = await request(
      handler,
      "POST",
      `/api/runs/${runId}/status`,
      {
        runnerId,
        fencingToken: 1,
        status: "succeeded",
        result: { baseRef, baseCommit },
      },
    );
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(store.statusUpdates).toHaveLength(1);
  });

  test("does not count evidence bound to another commit as contract coverage", async () => {
    const contract = createVisualCaptureContract(contractInput());
    const store = new CaptureApiStore(
      makeRun({ visualCaptureContract: contract }),
    );
    const handler = createHandler(store);
    for (const index of [0, 1]) {
      const metadata = metadataFor(contract, index);
      store.records.push({
        id: crypto.randomUUID(),
        projectId: "fixture",
        createdAt: new Date().toISOString(),
        ...metadata,
        evaluatedCommit: "c".repeat(40),
      });
    }
    const refused = await request(handler, "POST", `/api/runs/${runId}/status`, {
      runnerId,
      fencingToken: 1,
      status: "succeeded",
      result: { baseRef, baseCommit, commitSha: evaluatedCommit },
    });
    expect(refused.status).toBe(422);
    expect(refused.body.reasons).toContain("missing-capture");
    expect(refused.body.missingScenarios).toEqual([
      "checkout com carrinho válido",
      "checkout vazio",
    ]);
    expect(store.statusUpdates).toHaveLength(0);

    const detail = await request(handler, "GET", `/api/runs/${runId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.visualCaptureCoverage).toMatchObject({
      covered: 0,
      complete: false,
      missingScenarios: [
        "checkout com carrinho válido",
        "checkout vazio",
      ],
    });
    const list = await request(handler, "GET", "/api/runs");
    expect(list.status).toBe(200);
    expect(list.body[0].visualCaptureCoverage).toMatchObject({
      covered: 0,
      complete: false,
    });
    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.recentRuns[0].visualCaptureCoverage).toMatchObject({
      covered: 0,
      complete: false,
    });
  });
});
