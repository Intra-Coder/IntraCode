import { describe, expect, test } from "bun:test";
import {
  REVIEW_ARTIFACT_KIND,
  createReviewArtifact,
  deriveReviewIdentity,
  evaluateReviewIndependence,
  parseReviewArtifact,
  redactReviewDecision,
  reviewBindingChecksum,
  validateReviewArtifact,
  validateReviewDecision,
  validateReviewIdentity,
  type ReviewCheck,
  type ReviewFinding,
  type ReviewIdentity,
  type ReviewInput,
} from "../index";

const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const sourceRunId = "11111111-1111-4111-8111-111111111111";

function producer(
  overrides: Partial<ReviewIdentity> = {},
): ReviewIdentity {
  return {
    runId: sourceRunId,
    runnerId: "implement-runner",
    role: "producer",
    harness: "opencode",
    agent: "opencode-go/model-fast#low",
    ...overrides,
  };
}

function reviewer(
  overrides: Partial<ReviewIdentity> = {},
): ReviewIdentity {
  return {
    runId: "22222222-2222-4222-8222-222222222222",
    runnerId: "review-runner",
    role: "reviewer",
    harness: "opencode",
    agent: "opencode-go/model-review#low",
    ...overrides,
  };
}

describe("review identity and independence", () => {
  test("validates a review identity with run, runner, role, harness and agent", () => {
    const result = validateReviewIdentity(reviewer());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.identity).toEqual(reviewer());
    }
    for (const raw of [
      null,
      {},
      { ...reviewer(), runId: "" },
      { ...reviewer(), runnerId: " " },
      { ...reviewer(), role: "implement" },
      { ...reviewer(), harness: "" },
      { ...reviewer(), agent: "  " },
    ]) {
      const invalid = validateReviewIdentity(raw);
      expect(invalid.ok).toBe(false);
    }
  });

  test("accepts a new review run on another runner or agent", () => {
    const decision = evaluateReviewIndependence({
      reviewer: reviewer(),
      producers: [producer()],
    });
    expect(decision).toMatchObject({
      independent: true,
      conflicts: [],
      reason: null,
    });

    const differentAgent = evaluateReviewIndependence({
      reviewer: reviewer({
        runnerId: "implement-runner",
        agent: "opencode-go/other#low",
      }),
      producers: [producer()],
    });
    expect(differentAgent.independent).toBe(true);
  });

  test("rejects approval when reviewer reuses the producer run or actor tuple", () => {
    const sameRun = evaluateReviewIndependence({
      reviewer: reviewer({ runId: sourceRunId }),
      producers: [producer()],
    });
    expect(sameRun.independent).toBe(false);
    expect(sameRun.reason).toBe("self-approval");
    expect(sameRun.conflicts[0]).toMatchObject({
      sourceRunId,
      match: "run",
      role: "producer",
    });

    const sameActor = evaluateReviewIndependence({
      reviewer: reviewer({
        runId: "33333333-3333-4333-8333-333333333333",
        runnerId: "implement-runner",
        agent: "opencode-go/model-fast#low",
      }),
      producers: [producer()],
    });
    expect(sameActor.independent).toBe(false);
    expect(sameActor.reason).toBe("self-approval");
    expect(sameActor.conflicts[0]).toMatchObject({
      sourceRunId,
      match: "actor",
    });
  });

  test("rejects approval when reviewer matches a corrector of the evaluated commit", () => {
    const rework = producer({
      runId: "44444444-4444-4444-8444-444444444444",
      role: "corrector",
      runnerId: "rework-runner",
      agent: "opencode-go/rework#low",
    });
    const decision = evaluateReviewIndependence({
      reviewer: reviewer({
        runnerId: "rework-runner",
        agent: "opencode-go/rework#low",
      }),
      producers: [producer(), rework],
    });
    expect(decision.independent).toBe(false);
    expect(decision.conflicts[0]?.role).toBe("corrector");
    expect(decision.conflicts[0]?.sourceRunId).toBe(rework.runId);
  });
});

function checks(overrides: Partial<ReviewCheck> = {}): ReviewCheck[] {
  return [
    {
      name: "unit",
      command: "bun test",
      source: "runner",
      status: "passed",
      exitCode: 0,
      timedOut: false,
      outputChecksum: "1".repeat(64),
      durationMs: 12,
      ...overrides,
    },
  ];
}

const finding: ReviewFinding = {
  severity: "high",
  file: "src/app.ts",
  line: 42,
  description: "The error path drops the persisted result.",
  evidence: "unit test output checksum 1111",
};

describe("review decision and findings", () => {
  test("accepts an approval with no findings and findings with a structured finding", () => {
    const approved = validateReviewDecision({
      verdict: "approved",
      findings: [],
    });
    expect(approved.ok).toBe(true);
    if (approved.ok)
      expect(approved.decision).toEqual({ verdict: "approved", findings: [] });

    const findingsDecision = validateReviewDecision({
      verdict: "findings",
      findings: [finding],
    });
    expect(findingsDecision.ok).toBe(true);
  });

  test("rejects approval with findings and findings without structured fields", () => {
    for (const raw of [
      { verdict: "approved", findings: [finding] },
      { verdict: "findings", findings: [] },
      { verdict: "changes-requested", findings: [finding] },
      {
        verdict: "findings",
        findings: [{ ...finding, severity: "blocker" }],
      },
      { verdict: "findings", findings: [{ ...finding, file: "" }] },
      { verdict: "findings", findings: [{ ...finding, line: 0 }] },
      { verdict: "findings", findings: [{ ...finding, description: " " }] },
      { verdict: "findings", findings: [{ ...finding, evidence: "" }] },
    ]) {
      const result = validateReviewDecision(raw);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reasons.length).toBeGreaterThan(0);
    }
  });
});

function validInput(overrides: Partial<ReviewInput> = {}): ReviewInput {
  const diff = "diff --git a/a.txt b/a.txt\n+implemented\n";
  const report = "# review\n";
  const summary = "{\"verdict\":\"approved\"}\n";
  return {
    sourceRunId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    diff,
    checks: checks(),
    evidence: [
      { kind: "diff", checksum: sha256(diff), bytes: diff.length },
      { kind: "report", checksum: sha256(report), bytes: report.length },
      {
        kind: "run-summary",
        checksum: sha256(summary),
        bytes: summary.length,
      },
      {
        kind: "source-context",
        checksum: "2".repeat(64),
        bytes: 10,
      },
      {
        kind: "source-delivery",
        checksum: "3".repeat(64),
        bytes: 20,
      },
    ],
    reviewer: reviewer(),
    verdict: "approved",
    findings: [],
    ...overrides,
  };
}

function sha256(value: string): string {
  return new Bun.CryptoHasher("sha256").update(value, "utf8").digest("hex");
}

function artifactFor(overrides: Partial<ReviewInput> = {}) {
  return createReviewArtifact(validInput(overrides));
}

describe("review artifact binding, checks and evidence", () => {
  test("creates a structured review artifact with binding checksum and parses it", () => {
    const artifact = artifactFor();
    expect(REVIEW_ARTIFACT_KIND).toBe("review");
    expect(artifact).toMatchObject({
      version: 1,
      sourceRunId,
      baseRef,
      baseCommit,
      evaluatedCommit,
      verdict: "approved",
      findings: [],
      reviewer: reviewer(),
    });
    expect(artifact.bindingChecksum).toMatch(/^[a-f0-9]{64}$/);
    const parsed = parseReviewArtifact(JSON.stringify(artifact, null, 2));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.review).toEqual(artifact);
      expect(parsed.summary).toMatchObject({
        sourceRunId,
        evaluatedCommit,
        baseRef,
        baseCommit,
        diffChecksum: artifact.diffChecksum,
        verdict: "approved",
        findingsCount: 0,
        reviewer: reviewer(),
        bindingChecksum: artifact.bindingChecksum,
      });
    }
  });

  test("refuses missing binding, missing evidence, corrupt diff and tampered checksum", () => {
    const missingBinding = validateReviewArtifact({
      ...artifactFor(),
      evaluatedCommit: "",
    });
    expect(missingBinding.ok).toBe(false);
    if (!missingBinding.ok)
      expect(missingBinding.reasons).toContain("missing-binding");

    const artifact = artifactFor();
    const missingEvidence = validateReviewArtifact({
      ...artifact,
      evidence: artifact.evidence.filter((entry) => entry.kind !== "diff"),
    });
    expect(missingEvidence.ok).toBe(false);
    if (!missingEvidence.ok)
      expect(missingEvidence.reasons).toContain("evidence-missing");

    const corruptDiff = validateReviewArtifact({
      ...artifact,
      diff: `${artifact.diff}tampered`,
    });
    expect(corruptDiff.ok).toBe(false);
    if (!corruptDiff.ok)
      expect(corruptDiff.reasons).toContain("diff-corrupt");

    const tampered = validateReviewArtifact({
      ...artifact,
      evaluatedCommit: "c".repeat(40),
    });
    expect(tampered.ok).toBe(false);
    if (!tampered.ok)
      expect(tampered.reasons).toContain("binding-checksum-mismatch");
  });

  test("approval requires deterministic runner checks that passed with checksum", () => {
    const base = artifactFor();
    for (const badChecks of [
      [],
      checks({ status: "failed", exitCode: 1 }),
      checks({ exitCode: 1 }),
      checks({ timedOut: true }),
      checks({ source: "harness" as "runner" }),
      checks({ outputChecksum: "not-a-checksum" }),
      [{ ...checks()[0]!, name: "" }],
    ]) {
      const result = validateReviewArtifact({ ...base, checks: badChecks });
      expect(result.ok).toBe(false);
    }
    const missing = validateReviewArtifact({ ...base, checks: [] });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reasons).toContain("checks-missing");

    const failed = validateReviewArtifact({
      ...base,
      checks: checks({ status: "failed", exitCode: 2 }),
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.reasons).toContain("checks-failed");
  });

  test("findings verdict keeps structured findings and failed checks are not approval", () => {
    const findings = artifactFor({
      verdict: "findings",
      findings: [finding],
      checks: checks({ status: "failed", exitCode: 1 }),
    });
    expect(findings.verdict).toBe("findings");
    expect(findings.findings).toEqual([finding]);
    expect(
      validateReviewArtifact({ ...findings, verdict: "approved" }).ok,
    ).toBe(false);
  });

  test("rejects approval when expected commit or base diverges or reviewer is not independent", () => {
    const artifact = artifactFor();
    const divergent = validateReviewArtifact(artifact, {
      expectedBinding: {
        sourceRunId,
        baseRef,
        baseCommit,
        evaluatedCommit: "c".repeat(40),
        diffChecksum: artifact.diffChecksum,
      },
    });
    expect(divergent.ok).toBe(false);
    if (!divergent.ok) {
      expect(divergent.reasons).toContain("evaluated-commit-mismatch");
    }
    const wrongBase = validateReviewArtifact(artifact, {
      expectedBinding: {
        sourceRunId,
        baseRef,
        baseCommit: "d".repeat(40),
        evaluatedCommit,
        diffChecksum: artifact.diffChecksum,
      },
    });
    expect(wrongBase.ok).toBe(false);
    if (!wrongBase.ok) expect(wrongBase.reasons).toContain("base-mismatch");

    const selfApproval = validateReviewArtifact(
      artifactFor({
        reviewer: reviewer({
          runnerId: "implement-runner",
          agent: "opencode-go/model-fast#low",
        }),
      }),
      { producers: [producer()] },
    );
    expect(selfApproval.ok).toBe(false);
    if (!selfApproval.ok) expect(selfApproval.reasons).toContain("self-approval");
  });

  test("requires every policy-mandated deterministic check to be present and matching", () => {
    const artifact = artifactFor();
    const omitted = validateReviewArtifact(artifact, {
      requiredChecks: [{ name: "lint", command: "bun run lint" }],
    });
    expect(omitted.ok).toBe(false);
    if (!omitted.ok) expect(omitted.reasons).toContain("checks-missing");

    const commandMismatch = validateReviewArtifact(artifact, {
      requiredChecks: [{ name: "unit", command: "bun test --bail" }],
    });
    expect(commandMismatch.ok).toBe(false);
    if (!commandMismatch.ok) expect(commandMismatch.reasons).toContain("checks-mismatch");

    const present = validateReviewArtifact(artifact, {
      requiredChecks: [{ name: "unit", command: "bun test" }],
    });
    expect(present.ok).toBe(true);

    const failedArtifact = {
      ...artifact,
      checks: checks({ status: "failed", exitCode: 1 }),
      bindingChecksum: "",
    };
    const { bindingChecksum: _ignored, ...failedBase } = failedArtifact;
    const failedRequired = validateReviewArtifact(
      {
        ...failedArtifact,
        bindingChecksum: reviewBindingChecksum(failedBase),
      },
      { requiredChecks: [{ name: "unit", command: "bun test" }] },
    );
    expect(failedRequired.ok).toBe(false);
    if (!failedRequired.ok) expect(failedRequired.reasons).toContain("checks-failed");
  });

  test("rejects a reviewer identity that does not match the persisted review run", () => {
    const artifact = artifactFor();
    const mismatch = validateReviewArtifact(artifact, {
      expectedReviewer: { runnerId: "other-runner" },
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok)
      expect(mismatch.reasons).toContain("reviewer-identity-mismatch");

    const matching = validateReviewArtifact(artifact, {
      expectedReviewer: {
        runnerId: "review-runner",
        harness: "opencode",
        agent: "opencode-go/model-review#low",
      },
    });
    expect(matching.ok).toBe(true);
  });

  test("redacts findings before they are bound into the review decision", () => {
    const redacted = redactReviewDecision(
      {
        verdict: "findings",
        findings: [
          {
            ...finding,
            description: "leaked secret known-secret-123",
            evidence: "token ghp_abcdefghijklmnopqrstuvwxyz",
          },
        ],
      },
      ["known-secret-123"],
    );
    expect(redacted.findings[0]!.description).not.toContain("known-secret-123");
    expect(redacted.findings[0]!.evidence).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz");
    expect(redacted.findings[0]!.description).toContain("[redacted]");
    expect(redacted.findings[0]!.evidence).toContain("[redacted]");
  });

  test("derives a persisted review identity from attempts, result and summary facts", () => {
    expect(
      deriveReviewIdentity({
        runId: "run-1",
        runnerId: "runner-a",
        role: "reviewer",
        attempts: ["provider/first#low", "provider/second#medium"],
        result: { model: "provider/result#low" },
      }),
    ).toEqual({
      runId: "run-1",
      runnerId: "runner-a",
      role: "reviewer",
      harness: "opencode",
      agent: "provider/second#medium",
    });
    expect(
      deriveReviewIdentity({
        runId: "run-2",
        runnerId: " ",
        role: "producer",
        result: { model: "provider/result#low" },
      }),
    ).toEqual({
      runId: "run-2",
      runnerId: "unknown",
      role: "producer",
      harness: "opencode",
      agent: "provider/result#low",
    });
    expect(
      deriveReviewIdentity({
        runId: "run-3",
        runnerId: "runner-b",
        role: "corrector",
        result: {},
        summaryModel: "summary/model#high",
      }),
    ).toMatchObject({ agent: "summary/model#high", harness: "opencode" });
  });

  test("verifies required evidence against persisted checksums", () => {
    const artifact = artifactFor();
    const persistedEvidence = Object.fromEntries(
      artifact.evidence.map((entry) => [entry.kind, entry.checksum]),
    );
    expect(
      validateReviewArtifact(artifact, { persistedEvidence }).ok,
    ).toBe(true);

    const missingPersisted = validateReviewArtifact(artifact, {
      persistedEvidence: Object.fromEntries(
        Object.entries(persistedEvidence).filter(
          ([kind]) => kind !== "source-delivery",
        ),
      ),
    });
    expect(missingPersisted.ok).toBe(false);
    if (!missingPersisted.ok)
      expect(missingPersisted.reasons).toContain("evidence-missing");

    const mismatch = validateReviewArtifact(artifact, {
      persistedEvidence: {
        ...persistedEvidence,
        "source-delivery": "4".repeat(64),
      },
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.reasons).toContain("evidence-corrupt");
  });
});
