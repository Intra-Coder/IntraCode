import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import {
  validateApprovedReference,
  type ApprovedReferenceMetadata,
} from "@software-factory/core";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function makePng(width: number, height: number, variant: number): Buffer {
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

interface StoredReference extends ApprovedReferenceMetadata {
  id: string;
  referenceVersion: number;
  createdAt: string;
}

const projectId = "exemplo";
let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
const records: StoredReference[] = [];
const originals = new Map<string, Buffer>();
const tempDir = mkdtempSync(path.join(os.tmpdir(), "sf-cli-ref-"));
const file1 = path.join(tempDir, "reference-v1.png");
const file2 = path.join(tempDir, "reference-v2.png");
const bytes1 = makePng(640, 480, 1);
const bytes2 = makePng(800, 600, 2);
const cliPath = path.join(import.meta.dir, "index.ts");

async function runCli(args: string[]) {
  const proc = Bun.spawn([process.execPath, cliPath, ...args], {
    env: { ...process.env, FACTORY_ORCHESTRATOR_URL: baseUrl },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { status, stdout, stderr };
}

beforeAll(() => {
  writeFileSync(file1, bytes1);
  writeFileSync(file2, bytes2);
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const collection =
        url.pathname === `/api/projects/${projectId}/references`;
      if (collection && request.method === "GET") {
        const scenario = url.searchParams.get("scenario");
        const device = url.searchParams.get("device");
        const list = records.filter(
          (record) =>
            (scenario === null || record.scenario === scenario) &&
            (device === null || record.device.name === device),
        );
        return Response.json(list);
      }
      if (collection && request.method === "POST") {
        const body = (await request.json()) as {
          metadata?: unknown;
          contentBase64?: unknown;
        };
        const bytes =
          typeof body.contentBase64 === "string"
            ? Buffer.from(body.contentBase64, "base64")
            : new Uint8Array();
        const validation = validateApprovedReference(
          { metadata: body.metadata, bytes },
          { expectedProjectId: projectId },
        );
        if (!validation.ok)
          return Response.json(
            { error: validation.error, reasons: validation.reasons },
            { status: 422 },
          );
        const metadata = validation.metadata;
        const existing = records.find(
          (record) =>
            record.scenario === metadata.scenario &&
            record.source === metadata.source &&
            record.sourceKind === metadata.sourceKind &&
            record.checksum === metadata.checksum &&
            record.device.name === metadata.device.name &&
            record.device.viewportWidth === metadata.device.viewportWidth &&
            record.device.viewportHeight === metadata.device.viewportHeight,
        );
        if (existing) return Response.json(existing, { status: 201 });
        const scope = records.filter(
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
            scope.reduce(
              (max, entry) => Math.max(max, entry.referenceVersion),
              0,
            ) + 1,
          createdAt: new Date().toISOString(),
          ...metadata,
        };
        records.push(structuredClone(record));
        originals.set(record.id, Buffer.from(bytes));
        return Response.json(record, { status: 201 });
      }
      const originalMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/references\/([^/]+)\/original$/,
      );
      if (originalMatch && request.method === "GET") {
        const record = records.find((entry) => entry.id === originalMatch[2]);
        const bytes = record ? originals.get(record.id) : undefined;
        if (!record || !bytes)
          return Response.json(
            { error: "approved reference original not found" },
            { status: 404 },
          );
        return new Response(new Uint8Array(bytes), {
          status: 200,
          headers: {
            "content-type": record.format,
            "content-length": String(bytes.length),
            "x-content-sha256": record.checksum,
          },
        });
      }
      const detailMatch = url.pathname.match(
        /^\/api\/projects\/([^/]+)\/references\/([^/]+)$/,
      );
      if (detailMatch && request.method === "GET") {
        const record = records.find((entry) => entry.id === detailMatch[2]);
        return record
          ? Response.json(record)
          : Response.json(
              { error: "approved reference not found" },
              { status: 404 },
            );
      }
      return Response.json({ error: "not found" }, { status: 404 });
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
  rmSync(tempDir, { recursive: true, force: true });
});

describe("approved reference CLI", () => {
  test("registers versions, lists and shows them, and rejects invalid checksum or dimensions", async () => {
    const baseArgs = [
      "reference",
      "add",
      "--project",
      projectId,
      "--scenario",
      "checkout com carrinho",
      "--source",
      "https://design.exemplo.fixture/checkout-v2",
      "--source-kind",
      "prototype",
      "--device",
      "desktop-chrome",
      "--viewport",
      "1440x900",
      "--pixel-ratio",
      "1",
    ];
    const first = await runCli([...baseArgs, "--file", file1, "--json"]);
    expect(first.status, first.stderr).toBe(0);
    const firstRecord = JSON.parse(first.stdout) as StoredReference;
    expect(firstRecord.referenceVersion).toBe(1);
    expect(firstRecord.checksum).toBe(
      createHash("sha256").update(bytes1).digest("hex"),
    );
    expect(firstRecord.width).toBe(640);
    expect(firstRecord.height).toBe(480);
    expect(firstRecord.sourceKind).toBe("prototype");

    const retried = await runCli([...baseArgs, "--file", file1, "--json"]);
    expect(retried.status, retried.stderr).toBe(0);
    const retriedRecord = JSON.parse(retried.stdout) as StoredReference;
    expect(retriedRecord.id).toBe(firstRecord.id);
    expect(retriedRecord.referenceVersion).toBe(1);

    const second = await runCli([
      ...baseArgs,
      "--source",
      "https://design.exemplo.fixture/checkout-v3",
      "--file",
      file2,
      "--json",
    ]);
    expect(second.status, second.stderr).toBe(0);
    const secondRecord = JSON.parse(second.stdout) as StoredReference;
    expect(secondRecord.referenceVersion).toBe(2);
    expect(secondRecord.source).toBe(
      "https://design.exemplo.fixture/checkout-v3",
    );
    expect(secondRecord.checksum).toBe(
      createHash("sha256").update(bytes2).digest("hex"),
    );

    const listed = await runCli([
      "references",
      "--project",
      projectId,
      "--scenario",
      "checkout com carrinho",
      "--json",
    ]);
    expect(listed.status, listed.stderr).toBe(0);
    const listedRecords = JSON.parse(listed.stdout) as StoredReference[];
    expect(listedRecords.map((record) => record.referenceVersion)).toEqual([
      1, 2,
    ]);

    const addedText = await runCli([
      ...baseArgs,
      "--file",
      file1,
    ]);
    expect(addedText.status, addedText.stderr).toBe(0);
    expect(addedText.stdout).toContain(firstRecord.id);

    const listedText = await runCli([
      "references",
      "--project",
      projectId,
      "--scenario",
      "checkout com carrinho",
    ]);
    expect(listedText.status, listedText.stderr).toBe(0);
    expect(listedText.stdout).toContain("Referências aprovadas (2):");
    for (const token of [
      firstRecord.id,
      secondRecord.id,
      "v1",
      "v2",
      "checkout com carrinho",
      "desktop-chrome 1440×900",
      "640×480",
      firstRecord.checksum,
      secondRecord.checksum,
      "https://design.exemplo.fixture/checkout-v2",
    ]) {
      expect(listedText.stdout).toContain(token);
    }

    const shown = await runCli([
      "reference",
      "show",
      firstRecord.id,
      "--project",
      projectId,
      "--json",
    ]);
    expect(shown.status, shown.stderr).toBe(0);
    expect((JSON.parse(shown.stdout) as StoredReference).id).toBe(
      firstRecord.id,
    );

    const badChecksum = await runCli([
      ...baseArgs,
      "--scenario",
      "outro cenário",
      "--file",
      file1,
      "--checksum",
      "0".repeat(64),
    ]);
    expect(badChecksum.status).not.toBe(0);
    expect(badChecksum.stderr).toContain("checksum-mismatch");

    const badDimensions = await runCli([
      ...baseArgs,
      "--scenario",
      "outro cenário",
      "--file",
      file1,
      "--width",
      "286",
      "--height",
      "174",
    ]);
    expect(badDimensions.status).not.toBe(0);
    expect(badDimensions.stderr).toContain("dimensions-mismatch");
    expect(records).toHaveLength(2);
  });

  test("recovers a version byte a byte through the CLI and API depth", async () => {
    const added = await runCli([
      "reference",
      "add",
      "--project",
      projectId,
      "--scenario",
      "mobile checkout",
      "--source",
      "design-system/checkout@v4",
      "--source-kind",
      "design-system",
      "--device",
      "mobile-safari",
      "--viewport",
      "390x844",
      "--pixel-ratio",
      "3",
      "--file",
      file2,
      "--json",
    ]);
    expect(added.status, added.stderr).toBe(0);
    const record = JSON.parse(added.stdout) as StoredReference;
    expect(record.referenceVersion).toBe(1);
    expect(record.sourceKind).toBe("design-system");

    const outputPath = path.join(tempDir, "recovered.png");
    const recovered = await runCli([
      "reference",
      "original",
      record.id,
      "--project",
      projectId,
      "--output",
      outputPath,
    ]);
    expect(recovered.status, recovered.stderr).toBe(0);
    expect(recovered.stdout).toContain(record.checksum);
    expect(Buffer.compare(readFileSync(outputPath), bytes2)).toBe(0);
  });
});
