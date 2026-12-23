import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import {
  createVisualCaptureContract,
  createVisualEvidenceMetadata,
  evaluateAcceptanceState,
  evaluateVisualReviewAcceptance,
  evaluateVisualReviewValidity,
  type ProofKind,
  type VisualEvidenceDevice,
  type VisualReviewCapture,
  type VisualReviewCheck,
  type VisualReviewFinding,
  type VisualReviewReference,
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

const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const advancedCommit = "c".repeat(40);
const scenario = "checkout com carrinho válido";
const device: VisualEvidenceDevice = {
  name: "desktop-chrome",
  viewportWidth: 1440,
  viewportHeight: 900,
  pixelRatio: 1,
};
const material = makePng(640, 480, 1);
const checksum = createHash("sha256").update(material).digest("hex");
const referenceOneBytes = makePng(640, 480, 11);
const referenceTwoBytes = makePng(640, 480, 12);
const referenceOneChecksum = createHash("sha256")
  .update(referenceOneBytes)
  .digest("hex");
const referenceTwoChecksum = createHash("sha256")
  .update(referenceTwoBytes)
  .digest("hex");
const referenceOne: VisualReviewReference = {
  referenceId: "reference-1",
  referenceVersion: 1,
  projectId: "exemplo",
  scenario,
  device,
  source: "https://design.exemplo.fixture/v1",
  sourceKind: "prototype",
  format: "image/png",
  width: 640,
  height: 480,
  checksum: referenceOneChecksum,
};
const referenceTwo: VisualReviewReference = {
  ...referenceOne,
  referenceId: "reference-2",
  referenceVersion: 2,
  source: "https://design.exemplo.fixture/v2",
  checksum: referenceTwoChecksum,
};
const referenceOneExpected = {
  ...referenceOne,
  bytes: referenceOneBytes,
};
const referenceTwoExpected = {
  ...referenceTwo,
  bytes: referenceTwoBytes,
};

describe("visual review validity and obsolescence", () => {
  test("stays current when base, evaluated commit and approved reference versions match", () => {
    const decision = evaluateVisualReviewValidity({
      visualReview: {
        baseRef,
        baseCommit,
        evaluatedCommit,
        validity: "current",
        staleReason: null,
        references: [referenceOne],
      },
      currentBase: { ref: baseRef, commit: baseCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      currentReferences: [referenceOne],
    });
    expect(decision.validity).toBe("current");
    expect(decision.stale).toBe(false);
    expect(decision.reasons).toEqual([]);
    expect(decision.staleReason).toBeNull();
  });

  test("marks the visual review stale when the project base advances or changes ref", () => {
    const advanced = evaluateVisualReviewValidity({
      visualReview: {
        baseRef,
        baseCommit,
        evaluatedCommit,
        references: [referenceOne],
      },
      currentBase: { ref: baseRef, commit: advancedCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      currentReferences: [referenceOne],
    });
    expect(advanced).toMatchObject({
      validity: "stale",
      stale: true,
      reasons: ["base-advanced"],
      staleReason: "base-advanced",
    });

    const refChanged = evaluateVisualReviewValidity({
      visualReview: {
        baseRef,
        baseCommit,
        evaluatedCommit,
        references: [referenceOne],
      },
      currentBase: { ref: "refs/remotes/origin/main", commit: baseCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      currentReferences: [referenceOne],
    });
    expect(refChanged).toMatchObject({
      validity: "stale",
      stale: true,
      reasons: ["base-ref-mismatch"],
      staleReason: "base-ref-mismatch",
    });
  });

  test("marks the visual review stale when the evaluated commit diverges or a reference version changes", () => {
    const commitChanged = evaluateVisualReviewValidity({
      visualReview: {
        baseRef,
        baseCommit,
        evaluatedCommit,
        references: [referenceOne],
      },
      currentBase: { ref: baseRef, commit: baseCommit },
      expectedEvaluatedCommit: advancedCommit,
      currentReferences: [referenceOne],
    });
    expect(commitChanged).toMatchObject({
      validity: "stale",
      reasons: ["evaluated-commit-mismatch"],
      staleReason: "evaluated-commit-mismatch",
    });

    const referenceChanged = evaluateVisualReviewValidity({
      visualReview: {
        baseRef,
        baseCommit,
        evaluatedCommit,
        references: [referenceOne],
      },
      currentBase: { ref: baseRef, commit: baseCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      currentReferences: [referenceTwo],
    });
    expect(referenceChanged).toMatchObject({
      validity: "stale",
      stale: true,
      reasons: ["reference-version-changed"],
      staleReason: "reference-version-changed",
    });
    expect(referenceChanged.referenceChanges).toEqual([
      {
        scenario,
        device,
        previousReferenceId: "reference-1",
        previousReferenceVersion: 1,
        previousChecksum: referenceOneChecksum,
        currentReferenceId: "reference-2",
        currentReferenceVersion: 2,
        currentChecksum: referenceTwoChecksum,
      },
    ]);
  });

  test("keeps a persisted stale review stale even if the current base matches again", () => {
    const decision = evaluateVisualReviewValidity({
      visualReview: {
        baseRef,
        baseCommit,
        evaluatedCommit,
        validity: "stale",
        staleReason: "base-advanced",
        references: [referenceOne],
      },
      currentBase: { ref: baseRef, commit: baseCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      currentReferences: [referenceOne],
    });
    expect(decision).toMatchObject({
      validity: "stale",
      stale: true,
      reasons: ["base-advanced"],
      staleReason: "base-advanced",
    });
  });

  test("combines multiple stale reasons in deterministic order", () => {
    const decision = evaluateVisualReviewValidity({
      visualReview: {
        baseRef,
        baseCommit,
        evaluatedCommit,
        references: [referenceOne],
      },
      currentBase: { ref: "refs/remotes/origin/main", commit: advancedCommit },
      expectedEvaluatedCommit: advancedCommit,
      currentReferences: [referenceTwo],
    });
    expect(decision.validity).toBe("stale");
    expect(decision.reasons).toEqual([
      "base-advanced",
      "base-ref-mismatch",
      "evaluated-commit-mismatch",
      "reference-version-changed",
    ]);
    expect(decision.staleReason).toBe("base-advanced");
  });
});

const sourceRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
const steps = ["abrir catálogo", "adicionar item", "abrir checkout"];
const expectedResult = "resumo do pedido visível";
const observedResult = "resumo visível";
const contract = createVisualCaptureContract({
  version: 1,
  scenarios: [{ scenario, device, steps, expectedResult }],
});
const metadata = createVisualEvidenceMetadata({
  bytes: material,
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
const persistedEvidence = [
  { id: "evidence-1", metadata, bytes: material },
];
const capture: VisualReviewCapture = {
  evidenceId: "evidence-1",
  runId: sourceRunId,
  scenario,
  device,
  steps,
  expectedResult,
  observedResult,
  format: "image/png",
  width: 640,
  height: 480,
  bytes: material.byteLength,
  checksum,
  role: "original",
  baseRef,
  baseCommit,
  evaluatedCommit,
  referenceId: referenceOne.referenceId,
  referenceVersion: referenceOne.referenceVersion,
  referenceChecksum: referenceOne.checksum,
};
const checks: VisualReviewCheck[] = [
  "format",
  "dimensions",
  "checksum",
  "binding",
].map((kind) => ({
  kind: kind as VisualReviewCheck["kind"],
  scenario,
  device,
  checksum,
  status: "passed" as const,
  detail: "ok",
}));
const approvedVisualReview = {
  reviewRunId,
  sourceRunId,
  status: "approved",
  verdict: "approved" as const,
  validity: "current" as const,
  staleReason: null,
  baseRef,
  baseCommit,
  evaluatedCommit,
  references: [referenceOne],
  captures: [capture],
  checks,
  findings: [] as VisualReviewFinding[],
  rejectionReasons: [] as string[],
};

function gateInput(
  overrides: Partial<
    Parameters<typeof evaluateVisualReviewAcceptance>[0]
  > = {},
) {
  return {
    captureContract: contract,
    sourceRunId,
    visualReview: approvedVisualReview,
    currentBase: { ref: baseRef, commit: baseCommit },
    expectedEvaluatedCommit: evaluatedCommit,
    currentReferences: [referenceOneExpected],
    persistedEvidence,
    ...overrides,
  };
}

describe("acceptance gate for interface deliveries", () => {
  test("accepts an approved current visual review covering all required scenarios with valid original captures", () => {
    const gate = evaluateVisualReviewAcceptance(gateInput());
    expect(gate).toMatchObject({
      required: true,
      allowed: true,
      reasons: [],
      issues: [],
      missingScenarios: [],
      validity: "current",
      staleReason: null,
      reviewRunId,
      status: "approved",
      verdict: "approved",
      requiredAction: null,
    });
    const advisory = evaluateVisualReviewAcceptance(
      gateInput({
        visualReview: {
          ...approvedVisualReview,
          findings: [
            {
              severity: "low",
              referenceId: referenceOne.referenceId,
              referenceVersion: referenceOne.referenceVersion,
              referenceChecksum: referenceOne.checksum,
              device,
              scenario,
              deviation: "espaçamento levemente divergente",
              evidence: "captura 640×480",
            },
          ],
        },
      }),
    );
    expect(advisory.allowed).toBe(true);
    expect(advisory.reasons).toEqual([]);
  });

  test("blocks acceptance when the visual review is missing, not approved or stale", () => {
    expect(
      evaluateVisualReviewAcceptance(gateInput({ visualReview: null })),
    ).toMatchObject({
      allowed: false,
      reasons: ["missing-visual-review"],
      requiredAction: "new-execution",
      validity: null,
    });

    const findingsReview = {
      ...approvedVisualReview,
      status: "findings",
      verdict: "findings" as const,
      findings: [
        {
          severity: "high" as const,
          referenceId: referenceOne.referenceId,
          referenceVersion: referenceOne.referenceVersion,
          referenceChecksum: referenceOne.checksum,
          device,
          scenario,
          deviation: "botão ausente",
          evidence: "captura",
        },
      ],
    };
    expect(
      evaluateVisualReviewAcceptance(
        gateInput({ visualReview: findingsReview }),
      ),
    ).toMatchObject({
      allowed: false,
      reasons: ["visual-review-not-approved"],
      requiredAction: "rework",
      verdict: "findings",
    });

    const staleBase = evaluateVisualReviewAcceptance(
      gateInput({
        currentBase: { ref: baseRef, commit: advancedCommit },
      }),
    );
    expect(staleBase).toMatchObject({
      allowed: false,
      reasons: ["visual-review-stale"],
      validity: "stale",
      staleReason: "base-advanced",
      staleReasons: ["base-advanced"],
      requiredAction: "rework",
    });

    const staleReference = evaluateVisualReviewAcceptance(
      gateInput({ currentReferences: [referenceTwoExpected] }),
    );
    expect(staleReference).toMatchObject({
      allowed: false,
      reasons: ["visual-review-stale"],
      validity: "stale",
      staleReason: "reference-version-changed",
      requiredAction: "rework",
    });
    expect(staleReference.referenceChanges).toEqual([
      expect.objectContaining({
        previousReferenceVersion: 1,
        currentReferenceVersion: 2,
      }),
    ]);
  });

  test("blocks acceptance for missing, invalid, reduced, metadata-less, derivative or foreign-commit captures", () => {
    const missingCapture = evaluateVisualReviewAcceptance(
      gateInput({
        visualReview: { ...approvedVisualReview, captures: [] },
      }),
    );
    expect(missingCapture.allowed).toBe(false);
    expect(missingCapture.reasons).toEqual(
      expect.arrayContaining([
        "visual-review-captures-invalid",
        "visual-review-coverage-incomplete",
      ]),
    );
    expect(missingCapture.missingScenarios).toEqual([scenario]);
    expect(missingCapture.issues).toContain("missing-capture");

    const reducedBytes = makePng(286, 174, 2);
    const reducedMetadata = createVisualEvidenceMetadata({
      bytes: reducedBytes,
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
    const reducedCapture = {
      ...capture,
      width: 286,
      height: 174,
      bytes: reducedBytes.byteLength,
      checksum: createHash("sha256").update(reducedBytes).digest("hex"),
    };
    const reduced = evaluateVisualReviewAcceptance(
      gateInput({
        visualReview: { ...approvedVisualReview, captures: [reducedCapture] },
        persistedEvidence: [
          { id: "evidence-1", metadata: reducedMetadata, bytes: reducedBytes },
        ],
      }),
    );
    expect(reduced.allowed).toBe(false);
    expect(reduced.issues).toContain("dimensions-too-small");
    expect(reduced.reasons).toContain("visual-review-captures-invalid");

    const metadataWithoutObserved = { ...metadata } as Record<string, unknown>;
    delete metadataWithoutObserved.observedResult;
    const missingMetadata = evaluateVisualReviewAcceptance(
      gateInput({
        persistedEvidence: [
          {
            id: "evidence-1",
            metadata: metadataWithoutObserved as never,
            bytes: material,
          },
        ],
      }),
    );
    expect(missingMetadata.allowed).toBe(false);
    expect(
      missingMetadata.issues.some(
        (issue) =>
          issue === "missing-metadata" ||
          issue === "missing-field" ||
          issue === "invalid-capture",
      ),
    ).toBe(true);

    const foreignCommitCapture = {
      ...capture,
      evaluatedCommit: advancedCommit,
    };
    const foreignMetadata = createVisualEvidenceMetadata({
      bytes: material,
      runId: sourceRunId,
      baseRef,
      baseCommit,
      evaluatedCommit: advancedCommit,
      scenario,
      steps,
      expectedResult,
      observedResult,
      device,
    });
    const foreignCommit = evaluateVisualReviewAcceptance(
      gateInput({
        visualReview: {
          ...approvedVisualReview,
          captures: [foreignCommitCapture],
        },
        persistedEvidence: [
          { id: "evidence-1", metadata: foreignMetadata, bytes: material },
        ],
      }),
    );
    expect(foreignCommit.allowed).toBe(false);
    expect(foreignCommit.issues).toContain("binding-mismatch");

    const derivative = evaluateVisualReviewAcceptance(
      gateInput({
        visualReview: {
          ...approvedVisualReview,
          captures: [{ ...capture, role: "derived" as never }],
        },
      }),
    );
    expect(derivative.allowed).toBe(false);
    expect(derivative.issues).toContain("derivative-not-original");

    const invalidBytes = new Uint8Array([1, 2, 3, 4]);
    const invalid = evaluateVisualReviewAcceptance(
      gateInput({
        persistedEvidence: [
          { id: "evidence-1", metadata, bytes: invalidBytes },
        ],
      }),
    );
    expect(invalid.allowed).toBe(false);
    expect(invalid.issues).toContain("invalid-image");
  });

  test("blocks acceptance when approved reference bytes are missing or corrupt, but metadata summaries skip byte revalidation", () => {
    const missingBytes = evaluateVisualReviewAcceptance(
      gateInput({ currentReferences: [referenceOne] }),
    );
    expect(missingBytes.allowed).toBe(false);
    expect(missingBytes.reasons).toContain("visual-review-reference-mismatch");
    expect(missingBytes.issues).toContain("missing-image");

    const corruptBytes = evaluateVisualReviewAcceptance(
      gateInput({
        currentReferences: [
          { ...referenceOne, bytes: makePng(640, 480, 13) },
        ],
      }),
    );
    expect(corruptBytes.allowed).toBe(false);
    expect(corruptBytes.reasons).toContain(
      "visual-review-reference-mismatch",
    );
    expect(corruptBytes.issues).toContain("checksum-mismatch");

    const metadataSummary = evaluateVisualReviewAcceptance(
      gateInput({
        verificationMode: "metadata",
        currentReferences: [referenceOne],
        persistedEvidence: [{ id: "evidence-1", metadata }],
      }),
    );
    expect(metadataSummary.allowed).toBe(true);
  });

  test("blocks acceptance when capture or check facts omit or diverge on pixelRatio", () => {
    const omittedDevice = {
      name: device.name,
      viewportWidth: device.viewportWidth,
      viewportHeight: device.viewportHeight,
    };
    const omitted = evaluateVisualReviewAcceptance(
      gateInput({
        visualReview: {
          ...approvedVisualReview,
          captures: [{ ...capture, device: omittedDevice }],
          checks: checks.map((check) => ({
            ...check,
            device: omittedDevice,
          })),
        },
      }),
    );
    expect(omitted.allowed).toBe(false);
    expect(omitted.issues).toContain("missing-capture");

    const diverged = evaluateVisualReviewAcceptance(
      gateInput({
        visualReview: {
          ...approvedVisualReview,
          captures: [
            {
              ...capture,
              device: { ...device, pixelRatio: 2 },
            },
          ],
          checks: checks.map((check) => ({
            ...check,
            device: { ...device, pixelRatio: 2 },
          })),
        },
      }),
    );
    expect(diverged.allowed).toBe(false);
    expect(diverged.issues).toContain("missing-capture");
  });

  test("blocks acceptance when checks fail or the approved reference is missing", () => {
    const failedCheck = evaluateVisualReviewAcceptance(
      gateInput({
        visualReview: {
          ...approvedVisualReview,
          checks: checks.map((entry, index) =>
            index === 1 ? { ...entry, status: "failed" as const } : entry,
          ),
        },
      }),
    );
    expect(failedCheck.allowed).toBe(false);
    expect(failedCheck.issues).toContain("checks-failed");
    expect(failedCheck.reasons).toContain("visual-review-captures-invalid");

    const missingReference = evaluateVisualReviewAcceptance(
      gateInput({ currentReferences: [] }),
    );
    expect(missingReference.allowed).toBe(false);
    expect(missingReference.reasons).toContain(
      "visual-review-reference-mismatch",
    );
    expect(missingReference.issues).toContain("reference-missing");
  });

  test("requires a current approved visual review in the five-state acceptance model for interface runs", () => {
    const proofs = [
      ...(["delivery", "verification", "review"] as ProofKind[]).map((kind) => ({
        id: `${kind}-1`,
        kind,
        baseRef,
        baseCommit,
        evaluatedCommit,
        validity: "current" as const,
        staleReason: null,
      })),
    ];
    const approvedReview = {
      reviewRunId,
      status: "approved",
      verdict: "approved",
      baseRef,
      baseCommit,
      evaluatedCommit,
    };
    const withoutVisual = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs,
      currentBase: { ref: baseRef, commit: baseCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
      sourceRunId,
      captureContract: contract,
      visualReview: null,
      currentReferences: [referenceOneExpected],
      persistedEvidence,
    });
    expect(withoutVisual.allowed).toBe(false);
    expect(withoutVisual.reasons).toContain("missing-visual-review");
    expect(withoutVisual.visualReview).toMatchObject({
      required: true,
      allowed: false,
      reasons: ["missing-visual-review"],
    });
    expect(withoutVisual.state).toBe("delivery-persisted");

    const accepted = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs,
      currentBase: { ref: baseRef, commit: baseCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
      sourceRunId,
      captureContract: contract,
      visualReview: approvedVisualReview,
      currentReferences: [referenceOneExpected],
      persistedEvidence,
    });
    expect(accepted.allowed).toBe(true);
    expect(accepted.state).toBe("delivery-accepted");
    expect(accepted.visualReview).toMatchObject({
      required: true,
      allowed: true,
      validity: "current",
    });

    const stale = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs,
      currentBase: { ref: baseRef, commit: baseCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
      sourceRunId,
      captureContract: contract,
      visualReview: approvedVisualReview,
      currentReferences: [referenceTwoExpected],
      persistedEvidence,
    });
    expect(stale.allowed).toBe(false);
    expect(stale.reasons).toContain("visual-review-stale");
    expect(stale.requiredAction).toBe("rework");
    expect(stale.state).toBe("delivery-persisted");

    const reviewOnly = evaluateAcceptanceState({
      runStatus: "succeeded",
      proofs,
      currentBase: { ref: baseRef, commit: baseCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      review: approvedReview,
    });
    expect(reviewOnly.allowed).toBe(true);
    expect(reviewOnly.visualReview).toBeNull();
  });
});

export { checksum };
