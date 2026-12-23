import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import {
  createVisualCaptureContract,
  type VisualEvidenceMetadata,
  type VisualEvidenceRefusalReason,
} from "@software-factory/core";
import { RunnerClientError, type RunnerClient } from "./client";
import {
  collectVisualEvidence,
  deliverVisualCaptures,
  prepareVisualCaptureArea,
  renderVisualCapturePrompt,
  resolveVisualCaptureEvaluatedCommit,
  visualCapturePaths,
} from "./visual-capture";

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

const runId = "11111111-2222-4333-8444-555555555555";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const binding = { runId, baseRef, baseCommit, evaluatedCommit };

function contract() {
  return createVisualCaptureContract({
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
  });
}

function metadataFor(
  index = 0,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const scenario = contract().scenarios[index]!;
  return {
    scenario: scenario.scenario,
    steps: scenario.steps,
    expectedResult: scenario.expectedResult,
    observedResult: "resultado observado",
    device: scenario.device,
    ...overrides,
  };
}

function fixtureRoot() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "sf-visual-")));
  const runRoot = path.join(root, "runs", runId);
  mkdirSync(runRoot, { recursive: true });
  return { root, runRoot };
}

function writeManifest(
  runRoot: string,
  captures: Array<{ file: string; metadata?: unknown }>,
  files: Record<string, Uint8Array | string> = {},
) {
  const dir = visualCapturePaths(runRoot).directory;
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({ version: 1, captures }),
  );
}

describe("runner visual capture contract area", () => {
  test("prepares the authorized capture area with the contract and renders harness instructions", () => {
    const { runRoot } = fixtureRoot();
    const prepared = prepareVisualCaptureArea(runRoot, contract());
    expect(prepared.directory).toBe(visualCapturePaths(runRoot).directory);
    expect(existsSync(prepared.directory)).toBe(true);
    expect(existsSync(prepared.contractPath)).toBe(true);
    expect(JSON.parse(readFileSync(prepared.contractPath, "utf8"))).toEqual(
      contract(),
    );
    const prompt = renderVisualCapturePrompt(contract(), prepared);
    for (const token of [
      "checkout com carrinho válido",
      "checkout vazio",
      "desktop-chrome",
      "1440×900",
      "mobile-safari",
      "390×844",
      "abrir catálogo",
      "resumo do pedido visível",
      "mensagem de carrinho vazio visível",
      prepared.directory,
      prepared.manifestPath,
      prepared.contractPath,
    ]) {
      expect(prompt).toContain(token);
    }
  });

  test("collects original bytes and metadata from the authorized area and binds them to base/commit", () => {
    const { runRoot } = fixtureRoot();
    const bytes = makePng(640, 480);
    writeManifest(
      runRoot,
      [
        { file: "checkout.png", metadata: metadataFor(0) },
        { file: "empty.png", metadata: metadataFor(1) },
      ],
      { "checkout.png": bytes, "empty.png": makePng(390, 844) },
    );
    const collected = collectVisualEvidence({
      runRoot,
      contract: contract(),
      binding,
    });
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;
    expect(collected.captures).toHaveLength(2);
    const first = collected.captures.find(
      (capture) => capture.metadata.scenario === "checkout com carrinho válido",
    )!;
    expect(first.bytes.equals(bytes)).toBe(true);
    expect(first.metadata).toMatchObject({
      runId,
      baseRef,
      baseCommit,
      evaluatedCommit,
      scenario: "checkout com carrinho válido",
      format: "image/png",
      width: 640,
      height: 480,
      bytes: bytes.byteLength,
      checksum: createHash("sha256").update(bytes).digest("hex"),
      role: "original",
    });
  });

  test("refuses missing capture, partial coverage and missing metadata", () => {
    const { runRoot } = fixtureRoot();
    const missing = collectVisualEvidence({
      runRoot,
      contract: contract(),
      binding,
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reasons).toContain("missing-capture");

    writeManifest(
      runRoot,
      [{ file: "checkout.png", metadata: metadataFor(0) }],
      { "checkout.png": makePng(640, 480) },
    );
    const partial = collectVisualEvidence({
      runRoot,
      contract: contract(),
      binding,
    });
    expect(partial.ok).toBe(false);
    if (!partial.ok) {
      expect(partial.reasons).toContain("missing-capture");
      expect(partial.missingScenarios).toEqual(["checkout vazio"]);
    }

    const missingMetaRoot = fixtureRoot().runRoot;
    writeManifest(missingMetaRoot, [{ file: "checkout.png" }], {
      "checkout.png": makePng(640, 480),
    });
    const missingMetadata = collectVisualEvidence({
      runRoot: missingMetaRoot,
      contract: contract(),
      binding,
    });
    expect(missingMetadata.ok).toBe(false);
    if (!missingMetadata.ok)
      expect(missingMetadata.reasons).toContain("missing-metadata");

    const missingFieldRoot = fixtureRoot().runRoot;
    const withoutSteps = metadataFor(0);
    delete withoutSteps.steps;
    writeManifest(
      missingFieldRoot,
      [
        { file: "checkout.png", metadata: withoutSteps },
        { file: "empty.png", metadata: metadataFor(1) },
      ],
      { "checkout.png": makePng(640, 480), "empty.png": makePng(390, 844) },
    );
    const missingField = collectVisualEvidence({
      runRoot: missingFieldRoot,
      contract: contract(),
      binding,
    });
    expect(missingField.ok).toBe(false);
    if (!missingField.ok) expect(missingField.reasons).toContain("missing-field");
  });

  test("refuses reduced resolution, derivative images, wrong binding and contract mismatch", () => {
    const cases: Array<{
      name: string;
      metadata: Record<string, unknown>;
      bytes?: Buffer;
      expected: VisualEvidenceRefusalReason;
    }> = [
      {
        name: "reduced resolution",
        metadata: metadataFor(0),
        bytes: makePng(286, 174),
        expected: "dimensions-too-small",
      },
      {
        name: "declared dimensions diverge",
        metadata: metadataFor(0, { width: 640, height: 480 }),
        bytes: makePng(286, 174),
        expected: "dimensions-mismatch",
      },
      {
        name: "thumbnail as original",
        metadata: metadataFor(0, { role: "thumbnail" }),
        expected: "derivative-not-original",
      },
      {
        name: "derived image marker",
        metadata: metadataFor(0, { derivedFrom: "d".repeat(64) }),
        expected: "derivative-not-original",
      },
      {
        name: "wrong commit",
        metadata: metadataFor(0, { evaluatedCommit: "c".repeat(40) }),
        expected: "binding-mismatch",
      },
      {
        name: "wrong base",
        metadata: metadataFor(0, { baseCommit: "c".repeat(40) }),
        expected: "binding-mismatch",
      },
      {
        name: "contract steps mismatch",
        metadata: metadataFor(0, { steps: ["outro passo"] }),
        expected: "contract-mismatch",
      },
      {
        name: "contract expected result mismatch",
        metadata: metadataFor(0, { expectedResult: "outro resultado" }),
        expected: "contract-mismatch",
      },
    ];
    for (const entry of cases) {
      const { runRoot } = fixtureRoot();
      writeManifest(
        runRoot,
        [
          { file: "checkout.png", metadata: entry.metadata },
          { file: "empty.png", metadata: metadataFor(1) },
        ],
        {
          "checkout.png": entry.bytes ?? makePng(640, 480),
          "empty.png": makePng(390, 844),
        },
      );
      const collected = collectVisualEvidence({
        runRoot,
        contract: contract(),
        binding,
      });
      expect(collected.ok, entry.name).toBe(false);
      if (!collected.ok)
        expect(collected.reasons, entry.name).toContain(entry.expected);
    }
  });

  test("refuses files outside the authorized area, symlinks and secret-bearing metadata", () => {
    const { root, runRoot } = fixtureRoot();
    const outside = path.join(root, "outside.png");
    writeFileSync(outside, makePng(640, 480));
    writeManifest(
      runRoot,
      [
        { file: "../outside.png", metadata: metadataFor(0) },
        { file: "empty.png", metadata: metadataFor(1) },
      ],
      { "empty.png": makePng(390, 844) },
    );
    const traversal = collectVisualEvidence({
      runRoot,
      contract: contract(),
      binding,
    });
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) expect(traversal.reasons).toContain("invalid-field");

    const symlinkRoot = fixtureRoot().runRoot;
    const dir = visualCapturePaths(symlinkRoot).directory;
    mkdirSync(dir, { recursive: true });
    symlinkSync(outside, path.join(dir, "checkout.png"));
    writeFileSync(
      path.join(dir, "empty.png"),
      makePng(390, 844),
    );
    writeFileSync(
      path.join(dir, "manifest.json"),
      JSON.stringify({
        version: 1,
        captures: [
          { file: "checkout.png", metadata: metadataFor(0) },
          { file: "empty.png", metadata: metadataFor(1) },
        ],
      }),
    );
    const symlink = collectVisualEvidence({
      runRoot: symlinkRoot,
      contract: contract(),
      binding,
    });
    expect(symlink.ok).toBe(false);
    if (!symlink.ok) expect(symlink.reasons).toContain("invalid-field");

    const secretRoot = fixtureRoot().runRoot;
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    writeManifest(
      secretRoot,
      [
        { file: "checkout.png", metadata: metadataFor(0, { scenario: `token ${secret}` }) },
        { file: "empty.png", metadata: metadataFor(1) },
      ],
      { "checkout.png": makePng(640, 480), "empty.png": makePng(390, 844) },
    );
    const secretResult = collectVisualEvidence({
      runRoot: secretRoot,
      contract: contract(),
      binding,
      knownSecrets: [secret],
    });
    expect(secretResult.ok).toBe(false);
    if (!secretResult.ok) {
      expect(secretResult.reasons).toContain("secret-detected");
      expect(JSON.stringify(secretResult)).not.toContain(secret);
    }
  });
});

describe("runner visual capture binding", () => {
  test("uses the base commit for read-only tasks without a produced commit", () => {
    expect(
      resolveVisualCaptureEvaluatedCommit({
        task: "explore",
        baseCommit,
        resultCommit: null,
      }),
    ).toBe(baseCommit);
    expect(
      resolveVisualCaptureEvaluatedCommit({
        task: "implement",
        baseCommit,
        resultCommit: null,
      }),
    ).toBeNull();
    expect(
      resolveVisualCaptureEvaluatedCommit({
        task: "implement",
        baseCommit,
        resultCommit: evaluatedCommit,
      }),
    ).toBe(evaluatedCommit);
    expect(
      resolveVisualCaptureEvaluatedCommit({
        task: "rework",
        baseCommit,
        codeDeliveryCommit: evaluatedCommit,
        resultCommit: "c".repeat(40),
      }),
    ).toBe(evaluatedCommit);
  });
});

describe("runner visual capture delivery", () => {
  test("delivers originals and metadata to the orchestrator with fencing authority", async () => {
    const { runRoot } = fixtureRoot();
    const bytes = makePng(640, 480);
    writeManifest(
      runRoot,
      [
        { file: "checkout.png", metadata: metadataFor(0) },
        { file: "empty.png", metadata: metadataFor(1) },
      ],
      { "checkout.png": bytes, "empty.png": makePng(390, 844) },
    );
    const collected = collectVisualEvidence({
      runRoot,
      contract: contract(),
      binding,
    });
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;
    const calls: Array<{ pathname: string; body: any }> = [];
    const client: Pick<RunnerClient, "post"> = {
      async post<T>(pathname: string, body: unknown): Promise<T> {
        calls.push({ pathname, body });
        return {
          records: (body as { captures: unknown[] }).captures.map(
            (_, index) => ({ id: `evidence-${index + 1}` }),
          ),
        } as T;
      },
    };
    const delivered = await deliverVisualCaptures(client, {
      runId,
      runnerId: "capture-runner",
      fencingToken: 3,
      captures: collected.captures,
    });
    expect(delivered.ok).toBe(true);
    if (delivered.ok) expect(delivered.records).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.pathname).toBe(
      `/api/runs/${runId}/visual-evidence/batch`,
    );
    expect(calls[0]!.body).toMatchObject({
      runnerId: "capture-runner",
      fencingToken: 3,
    });
    expect(calls[0]!.body.captures).toHaveLength(2);
    expect(calls[0]!.body.captures[0].contentBase64).toBe(
      bytes.toString("base64"),
    );
    expect(calls[0]!.body.captures[0].metadata.checksum).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
  });

  test("returns deterministic refusal reasons when the orchestrator rejects a capture", async () => {
    const { runRoot } = fixtureRoot();
    writeManifest(
      runRoot,
      [
        { file: "checkout.png", metadata: metadataFor(0) },
        { file: "empty.png", metadata: metadataFor(1) },
      ],
      { "checkout.png": makePng(640, 480), "empty.png": makePng(390, 844) },
    );
    const collected = collectVisualEvidence({
      runRoot,
      contract: contract(),
      binding,
    });
    expect(collected.ok).toBe(true);
    if (!collected.ok) return;
    const calls: Array<{ pathname: string; body: any }> = [];
    const client: Pick<RunnerClient, "post"> = {
      async post<T>(pathname: string, body: unknown): Promise<T> {
        calls.push({ pathname, body });
        throw new RunnerClientError(
          "POST",
          pathname,
          422,
          "invalid visual evidence: dimensions-too-small",
        );
      },
    };
    const delivered = await deliverVisualCaptures(client, {
      runId,
      runnerId: "capture-runner",
      fencingToken: 3,
      captures: collected.captures,
    });
    expect(delivered.ok).toBe(false);
    if (!delivered.ok) {
      expect(delivered.reasons).toContain("dimensions-too-small");
      expect(delivered.status).toBe(422);
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]!.pathname).toBe(
      `/api/runs/${runId}/visual-evidence/batch`,
    );
    expect(calls[0]!.body.captures).toHaveLength(2);
  });
});
