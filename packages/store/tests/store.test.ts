import { describe, expect, test } from "bun:test";
import type { Pool } from "pg";
import { deflateSync } from "node:zlib";
import {
  createVisualCaptureContract,
  createVisualEvidenceMetadata,
} from "@software-factory/core";
import { FactoryStore } from "../index";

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

function makePng(width: number, height: number): Buffer {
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

const contract = createVisualCaptureContract({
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
      steps: ["abrir catálogo"],
      expectedResult: "resumo visível",
    },
  ],
});

function runRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    project_id: "fixture",
    task: "rework",
    ticket_ref: "TICKET-96",
    prompt: "corrigir",
    status: "blocked",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    model_tier: "economy",
    assigned_runner: null,
    result: null,
    error: null,
    selection: null,
    trigger_id: null,
    issue_number: null,
    issue_id: null,
    issue_repository: null,
    issue_author: null,
    slice_id: null,
    progress_seq: 0,
    fencing_token: 1,
    created_at: "2026-12-18T12:00:00.000Z",
    started_at: null,
    finished_at: null,
    previous_run_id: null,
    lineage_kind: null,
    project_name: "Fixture",
    project_base_branch: "dev",
    project_policy: { autonomy: 4, allowedModels: [] },
    base_ref: "refs/remotes/origin/dev",
    base_commit: "a".repeat(40),
    visual_capture_contract: contract,
    ...overrides,
  };
}

class HumanResponseClient {
  queries: Array<{ text: string; values: unknown[] }> = [];
  constructor(
    private readonly previousRow: Record<string, unknown>,
    private readonly successorId: string,
  ) {}
  async query(
    input: string | { text: string; values?: unknown[] },
    values?: unknown[],
  ) {
    const text = typeof input === "string" ? input : input.text;
    const params =
      typeof input === "string" ? (values ?? []) : (input.values ?? []);
    this.queries.push({ text, values: params });
    const normalized = text.replace(/\s+/g, " ").trim();
    if (
      normalized === "BEGIN" ||
      normalized === "COMMIT" ||
      normalized === "ROLLBACK"
    )
      return { rows: [], rowCount: 0 };
    if (
      /SELECT \* FROM runs WHERE id = \$1 AND project_id = \$2 FOR UPDATE/i.test(
        normalized,
      )
    )
      return { rows: [this.previousRow], rowCount: 1 };
    if (/^INSERT INTO triggers/i.test(normalized)) {
      const triggerId = String(params[0]);
      return {
        rows: [
          {
            id: triggerId,
            project_id: params[1],
            repository: params[2],
            issue_number: params[3],
            issue_id: params[4],
            issue_author: params[5],
            event_type: "response",
            trigger_value: "human-response",
            task: params[6],
            author: params[7],
            identity: params[8],
            state_digest: params[9],
            status: "accepted",
            run_id: null,
            created_at: "2026-12-18T12:00:01.000Z",
          },
        ],
        rowCount: 1,
      };
    }
    if (/^INSERT INTO runs/i.test(normalized)) {
      const copiesContract = /visual_capture_contract/i.test(normalized);
      return {
        rows: [
          runRow({
            id: this.successorId,
            status: "queued",
            prompt: "corrigir\n\nHuman response:\ncontinuar",
            previous_run_id: this.previousRow.id,
            lineage_kind: "human-response",
            visual_capture_contract: copiesContract
              ? this.previousRow.visual_capture_contract
              : null,
          }),
        ],
        rowCount: 1,
      };
    }
    if (/SELECT policy FROM projects WHERE id = \$1/i.test(normalized))
      return {
        rows: [{ policy: { autonomy: 4, allowedModels: [] } }],
        rowCount: 1,
      };
    if (/SELECT \* FROM queue_regimes/i.test(normalized))
      return { rows: [], rowCount: 0 };
    if (/INSERT INTO queue_regimes/i.test(normalized))
      return {
        rows: [
          {
            project_id: params[0],
            regime: params[1],
            implementation_paused: params[2],
            threshold: params[3],
            review_queue_length: params[4],
            review_queue_by_task: JSON.parse(String(params[5] ?? "{}")),
            paused_tasks: JSON.parse(String(params[6] ?? "[]")),
            source: params[7],
            reason: params[8],
            updated_at: "2026-12-18T12:00:01.000Z",
          },
        ],
        rowCount: 1,
      };
    return { rows: [], rowCount: 0 };
  }
  release() {}
}

describe("FactoryStore atomic visual evidence batch", () => {
  test("rolls back the transaction when a later capture fails validation", async () => {
    const runId = "11111111-2222-4333-8444-555555555555";
    const baseRef = "refs/remotes/origin/dev";
    const baseCommit = "a".repeat(40);
    const evaluatedCommit = "b".repeat(40);
    const scenario = contract.scenarios[0]!;
    const bytes = makePng(640, 480);
    const validMetadata = createVisualEvidenceMetadata({
      bytes,
      runId,
      baseRef,
      baseCommit,
      evaluatedCommit,
      scenario: scenario.scenario,
      steps: scenario.steps,
      expectedResult: scenario.expectedResult,
      observedResult: "observado",
      device: scenario.device,
    });
    const runRow = {
      id: runId,
      project_id: "fixture",
      task: "implement",
      assigned_runner: "runner-1",
      status: "running",
      fencing_token: 1,
      base_ref: baseRef,
      base_commit: baseCommit,
      result: { baseCommit, baseRef, commitSha: evaluatedCommit },
      visual_capture_contract: null,
    };
    const queries: Array<{ text: string; values: unknown[] }> = [];
    const client = {
      async query(input: string | { text: string; values?: unknown[] }, values?: unknown[]) {
        const text = typeof input === "string" ? input : input.text;
        const params =
          typeof input === "string" ? (values ?? []) : (input.values ?? []);
        queries.push({ text, values: params });
        const sql = text.replace(/\s+/g, " ").trim();
        if (/^SELECT r\.\* FROM runs r/i.test(sql))
          return { rows: [runRow], rowCount: 1 };
        if (/^SELECT content FROM artifacts/i.test(sql))
          return { rows: [], rowCount: 0 };
        if (/^SELECT \*, \(metadata = \$7::jsonb\) AS same_metadata/i.test(sql))
          return { rows: [], rowCount: 0 };
        if (/^INSERT INTO visual_evidence /i.test(sql)) {
          return {
            rows: [
              {
                id: params[0],
                run_id: params[1],
                project_id: params[2],
                created_at: "2026-12-18T12:00:00.000Z",
                scenario: params[3],
                device_name: params[4],
                viewport_width: params[5],
                viewport_height: params[6],
                format: params[7],
                width: params[8],
                height: params[9],
                bytes: params[10],
                checksum: params[11],
                base_ref: params[12],
                base_commit: params[13],
                evaluated_commit: params[14],
                metadata: JSON.parse(String(params[15])),
              },
            ],
            rowCount: 1,
          };
        }
        if (/^INSERT INTO visual_evidence_bytes/i.test(sql))
          return { rows: [], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };
    const store = new FactoryStore("postgres://unused");
    (store as unknown as { pool: Pool }).pool = {
      connect: async () => client,
    } as unknown as Pool;
    await expect(
      store.recordVisualEvidenceBatch({
        runId,
        runnerId: "runner-1",
        fencingToken: 1,
        captures: [
          { metadata: validMetadata, bytes },
          {
            metadata: { ...validMetadata, evaluatedCommit: "c".repeat(40) },
            bytes,
          },
        ],
      }),
    ).rejects.toThrow(/binding-mismatch/);
    const normalized = queries.map((entry) =>
      entry.text.replace(/\s+/g, " ").trim(),
    );
    expect(normalized).toContain("ROLLBACK");
    expect(normalized).not.toContain("COMMIT");
    expect(
      normalized.filter((text) => /^INSERT INTO visual_evidence /i.test(text)),
    ).toHaveLength(1);
  });
});

describe("FactoryStore human response lineage", () => {
  test("preserves the visual capture contract in the successor run", async () => {
    const previousRow = runRow({
      id: "22222222-2222-4333-8444-555555555555",
      task: "rework",
      status: "blocked",
      visual_capture_contract: contract,
    });
    const successorId = "33333333-2222-4333-8444-555555555555";
    const client = new HumanResponseClient(previousRow, successorId);
    const store = new FactoryStore("postgres://unused");
    (store as unknown as { pool: Pool }).pool = {
      connect: async () => client,
    } as unknown as Pool;
    const accepted = await store.acceptHumanResponse({
      projectId: "fixture",
      previousRunId: String(previousRow.id),
      response: "continuar",
      author: "alice",
      identity: "response:fixture:previous:continuar",
      stateDigest: "digest",
      repository: null,
      issueNumber: null,
      issueId: null,
      issueAuthor: null,
    });
    expect(accepted?.status).toBe("accepted");
    if (!accepted || accepted.status === "rejected")
      throw new Error("human response was not accepted");
    expect(accepted.run?.id).toBe(successorId);
    expect(accepted.run?.visualCaptureContract).toEqual(contract);
    const insertRun = client.queries.find((entry) =>
      /^INSERT INTO runs/i.test(entry.text.replace(/\s+/g, " ").trim()),
    );
    expect(insertRun?.text).toContain("visual_capture_contract");
    expect(insertRun?.text).toContain("r.visual_capture_contract");
  });
});
