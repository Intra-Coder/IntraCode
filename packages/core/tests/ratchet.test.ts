import { describe, expect, test } from "bun:test";
import {
  DEFAULT_RATCHET_MAX_CHANGED_LINES,
  DEFAULT_RATCHET_MAX_FILES,
  RATCHET_SELECTION_VERSION,
  createRatchetSelectionDocument,
  evaluateOperationPolicy,
  evaluateProofReadiness,
  evaluateRatchetSchedule,
  evaluateRatchetSmallPr,
  formatRatchetConfigLine,
  formatRatchetDebtItemLine,
  formatRatchetSelectionLine,
  selectRatchetDebtItem,
  validateRatchetConfigInput,
  validateRatchetDebtItemInput,
} from "../index";

describe("ratchet task domain", () => {
  test("validates dedicated ratchet configuration without secrets", () => {
    const full = validateRatchetConfigInput({
      projectId: " exemplo ",
      enabled: true,
      intervalSeconds: 900,
      maxFiles: 3,
      maxChangedLines: 80,
    });
    expect(full.ok).toBe(true);
    if (full.ok) {
      expect(full.value).toEqual({
        projectId: "exemplo",
        enabled: true,
        intervalSeconds: 900,
        maxFiles: 3,
        maxChangedLines: 80,
      });
    }

    const defaults = validateRatchetConfigInput({
      projectId: "exemplo",
      intervalSeconds: 60,
    });
    expect(defaults.ok).toBe(true);
    if (defaults.ok) {
      expect(defaults.value).toEqual({
        projectId: "exemplo",
        intervalSeconds: 60,
      });
    }

    const invalid = validateRatchetConfigInput({
      projectId: "has space",
      enabled: "yes",
      intervalSeconds: 0,
      maxFiles: 1.5,
      maxChangedLines: -1,
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      const message = invalid.errors.join("; ");
      expect(message).toContain("projectId");
      expect(message).toContain("enabled");
      expect(message).toContain("intervalSeconds");
      expect(message).toContain("maxFiles");
      expect(message).toContain("maxChangedLines");
    }

    expect(validateRatchetConfigInput({ projectId: "exemplo" }).ok).toBe(false);

    const secret = validateRatchetConfigInput(
      { projectId: "exemplo", intervalSeconds: 60 },
      ["exemplo"],
    );
    expect(secret.ok).toBe(false);
  });

  test("validates bounded debt items with scope and evidence", () => {
    const valid = validateRatchetDebtItemInput({
      projectId: "fixture",
      key: "cleanup-retry-waits",
      title: "Reduce duplicated retry waits",
      description: "Centralize retry waits in a small helper.",
      area: "runner",
      paths: ["apps/runner/src", "packages/core/lib"],
      evidence: ["incident:INC-15", "event:flaky-waits"],
      priority: 80,
      maxFiles: 2,
      maxChangedLines: 40,
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value).toEqual({
        projectId: "fixture",
        key: "cleanup-retry-waits",
        title: "Reduce duplicated retry waits",
        description: "Centralize retry waits in a small helper.",
        area: "runner",
        paths: ["apps/runner/src", "packages/core/lib"],
        evidence: ["incident:INC-15", "event:flaky-waits"],
        priority: 80,
        maxFiles: 2,
        maxChangedLines: 40,
      });
    }

    const minimal = validateRatchetDebtItemInput({
      projectId: "fixture",
      key: "debt-1",
      title: "Small debt",
      description: "Bounded work",
      area: "docs",
      evidence: ["issue:#1"],
    });
    expect(minimal.ok).toBe(true);
    if (minimal.ok) {
      expect(minimal.value.priority).toBe(50);
      expect(minimal.value.paths).toEqual([]);
    }

    const invalid = validateRatchetDebtItemInput({
      projectId: "fixture",
      key: "Bad Key!",
      title: "",
      description: "",
      area: "",
      paths: ["../outside"],
      evidence: [],
      priority: 5000,
      maxFiles: 0,
      maxChangedLines: 0,
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      const message = invalid.errors.join("; ");
      expect(message).toContain("key");
      expect(message).toContain("title");
      expect(message).toContain("description");
      expect(message).toContain("area");
      expect(message).toContain("paths");
      expect(message).toContain("evidence");
      expect(message).toContain("priority");
      expect(message).toContain("maxFiles");
      expect(message).toContain("maxChangedLines");
    }

    const secret = validateRatchetDebtItemInput(
      {
        projectId: "fixture",
        key: "secret-debt",
        title: "Debt with token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
        description: "Bounded work",
        area: "docs",
        evidence: ["issue:#1"],
      },
      [],
    );
    expect(secret.ok).toBe(false);
  });

  test("evaluates clock/policy scheduling deterministically", () => {
    const now = new Date("2026-12-18T12:00:00.000Z");
    const clock = evaluateRatchetSchedule({
      source: "clock",
      now,
      config: {
        enabled: true,
        intervalSeconds: 600,
        lastTriggeredAt: null,
      },
    });
    expect(clock).toEqual({
      allowed: true,
      due: true,
      reason: "ratchet-due",
      nextDueAt: null,
    });

    const notDue = evaluateRatchetSchedule({
      source: "clock",
      now,
      config: {
        enabled: true,
        intervalSeconds: 600,
        lastTriggeredAt: "2026-12-18T11:55:00.000Z",
      },
    });
    expect(notDue.allowed).toBe(false);
    expect(notDue.due).toBe(false);
    expect(notDue.reason).toBe("ratchet-not-due");
    expect(notDue.nextDueAt).toBe("2026-12-18T12:05:00.000Z");

    const due = evaluateRatchetSchedule({
      source: "clock",
      now,
      config: {
        enabled: true,
        intervalSeconds: 600,
        lastTriggeredAt: "2026-12-18T11:50:00.000Z",
      },
    });
    expect(due).toMatchObject({
      allowed: true,
      due: true,
      reason: "ratchet-due",
    });

    const policy = evaluateRatchetSchedule({
      source: "policy",
      now,
      config: {
        enabled: true,
        intervalSeconds: 600,
        lastTriggeredAt: "2026-12-18T11:59:59.000Z",
      },
    });
    expect(policy).toMatchObject({
      allowed: true,
      due: true,
      reason: "ratchet-due",
    });

    const disabled = evaluateRatchetSchedule({
      source: "clock",
      now,
      config: {
        enabled: false,
        intervalSeconds: 600,
        lastTriggeredAt: null,
      },
    });
    expect(disabled.allowed).toBe(false);
    expect(disabled.reason).toBe("ratchet-disabled");

    const unconfigured = evaluateRatchetSchedule({
      source: "policy",
      now,
      config: null,
    });
    expect(unconfigured.allowed).toBe(false);
    expect(unconfigured.reason).toBe("ratchet-unconfigured");
  });

  test("selects one bounded open debt item deterministically", () => {
    const base = {
      projectId: "fixture",
      description: "Bounded work",
      area: "docs",
      paths: [] as string[],
      evidence: ["issue:#1"],
      status: "open" as const,
      maxFiles: DEFAULT_RATCHET_MAX_FILES,
      maxChangedLines: DEFAULT_RATCHET_MAX_CHANGED_LINES,
      selectedAt: null,
      selectedRunId: null,
      createdAt: "2026-12-18T10:00:00.000Z",
      updatedAt: "2026-12-18T10:00:00.000Z",
    };
    const selected = selectRatchetDebtItem([
      {
        ...base,
        id: "item-b",
        key: "debt-b",
        title: "B",
        priority: 50,
      },
      {
        ...base,
        id: "item-c",
        key: "debt-c",
        title: "C",
        priority: 90,
        status: "selected",
      },
      {
        ...base,
        id: "item-a",
        key: "debt-a",
        title: "A",
        priority: 70,
        createdAt: "2026-12-18T11:00:00.000Z",
      },
      {
        ...base,
        id: "item-d",
        key: "debt-d",
        title: "D",
        priority: 70,
        createdAt: "2026-12-18T09:00:00.000Z",
      },
    ]);
    expect(selected?.key).toBe("debt-d");

    expect(
      selectRatchetDebtItem([
        { ...base, id: "item-b", key: "debt-b", title: "B", priority: 50, status: "selected" },
      ]),
    ).toBeNull();
  });

  test("evaluates small PR diff limits and bounded scope", () => {
    const smallDiff = [
      "diff --git a/apps/runner/src/retry.ts b/apps/runner/src/retry.ts",
      "--- a/apps/runner/src/retry.ts",
      "+++ b/apps/runner/src/retry.ts",
      "@@ -1,2 +1,3 @@",
      "+const retry = 1;",
      "-const old = 1;",
      "+const other = 2;",
      " context",
      "",
    ].join("\n");
    const small = evaluateRatchetSmallPr({
      diff: smallDiff,
      maxFiles: 2,
      maxChangedLines: 10,
      allowedPaths: ["apps/runner/src"],
    });
    expect(small.ok).toBe(true);
    expect(small.reasons).toEqual([]);
    expect(small.stats).toEqual({
      files: ["apps/runner/src/retry.ts"],
      fileCount: 1,
      additions: 2,
      deletions: 1,
      changedLines: 3,
    });

    const tooLarge = evaluateRatchetSmallPr({
      diff: [
        "diff --git a/a.txt b/a.txt",
        "--- a/a.txt",
        "+++ b/a.txt",
        "@@ -1 +1,6 @@",
        "+1",
        "+2",
        "+3",
        "+4",
        "+5",
        "+6",
        "diff --git a/b.txt b/b.txt",
        "--- a/b.txt",
        "+++ b/b.txt",
        "@@ -1 +1,2 @@",
        "+b1",
        "+b2",
        "diff --git a/c.txt b/c.txt",
        "--- a/c.txt",
        "+++ b/c.txt",
        "@@ -1 +1 @@",
        "+c",
        "",
      ].join("\n"),
      maxFiles: 2,
      maxChangedLines: 5,
      allowedPaths: ["a.txt"],
    });
    expect(tooLarge.ok).toBe(false);
    expect(tooLarge.reasons).toEqual([
      "too-many-files",
      "too-many-lines",
      "outside-scope",
    ]);
    expect(tooLarge.stats.fileCount).toBe(3);
    expect(tooLarge.stats.changedLines).toBe(9);

    const empty = evaluateRatchetSmallPr({
      diff: "",
      maxFiles: 1,
      maxChangedLines: 5,
    });
    expect(empty.ok).toBe(false);
    expect(empty.reasons).toContain("empty-diff");
  });

  test("Ratchet integration follows the normal level 3 operation with approved review evidence", () => {
    const runId = "22222222-2222-4222-8222-222222222222";
    const reviewRunId = "33333333-3333-4333-8333-333333333333";
    const validationRunId = "44444444-4444-4444-8444-444444444444";
    const baseRef = "refs/remotes/origin/dev";
    const baseCommit = "a".repeat(40);
    const evaluatedCommit = "b".repeat(40);
    const currentBase = { ref: baseRef, commit: baseCommit };
    const policy = (autonomy: number) => ({
      autonomy,
      allowedModels: ["provider/model#low"],
    });
    const review = {
      reviewRunId,
      status: "approved",
      verdict: "approved",
      baseRef,
      baseCommit,
      evaluatedCommit,
    };
    const validation = {
      validationRunId,
      status: "valid",
      verdict: "valid",
      baseRef,
      baseCommit,
      evaluatedCommit,
      conflictFiles: [],
    };
    const baseProofs = [
      {
        id: "delivery",
        kind: "delivery" as const,
        baseRef,
        baseCommit,
        evaluatedCommit,
        validity: "current" as const,
        staleReason: null,
      },
      {
        id: "verification",
        kind: "verification" as const,
        baseRef,
        baseCommit,
        evaluatedCommit,
        validity: "current" as const,
        staleReason: null,
      },
      {
        id: "validation",
        kind: "validation" as const,
        baseRef,
        baseCommit,
        evaluatedCommit,
        validity: "current" as const,
        staleReason: null,
      },
    ];
    const reviewProof = {
      id: "review",
      kind: "review" as const,
      baseRef,
      baseCommit,
      evaluatedCommit,
      validity: "current" as const,
      staleReason: null,
    };
    const readiness = evaluateProofReadiness({
      mode: "integration",
      proofs: [...baseProofs, reviewProof],
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review,
      validation,
      requireReviewProof: true,
    });
    expect(readiness.allowed).toBe(true);
    const evaluateIntegration = (
      autonomy: number,
      evidence: { ok: boolean; reason: string | null },
    ) =>
      evaluateOperationPolicy({
        kind: "authorize-integration",
        actor: { id: "operator", surface: "api" },
        input: { runId, branch: "dev" },
        projectId: "fixture",
        policy: policy(autonomy),
        branch: "dev",
        confirmation: { confirmed: true, by: "operator" },
        recommendation: null,
        evidence,
        knownSecrets: ["secret-token"],
      });
    const atLevelTwo = evaluateIntegration(2, {
      ok: readiness.allowed,
      reason: readiness.error,
    });
    expect(atLevelTwo.decision).toBe("blocked");
    expect(atLevelTwo.requiredAutonomy).toBe(3);
    expect(atLevelTwo.effectiveAutonomy).toBe(2);
    expect(atLevelTwo.reasons.join("; ")).toContain("insufficient autonomy");

    const atLevelThree = evaluateIntegration(3, {
      ok: readiness.allowed,
      reason: readiness.error,
    });
    expect(atLevelThree.decision).toBe("accepted");
    expect(atLevelThree.effectiveChoice).toBe("authorize-integration");

    const missingReview = evaluateProofReadiness({
      mode: "integration",
      proofs: baseProofs,
      currentBase,
      expectedEvaluatedCommit: evaluatedCommit,
      review: null,
      validation,
      requireReviewProof: true,
    });
    expect(missingReview.allowed).toBe(false);
    expect(missingReview.missingKinds).toContain("review");
    const refusedLevelThree = evaluateIntegration(3, {
      ok: missingReview.allowed,
      reason: missingReview.error,
    });
    expect(refusedLevelThree.decision).toBe("blocked");
    expect(refusedLevelThree.reasons.join("; ")).toContain("missing-proof");
  });

  test("creates checksummed ratchet selection documents and formatted lines", () => {
    const item = {
      projectId: "fixture",
      key: "cleanup-retry-waits",
      title: "Reduce duplicated retry waits",
      description: "Centralize retry waits in a small helper.",
      area: "runner",
      paths: ["apps/runner/src"],
      evidence: ["incident:INC-15"],
      priority: 80,
      maxFiles: 3,
      maxChangedLines: 60,
    };
    const selection = createRatchetSelectionDocument({
      id: "11111111-1111-4111-8111-111111111111",
      projectId: "fixture",
      runId: "22222222-2222-4222-8222-222222222222",
      item,
      scope: {
        area: "runner",
        paths: ["apps/runner/src"],
        maxFiles: 3,
        maxChangedLines: 60,
      },
      evidence: ["incident:INC-15", "event:flaky-waits"],
      trigger: {
        source: "clock",
        at: "2026-12-18T12:00:00.000Z",
      },
    });
    expect(selection.document).toMatchObject({
      version: RATCHET_SELECTION_VERSION,
      id: "11111111-1111-4111-8111-111111111111",
      projectId: "fixture",
      runId: "22222222-2222-4222-8222-222222222222",
      trigger: { source: "clock", at: "2026-12-18T12:00:00.000Z" },
      scope: { maxFiles: 3, maxChangedLines: 60 },
      evidence: ["incident:INC-15", "event:flaky-waits"],
    });
    expect(selection.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(selection.checksum).toBe(selection.checksum.toLowerCase());
    expect(JSON.parse(selection.content)).toEqual(selection.document);

    expect(
      formatRatchetConfigLine({
        projectId: "fixture",
        enabled: true,
        intervalSeconds: 600,
        maxFiles: 3,
        maxChangedLines: 60,
        lastTriggeredAt: null,
        nextDueAt: null,
      }),
    ).toContain("Ratchet fixture");
    const itemLine = formatRatchetDebtItemLine({
      ...item,
      id: "item-1",
      status: "open",
      selectedAt: null,
      selectedRunId: null,
      createdAt: "2026-12-18T10:00:00.000Z",
      updatedAt: "2026-12-18T10:00:00.000Z",
    });
    expect(itemLine).toContain("cleanup-retry-waits");
    expect(itemLine).toContain("priority=80");
    const selectionLine = formatRatchetSelectionLine({
      id: "11111111-1111-4111-8111-111111111111",
      projectId: "fixture",
      status: "selected",
      reason: null,
      triggerSource: "clock",
      triggerAt: "2026-12-18T12:00:00.000Z",
      debtItemKey: "cleanup-retry-waits",
      title: "Reduce duplicated retry waits",
      scope: {
        area: "runner",
        paths: ["apps/runner/src"],
        maxFiles: 3,
        maxChangedLines: 60,
      },
      evidence: ["incident:INC-15"],
      runId: "22222222-2222-4222-8222-222222222222",
      publication: {
        status: "published",
        prNumber: 7,
        prUrl: "https://github.example/acme/app/pull/7",
      },
    });
    expect(selectionLine).toContain("cleanup-retry-waits");
    expect(selectionLine).toContain("clock");
    expect(selectionLine).toContain("PR #7");
  });
});
