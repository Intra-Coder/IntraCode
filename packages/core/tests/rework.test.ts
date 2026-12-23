import { describe, expect, test } from "bun:test";
import {
  DEFAULT_MAX_REWORK_ATTEMPTS,
  buildReworkRequest,
  createReviewArtifact,
  decideRework,
  resolveReworkAttemptLimit,
  validateReworkPolicy,
  validateReworkRequest,
  type ReviewArtifact,
  type ReviewFinding,
} from "../index";

const sourceRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const finding: ReviewFinding = {
  severity: "high",
  file: "src/app.ts",
  line: 12,
  description: "missing error handling",
  evidence: "deterministic check output",
};

function reviewArtifact(
  verdict: "findings" | "approved" = "findings",
  findings: ReviewFinding[] = verdict === "findings" ? [finding] : [],
): ReviewArtifact {
  const diff = "diff --git a/src/app.ts b/src/app.ts\n+change\n";
  const checks = [
    {
      name: "unit",
      command: "bun test",
      source: "runner" as const,
      status: "passed" as const,
      exitCode: 0,
      timedOut: false,
      outputChecksum: "1".repeat(64),
      durationMs: 5,
    },
  ];
  const sha = (value: string) =>
    new Bun.CryptoHasher("sha256").update(value, "utf8").digest("hex");
  const report = "review\n";
  const summary = "{}\n";
  return createReviewArtifact({
    sourceRunId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    diff,
    checks,
    evidence: [
      { kind: "diff", checksum: sha(diff), bytes: diff.length },
      { kind: "report", checksum: sha(report), bytes: report.length },
      { kind: "run-summary", checksum: sha(summary), bytes: summary.length },
      { kind: "source-context", checksum: "2".repeat(64), bytes: 0 },
      { kind: "source-delivery", checksum: "3".repeat(64), bytes: 0 },
    ],
    reviewer: {
      runId: reviewRunId,
      runnerId: "review-runner",
      role: "reviewer",
      harness: "opencode",
      agent: "review/model#low",
    },
    verdict,
    findings,
  });
}

describe("rework attempt limit policy", () => {
  test("defaults to two attempts and accepts a configured positive integer", () => {
    expect(DEFAULT_MAX_REWORK_ATTEMPTS).toBe(2);
    expect(resolveReworkAttemptLimit({})).toBe(2);
    expect(resolveReworkAttemptLimit({ maxReworkAttempts: 1 })).toBe(1);
    expect(resolveReworkAttemptLimit({ maxReworkAttempts: 4 })).toBe(4);
    expect(resolveReworkAttemptLimit({ maxReworkAttempts: 0 })).toBe(2);
    expect(resolveReworkAttemptLimit({ maxReworkAttempts: "3" })).toBe(2);
    expect(validateReworkPolicy({})).toEqual([]);
    expect(validateReworkPolicy({ maxReworkAttempts: 3 })).toEqual([]);
    for (const invalid of [0, -1, 1.5, "2", null]) {
      expect(
        validateReworkPolicy({ maxReworkAttempts: invalid }).length,
      ).toBeGreaterThan(0);
    }
  });

  test("schedules rework from findings, none from approval and exhausts at the limit", () => {
    expect(
      decideRework({ verdict: "approved", previousAttempt: 1, maxAttempts: 2 }),
    ).toEqual({ action: "none", maxAttempts: 2 });
    expect(
      decideRework({ verdict: "findings", previousAttempt: null, maxAttempts: 2 }),
    ).toEqual({ action: "schedule", attempt: 1, maxAttempts: 2 });
    expect(
      decideRework({ verdict: "findings", previousAttempt: 1, maxAttempts: 2 }),
    ).toEqual({ action: "schedule", attempt: 2, maxAttempts: 2 });
    expect(
      decideRework({ verdict: "findings", previousAttempt: 2, maxAttempts: 2 }),
    ).toEqual({ action: "exhausted", attempt: 2, maxAttempts: 2 });
    expect(
      decideRework({ verdict: "findings", previousAttempt: 1, maxAttempts: 1 }),
    ).toEqual({ action: "exhausted", attempt: 1, maxAttempts: 1 });
  });
});

describe("delimitated rework request", () => {
  test("carries the exact base/commit and structured findings from a findings review", () => {
    const request = buildReworkRequest({
      reviewRunId,
      sourceRunId,
      review: reviewArtifact(),
      attempt: 1,
      maxAttempts: 2,
      branchOwnerRunId: sourceRunId,
    });
    expect(request).toMatchObject({
      version: 1,
      reviewRunId,
      sourceRunId,
      baseRef,
      baseCommit,
      evaluatedCommit,
      attempt: 1,
      maxAttempts: 2,
      branchOwnerRunId: sourceRunId,
      findings: [finding],
    });
    expect(validateReworkRequest(request).ok).toBe(true);
  });

  test("refuses approval, missing findings, divergent source and invalid binding", () => {
    expect(() =>
      buildReworkRequest({
        reviewRunId,
        sourceRunId,
        review: reviewArtifact("approved"),
        attempt: 1,
        maxAttempts: 2,
        branchOwnerRunId: sourceRunId,
      }),
    ).toThrow("not-findings");

    const valid = buildReworkRequest({
      reviewRunId,
      sourceRunId,
      review: reviewArtifact(),
      attempt: 1,
      maxAttempts: 2,
      branchOwnerRunId: sourceRunId,
    });
    for (const [overrides, reason] of [
      [{ findings: [] }, "findings-missing"],
      [{ findings: [{ ...finding, severity: "blocker" }] }, "findings-invalid"],
      [{ sourceRunId: reviewRunId }, "missing-binding"],
      [{ evaluatedCommit: "" }, "missing-binding"],
      [{ baseCommit: evaluatedCommit }, "missing-binding"],
      [{ baseRef: "" }, "missing-binding"],
      [{ attempt: 0 }, "attempt-invalid"],
      [{ maxAttempts: 0 }, "limit-invalid"],
      [{ attempt: 3, maxAttempts: 2 }, "limit-invalid"],
      [{ branchOwnerRunId: "not-a-run" }, "branch-owner-invalid"],
      [{ version: 2 }, "invalid"],
    ] as const) {
      const result = validateReworkRequest({ ...valid, ...overrides });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reasons).toContain(reason);
    }
  });
});
