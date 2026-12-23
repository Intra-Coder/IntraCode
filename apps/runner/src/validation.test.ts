import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseIntegrationValidationArtifact } from "@software-factory/core";
import { createGitRepo, tempRoot, worktreeFixture } from "./test-fixtures";
import {
  finalizeIntegrationValidationArtifact,
  parseValidationBinding,
  validateStagedValidation,
} from "./validation";

const validationRunId = "11111111-1111-4111-8111-111111111111";
const sourceRunId = "22222222-2222-4222-8222-222222222222";
const reviewRunId = "33333333-3333-4333-8333-333333333333";
const sha = (value: string) =>
  new Bun.CryptoHasher("sha256").update(value, "utf8").digest("hex");

function git(repo: string, args: string[]) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" });
}

function commitFile(repo: string, file: string, content: string, message: string) {
  writeFileSync(path.join(repo, file), content);
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=IntraCode",
    "-c",
    "user.email=factory@example.invalid",
    "commit",
    "-qm",
    message,
  ]);
  return git(repo, ["rev-parse", "HEAD"]).trim();
}

function bindingRaw(overrides: Record<string, unknown> = {}) {
  return {
    validationRunId,
    sourceRunId,
    reviewRunId,
    branchOwnerRunId: sourceRunId,
    baseRef: "refs/remotes/origin/dev",
    baseCommit: "a".repeat(40),
    evaluatedCommit: "b".repeat(40),
    sourceBaseRef: "refs/remotes/origin/dev",
    sourceBaseCommit: "c".repeat(40),
    trigger: "approved-candidate",
    ...overrides,
  };
}

function validationFixture() {
  const base = tempRoot("sf-validation-");
  const repo = path.join(base, "repo");
  createGitRepo(repo, { "conflict.txt": "base\n" });
  // The validation worktree must not depend on local git identity config.
  git(repo, ["config", "--unset", "user.name"]);
  git(repo, ["config", "--unset", "user.email"]);
  const initialBase = git(repo, ["rev-parse", "HEAD"]).trim();

  const evaluatedWorktree = path.join(base, "evaluated");
  worktreeFixture(repo, "HEAD", evaluatedWorktree);
  const evaluatedCommit = commitFile(
    evaluatedWorktree,
    "conflict.txt",
    "candidate\n",
    "fixture: candidate",
  );

  const advancedWorktree = path.join(base, "advanced");
  worktreeFixture(repo, "HEAD", advancedWorktree);
  const advancedBase = commitFile(
    advancedWorktree,
    "conflict.txt",
    "advanced\n",
    "fixture: advanced base",
  );
  return {
    base,
    repo,
    initialBase,
    evaluatedCommit,
    advancedBase,
    evaluatedWorktree,
    advancedWorktree,
  };
}

describe("runner integration validation binding", () => {
  test("parses the exact base and approved commit binding", () => {
    const parsed = parseValidationBinding(bindingRaw());
    expect(parsed).toMatchObject({
      validationRunId,
      sourceRunId,
      reviewRunId,
      branchOwnerRunId: sourceRunId,
      baseRef: "refs/remotes/origin/dev",
      baseCommit: "a".repeat(40),
      evaluatedCommit: "b".repeat(40),
      trigger: "approved-candidate",
    });
    const withoutReview = parseValidationBinding(
      bindingRaw({ reviewRunId: null, sourceBaseRef: null, sourceBaseCommit: null }),
    );
    expect(withoutReview.reviewRunId).toBeNull();
    expect(withoutReview.sourceBaseCommit).toBeNull();
    for (const overrides of [
      { validationRunId: "" },
      { sourceRunId: undefined },
      { baseRef: "" },
      { baseCommit: "short" },
      { evaluatedCommit: "short" },
      { branchOwnerRunId: "missing" },
    ]) {
      expect(() => parseValidationBinding(bindingRaw(overrides))).toThrow();
    }
  });
});

describe("runner integration validation composition", () => {
  test("validates a clean composition in an isolated worktree and records checksummed evidence", () => {
    const f = validationFixture();
    try {
      // Advanced base does not touch conflict.txt, so the approved commit
      // composes cleanly on top of the current base.
      const cleanWorktree = path.join(f.base, "clean-advanced");
      const checkout = worktreeFixture(f.repo, f.initialBase, cleanWorktree);
      const cleanBase = commitFile(
        cleanWorktree,
        "other.txt",
        "base change\n",
        "fixture: clean base advance",
      );
      expect(checkout.baseCommit).toBe(f.initialBase);
      const validationWorktree = path.join(f.base, "validation-clean");
      worktreeFixture(f.repo, cleanBase, validationWorktree);
      const binding = parseValidationBinding(
        bindingRaw({
          baseCommit: cleanBase,
          evaluatedCommit: f.evaluatedCommit,
          sourceBaseCommit: f.initialBase,
        }),
      );
      const finalized = finalizeIntegrationValidationArtifact({
        runId: validationRunId,
        binding,
        worktreePath: validationWorktree,
        reportContent: "# validation report\n",
        summaryContent: '{"verdict":"valid"}\n',
        knownSecrets: [],
      });
      expect(finalized.artifact.verdict).toBe("valid");
      expect(finalized.artifact.baseRef).toBe("refs/remotes/origin/dev");
      expect(finalized.artifact.baseCommit).toBe(cleanBase);
      expect(finalized.artifact.evaluatedCommit).toBe(f.evaluatedCommit);
      expect(finalized.artifact.sourceBaseCommit).toBe(f.initialBase);
      expect(finalized.artifact.conflictFiles).toEqual([]);
      expect(finalized.artifact.composedTree).toMatch(/^[a-f0-9]{40}$/);
      expect(finalized.artifact.alreadyIntegrated).toBe(false);
      const reportEvidence = finalized.artifact.evidence.find(
        (entry) => entry.kind === "report",
      );
      expect(reportEvidence?.checksum).toBe(sha(finalized.reportContent));
      expect(
        git(validationWorktree, ["status", "--porcelain", "--untracked-files=all"]).trim(),
      ).toBe("");
      expect(git(validationWorktree, ["rev-parse", "HEAD"]).trim()).toBe(cleanBase);
      const parsed = parseIntegrationValidationArtifact(
        finalized.artifactContent,
      );
      expect(parsed.ok).toBe(true);
      const staged = validateStagedValidation({
        content: finalized.artifactContent,
        runId: validationRunId,
        artifactChecksums: {
          report: sha(finalized.reportContent),
          "run-summary": sha(finalized.summaryContent),
        },
      });
      expect(staged.summary.verdict).toBe("valid");
      expect(() =>
        validateStagedValidation({
          content: finalized.artifactContent,
          runId: sourceRunId,
          artifactChecksums: {
            report: sha(finalized.reportContent),
            "run-summary": sha(finalized.summaryContent),
          },
        }),
      ).toThrow();
      expect(() =>
        validateStagedValidation({
          content: finalized.artifactContent,
          runId: validationRunId,
          artifactChecksums: {
            report: sha("tampered"),
            "run-summary": sha(finalized.summaryContent),
          },
        }),
      ).toThrow();
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  });

  test("detects conflict when dev advanced and restores the isolated worktree clean", () => {
    const f = validationFixture();
    try {
      const validationWorktree = path.join(f.base, "validation-conflict");
      worktreeFixture(f.repo, f.advancedBase, validationWorktree);
      const binding = parseValidationBinding(
        bindingRaw({
          baseCommit: f.advancedBase,
          evaluatedCommit: f.evaluatedCommit,
          sourceBaseCommit: f.initialBase,
        }),
      );
      const finalized = finalizeIntegrationValidationArtifact({
        runId: validationRunId,
        binding,
        worktreePath: validationWorktree,
        reportContent: "# conflict report\n",
        summaryContent: '{"verdict":"conflict"}\n',
        knownSecrets: [],
      });
      expect(finalized.artifact.verdict).toBe("conflict");
      expect(finalized.artifact.conflictFiles).toEqual(["conflict.txt"]);
      expect(finalized.artifact.composedTree).toBeNull();
      expect(finalized.artifact.baseCommit).toBe(f.advancedBase);
      expect(finalized.artifact.evaluatedCommit).toBe(f.evaluatedCommit);
      expect(
        git(validationWorktree, ["status", "--porcelain", "--untracked-files=all"]).trim(),
      ).toBe("");
      expect(git(validationWorktree, ["rev-parse", "HEAD"]).trim()).toBe(
        f.advancedBase,
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  });

  test("treats an already integrated commit as valid composition", () => {
    const f = validationFixture();
    try {
      const integratedRepo = path.join(f.base, "integrated-repo");
      createGitRepo(integratedRepo, { "conflict.txt": "base\n" });
      const firstBase = git(integratedRepo, ["rev-parse", "HEAD"]).trim();
      const featureWorktree = path.join(f.base, "feature");
      worktreeFixture(integratedRepo, "HEAD", featureWorktree);
      const featureCommit = commitFile(
        featureWorktree,
        "feature.txt",
        "feature\n",
        "fixture: feature",
      );
      const devWorktree = path.join(f.base, "dev");
      worktreeFixture(integratedRepo, "HEAD", devWorktree);
      git(devWorktree, [
        "-c",
        "user.name=IntraCode",
        "-c",
        "user.email=factory@example.invalid",
        "merge",
        "-q",
        "--no-ff",
        "-m",
        "fixture: integrate feature",
        featureCommit,
      ]);
      const integratedBase = git(devWorktree, ["rev-parse", "HEAD"]).trim();
      const validationWorktree = path.join(f.base, "validation-integrated");
      worktreeFixture(integratedRepo, integratedBase, validationWorktree);
      const binding = parseValidationBinding(
        bindingRaw({
          baseCommit: integratedBase,
          evaluatedCommit: featureCommit,
          sourceBaseCommit: firstBase,
        }),
      );
      const finalized = finalizeIntegrationValidationArtifact({
        runId: validationRunId,
        binding,
        worktreePath: validationWorktree,
        reportContent: "# already integrated\n",
        summaryContent: '{"verdict":"valid"}\n',
        knownSecrets: [],
      });
      expect(finalized.artifact.verdict).toBe("valid");
      expect(finalized.artifact.alreadyIntegrated).toBe(true);
      expect(finalized.artifact.conflictFiles).toEqual([]);
      expect(
        git(validationWorktree, ["status", "--porcelain", "--untracked-files=all"]).trim(),
      ).toBe("");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  });
});
