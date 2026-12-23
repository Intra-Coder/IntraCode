import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import {
  VISUAL_CAPTURE_CONTRACT_KIND,
  VISUAL_CAPTURE_CONTRACT_VERSION,
  VISUAL_EVIDENCE_REFUSAL_REASONS,
  createVisualCaptureContract,
  createVisualEvidenceMetadata,
  evaluateVisualCaptureCoverage,
  validateVisualCaptureContract,
  validateVisualEvidenceAgainstContract,
  type VisualCaptureContract,
  type VisualCaptureContractRefusalReason,
  type VisualEvidenceMetadata,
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

const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const runId = "11111111-2222-4333-8444-555555555555";

function validContractInput() {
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
        steps: [
          "abrir o catálogo",
          "adicionar item ao carrinho",
          "abrir o checkout",
        ],
        expectedResult: "resumo do pedido e botão de pagamento visíveis",
      },
      {
        scenario: "checkout vazio",
        device: {
          name: "mobile-safari",
          viewportWidth: 390,
          viewportHeight: 844,
          pixelRatio: 2,
        },
        steps: ["abrir o carrinho vazio"],
        expectedResult: "mensagem de carrinho vazio visível",
      },
    ],
  };
}

function validEvidence(
  contract: VisualCaptureContract,
  index = 0,
  overrides: Partial<VisualEvidenceMetadata> = {},
): VisualEvidenceMetadata {
  const scenario = contract.scenarios[index]!;
  return {
    ...createVisualEvidenceMetadata({
      bytes: makePng(640, 480),
      runId,
      baseRef,
      baseCommit,
      evaluatedCommit,
      scenario: scenario.scenario,
      steps: scenario.steps,
      expectedResult: scenario.expectedResult,
      observedResult: "resultado observado renderizado",
      device: scenario.device,
    }),
    ...overrides,
  };
}

describe("visual capture contract", () => {
  test("accepts a contract declaring required scenarios, device/viewport, steps and expected result", () => {
    const result = validateVisualCaptureContract(validContractInput());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.contract.version).toBe(VISUAL_CAPTURE_CONTRACT_VERSION);
    expect(result.contract.kind).toBe(VISUAL_CAPTURE_CONTRACT_KIND);
    expect(result.contract.scenarios).toHaveLength(2);
    expect(result.contract.scenarios[0]).toMatchObject({
      scenario: "checkout com carrinho válido",
      device: {
        name: "desktop-chrome",
        viewportWidth: 1440,
        viewportHeight: 900,
        pixelRatio: 1,
      },
      steps: [
        "abrir o catálogo",
        "adicionar item ao carrinho",
        "abrir o checkout",
      ],
      expectedResult: "resumo do pedido e botão de pagamento visíveis",
    });

    const created = createVisualCaptureContract(validContractInput());
    expect(created.scenarios).toHaveLength(2);
  });

  test("rejects contracts with missing scenarios, required fields, duplicate scenario/device, unsupported version or secrets", () => {
    const base = validContractInput();
    const cases: Array<{
      name: string;
      input: unknown;
      reason: VisualCaptureContractRefusalReason;
    }> = [
      { name: "not object", input: null, reason: "missing-field" },
      {
        name: "missing scenarios",
        input: { version: 1 },
        reason: "missing-field",
      },
      {
        name: "empty scenarios",
        input: { version: 1, scenarios: [] },
        reason: "empty-scenarios",
      },
      {
        name: "unsupported version",
        input: { ...base, version: 2 },
        reason: "unsupported-version",
      },
      {
        name: "missing scenario name",
        input: {
          version: 1,
          scenarios: [{ ...base.scenarios[0]!, scenario: "" }],
        },
        reason: "missing-field",
      },
      {
        name: "missing device",
        input: {
          version: 1,
          scenarios: [{ ...base.scenarios[0]!, device: undefined }],
        },
        reason: "missing-field",
      },
      {
        name: "invalid viewport",
        input: {
          version: 1,
          scenarios: [
            {
              ...base.scenarios[0]!,
              device: {
                name: "desktop-chrome",
                viewportWidth: 0,
                viewportHeight: 900,
              },
            },
          ],
        },
        reason: "invalid-field",
      },
      {
        name: "empty steps",
        input: {
          version: 1,
          scenarios: [{ ...base.scenarios[0]!, steps: [] }],
        },
        reason: "missing-field",
      },
      {
        name: "missing expected result",
        input: {
          version: 1,
          scenarios: [{ ...base.scenarios[0]!, expectedResult: "" }],
        },
        reason: "missing-field",
      },
      {
        name: "duplicate scenario and device",
        input: {
          version: 1,
          scenarios: [base.scenarios[0]!, { ...base.scenarios[0]! }],
        },
        reason: "duplicate-scenario",
      },
      {
        name: "duplicate scenario and device with different steps",
        input: {
          version: 1,
          scenarios: [
            base.scenarios[0]!,
            { ...base.scenarios[0]!, steps: ["outro passo"] },
          ],
        },
        reason: "duplicate-scenario",
      },
      {
        name: "secret in contract",
        input: {
          version: 1,
          scenarios: [
            {
              ...base.scenarios[0]!,
              expectedResult:
                "token ghp_abcdefghijklmnopqrstuvwxyz123456",
            },
          ],
        },
        reason: "secret-detected",
      },
    ];
    for (const entry of cases) {
      const result = validateVisualCaptureContract(entry.input);
      expect(result.ok, entry.name).toBe(false);
      if (!result.ok) {
        expect(result.reasons, entry.name).toContain(entry.reason);
        expect(result.error, entry.name).not.toContain("ghp_");
        expect(JSON.stringify(result), entry.name).not.toContain("ghp_");
      }
      expect(() => createVisualCaptureContract(entry.input), entry.name).toThrow();
    }
  });

  test("matches evidence against the exact contracted scenario, device, steps and expected result", () => {
    const contract = createVisualCaptureContract(validContractInput());
    const evidence = validEvidence(contract, 0);
    const matched = validateVisualEvidenceAgainstContract(evidence, contract);
    expect(matched.ok).toBe(true);
    expect(matched.reasons).toEqual([]);

    const mismatches: Array<{ name: string; evidence: VisualEvidenceMetadata }> = [
      {
        name: "unknown scenario",
        evidence: { ...evidence, scenario: "outro cenário" },
      },
      {
        name: "different device",
        evidence: {
          ...evidence,
          device: { ...evidence.device, name: "firefox" },
        },
      },
      {
        name: "different viewport",
        evidence: {
          ...evidence,
          device: { ...evidence.device, viewportWidth: 1280 },
        },
      },
      {
        name: "omitted pixel ratio",
        evidence: {
          ...evidence,
          device: {
            name: evidence.device.name,
            viewportWidth: evidence.device.viewportWidth,
            viewportHeight: evidence.device.viewportHeight,
          },
        },
      },
      {
        name: "different pixel ratio",
        evidence: {
          ...evidence,
          device: { ...evidence.device, pixelRatio: 2 },
        },
      },
      {
        name: "different steps",
        evidence: { ...evidence, steps: ["abrir o catálogo"] },
      },
      {
        name: "different expected result",
        evidence: { ...evidence, expectedResult: "outro resultado" },
      },
    ];
    for (const entry of mismatches) {
      const result = validateVisualEvidenceAgainstContract(
        entry.evidence,
        contract,
      );
      expect(result.ok, entry.name).toBe(false);
      if (!result.ok) expect(result.reasons).toContain("contract-mismatch");
    }
    expect(VISUAL_EVIDENCE_REFUSAL_REASONS).toContain("contract-mismatch");
    expect(VISUAL_EVIDENCE_REFUSAL_REASONS).toContain("missing-capture");
  });

  test("refuses coverage when a required scenario is missing and ignores wrong bindings", () => {
    const contract = createVisualCaptureContract(validContractInput());
    const first = validEvidence(contract, 0);
    const partial = evaluateVisualCaptureCoverage(contract, [first], {
      expected: { runId, baseRef, baseCommit, evaluatedCommit },
    });
    expect(partial.ok).toBe(false);
    expect(partial.reasons).toContain("missing-capture");
    expect(partial.covered.map((scenario) => scenario.scenario)).toEqual([
      "checkout com carrinho válido",
    ]);
    expect(partial.missing.map((scenario) => scenario.scenario)).toEqual([
      "checkout vazio",
    ]);

    const wrongBinding = evaluateVisualCaptureCoverage(
      contract,
      [first],
      {
        expected: {
          runId,
          baseRef,
          baseCommit,
          evaluatedCommit: "c".repeat(40),
        },
      },
    );
    expect(wrongBinding.ok).toBe(false);
    expect(wrongBinding.missing).toHaveLength(2);

    const complete = evaluateVisualCaptureCoverage(
      contract,
      [first, validEvidence(contract, 1)],
      { expected: { runId, baseRef, baseCommit, evaluatedCommit } },
    );
    expect(complete.ok).toBe(true);
    expect(complete.reasons).toEqual([]);
    expect(complete.missing).toEqual([]);
  });
});
