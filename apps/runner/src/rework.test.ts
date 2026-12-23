import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  commitApprovedChanges,
  finalizeCodeDeliveryArtifact,
} from "./code-delivery";
import { parseReworkBinding } from "./rework";
import { createGitRepo, tempRoot, worktreeFixture } from "./test-fixtures";
import { rmSync } from "node:fs";

const reviewRunId = "11111111-1111-4111-8111-111111111111";
const sourceRunId = "22222222-2222-4222-8222-222222222222";
const reworkRunId = "33333333-3333-4333-8333-333333333333";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);

function bindingRaw(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    id: "44444444-4444-4444-8444-444444444444",
    reviewRunId,
    sourceRunId,
    reworkRunId,
    projectId: "fixture",
    status: "scheduled",
    baseRef: "refs/remotes/origin/dev",
    baseCommit,
    evaluatedCommit,
    attempt: 1,
    maxAttempts: 2,
    branchOwnerRunId: sourceRunId,
    findings: [
      {
        severity: "high",
        file: "implemented.txt",
        line: 1,
        description: "detalhe ausente",
        evidence: "checagem determinística",
      },
    ],
    ...overrides,
  };
}

describe("runner rework binding", () => {
  test("parses the delimited findings and exact base/commit binding", () => {
    const binding = parseReworkBinding(bindingRaw());
    expect(binding).toMatchObject({
      version: 1,
      reviewRunId,
      sourceRunId,
      reworkRunId,
      baseRef: "refs/remotes/origin/dev",
      baseCommit,
      evaluatedCommit,
      attempt: 1,
      maxAttempts: 2,
      branchOwnerRunId: sourceRunId,
    });
    expect(binding.findings).toHaveLength(1);
  });

  test("rejects a binding without findings, rework identity or exact commits", () => {
    for (const overrides of [
      { findings: [] },
      { reworkRunId: "missing" },
      { reworkRunId: undefined },
      { evaluatedCommit: "short" },
      { baseCommit: evaluatedCommit },
      { attempt: 3, maxAttempts: 2 },
    ]) {
      expect(() => parseReworkBinding(bindingRaw(overrides))).toThrow();
    }
  });
});

describe("rework commit from the reviewed commit", () => {
  test("requires a new commit on top of the evaluated commit while diffing from the original base", async () => {
    const base = tempRoot("sf-rework-");
    try {
      const repo = path.join(base, "repo");
      createGitRepo(repo, { "implemented.txt": "initial\n" });
      const initialBase = execFileSync(
        "git",
        ["-C", repo, "rev-parse", "HEAD"],
        { encoding: "utf8" },
      ).trim();
      const firstWorktree = path.join(base, "first");
      worktreeFixture(repo, "HEAD", firstWorktree);
      writeFileSync(path.join(firstWorktree, "implemented.txt"), "reviewed\n");
      execFileSync("git", ["-C", firstWorktree, "add", "-A"]);
      execFileSync("git", [
        "-C",
        firstWorktree,
        "-c",
        "user.name=IntraCode",
        "-c",
        "user.email=factory@example.invalid",
        "commit",
        "-qm",
        "implement",
      ]);
      const reviewedCommit = execFileSync(
        "git",
        ["-C", firstWorktree, "rev-parse", "HEAD"],
        { encoding: "utf8" },
      ).trim();
      const reworkWorktree = path.join(base, "rework");
      const checkout = worktreeFixture(repo, reviewedCommit, reworkWorktree);
      expect(checkout.baseCommit).toBe(reviewedCommit);
      expect(() =>
        commitApprovedChanges({
          worktreePath: reworkWorktree,
          baseCommit: initialBase,
          startCommit: reviewedCommit,
          runId: reworkRunId,
          task: "rework",
        }),
      ).toThrow("no approved code changes");

      writeFileSync(path.join(reworkWorktree, "implemented.txt"), "fixed\n");
      const committed = commitApprovedChanges({
        worktreePath: reworkWorktree,
        baseCommit: initialBase,
        startCommit: reviewedCommit,
        runId: reworkRunId,
        task: "rework",
      });
      expect(committed.commitSha).not.toBe(reviewedCommit);
      expect(committed.diff).toContain("-initial");
      expect(committed.diff).toContain("+fixed");
      const delivery = await finalizeCodeDeliveryArtifact({
        runId: reworkRunId,
        task: "rework",
        worktreePath: reworkWorktree,
        baseCommit: initialBase,
        commitSha: committed.commitSha,
        diff: committed.diff,
        policy: { verificationCommands: ["test -f implemented.txt"] },
        reportContent: "# rework\n",
        summaryContent: "{}\n",
        knownSecrets: [],
      });
      expect(delivery.contract.baseSha).toBe(initialBase);
      expect(delivery.contract.commitSha).toBe(committed.commitSha);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);
});
