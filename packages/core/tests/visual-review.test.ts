import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import {
  VISUAL_REVIEW_ARTIFACT_KIND,
  VISUAL_REVIEW_BLOCKING_SEVERITIES,
  VISUAL_REVIEW_REQUIRED_CHECKS,
  VISUAL_REVIEW_VERSION,
  createVisualCaptureContract,
  createVisualEvidenceMetadata,
  createVisualReviewArtifact,
  formatVisualReviewFindingLine,
  formatVisualReviewLine,
  parseVisualReviewArtifact,
  redactVisualReviewFindings,
  summarizeVisualReview,
  validateVisualReviewArtifact,
  validateVisualReviewDecision,
  visualReviewBindingChecksum,
  type ApprovedReferenceMetadata,
  type ReviewIdentity,
  type VisualReviewArtifact,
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

const sha256 = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

const projectId = "exemplo";
const sourceRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);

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

const producer: ReviewIdentity = {
  runId: sourceRunId,
  runnerId: "implement-runner",
  role: "producer",
  harness: "opencode",
  agent: "opencode-go/producer#low",
};

const corrector: ReviewIdentity = {
  runId: "44444444-4444-4444-8444-444444444444",
  runnerId: "rework-runner",
  role: "corrector",
  harness: "opencode",
  agent: "opencode-go/rework#low",
};

const reviewer: ReviewIdentity = {
  runId: reviewRunId,
  runnerId: "review-runner",
  role: "reviewer",
  harness: "opencode",
  agent: "opencode-go/reviewer#low",
};

function evidenceFixture(index: number) {
  const scenario = contract.scenarios[index]!;
  const bytes = makePng(640, 480, index + 1);
  const metadata = createVisualEvidenceMetadata({
    bytes,
    runId: sourceRunId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    scenario: scenario.scenario,
    steps: scenario.steps,
    expectedResult: scenario.expectedResult,
    observedResult: `observado ${scenario.scenario}`,
    device: scenario.device,
  });
  return { id: `evidence-${index + 1}`, bytes, metadata };
}

function referenceFixture(index: number): VisualReviewReference {
  const scenario = contract.scenarios[index]!;
  const bytes = makePng(640, 480, index + 10);
  const metadata = {
    version: 1,
    projectId,
    scenario: scenario.scenario,
    source: `https://design.exemplo.fixture/${index}`,
    sourceKind: "prototype",
    device: scenario.device,
    format: "image/png",
    width: 640,
    height: 480,
    bytes: bytes.byteLength,
    checksum: sha256(bytes),
  } as ApprovedReferenceMetadata;
  return {
    referenceId: `reference-${index + 1}`,
    referenceVersion: 1,
    projectId: metadata.projectId,
    scenario: metadata.scenario,
    device: metadata.device,
    source: metadata.source,
    sourceKind: metadata.sourceKind,
    format: metadata.format,
    width: metadata.width,
    height: metadata.height,
    checksum: metadata.checksum,
  };
}

const evidence = [evidenceFixture(0), evidenceFixture(1)];
const references = [referenceFixture(0), referenceFixture(1)];

function captureFor(index: number): VisualReviewCapture {
  const item = evidence[index]!;
  const reference = references[index]!;
  return {
    evidenceId: item.id,
    runId: sourceRunId,
    scenario: item.metadata.scenario,
    device: item.metadata.device,
    steps: [...item.metadata.steps],
    expectedResult: item.metadata.expectedResult,
    observedResult: item.metadata.observedResult,
    format: item.metadata.format,
    width: item.metadata.width,
    height: item.metadata.height,
    bytes: item.metadata.bytes,
    checksum: item.metadata.checksum,
    role: "original",
    baseRef,
    baseCommit,
    evaluatedCommit,
    referenceId: reference.referenceId,
    referenceVersion: reference.referenceVersion,
    referenceChecksum: reference.checksum,
  };
}

function checksFor(capture: VisualReviewCapture): VisualReviewCheck[] {
  return VISUAL_REVIEW_REQUIRED_CHECKS.map((kind) => ({
    kind,
    scenario: capture.scenario,
    device: capture.device,
    checksum: capture.checksum,
    status: "passed" as const,
    detail: `${kind} ok`,
  }));
}

function baseInput() {
  const captures = [captureFor(0), captureFor(1)];
  return {
    sourceRunId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    reviewer,
    references: references.map((reference) => ({ ...reference })),
    captures,
    checks: captures.flatMap(checksFor),
    verdict: "approved" as "approved" | "findings",
    findings: [] as VisualReviewFinding[],
  };
}

function validationContext() {
  return {
    expectedBinding: {
      sourceRunId,
      baseRef,
      baseCommit,
      evaluatedCommit,
    },
    projectId,
    captureContract: contract,
    expectedReferences: references.map((reference, index) => ({
      ...reference,
      bytes: makePng(640, 480, index + 10),
    })),
    persistedEvidence: evidence.map((item) => ({
      id: item.id,
      metadata: item.metadata,
      bytes: item.bytes,
    })),
    producers: [producer, corrector],
    expectedReviewer: {
      runId: reviewRunId,
      runnerId: reviewer.runnerId,
      harness: reviewer.harness,
      agent: reviewer.agent,
    },
  };
}

describe("visual review contract", () => {
  test("accepts an independent visual review with required scenarios, approved references and deterministic checks", () => {
    const artifact = createVisualReviewArtifact(baseInput());
    expect(artifact.version).toBe(VISUAL_REVIEW_VERSION);
    expect(artifact.kind).toBe(VISUAL_REVIEW_ARTIFACT_KIND);
    expect(VISUAL_REVIEW_REQUIRED_CHECKS).toEqual([
      "format",
      "dimensions",
      "checksum",
      "binding",
    ]);
    expect(VISUAL_REVIEW_BLOCKING_SEVERITIES).toEqual(["critical", "high"]);
    expect(artifact.references).toHaveLength(2);
    expect(artifact.captures).toHaveLength(2);
    expect(artifact.checks).toHaveLength(8);
    expect(artifact.verdict).toBe("approved");
    expect(artifact.findings).toEqual([]);

    const validated = validateVisualReviewArtifact(artifact, validationContext());
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.review.bindingChecksum).toBe(artifact.bindingChecksum);
      expect(validated.summary.verdict).toBe("approved");
      expect(validated.summary.findingsCount).toBe(0);
      expect(validated.summary.references).toHaveLength(2);
      expect(validated.summary.captures).toHaveLength(2);
    }
    const parsed = parseVisualReviewArtifact(JSON.stringify(artifact), validationContext());
    expect(parsed.ok).toBe(true);
    expect(summarizeVisualReview(artifact)).toMatchObject({
      version: 1,
      sourceRunId,
      evaluatedCommit,
      verdict: "approved",
      findingsCount: 0,
      bindingChecksum: artifact.bindingChecksum,
    });
  });

  test("rejects approval when reviewer matches the producer or corrector identity", () => {
    for (const conflict of [
      { ...reviewer, runId: sourceRunId },
      { ...reviewer, runnerId: producer.runnerId, harness: producer.harness, agent: producer.agent },
      { ...reviewer, runnerId: corrector.runnerId, harness: corrector.harness, agent: corrector.agent },
    ]) {
      const artifact = createVisualReviewArtifact({
        ...baseInput(),
        reviewer: conflict,
      });
      const validated = validateVisualReviewArtifact(artifact, validationContext());
      expect(validated.ok).toBe(false);
      if (!validated.ok) {
        expect(validated.reasons).toContain("self-approval");
        expect(validated.reasons).toContain("identity-not-independent");
      }
    }
  });
});

function rawVisualReview(
  input: ReturnType<typeof baseInput>,
  bindingChecksum?: string,
): VisualReviewArtifact {
  const base = {
    version: 1 as const,
    kind: "visual-review" as const,
    sourceRunId: input.sourceRunId,
    baseRef: input.baseRef,
    baseCommit: input.baseCommit,
    evaluatedCommit: input.evaluatedCommit,
    reviewer: input.reviewer,
    references: input.references,
    captures: input.captures,
    checks: input.checks,
    verdict: input.verdict,
    findings: input.findings,
  };
  return {
    ...base,
    bindingChecksum: bindingChecksum ?? visualReviewBindingChecksum(base),
  };
}

describe("visual review deterministic refusals", () => {
  test("rejects forged evidenceId even when checksum and scenario match persisted evidence", () => {
    const input = baseInput();
    const captures = [
      { ...input.captures[0]!, evidenceId: "forged-evidence-id" },
      input.captures[1]!,
    ];
    const artifact = createVisualReviewArtifact({
      ...input,
      captures,
    });
    const validated = validateVisualReviewArtifact(
      artifact,
      validationContext(),
    );
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.reasons).toContain("invalid-capture");
    }
  });

  test("rejects validation when expected reference bytes are unavailable", () => {
    const artifact = createVisualReviewArtifact(baseInput());
    const context = validationContext();
    const validated = validateVisualReviewArtifact(artifact, {
      ...context,
      expectedReferences: context.expectedReferences.map(
        ({ bytes: _bytes, ...metadata }) => metadata,
      ),
    });
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.reasons).toContain("missing-image");
      expect(validated.reasons).toContain("reference-mismatch");
    }
  });

  function expectRejected(
    input: ReturnType<typeof baseInput>,
    context: Parameters<typeof validateVisualReviewArtifact>[1],
    expected: string,
  ) {
    const validated = validateVisualReviewArtifact(
      rawVisualReview(input),
      context,
    );
    expect(validated.ok, expected).toBe(false);
    if (!validated.ok) {
      expect(validated.reasons, expected).toContain(expected as never);
    }
    return validated;
  }

  test("rejects missing, failed or forged deterministic checks", () => {
    expectRejected(
      { ...baseInput(), checks: baseInput().checks.slice(0, 4) },
      validationContext(),
      "checks-missing",
    );
    const failedChecks = baseInput().checks.map((check, index) =>
      index === 3 ? { ...check, status: "failed" as const } : check,
    );
    expectRejected(
      { ...baseInput(), checks: failedChecks },
      validationContext(),
      "checks-failed",
    );

    // Artifact claims checks passed, but persisted original bytes are reduced.
    const context = validationContext();
    const reduced = makePng(286, 174, 1);
    const reducedMetadata = createVisualEvidenceMetadata({
      bytes: reduced,
      runId: sourceRunId,
      baseRef,
      baseCommit,
      evaluatedCommit,
      scenario: contract.scenarios[0]!.scenario,
      steps: contract.scenarios[0]!.steps,
      expectedResult: contract.scenarios[0]!.expectedResult,
      observedResult: "observado",
      device: contract.scenarios[0]!.device,
    });
    const reducedChecksum = sha256(reduced);
    const input = baseInput();
    input.captures[0] = {
      ...input.captures[0]!,
      checksum: reducedChecksum,
      width: 286,
      height: 174,
      bytes: reduced.byteLength,
    };
    input.checks = input.captures.flatMap((capture) => checksFor(capture));
    const artifact = rawVisualReview(input);
    const validated = validateVisualReviewArtifact(artifact, {
      ...context,
      persistedEvidence: [
        { id: "evidence-1", metadata: reducedMetadata, bytes: reduced },
        context.persistedEvidence![1]!,
      ],
    });
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.reasons).toContain("dimensions-too-small");
      expect(validated.reasons).toContain("invalid-capture");
    }
  });

  test("rejects missing capture, missing metadata, derivative, wrong resolution, checksum and commit binding", () => {
    expectRejected(
      { ...baseInput(), captures: baseInput().captures.slice(0, 1), checks: baseInput().checks.slice(0, 4) },
      validationContext(),
      "missing-capture",
    );
    expectRejected(
      { ...baseInput(), references: baseInput().references.slice(0, 1) },
      validationContext(),
      "reference-missing",
    );
    expectRejected(
      {
        ...baseInput(),
        references: baseInput().references.map((reference, index) =>
          index === 0 ? { ...reference, referenceVersion: 2 } : reference,
        ),
      },
      validationContext(),
      "reference-mismatch",
    );

    const wrongCommit = baseInput();
    wrongCommit.captures = wrongCommit.captures.map((capture, index) =>
      index === 0 ? { ...capture, evaluatedCommit: "c".repeat(40) } : capture,
    );
    expectRejected(wrongCommit, validationContext(), "binding-mismatch");

    const badChecksum = baseInput();
    badChecksum.captures = badChecksum.captures.map((capture, index) =>
      index === 0 ? { ...capture, checksum: "0".repeat(64) } : capture,
    );
    badChecksum.checks = badChecksum.captures.flatMap((capture) => checksFor(capture));
    expectRejected(badChecksum, validationContext(), "checksum-mismatch");

    const derivativeInput = baseInput();
    derivativeInput.captures = derivativeInput.captures.map((capture, index) =>
      index === 0 ? { ...capture, role: "derived" as "original" } : capture,
    );
    expectRejected(derivativeInput, validationContext(), "derivative-not-original");

    const missingFieldInput = baseInput();
    missingFieldInput.captures = missingFieldInput.captures.map((capture, index) => {
      if (index !== 0) return capture;
      const copy = { ...capture } as Record<string, unknown>;
      delete copy.steps;
      return copy as unknown as VisualReviewCapture;
    });
    expectRejected(missingFieldInput, validationContext(), "missing-field");

    // Corrupted persisted bytes fail checksum even if metadata/checks agree.
    const context = validationContext();
    const corrupted = Buffer.from(evidence[0]!.bytes);
    corrupted[corrupted.length - 1] = (corrupted[corrupted.length - 1]! + 1) % 256;
    const corruptedValidation = validateVisualReviewArtifact(
      rawVisualReview(baseInput()),
      {
        ...context,
        persistedEvidence: [
          { id: "evidence-1", metadata: evidence[0]!.metadata, bytes: corrupted },
          context.persistedEvidence![1]!,
        ],
      },
    );
    expect(corruptedValidation.ok).toBe(false);
    if (!corruptedValidation.ok)
      expect(corruptedValidation.reasons).toContain("checksum-mismatch");
  });

  test("rejects expected binding and reviewer identity divergences", () => {
    const artifact = createVisualReviewArtifact(baseInput());
    const base = validationContext();
    for (const [context, expected] of [
      [
        {
          ...base,
          expectedBinding: { ...base.expectedBinding, evaluatedCommit: "c".repeat(40) },
        },
        "evaluated-commit-mismatch",
      ],
      [
        {
          ...base,
          expectedBinding: { ...base.expectedBinding, baseCommit: "c".repeat(40) },
        },
        "base-mismatch",
      ],
      [
        {
          ...base,
          expectedBinding: { ...base.expectedBinding, sourceRunId: "99999999-9999-4999-8999-999999999999" },
        },
        "binding-mismatch",
      ],
      [
        {
          ...base,
          expectedReviewer: { ...base.expectedReviewer, runnerId: "other-runner" },
        },
        "reviewer-identity-mismatch",
      ],
      [
        {
          ...base,
          expectedReviewer: { ...base.expectedReviewer, runId: "99999999-9999-4999-8999-999999999999" },
        },
        "reviewer-run-mismatch",
      ],
    ] as const) {
      const validated = validateVisualReviewArtifact(artifact, context as never);
      expect(validated.ok, expected).toBe(false);
      if (!validated.ok) expect(validated.reasons).toContain(expected as never);
    }
  });
});

describe("visual review findings and decisions", () => {
  const finding: VisualReviewFinding = {
    severity: "high",
    referenceId: "reference-1",
    referenceVersion: 1,
    referenceChecksum: references[0]!.checksum,
    device: contract.scenarios[0]!.device,
    scenario: contract.scenarios[0]!.scenario,
    deviation: "botão de pagamento ausente na captura",
    evidence: `captura 640×480 sha256 ${evidence[0]!.metadata.checksum}`,
  };

  test("accepts structured findings pointing to reference version, device, scenario, deviation, severity and evidence", () => {
    const artifact = createVisualReviewArtifact({
      ...baseInput(),
      verdict: "findings",
      findings: [finding],
    });
    expect(artifact.verdict).toBe("findings");
    const validated = validateVisualReviewArtifact(artifact, validationContext());
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.review.findings[0]).toMatchObject({
        severity: "high",
        referenceId: "reference-1",
        referenceVersion: 1,
        device: contract.scenarios[0]!.device,
        scenario: contract.scenarios[0]!.scenario,
        deviation: finding.deviation,
        evidence: finding.evidence,
      });
      expect(validated.summary.findingsCount).toBe(1);
    }
    const parsed = parseVisualReviewArtifact(
      JSON.stringify(artifact),
      validationContext(),
    );
    expect(parsed.ok).toBe(true);
  });

  test("rejects approval with blocking deviations and allows only non-blocking deviations on approval", () => {
    for (const severity of ["critical", "high"] as const) {
      const artifact = rawVisualReview({
        ...baseInput(),
        verdict: "approved",
        findings: [{ ...finding, severity }],
      });
      const validated = validateVisualReviewArtifact(
        artifact,
        validationContext(),
      );
      expect(validated.ok).toBe(false);
      if (!validated.ok) expect(validated.reasons).toContain("blocking-finding");
    }
    const advisory = createVisualReviewArtifact({
      ...baseInput(),
      verdict: "approved",
      findings: [{ ...finding, severity: "low" }],
    });
    const validated = validateVisualReviewArtifact(
      advisory,
      validationContext(),
    );
    expect(validated.ok).toBe(true);
  });

  test("rejects malformed findings and findings pointing to a wrong reference version or device", () => {
    expect(() =>
      createVisualReviewArtifact({
        ...baseInput(),
        verdict: "findings",
        findings: [],
      }),
    ).toThrow(/findings-missing/);
    for (const bad of [
      { ...finding, referenceVersion: 2 },
      { ...finding, referenceId: "unknown" },
      { ...finding, device: contract.scenarios[1]!.device },
      {
        ...finding,
        device: {
          name: finding.device.name,
          viewportWidth: finding.device.viewportWidth,
          viewportHeight: finding.device.viewportHeight,
        },
      },
      { ...finding, scenario: "outro cenário" },
      { ...finding, deviation: "" },
      { ...finding, evidence: " " },
      { ...finding, severity: "urgent" as never },
      { ...finding, referenceChecksum: "0".repeat(64) },
    ]) {
      const artifact = rawVisualReview({
        ...baseInput(),
        verdict: "findings",
        findings: [bad],
      });
      const validated = validateVisualReviewArtifact(
        artifact,
        validationContext(),
      );
      expect(validated.ok).toBe(false);
      if (!validated.ok)
        expect(validated.reasons).toContain("findings-invalid");
    }

    const decision = validateVisualReviewDecision({
      verdict: "findings",
      findings: [
        {
          severity: "medium",
          referenceId: "reference-1",
          referenceVersion: 1,
          device: contract.scenarios[0]!.device,
          scenario: contract.scenarios[0]!.scenario,
          deviation: "espaçamento divergente",
          evidence: "referência v1 e captura 640×480",
        },
      ],
    });
    expect(decision.ok).toBe(true);
    expect(validateVisualReviewDecision({ verdict: "approved", findings: [finding] }).ok).toBe(false);
    expect(validateVisualReviewDecision({ verdict: "findings", findings: [] }).ok).toBe(false);
  });

  test("redacts secrets in findings and formats review and findings lines", () => {
    const secret = "known-secret-visual-123";
    const redacted = redactVisualReviewFindings(
      [{ ...finding, deviation: `token ${secret}`, evidence: "Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz" }],
      [secret],
    );
    expect(JSON.stringify(redacted)).not.toContain(secret);
    expect(redacted[0]!.evidence).not.toContain("ghp_");
    expect(redacted[0]!.evidence).toContain("[redacted]");

    const artifact = createVisualReviewArtifact({
      ...baseInput(),
      verdict: "findings",
      findings: [finding],
    });
    const line = formatVisualReviewLine({
      ...summarizeVisualReview(artifact),
      status: "findings",
    });
    for (const token of [
      "Revisão visual: findings",
      "avaliado bbbbbbbbbbbb",
      "base refs/remotes/origin/dev@aaaaaaaaaaaa",
      "revisor review-runner",
      "referências 2",
      "capturas 2",
      "verificações 8/8",
      "achados 1",
    ]) {
      expect(line).toContain(token);
    }
    const findingLine = formatVisualReviewFindingLine(finding);
    for (const token of [
      "high",
      "referência v1 reference-1",
      "desktop-chrome 1440×900 @1x",
      finding.scenario,
      finding.deviation,
      finding.evidence,
    ]) {
      expect(findingLine).toContain(token);
    }
  });
});
