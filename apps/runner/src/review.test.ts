import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseReviewArtifact } from "@software-factory/core";
import {
  ensureReviewCommitAvailable,
  finalizeReviewArtifact,
  parseReviewBinding,
  parseReviewOutput,
  validateStagedReview,
} from "./review";
import { createGitRepo, tempRoot, worktreeFixture } from "./test-fixtures";

function reviewFixture() {
  const base = tempRoot("sf-review-");
  const repo = path.join(base, "repo");
  createGitRepo(repo, { "tracked.txt": "base\n" });
  const baseCommit = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const runtimeRoot = path.join(base, "runtime");
  const runId = crypto.randomUUID();
  const runRoot = path.join(runtimeRoot, "runs", runId);
  const worktreePath = path.join(runRoot, "worktree");
  worktreeFixture(repo, "HEAD", worktreePath);
  writeFileSync(path.join(worktreePath, "implemented.txt"), "implemented\n");
  execFileSync("git", ["-C", worktreePath, "add", "-A"]);
  execFileSync("git", [
    "-C",
    worktreePath,
    "-c",
    "user.name=IntraCode",
    "-c",
    "user.email=factory@example.invalid",
    "commit",
    "-qm",
    "fixture: implement",
  ]);
  const evaluatedCommit = execFileSync(
    "git",
    ["-C", worktreePath, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  const diff = execFileSync(
    "git",
    ["-C", worktreePath, "diff", "--no-color", `${baseCommit}..${evaluatedCommit}`],
    { encoding: "utf8" },
  );
  return {
    base,
    repo,
    runId,
    worktreePath,
    baseCommit,
    evaluatedCommit,
    diff,
  };
}

const binding = {
  sourceRunId: "11111111-1111-4111-8111-111111111111",
  baseRef: "refs/remotes/origin/dev",
  baseCommit: "",
  evaluatedCommit: "",
  diffChecksum: "",
  sourceContextChecksum: "2".repeat(64),
  sourceDeliveryChecksum: "3".repeat(64),
};

describe("runner review output and artifact", () => {
  test("parses structured approval and findings from the harness JSON block", () => {
    const approved = parseReviewOutput(
      'Análise concluída.\n```json\n{"verdict":"approved","findings":[]}\n```\n',
    );
    expect(approved).toEqual({ verdict: "approved", findings: [] });

    const findings = parseReviewOutput(
      '```json\n{"verdict":"findings","findings":[{"severity":"high","file":"implemented.txt","line":1,"description":"faltou detalhe","evidence":"saída do teste"}]}\n```',
    );
    expect(findings.verdict).toBe("findings");
    expect(findings.findings).toHaveLength(1);
    expect(findings.findings[0]).toMatchObject({
      severity: "high",
      file: "implemented.txt",
      line: 1,
    });
    expect(() => parseReviewOutput("sem json")).toThrow();
    expect(() =>
      parseReviewOutput('```json\n{"verdict":"approved","findings":[{"severity":"high","file":"x","description":"d","evidence":"e"}]}\n```'),
    ).toThrow();
  });

  test("finalizes a bound review artifact with deterministic checks and evidence checksums", async () => {
    const f = reviewFixture();
    try {
      const finalized = await finalizeReviewArtifact({
        runId: f.runId,
        reviewer: {
          runId: f.runId,
          runnerId: "review-runner",
          role: "reviewer",
          harness: "opencode",
          agent: "opencode-go/review#low",
        },
        binding: {
          ...binding,
          baseCommit: f.baseCommit,
          evaluatedCommit: f.evaluatedCommit,
          diffChecksum: new Bun.CryptoHasher("sha256")
            .update(f.diff, "utf8")
            .digest("hex"),
        },
        worktreePath: f.worktreePath,
        policy: {
          verificationCommands: [
            { name: "implemented", command: "test -f implemented.txt" },
          ],
        },
        decision: { verdict: "approved", findings: [] },
        reportContent: "# review report\n",
        summaryContent: '{"verdict":"approved"}\n',
        knownSecrets: [],
      });
      expect(finalized.artifact.verdict).toBe("approved");
      expect(finalized.artifact.evaluatedCommit).toBe(f.evaluatedCommit);
      expect(finalized.artifact.baseCommit).toBe(f.baseCommit);
      expect(finalized.artifact.diff).toBe(f.diff);
      expect(finalized.artifact.checks).toHaveLength(1);
      expect(finalized.artifact.checks[0]).toMatchObject({
        name: "implemented",
        source: "runner",
        status: "passed",
        exitCode: 0,
      });
      expect(finalized.artifact.reviewer).toMatchObject({
        runId: f.runId,
        runnerId: "review-runner",
        role: "reviewer",
        harness: "opencode",
      });
      const parsed = parseReviewArtifact(finalized.artifactContent);
      expect(parsed.ok).toBe(true);
      expect(finalized.summary).toMatchObject({
        verdict: "approved",
        findingsCount: 0,
        bindingChecksum: finalized.artifact.bindingChecksum,
      });
      const staged = validateStagedReview({
        content: finalized.artifactContent,
        runId: f.runId,
        artifactChecksums: {
          report: new Bun.CryptoHasher("sha256")
            .update("# review report\n", "utf8")
            .digest("hex"),
          "run-summary": new Bun.CryptoHasher("sha256")
            .update('{"verdict":"approved"}\n', "utf8")
            .digest("hex"),
        },
      });
      expect(staged.summary.verdict).toBe("approved");
      expect(
        readFileSync(path.join(f.worktreePath, "implemented.txt"), "utf8"),
      ).toBe("implemented\n");
      const status = execFileSync(
        "git",
        ["-C", f.worktreePath, "status", "--porcelain"],
        { encoding: "utf8" },
      ).trim();
      expect(status).toBe("");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("redacts secrets in review findings before binding the artifact checksum", async () => {
    const f = reviewFixture();
    try {
      const secret = "known-secret-review-123";
      const finalized = await finalizeReviewArtifact({
        runId: f.runId,
        reviewer: {
          runId: f.runId,
          runnerId: "review-runner",
          role: "reviewer",
          harness: "opencode",
          agent: "opencode-go/review#low",
        },
        binding: {
          ...binding,
          baseCommit: f.baseCommit,
          evaluatedCommit: f.evaluatedCommit,
          diffChecksum: new Bun.CryptoHasher("sha256")
            .update(f.diff, "utf8")
            .digest("hex"),
        },
        worktreePath: f.worktreePath,
        policy: {
          verificationCommands: [
            { name: "implemented", command: "test -f implemented.txt" },
          ],
        },
        decision: {
          verdict: "findings",
          findings: [
            {
              severity: "high",
              file: "implemented.txt",
              line: 1,
              description: `token ${secret} leaked`,
              evidence: "authorization header ghp_abcdefghijklmnopqrstuvwxyz",
            },
          ],
        },
        reportContent: "# review report\n",
        summaryContent: '{"verdict":"findings"}\n',
        knownSecrets: [secret],
      });
      expect(finalized.artifactContent).not.toContain(secret);
      expect(finalized.artifactContent).not.toContain(
        "ghp_abcdefghijklmnopqrstuvwxyz",
      );
      expect(finalized.artifact.findings[0]?.description).toContain(
        "[redacted]",
      );
      const staged = validateStagedReview({
        content: finalized.artifactContent,
        runId: f.runId,
        artifactChecksums: {
          report: new Bun.CryptoHasher("sha256")
            .update("# review report\n", "utf8")
            .digest("hex"),
          "run-summary": new Bun.CryptoHasher("sha256")
            .update('{"verdict":"findings"}\n', "utf8")
            .digest("hex"),
        },
      });
      expect(staged.summary.verdict).toBe("findings");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("fetches the lineage branch owner commit on a fresh clone for rework reviews", () => {
    const f = reviewFixture();
    try {
      const ownerRunId = "11111111-1111-4111-8111-111111111111";
      const reworkRunId = "22222222-2222-4222-8222-222222222222";
      const remote = path.join(f.base, "remote.git");
      execFileSync("git", ["init", "--bare", "-q", remote]);
      execFileSync("git", [
        "-C",
        f.repo,
        "push",
        "-q",
        remote,
        `${f.evaluatedCommit}:refs/heads/factory/run/${ownerRunId}`,
      ]);
      const fresh = path.join(f.base, "fresh");
      execFileSync("git", ["clone", "-q", "--no-local", f.repo, fresh]);
      const parsed = parseReviewBinding({
        sourceRunId: reworkRunId,
        branchOwnerRunId: ownerRunId,
        baseRef: "refs/remotes/origin/dev",
        baseCommit: f.baseCommit,
        evaluatedCommit: f.evaluatedCommit,
        diffChecksum: "1".repeat(64),
        sourceContextChecksum: "2".repeat(64),
        sourceDeliveryChecksum: "3".repeat(64),
      });
      ensureReviewCommitAvailable({
        repoPath: fresh,
        gitRemote: remote,
        binding: parsed,
      });
      const hasCommit = Bun.spawnSync(
        ["git", "-C", fresh, "cat-file", "-e", `${f.evaluatedCommit}^{commit}`],
        { stdio: ["ignore", "ignore", "ignore"] },
      );
      expect(hasCommit.exitCode).toBe(0);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("refuses approval when deterministic checks fail and refuses diff divergence", async () => {
    const f = reviewFixture();
    try {
      const common = {
        runId: f.runId,
        reviewer: {
          runId: f.runId,
          runnerId: "review-runner",
          role: "reviewer" as const,
          harness: "opencode",
          agent: "opencode-go/review#low",
        },
        worktreePath: f.worktreePath,
        decision: { verdict: "approved" as const, findings: [] },
        reportContent: "# review report\n",
        summaryContent: '{"verdict":"approved"}\n',
        knownSecrets: [],
      };
      await expect(
        finalizeReviewArtifact({
          ...common,
          binding: {
            ...binding,
            baseCommit: f.baseCommit,
            evaluatedCommit: f.evaluatedCommit,
            diffChecksum: new Bun.CryptoHasher("sha256")
              .update(f.diff, "utf8")
              .digest("hex"),
          },
          policy: {
            verificationCommands: [
              { name: "fails", command: "test -f missing.txt" },
            ],
          },
        }),
      ).rejects.toThrow(/checks-failed|failed/i);
      await expect(
        finalizeReviewArtifact({
          ...common,
          binding: {
            ...binding,
            baseCommit: f.baseCommit,
            evaluatedCommit: f.evaluatedCommit,
            diffChecksum: "f".repeat(64),
          },
          policy: {
            verificationCommands: [
              { name: "ok", command: "test -f implemented.txt" },
            ],
          },
        }),
      ).rejects.toThrow(/diff-mismatch|diff-corrupt|invalid/i);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);
});
