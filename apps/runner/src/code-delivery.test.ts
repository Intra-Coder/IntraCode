import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  parseCodeDeliveryArtifact,
  validateCodeDelivery,
} from "@software-factory/core";
import {
  commitApprovedChanges,
  finalizeCodeDeliveryArtifact,
  validateStagedCodeDelivery,
  verificationCommandsFromPolicy,
} from "./code-delivery";
import { runDeterministicChecks } from "./verification";
import { createGitRepo, tempRoot, worktreeFixture } from "./test-fixtures";

function fixture() {
  const base = tempRoot("sf-code-delivery-");
  const repo = path.join(base, "repo");
  createGitRepo(repo, { "tracked.txt": "base\n" });
  const runtimeRoot = path.join(base, "runtime");
  const runId = crypto.randomUUID();
  const runRoot = path.join(runtimeRoot, "runs", runId);
  const worktreePath = path.join(runRoot, "worktree");
  const { baseCommit } = worktreeFixture(repo, "HEAD", worktreePath);
  return { base, repo, runId, runRoot, worktreePath, baseCommit };
}

describe("runner code delivery", () => {
  test("commits approved worktree changes and produces a diff against the base commit", () => {
    const f = fixture();
    try {
      writeFileSync(path.join(f.worktreePath, "tracked.txt"), "approved change\n");
      writeFileSync(path.join(f.worktreePath, "new-file.txt"), "new\n");
      const result = commitApprovedChanges({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        runId: f.runId,
        task: "implement",
      });
      expect(result.commitSha).toMatch(/^[a-f0-9]{40}$/);
      expect(result.commitSha).not.toBe(f.baseCommit);
      expect(result.diff).toContain("approved change");
      expect(result.diff).toContain("new-file.txt");
      const head = execFileSync(
        "git",
        ["-C", f.worktreePath, "rev-parse", "HEAD"],
        { encoding: "utf8" },
      ).trim();
      expect(head).toBe(result.commitSha);
      const status = execFileSync(
        "git",
        ["-C", f.worktreePath, "status", "--porcelain", "--untracked-files=all"],
        { encoding: "utf8" },
      ).trim();
      expect(status).toBe("");
      expect(readFileSync(path.join(f.repo, "tracked.txt"), "utf8")).toBe(
        "base\n",
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("refuses to commit when there are no approved changes", () => {
    const f = fixture();
    try {
      expect(() =>
        commitApprovedChanges({
          worktreePath: f.worktreePath,
          baseCommit: f.baseCommit,
          runId: f.runId,
          task: "implement",
        }),
      ).toThrow("no approved code changes");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("runs deterministic checks in the worktree with runner provenance and records real exit codes", async () => {
    const f = fixture();
    try {
      writeFileSync(path.join(f.worktreePath, "tracked.txt"), "approved\n");
      commitApprovedChanges({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        runId: f.runId,
        task: "implement",
      });
      const passed = await runDeterministicChecks({
        worktreePath: f.worktreePath,
        commands: [
          {
            name: "file-exists",
            command: "test -f tracked.txt && echo verified",
          },
        ],
      });
      expect(passed).toHaveLength(1);
      expect(passed[0]).toMatchObject({
        name: "file-exists",
        command: "test -f tracked.txt && echo verified",
        source: "runner",
        status: "passed",
        exitCode: 0,
        timedOut: false,
      });
      expect(passed[0]!.outputChecksum).toMatch(/^[a-f0-9]{64}$/);
      expect(passed[0]!.durationMs).toBeGreaterThanOrEqual(0);
      expect(Object.keys(passed[0]!)).not.toEqual(
        expect.arrayContaining(["output"]),
      );
      expect(JSON.stringify(passed[0])).not.toContain("\"output\"");

      const failed = await runDeterministicChecks({
        worktreePath: f.worktreePath,
        commands: [
          {
            name: "failing-check",
            command: "echo failed && exit 3",
          },
        ],
      });
      expect(failed[0]).toMatchObject({
        name: "failing-check",
        status: "failed",
        exitCode: 3,
        source: "runner",
      });
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("derives default diff-check or policy verification commands", () => {
    const baseCommit = "a".repeat(40);
    const commitSha = "b".repeat(40);
    expect(
      verificationCommandsFromPolicy({}, baseCommit, commitSha),
    ).toEqual([
      {
        name: "diff-check",
        command: `git diff --check ${baseCommit}..${commitSha}`,
      },
    ]);
    expect(
      verificationCommandsFromPolicy(
        {
          verificationCommands: [
            "bun test",
            { name: "typecheck", command: "bun run typecheck" },
          ],
        },
        baseCommit,
        commitSha,
      ),
    ).toEqual([
      { name: "check-1", command: "bun test" },
      { name: "typecheck", command: "bun run typecheck" },
    ]);
    expect(() =>
      verificationCommandsFromPolicy(
        { verificationCommands: [{ name: "", command: "x" }] },
        baseCommit,
        commitSha,
      ),
    ).toThrow();
  });

  test("requires all deterministic checks to pass and builds a checksummed artifact with sanitized diff", async () => {
    const f = fixture();
    try {
      const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
      writeFileSync(
        path.join(f.worktreePath, "tracked.txt"),
        `Authorization: Bearer ${secret}\n`,
      );
      const { commitSha, diff } = commitApprovedChanges({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        runId: f.runId,
        task: "implement",
      });
      const result = await finalizeCodeDeliveryArtifact({
        runId: f.runId,
        task: "implement",
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        commitSha,
        diff,
        policy: {
          verificationCommands: [
            { name: "file-exists", command: "test -f tracked.txt" },
          ],
        },
        reportContent: "# Entrega\n",
        summaryContent: '{"ok":true}\n',
        knownSecrets: [secret],
      });
      expect(result.contract.commitSha).toBe(commitSha);
      expect(result.contract.baseSha).toBe(f.baseCommit);
      expect(result.contract.diff).not.toContain(secret);
      expect(result.contract.diff).toContain("[redacted]");
      expect(result.summary.checks.length).toBe(1);
      const parsed = parseCodeDeliveryArtifact(result.artifactContent);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(validateCodeDelivery(parsed.contract).ok).toBe(true);
      expect(result.artifactContent).not.toContain(secret);
      const kinds = result.contract.evidence.map((entry) => entry.kind);
      expect(kinds).toEqual(
        expect.arrayContaining(["report", "run-summary", "diff"]),
      );

      await expect(
        finalizeCodeDeliveryArtifact({
          runId: f.runId,
          task: "implement",
          worktreePath: f.worktreePath,
          baseCommit: f.baseCommit,
          commitSha,
          diff,
          policy: {
            verificationCommands: [
              { name: "failing", command: "exit 7" },
            ],
          },
          reportContent: "# Entrega\n",
          summaryContent: '{"ok":true}\n',
          knownSecrets: [secret],
        }),
      ).rejects.toThrow("deterministic checks failed");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("staged validation binds the contract to the exact Run, task, base, commit and evidence", async () => {
    const f = fixture();
    try {
      writeFileSync(path.join(f.worktreePath, "tracked.txt"), "approved\n");
      const { commitSha, diff } = commitApprovedChanges({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        runId: f.runId,
        task: "implement",
      });
      const finalized = await finalizeCodeDeliveryArtifact({
        runId: f.runId,
        task: "implement",
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        commitSha,
        diff,
        policy: {
          verificationCommands: [
            { name: "file-exists", command: "test -f tracked.txt" },
          ],
        },
        reportContent: "# Entrega\n",
        summaryContent: '{"ok":true}\n',
        knownSecrets: [],
      });
      const artifactChecksums = Object.fromEntries(
        finalized.contract.evidence.map((entry) => [
          entry.kind,
          entry.checksum,
        ]),
      );
      const input = {
        content: finalized.artifactContent,
        runId: f.runId,
        task: "implement" as const,
        baseCommit: f.baseCommit,
        commitSha,
        artifactChecksums,
      };
      const valid = validateStagedCodeDelivery(input);
      expect(valid.contract.runId).toBe(f.runId);
      expect(() =>
        validateStagedCodeDelivery({
          ...input,
          runId: crypto.randomUUID(),
        }),
      ).toThrow("run mismatch");
      expect(() =>
        validateStagedCodeDelivery({ ...input, task: "rework" }),
      ).toThrow("task mismatch");
      expect(() =>
        validateStagedCodeDelivery({
          ...input,
          baseCommit: "c".repeat(40),
        }),
      ).toThrow("base mismatch");
      expect(() =>
        validateStagedCodeDelivery({
          ...input,
          commitSha: "d".repeat(40),
        }),
      ).toThrow("commit mismatch");
      expect(() =>
        validateStagedCodeDelivery({
          ...input,
          artifactChecksums: {
            ...artifactChecksums,
            report: "e".repeat(64),
          },
        }),
      ).toThrow("report evidence mismatch");
      expect(() =>
        validateStagedCodeDelivery({
          ...input,
          artifactChecksums: {
            ...artifactChecksums,
            "run-summary": "f".repeat(64),
          },
        }),
      ).toThrow("run-summary evidence mismatch");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("scrubs credentials from deterministic verification command environment", async () => {
    const f = fixture();
    const previousToken = process.env.FACTORY_GITHUB_TOKEN;
    const previousSecret = process.env.SF_RELEASE_SECRET;
    const previousKnown = process.env.SF_KNOWN_VALUE;
    process.env.FACTORY_GITHUB_TOKEN = "fixture-secret-token";
    process.env.SF_RELEASE_SECRET = "other-known-secret";
    process.env.SF_KNOWN_VALUE = "known-value-secret";
    try {
      writeFileSync(path.join(f.worktreePath, "tracked.txt"), "approved\n");
      commitApprovedChanges({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        runId: f.runId,
        task: "implement",
      });
      const checks = await runDeterministicChecks({
        worktreePath: f.worktreePath,
        commands: [
          {
            name: "no-github-token",
            command: 'test -z "$FACTORY_GITHUB_TOKEN"',
          },
          {
            name: "no-secret-env",
            command: 'test -z "$SF_RELEASE_SECRET"',
          },
          {
            name: "no-known-value",
            command: 'test -z "$SF_KNOWN_VALUE"',
          },
          {
            name: "project-variable",
            command: 'test "$DATABASE_URL" = known-value-secret',
          },
        ],
        knownSecrets: ["known-value-secret"],
        // What the project declared is for it, even when it is a secret.
        variables: { DATABASE_URL: "known-value-secret" },
      });
      expect(checks.map((check) => check.status)).toEqual([
        "passed",
        "passed",
        "passed",
        "passed",
      ]);
    } finally {
      if (previousToken === undefined) delete process.env.FACTORY_GITHUB_TOKEN;
      else process.env.FACTORY_GITHUB_TOKEN = previousToken;
      if (previousSecret === undefined) delete process.env.SF_RELEASE_SECRET;
      else process.env.SF_RELEASE_SECRET = previousSecret;
      if (previousKnown === undefined) delete process.env.SF_KNOWN_VALUE;
      else process.env.SF_KNOWN_VALUE = previousKnown;
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("rejects checks that mutate the worktree after the commit", async () => {
    const f = fixture();
    try {
      writeFileSync(path.join(f.worktreePath, "tracked.txt"), "approved\n");
      const { commitSha, diff } = commitApprovedChanges({
        worktreePath: f.worktreePath,
        baseCommit: f.baseCommit,
        runId: f.runId,
        task: "implement",
      });
      await expect(
        finalizeCodeDeliveryArtifact({
          runId: f.runId,
          task: "implement",
          worktreePath: f.worktreePath,
          baseCommit: f.baseCommit,
          commitSha,
          diff,
          policy: {
            verificationCommands: [
              { name: "mutating", command: "echo modified > tracked.txt" },
            ],
          },
          reportContent: "# Entrega\n",
          summaryContent: '{"ok":true}\n',
          knownSecrets: [],
        }),
      ).rejects.toThrow("modified");
      expect(
        execFileSync(
          "git",
          ["-C", f.worktreePath, "status", "--porcelain"],
          { encoding: "utf8" },
        ).trim(),
      ).toContain("tracked.txt");
      expect(existsSync(path.join(f.worktreePath, "tracked.txt"))).toBe(true);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);
});
