import { describe, expect, test } from "bun:test";
import {
  INTEGRATION_VALIDATION_ARTIFACT_KIND,
  createIntegrationValidationArtifact,
  evaluateProofReadiness,
  parseIntegrationValidationArtifact,
  summarizeIntegrationValidation,
  validateIntegrationValidationArtifact,
  type ProofReadinessProof,
} from "../index";

const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const advancedCommit = "c".repeat(40);
const validationRunId = "11111111-1111-4111-8111-111111111111";
const sourceRunId = "22222222-2222-4222-8222-222222222222";
const reviewRunId = "33333333-3333-4333-8333-333333333333";
const sha = (letter: string) => letter.repeat(64);

function artifactInput(overrides: Record<string, unknown> = {}) {
  return {
    validationRunId,
    sourceRunId,
    reviewRunId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    sourceBaseRef: baseRef,
    sourceBaseCommit: baseCommit,
    verdict: "valid" as const,
    conflictFiles: [] as string[],
    composedTree: "d".repeat(40),
    alreadyIntegrated: false,
    evidence: [
      { kind: "report", checksum: sha("1"), bytes: 12 },
      { kind: "run-summary", checksum: sha("2"), bytes: 34 },
    ],
    ...overrides,
  };
}

describe("integration validation contract", () => {
  test("creates and validates an artifact bound to base ref, base commit and evaluated commit", () => {
    expect(INTEGRATION_VALIDATION_ARTIFACT_KIND).toBe("integration-validation");
    const artifact = createIntegrationValidationArtifact(artifactInput());
    expect(artifact.version).toBe(1);
    expect(artifact.verdict).toBe("valid");
    expect(artifact.baseRef).toBe(baseRef);
    expect(artifact.baseCommit).toBe(baseCommit);
    expect(artifact.evaluatedCommit).toBe(evaluatedCommit);
    expect(artifact.conflictFiles).toEqual([]);
    expect(artifact.bindingChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(summarizeIntegrationValidation(artifact)).sort()).toEqual(
      [
        "alreadyIntegrated",
        "baseCommit",
        "baseRef",
        "bindingChecksum",
        "composedTree",
        "conflictFiles",
        "evaluatedCommit",
        "evidence",
        "reviewRunId",
        "sourceBaseCommit",
        "sourceBaseRef",
        "sourceRunId",
        "validationRunId",
        "verdict",
        "version",
      ].sort(),
    );

    const content = `${JSON.stringify(artifact, null, 2)}\n`;
    const parsed = parseIntegrationValidationArtifact(content, {
      expectedBinding: {
        validationRunId,
        sourceRunId,
        reviewRunId,
        baseRef,
        baseCommit,
        evaluatedCommit,
      },
      persistedEvidence: {
        report: sha("1"),
        "run-summary": sha("2"),
      },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.validation).toEqual(artifact);
    expect(parsed.summary.verdict).toBe("valid");
  });

  test("accepts a conflict verdict only with conflict files and without a composed tree", () => {
    const conflict = createIntegrationValidationArtifact(
      artifactInput({
        verdict: "conflict",
        conflictFiles: ["implemented.txt"],
        composedTree: null,
        alreadyIntegrated: false,
      }),
    );
    expect(conflict.verdict).toBe("conflict");
    expect(conflict.conflictFiles).toEqual(["implemented.txt"]);
    expect(conflict.composedTree).toBeNull();

    expect(() =>
      createIntegrationValidationArtifact(
        artifactInput({ verdict: "conflict", conflictFiles: [] }),
      ),
    ).toThrow();
    expect(() =>
      createIntegrationValidationArtifact(
        artifactInput({ verdict: "valid", conflictFiles: ["a.txt"] }),
      ),
    ).toThrow();
    expect(() =>
      createIntegrationValidationArtifact(
        artifactInput({ verdict: "conflict", conflictFiles: ["../secret"] }),
      ),
    ).toThrow();
  });

  test("rejects divergent binding, corrupted evidence and tampered checksum", () => {
    const artifact = createIntegrationValidationArtifact(artifactInput());
    const expectedBinding = {
      validationRunId,
      sourceRunId,
      reviewRunId,
      baseRef,
      baseCommit,
      evaluatedCommit,
    };
    const divergent = validateIntegrationValidationArtifact(
      { ...artifact, evaluatedCommit: advancedCommit },
      { expectedBinding },
    );
    expect(divergent.ok).toBe(false);
    if (divergent.ok) return;
    expect(divergent.reasons).toContain("evaluated-commit-mismatch");
    expect(divergent.reasons).toContain("binding-checksum-mismatch");

    const baseMismatch = validateIntegrationValidationArtifact(artifact, {
      expectedBinding: { ...expectedBinding, baseCommit: advancedCommit },
    });
    expect(baseMismatch.ok).toBe(false);
    if (baseMismatch.ok) return;
    expect(baseMismatch.reasons).toContain("base-mismatch");

    const missingEvidence = validateIntegrationValidationArtifact(
      { ...artifact, evidence: [] },
      { expectedBinding },
    );
    expect(missingEvidence.ok).toBe(false);
    if (missingEvidence.ok) return;
    expect(missingEvidence.reasons).toContain("evidence-missing");

    const corruptEvidence = validateIntegrationValidationArtifact(artifact, {
      expectedBinding,
      persistedEvidence: { report: sha("9"), "run-summary": sha("2") },
    });
    expect(corruptEvidence.ok).toBe(false);
    if (corruptEvidence.ok) return;
    expect(corruptEvidence.reasons).toContain("evidence-corrupt");

    const wrongRun = validateIntegrationValidationArtifact(artifact, {
      expectedBinding: {
        ...expectedBinding,
        validationRunId: "44444444-4444-4444-8444-444444444444",
      },
    });
    expect(wrongRun.ok).toBe(false);
    if (wrongRun.ok) return;
    expect(wrongRun.reasons).toContain("run-mismatch");

    const tampered = validateIntegrationValidationArtifact({
      ...artifact,
      verdict: "conflict",
      conflictFiles: ["implemented.txt"],
    });
    expect(tampered.ok).toBe(false);
    if (tampered.ok) return;
    expect(tampered.reasons).toContain("binding-checksum-mismatch");
  });
});

function proof(
  kind: ProofReadinessProof["kind"],
  overrides: Partial<ProofReadinessProof> = {},
): ProofReadinessProof {
  return {
    id: `${kind}-1`,
    kind,
    baseRef,
    baseCommit,
    evaluatedCommit,
    validity: "current",
    staleReason: null,
    ...overrides,
  };
}

describe("integration readiness with validation evidence", () => {
  test("refuses a conflict verdict and requires Rework even with all proof kinds", () => {
    const decision = evaluateProofReadiness({
      mode: "integration",
      proofs: [proof("delivery"), proof("verification")],
      currentBase: { ref: baseRef, commit: baseCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      validation: {
        validationRunId,
        status: "conflict",
        verdict: "conflict",
        baseRef,
        baseCommit,
        evaluatedCommit,
        conflictFiles: ["implemented.txt"],
      },
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasons).toEqual(["validation-not-valid"]);
    expect(decision.requiredAction).toBe("rework");
    expect(decision.missingKinds).toEqual([]);
    expect(decision.error).toContain("validation-not-valid");
    expect(decision.error).toContain("rework");
  });

  test("refuses a validation bound to an advanced base and requires new execution", () => {
    const decision = evaluateProofReadiness({
      mode: "integration",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("validation"),
      ],
      currentBase: { ref: baseRef, commit: advancedCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      validation: {
        validationRunId,
        status: "valid",
        verdict: "valid",
        baseRef,
        baseCommit,
        evaluatedCommit,
      },
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasons).toEqual(["stale-proof"]);
    expect(decision.requiredAction).toBe("new-execution");
    expect(decision.staleProofs).toContainEqual({
      id: "validation-1",
      kind: "validation",
      baseRef,
      baseCommit,
      evaluatedCommit,
      reasons: ["base-advanced"],
    });
  });

  test("allows integration with a current valid validation proof", () => {
    const decision = evaluateProofReadiness({
      mode: "integration",
      proofs: [
        proof("delivery"),
        proof("verification"),
        proof("validation"),
      ],
      currentBase: { ref: baseRef, commit: baseCommit },
      expectedEvaluatedCommit: evaluatedCommit,
      validation: {
        validationRunId,
        status: "valid",
        verdict: "valid",
        baseRef,
        baseCommit,
        evaluatedCommit,
      },
    });
    expect(decision.allowed).toBe(true);
    expect(decision.reasons).toEqual([]);
    expect(decision.requiredAction).toBeNull();
  });
});
