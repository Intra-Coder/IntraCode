import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import {
  createApprovedReferenceMetadata,
  type ApprovedReferenceMetadata,
} from "@software-factory/core";
import type { FactoryStore } from "@software-factory/store";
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

function makePng(width: number, height: number, variant = 0): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1) {
    raw[row * (width * 4 + 1) + 1] = (row + variant) % 256;
    raw[row * (width * 4 + 1) + 2] = variant % 256;
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const projectId = "exemplo";
const baseUrl = "http://127.0.0.1:4310";

function validMetadata(
  bytes: Uint8Array,
  overrides: Partial<ApprovedReferenceMetadata> = {},
): ApprovedReferenceMetadata {
  return {
    ...createApprovedReferenceMetadata({
      bytes,
      projectId,
      scenario: "checkout com carrinho",
      source: "https://design.exemplo.fixture/checkout-v2",
      sourceKind: "prototype",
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

interface StoredReference extends ApprovedReferenceMetadata {
  id: string;
  referenceVersion: number;
  createdAt: string;
}

class ApprovedReferenceApiStore {
  projects = new Set([projectId]);
  records: StoredReference[] = [];
  originals = new Map<string, Buffer>();
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  recordCalls: Array<{
    projectId: string;
    metadata: unknown;
    bytes: Buffer;
  }> = [];

  async getProject(id: string) {
    return this.projects.has(id)
      ? {
          id,
          name: id,
          repoPath: "/tmp/repo",
          gitRemote: "local",
          baseBranch: "dev",
          policy: {},
          github: {},
        }
      : null;
  }

  async recordApprovedReference(input: {
    projectId: string;
    metadata: unknown;
    bytes: Uint8Array;
  }) {
    this.recordCalls.push({
      projectId: input.projectId,
      metadata: input.metadata,
      bytes: Buffer.from(input.bytes),
    });
    const metadata = input.metadata as ApprovedReferenceMetadata;
    const existing = this.records.find(
      (record) =>
        record.projectId === metadata.projectId &&
        record.checksum === metadata.checksum &&
        record.scenario === metadata.scenario &&
        record.device.name === metadata.device.name &&
        record.device.viewportWidth === metadata.device.viewportWidth &&
        record.device.viewportHeight === metadata.device.viewportHeight &&
        record.source === metadata.source &&
        record.sourceKind === metadata.sourceKind,
    );
    if (existing) return structuredClone(existing);
    const scope = this.records.filter(
      (record) =>
        record.projectId === metadata.projectId &&
        record.scenario === metadata.scenario &&
        record.device.name === metadata.device.name &&
        record.device.viewportWidth === metadata.device.viewportWidth &&
        record.device.viewportHeight === metadata.device.viewportHeight,
    );
    const record: StoredReference = {
      id: crypto.randomUUID(),
      referenceVersion:
        scope.reduce((max, entry) => Math.max(max, entry.referenceVersion), 0) +
        1,
      createdAt: new Date().toISOString(),
      ...metadata,
    };
    this.records.push(structuredClone(record));
    this.originals.set(record.id, Buffer.from(input.bytes));
    return structuredClone(record);
  }

  async listApprovedReferences(filter: {
    projectId: string;
    scenario?: string;
    deviceName?: string;
    viewportWidth?: number;
    viewportHeight?: number;
  }) {
    return this.records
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

  async getApprovedReference(referenceId: string) {
    const record = this.records.find((entry) => entry.id === referenceId);
    return record ? structuredClone(record) : null;
  }

  async getApprovedReferenceOriginal(referenceId: string) {
    const record = this.records.find((entry) => entry.id === referenceId);
    const bytes = this.originals.get(referenceId);
    if (!record || !bytes) return null;
    return { record: structuredClone(record), bytes: Buffer.from(bytes) };
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ) {
    this.events.push({ runId, type, data, idempotencyKey });
  }
}

function createHandler(store: ApprovedReferenceApiStore) {
  return createOrchestratorFetch(store as unknown as FactoryStore, {});
}

async function postReference(
  handler: (request: Request) => Promise<Response>,
  body: unknown,
  forProject = projectId,
): Promise<{ status: number; body: any }> {
  const response = await handler(
    new Request(`${baseUrl}/api/projects/${forProject}/references`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: await response.json() };
}

describe("approved reference API", () => {
  test("registers and lists versioned references for a project, scenario and device", async () => {
    const store = new ApprovedReferenceApiStore();
    const handler = createHandler(store);
    const bytes1 = makePng(640, 480, 1);
    const bytes2 = makePng(800, 600, 2);
    const metadata1 = validMetadata(bytes1);
    const metadata2 = validMetadata(bytes2, {
      scenario: metadata1.scenario,
    });
    metadata2.source = "https://design.exemplo.fixture/checkout-v3";
    metadata2.width = 800;
    metadata2.height = 600;
    metadata2.bytes = bytes2.byteLength;
    metadata2.checksum = createHash("sha256").update(bytes2).digest("hex");

    const first = await postReference(handler, {
      metadata: metadata1,
      contentBase64: Buffer.from(bytes1).toString("base64"),
    });
    expect(first.status).toBe(201);
    expect(first.body.id).toBeTruthy();
    expect(first.body.referenceVersion).toBe(1);
    expect(first.body.projectId).toBe(projectId);
    expect(first.body.scenario).toBe(metadata1.scenario);
    expect(first.body.source).toBe(metadata1.source);
    expect(first.body.sourceKind).toBe("prototype");
    expect(first.body.device).toEqual(metadata1.device);
    expect(first.body.format).toBe("image/png");
    expect(first.body.width).toBe(640);
    expect(first.body.height).toBe(480);
    expect(first.body.bytes).toBe(bytes1.byteLength);
    expect(first.body.checksum).toBe(metadata1.checksum);
    expect(first.body.contentBase64).toBeUndefined();

    const retried = await postReference(handler, {
      metadata: metadata1,
      contentBase64: Buffer.from(bytes1).toString("base64"),
    });
    expect(retried.status).toBe(201);
    expect(retried.body.id).toBe(first.body.id);
    expect(retried.body.referenceVersion).toBe(1);

    const second = await postReference(handler, {
      metadata: metadata2,
      contentBase64: Buffer.from(bytes2).toString("base64"),
    });
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.referenceVersion).toBe(2);
    expect(second.body.checksum).toBe(
      createHash("sha256").update(bytes2).digest("hex"),
    );

    const listedResponse = await handler(
      new Request(`${baseUrl}/api/projects/${projectId}/references`),
    );
    expect(listedResponse.status).toBe(200);
    const listed = (await listedResponse.json()) as StoredReference[];
    expect(listed.map((entry) => entry.referenceVersion)).toEqual([1, 2]);
    expect(listed[0]!.checksum).toBe(metadata1.checksum);
    expect(listed[1]!.checksum).toBe(second.body.checksum);

    const filteredResponse = await handler(
      new Request(
        `${baseUrl}/api/projects/${projectId}/references?scenario=${encodeURIComponent("outro cenário")}`,
      ),
    );
    expect(filteredResponse.status).toBe(200);
    expect(await filteredResponse.json()).toEqual([]);

    const metadataResponse = await handler(
      new Request(
        `${baseUrl}/api/projects/${projectId}/references/${first.body.id}`,
      ),
    );
    expect(metadataResponse.status).toBe(200);
    expect((await metadataResponse.json()).checksum).toBe(metadata1.checksum);

    const originalResponse = await handler(
      new Request(
        `${baseUrl}/api/projects/${projectId}/references/${first.body.id}/original`,
      ),
    );
    expect(originalResponse.status).toBe(200);
    expect(originalResponse.headers.get("content-type")).toBe("image/png");
    expect(originalResponse.headers.get("x-content-sha256")).toBe(
      metadata1.checksum,
    );
    expect(
      Buffer.from(await originalResponse.arrayBuffer()),
    ).toEqual(Buffer.from(bytes1));
  });

  test("rejects invalid checksum, dimensions, project binding and secrets without persisting", async () => {
    const store = new ApprovedReferenceApiStore();
    const handler = createHandler(store);
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    const contentBase64 = Buffer.from(bytes).toString("base64");
    const cases: Array<{
      body: unknown;
      project?: string;
      status: number;
      reason?: string;
    }> = [
      {
        body: {
          metadata: { ...metadata, checksum: "0".repeat(64) },
          contentBase64,
        },
        status: 422,
        reason: "checksum-mismatch",
      },
      {
        body: {
          metadata: { ...metadata, width: 286, height: 174 },
          contentBase64,
        },
        status: 422,
        reason: "dimensions-mismatch",
      },
      {
        body: {
          metadata: { ...metadata, format: "image/gif" },
          contentBase64,
        },
        status: 422,
        reason: "unsupported-format",
      },
      {
        body: {
          metadata: { ...metadata, scenario: `token ${secret}` },
          contentBase64,
        },
        status: 422,
        reason: "secret-detected",
      },
      {
        body: { metadata: { ...metadata, projectId: "other" }, contentBase64 },
        status: 422,
        reason: "project-mismatch",
      },
      { body: { metadata, contentBase64: "not-base64!" }, status: 400 },
      { body: { metadata: null, contentBase64 }, status: 422, reason: "missing-metadata" },
      {
        body: { metadata, contentBase64 },
        project: "missing-project",
        status: 404,
      },
    ];
    for (const entry of cases) {
      const response = await postReference(
        handler,
        entry.body,
        entry.project ?? projectId,
      );
      expect(response.status, JSON.stringify(entry)).toBe(entry.status);
      if (entry.reason) {
        expect(response.body.reasons).toContain(entry.reason);
        expect(JSON.stringify(response.body)).not.toContain(secret);
      }
    }
    expect(store.records).toHaveLength(0);
    expect(store.originals.size).toBe(0);
    expect(
      store.events.some((event) => event.type === "approved-reference.rejected"),
    ).toBe(true);
    expect(JSON.stringify(store.events)).not.toContain(secret);
    expect(JSON.stringify(store.events)).not.toContain(
      Buffer.from(bytes).toString("base64"),
    );
  });

  test("returns not found for unknown projects, references and original bytes", async () => {
    const store = new ApprovedReferenceApiStore();
    const handler = createHandler(store);
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const created = await postReference(handler, {
      metadata,
      contentBase64: Buffer.from(bytes).toString("base64"),
    });
    expect(created.status).toBe(201);

    const missingProject = await handler(
      new Request(`${baseUrl}/api/projects/unknown/references`),
    );
    expect(missingProject.status).toBe(404);

    const wrongProjectList = await handler(
      new Request(`${baseUrl}/api/projects/unknown/references/${created.body.id}`),
    );
    expect(wrongProjectList.status).toBe(404);

    const wrongProjectOriginal = await handler(
      new Request(
        `${baseUrl}/api/projects/unknown/references/${created.body.id}/original`,
      ),
    );
    expect(wrongProjectOriginal.status).toBe(404);

    const missingReference = await handler(
      new Request(
        `${baseUrl}/api/projects/${projectId}/references/99999999-2222-4333-8444-555555555555`,
      ),
    );
    expect(missingReference.status).toBe(404);

    const missingOriginal = await handler(
      new Request(
        `${baseUrl}/api/projects/${projectId}/references/99999999-2222-4333-8444-555555555555/original`,
      ),
    );
    expect(missingOriginal.status).toBe(404);

    const badBody = await handler(
      new Request(`${baseUrl}/api/projects/${projectId}/references`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "[]",
      }),
    );
    expect(badBody.status).toBe(400);
  });
});
