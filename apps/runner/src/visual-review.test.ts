import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import {
  createApprovedReferenceMetadata,
  createVisualCaptureContract,
  createVisualEvidenceMetadata,
  validateVisualReviewArtifact,
} from "@software-factory/core";
import {
  finalizeVisualReviewArtifact,
  materializeVisualReviewContext,
  parseVisualReviewContext,
  parseVisualReviewOutput,
  readMaterializedVisualReviewFiles,
  renderVisualReviewPrompt,
  validateStagedVisualReview,
  type VisualReviewContext,
} from "./visual-review";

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

const sha256 = (value: Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

const sourceRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
const projectId = "fixture-visual";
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

const evidenceBytes = makePng(640, 480, 1);
const referenceBytes = makePng(640, 480, 2);
const evidenceMetadata = createVisualEvidenceMetadata({
  bytes: evidenceBytes,
  runId: sourceRunId,
  baseRef,
  baseCommit,
  evaluatedCommit,
  scenario,
  steps: contract.scenarios[0]!.steps,
  expectedResult: contract.scenarios[0]!.expectedResult,
  observedResult: "resumo visível",
  device,
});
const referenceMetadata = createApprovedReferenceMetadata({
  bytes: referenceBytes,
  projectId,
  scenario,
  source: "https://design.exemplo.fixture/v1",
  sourceKind: "prototype",
  device,
});

function context(): VisualReviewContext {
  return parseVisualReviewContext({
    sourceRunId,
    projectId,
    captureContract: contract,
    references: [
      {
        referenceId: "reference-1",
        referenceVersion: 1,
        ...referenceMetadata,
      },
    ],
    evidence: [
      {
        id: "evidence-1",
        ...evidenceMetadata,
      },
    ],
    missingReferences: [],
  });
}

function tempRunRoot() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "sf-visual-review-")));
  const runRoot = path.join(root, "runs", reviewRunId);
  mkdirSync(runRoot, { recursive: true });
  return runRoot;
}

describe("runner visual review context and artifact", () => {
  test("parses, materializes originals and renders reference/version/device/scenario instructions", async () => {
    const parsed = context();
    expect(parsed.captureContract.scenarios).toHaveLength(1);
    expect(parsed.references[0]).toMatchObject({
      referenceId: "reference-1",
      referenceVersion: 1,
      scenario,
      device,
      checksum: sha256(referenceBytes),
    });
    expect(() =>
      parseVisualReviewContext({ ...parsed, sourceRunId: "" }),
    ).toThrow();
    expect(() =>
      parseVisualReviewContext({ ...parsed, captureContract: null }),
    ).toThrow();

    const runRoot = tempRunRoot();
    const fetched: string[] = [];
    const materialized = await materializeVisualReviewContext({
      runRoot,
      context: parsed,
      fetchBytes: async (pathname) => {
        fetched.push(pathname);
        if (pathname.includes("/visual-evidence/evidence-1/original"))
          return evidenceBytes;
        if (pathname.includes("/references/reference-1/original"))
          return referenceBytes;
        throw new Error("not found");
      },
    });
    expect(fetched).toEqual([
      `/api/runs/${sourceRunId}/visual-evidence/evidence-1/original`,
      `/api/projects/${projectId}/references/reference-1/original`,
    ]);
    expect(materialized.evidenceFiles["evidence-1"]).toBeTruthy();
    expect(materialized.referenceFiles["reference-1"]).toBeTruthy();
    expect(
      Buffer.compare(
        readFileSync(materialized.evidenceFiles["evidence-1"]!),
        evidenceBytes,
      ),
    ).toBe(0);
    expect(
      Buffer.compare(
        readFileSync(materialized.referenceFiles["reference-1"]!),
        referenceBytes,
      ),
    ).toBe(0);
    const manifest = JSON.parse(readFileSync(materialized.contextPath, "utf8"));
    expect(manifest.references[0]).toMatchObject({
      referenceId: "reference-1",
      referenceVersion: 1,
      scenario,
      device,
      checksum: sha256(referenceBytes),
    });
    expect(manifest.evidence[0]).toMatchObject({
      evidenceId: "evidence-1",
      checksum: sha256(evidenceBytes),
    });

    const prompt = renderVisualReviewPrompt(parsed, materialized);
    for (const token of [
      scenario,
      "desktop-chrome 1440×900 @1x",
      "referência aprovada v1",
      "reference-1",
      sha256(referenceBytes),
      sha256(evidenceBytes),
      materialized.contextPath,
      materialized.referenceFiles["reference-1"]!,
      materialized.evidenceFiles["evidence-1"]!,
      "formato, dimensões, checksum e vínculo",
      '"visual"',
      '"deviation"',
    ]) {
      expect(prompt).toContain(token);
    }
  });

  test("fails closed when persisted evidence or reference bytes cannot be materialized", async () => {
    for (const failing of ["/visual-evidence/", "/references/"]) {
      const parsed = context();
      const runRoot = tempRunRoot();
      await expect(
        materializeVisualReviewContext({
          runRoot,
          context: parsed,
          fetchBytes: async (pathname) => {
            if (pathname.includes(failing)) throw new Error("not found");
            return pathname.includes("/visual-evidence/")
              ? evidenceBytes
              : referenceBytes;
          },
        }),
      ).rejects.toThrow(/visual review (evidence|reference) unavailable/);
      expect(
        existsSync(path.join(runRoot, "visual-review", "context.json")),
      ).toBe(false);
    }
  });

  test("refuses to finalize when reference bytes are missing", () => {
    const parsed = context();
    const reviewer = {
      runId: "",
      runnerId: "review-runner",
      role: "reviewer" as const,
      harness: "opencode",
      agent: "opencode-go/reviewer#low",
    };
    expect(() =>
      finalizeVisualReviewArtifact({
        runId: reviewRunId,
        reviewer,
        binding: { sourceRunId, baseRef, baseCommit, evaluatedCommit },
        context: parsed,
        evidenceBytes: { "evidence-1": evidenceBytes },
        referenceBytes: {},
        decision: { verdict: "approved", findings: [] },
      }),
    ).toThrow(/reference bytes unavailable/);
  });

  test("parses combined review and visual JSON output", () => {
    const parsed = parseVisualReviewOutput(
      '```json\n{"verdict":"approved","findings":[],"visual":{"verdict":"findings","findings":[{"severity":"high","referenceId":"reference-1","referenceVersion":1,"scenario":"checkout com carrinho válido","device":{"name":"desktop-chrome","viewportWidth":1440,"viewportHeight":900,"pixelRatio":1},"deviation":"botão ausente","evidence":"captura 640×480"}]}}\n```',
    );
    expect(parsed.decision.verdict).toBe("approved");
    expect(parsed.visual?.verdict).toBe("findings");
    expect(parsed.visual?.findings[0]).toMatchObject({
      severity: "high",
      referenceId: "reference-1",
      referenceVersion: 1,
      scenario,
      device,
      deviation: "botão ausente",
    });
    const withoutVisual = parseVisualReviewOutput(
      '{"verdict":"approved","findings":[]}',
    );
    expect(withoutVisual.visual).toBeNull();
    expect(() =>
      parseVisualReviewOutput(
        '{"verdict":"approved","findings":[],"visual":{"verdict":"approved","findings":[{"severity":"critical","referenceId":"reference-1","referenceVersion":1,"scenario":"checkout com carrinho válido","device":{"name":"desktop-chrome","viewportWidth":1440,"viewportHeight":900},"deviation":"x","evidence":"y"}]}}',
      ),
    ).toThrow(/blocking-finding/);
  });

  test("finalizes and stages an independent visual review artifact with checks and structured findings", async () => {
    const parsed = context();
    const runRoot = tempRunRoot();
    const materialized = await materializeVisualReviewContext({
      runRoot,
      context: parsed,
      fetchBytes: async (pathname) =>
        pathname.includes("/visual-evidence/")
          ? evidenceBytes
          : referenceBytes,
    });
    const { evidenceBytes: loadedEvidence, referenceBytes: loadedReferences } =
      readMaterializedVisualReviewFiles(materialized);
    const reviewer = {
      runId: "",
      runnerId: "review-runner",
      role: "reviewer" as const,
      harness: "opencode",
      agent: "opencode-go/reviewer#low",
    };
    const finalized = finalizeVisualReviewArtifact({
      runId: reviewRunId,
      reviewer,
      binding: { sourceRunId, baseRef, baseCommit, evaluatedCommit },
      context: parsed,
      evidenceBytes: loadedEvidence,
      referenceBytes: loadedReferences,
      decision: {
        verdict: "findings",
        findings: [
          {
            severity: "high",
            referenceId: "reference-1",
            referenceVersion: 1,
            device,
            scenario,
            deviation: "botão de pagamento ausente",
            evidence: `captura 640×480 sha256 ${sha256(evidenceBytes)}`,
          },
        ],
      },
      knownSecrets: [],
    });
    expect(finalized.artifact.kind).toBe("visual-review");
    expect(finalized.artifact.reviewer.runId).toBe(reviewRunId);
    expect(finalized.artifact.references[0]?.referenceVersion).toBe(1);
    expect(finalized.artifact.captures[0]).toMatchObject({
      width: 640,
      height: 480,
      scenario,
      checksum: sha256(evidenceBytes),
      baseCommit,
      evaluatedCommit,
    });
    expect(finalized.artifact.checks).toHaveLength(4);
    expect(finalized.artifact.checks.every((check) => check.status === "passed")).toBe(true);
    expect(finalized.artifact.findings[0]).toMatchObject({
      referenceId: "reference-1",
      referenceVersion: 1,
      device,
      scenario,
      deviation: "botão de pagamento ausente",
    });
    expect(finalized.artifact.findings[0]?.referenceChecksum).toBe(
      sha256(referenceBytes),
    );
    expect(finalized.summary.findingsCount).toBe(1);
    expect(finalized.artifact.bindingChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(
      validateVisualReviewArtifact(finalized.artifact, {
        expectedBinding: { sourceRunId, baseRef, baseCommit, evaluatedCommit },
        projectId,
        captureContract: contract,
        expectedReferences: [
          {
            referenceId: "reference-1",
            referenceVersion: 1,
            projectId,
            scenario,
            device,
            source: referenceMetadata.source,
            sourceKind: "prototype",
            format: "image/png",
            width: 640,
            height: 480,
            checksum: sha256(referenceBytes),
            bytes: referenceBytes,
          },
        ],
        persistedEvidence: [
          { id: "evidence-1", metadata: evidenceMetadata, bytes: evidenceBytes },
        ],
      }).ok,
    ).toBe(true);
    const staged = validateStagedVisualReview({
      content: finalized.artifactContent,
      runId: reviewRunId,
    });
    expect(staged.summary.verdict).toBe("findings");
    expect(() =>
      validateStagedVisualReview({
        content: finalized.artifactContent,
        runId: sourceRunId,
      }),
    ).toThrow(/run mismatch/);

    const redacted = finalizeVisualReviewArtifact({
      runId: reviewRunId,
      reviewer,
      binding: { sourceRunId, baseRef, baseCommit, evaluatedCommit },
      context: parsed,
      evidenceBytes: loadedEvidence,
      referenceBytes: loadedReferences,
      decision: {
        verdict: "findings",
        findings: [
          {
            severity: "high",
            referenceId: "reference-1",
            referenceVersion: 1,
            device,
            scenario,
            deviation: "token known-secret-visual",
            evidence: "Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz",
          },
        ],
      },
      knownSecrets: ["known-secret-visual"],
    });
    expect(redacted.artifactContent).not.toContain("known-secret-visual");
    expect(redacted.artifactContent).not.toContain("ghp_");

    expect(() =>
      finalizeVisualReviewArtifact({
        runId: reviewRunId,
        reviewer,
        binding: { sourceRunId, baseRef, baseCommit, evaluatedCommit },
        context: parsed,
        evidenceBytes: loadedEvidence,
        referenceBytes: loadedReferences,
        decision: {
          verdict: "approved",
          findings: [
            {
              severity: "critical",
              referenceId: "reference-1",
              referenceVersion: 1,
              device,
              scenario,
              deviation: "quebrado",
              evidence: "captura",
            },
          ],
        },
      }),
    ).toThrow(/blocking-finding/);
  });
});
