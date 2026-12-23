import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  codeRestorationChecksum,
  evaluateCodeRestoration,
} from "@software-factory/core";
import type { RunnerClient } from "./client";
import { preserveToRecovery } from "./recovery";
import {
  recordRestorationVerification,
  restorationEventIdempotencyKey,
  restoreCodeFromRecovery,
} from "./restoration";
import {
  writeManifest,
  type RunManifest,
} from "./runtime";
import { baseManifest, createGitRepo, tempRoot, worktreeFixture } from "./test-fixtures";

function fixture(
  options: { localCommit?: boolean; deleteTracked?: boolean } = {},
) {
  const base = tempRoot("sf-restoration-");
  const repo = path.join(base, "repo");
  createGitRepo(repo, { tracked: "base" });
  writeFileSync(path.join(repo, "tracked"), "second base");
  execFileSync("git", ["-C", repo, "add", "."]);
  execFileSync("git", ["-C", repo, "commit", "-qm", "second"]);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  const secondCommit = git("rev-parse", "HEAD");
  const firstCommit = git("rev-parse", "HEAD~1");
  const runtimeRoot = path.join(base, "runtime");
  mkdirSync(runtimeRoot, { recursive: true });
  const runId = crypto.randomUUID();
  const runRoot = path.join(runtimeRoot, "runs", runId);
  const worktreePath = path.join(runRoot, "worktree");
  mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
  const { baseCommit } = worktreeFixture(repo, firstCommit, worktreePath);
  if (options.deleteTracked) {
    rmSync(path.join(worktreePath, "tracked"));
    writeFileSync(path.join(worktreePath, "notes"), "TOP_SECRET_RESTORE_CONTENT");
  } else {
    writeFileSync(path.join(worktreePath, "tracked"), "changed work");
    writeFileSync(path.join(worktreePath, "notes"), "TOP_SECRET_RESTORE_CONTENT");
    if (options.localCommit) {
      execFileSync("git", ["-C", worktreePath, "add", "."]);
      execFileSync("git", ["-C", worktreePath, "commit", "-qm", "local work"]);
    }
  }
  const manifest: RunManifest = baseManifest(runtimeRoot, runId, {
    runnerId: "fixture",
    projectId: "fixture",
    repoPath: repo,
    phase: "running",
    baseCommit,
    resources: [
      {
        kind: "worktree",
        path: worktreePath,
        proof: { type: "run-path", runId, relativePath: "worktree" },
        createdAt: new Date().toISOString(),
      },
    ],
  });
  preserveToRecovery(
    manifest,
    runtimeRoot,
    "worktree",
    "worktree",
    "unpersisted changes preserved",
  );
  writeManifest(manifest);
  return {
    base,
    repo,
    runtimeRoot,
    runId,
    runRoot,
    worktreePath,
    manifest,
    firstCommit,
    secondCommit,
  };
}

function fakeClient() {
  const posts: Array<{ url: string; body: any }> = [];
  const client = {
    async get() {
      throw new Error("unexpected get");
    },
    async post(url: string, body: unknown) {
      posts.push({ url, body });
      return { ok: true };
    },
  } as RunnerClient;
  return { client, posts };
}

describe("code restoration from recovery copy", () => {
  test("restores the base commit and recorded contents into an isolated target and records a verified event without content", async () => {
    const f = fixture();
    try {
      const target = path.join(f.base, "restore-valid");
      const result = restoreCodeFromRecovery({
        manifest: f.manifest,
        runtimeRoot: f.runtimeRoot,
        targetPath: target,
        expectedBaseCommit: f.firstCommit,
      });
      expect(result.proof.status).toBe("verified");
      expect(result.proof.verified).toBe(true);
      expect(result.proof.reasons).toEqual([]);
      expect(result.proof.observation?.baseCommit).toBe(f.firstCommit);
      expect(result.proof.reference?.checksum).toBe(
        f.manifest.recovery!.checksum,
      );
      expect(readFileSync(path.join(target, "tracked"), "utf8")).toBe(
        "changed work",
      );
      expect(readFileSync(path.join(target, "notes"), "utf8")).toBe(
        "TOP_SECRET_RESTORE_CONTENT",
      );
      expect(
        execFileSync("git", ["-C", target, "rev-parse", "HEAD"], {
          encoding: "utf8",
        }).trim(),
      ).toBe(f.firstCommit);
      expect(
        execFileSync("git", ["-C", f.repo, "status", "--porcelain"], {
          encoding: "utf8",
        }).trim(),
      ).toBe("");
      expect(
        execFileSync("git", ["-C", f.repo, "rev-parse", "HEAD"], {
          encoding: "utf8",
        }).trim(),
      ).toBe(f.secondCommit);

      const fake = fakeClient();
      await recordRestorationVerification(
        fake.client,
        f.runId,
        "fixture",
        result.proof,
      );
      expect(fake.posts).toHaveLength(1);
      expect(fake.posts[0]!.url).toBe(`/api/runs/${f.runId}/events`);
      expect(fake.posts[0]!.body.type).toBe("restoration.verified");
      expect(fake.posts[0]!.body.data).toMatchObject({
        runnerId: "fixture",
        verified: true,
        status: "verified",
        reasons: [],
        expectedBaseCommit: f.firstCommit,
        baseCommit: f.firstCommit,
        referenceChecksum: f.manifest.recovery!.checksum,
      });
      expect(typeof fake.posts[0]!.body.idempotencyKey).toBe("string");
      const serialized = JSON.stringify(fake.posts[0]!.body);
      expect(serialized).not.toContain("TOP_SECRET_RESTORE_CONTENT");
      expect(serialized).not.toContain("changed work");
      expect(serialized).not.toContain("notes");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("tampered recovery copy fails with a corrupt proof", async () => {
    const f = fixture();
    try {
      writeFileSync(
        path.join(f.manifest.recovery!.path, "tracked"),
        "tampered content",
      );
      const target = path.join(f.base, "restore-corrupt");
      const result = restoreCodeFromRecovery({
        manifest: f.manifest,
        runtimeRoot: f.runtimeRoot,
        targetPath: target,
        expectedBaseCommit: f.firstCommit,
      });
      expect(result.proof.verified).toBe(false);
      expect(result.proof.status).toBe("rejected");
      expect(result.proof.reasons).toContain("corrupt");
      expect(existsSync(target)).toBe(false);

      const fake = fakeClient();
      await recordRestorationVerification(
        fake.client,
        f.runId,
        "fixture",
        result.proof,
      );
      expect(fake.posts[0]!.body.type).toBe("restoration.verified");
      expect(fake.posts[0]!.body.data).toMatchObject({
        verified: false,
        status: "rejected",
      });
      expect(fake.posts[0]!.body.data.reasons).toContain("corrupt");
      expect(JSON.stringify(fake.posts[0]!.body)).not.toContain(
        "tampered content",
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("incomplete recovery copy fails with an incomplete proof", () => {
    const f = fixture();
    try {
      rmSync(path.join(f.manifest.recovery!.path, "notes"));
      const result = restoreCodeFromRecovery({
        manifest: f.manifest,
        runtimeRoot: f.runtimeRoot,
        targetPath: path.join(f.base, "restore-incomplete"),
        expectedBaseCommit: f.firstCommit,
      });
      expect(result.proof.verified).toBe(false);
      expect(result.proof.reasons).toContain("incomplete");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("restoration against a different base fails with base-mismatch", () => {
    const f = fixture();
    try {
      const manifest = { ...f.manifest, baseCommit: f.secondCommit };
      writeManifest(manifest);
      const result = restoreCodeFromRecovery({
        manifest,
        runtimeRoot: f.runtimeRoot,
        targetPath: path.join(f.base, "restore-other-base"),
        expectedBaseCommit: f.firstCommit,
      });
      expect(result.proof.verified).toBe(false);
      expect(result.proof.reasons).toContain("base-mismatch");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("divergent recovery copy with an unrecorded extra file is refused", () => {
    const f = fixture();
    try {
      writeFileSync(
        path.join(f.manifest.recovery!.path, "unexpected.txt"),
        "extra",
      );
      const result = restoreCodeFromRecovery({
        manifest: f.manifest,
        runtimeRoot: f.runtimeRoot,
        targetPath: path.join(f.base, "restore-divergent"),
        expectedBaseCommit: f.firstCommit,
      });
      expect(result.proof.verified).toBe(false);
      expect(result.proof.reasons).toContain("divergent");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("missing recovery copy fails with a missing proof", () => {
    const f = fixture();
    try {
      rmSync(f.manifest.recovery!.path, { recursive: true, force: true });
      const result = restoreCodeFromRecovery({
        manifest: f.manifest,
        runtimeRoot: f.runtimeRoot,
        targetPath: path.join(f.base, "restore-missing"),
        expectedBaseCommit: f.firstCommit,
      });
      expect(result.proof.verified).toBe(false);
      expect(result.proof.reasons).toContain("missing");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("refuses to restore inside the project main checkout", () => {
    const f = fixture();
    try {
      expect(() =>
        restoreCodeFromRecovery({
          manifest: f.manifest,
          runtimeRoot: f.runtimeRoot,
          targetPath: path.join(f.repo, "restored"),
          expectedBaseCommit: f.firstCommit,
        }),
      ).toThrow("outside the project checkout");
      expect(existsSync(path.join(f.repo, "restored"))).toBe(false);
      expect(
        execFileSync("git", ["-C", f.repo, "status", "--porcelain"], {
          encoding: "utf8",
        }).trim(),
      ).toBe("");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("reproduces a deleted tracked file instead of restoring the base copy", () => {
    const f = fixture({ deleteTracked: true });
    try {
      const target = path.join(f.base, "restore-deleted");
      const result = restoreCodeFromRecovery({
        manifest: f.manifest,
        runtimeRoot: f.runtimeRoot,
        targetPath: target,
        expectedBaseCommit: f.firstCommit,
      });
      expect(result.proof.verified).toBe(true);
      expect(result.proof.reasons).toEqual([]);
      expect(existsSync(target)).toBe(true);
      expect(existsSync(path.join(target, "tracked"))).toBe(false);
      expect(readFileSync(path.join(target, "notes"), "utf8")).toBe(
        "TOP_SECRET_RESTORE_CONTENT",
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("tampering manifest and recovery base commits together fails against the persisted base", () => {
    const f = fixture();
    try {
      const manifest = {
        ...f.manifest,
        baseCommit: f.secondCommit,
        recovery: {
          ...f.manifest.recovery!,
          baseCommit: f.secondCommit,
        },
      };
      writeManifest(manifest);
      const target = path.join(f.base, "restore-tampered-base");
      const result = restoreCodeFromRecovery({
        manifest,
        runtimeRoot: f.runtimeRoot,
        targetPath: target,
        expectedBaseCommit: f.firstCommit,
      });
      expect(result.proof.verified).toBe(false);
      expect(result.proof.reasons).toContain("base-mismatch");
      expect(existsSync(target)).toBe(false);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("refuses targets inside the recovery copy or reached through a symlink", () => {
    const f = fixture();
    try {
      const recoveryContent = readFileSync(
        path.join(f.manifest.recovery!.path, "tracked"),
        "utf8",
      );
      expect(() =>
        restoreCodeFromRecovery({
          manifest: f.manifest,
          runtimeRoot: f.runtimeRoot,
          targetPath: path.join(f.manifest.recovery!.path, "nested"),
          expectedBaseCommit: f.firstCommit,
        }),
      ).toThrow("outside the recovery copy");
      expect(
        readFileSync(path.join(f.manifest.recovery!.path, "tracked"), "utf8"),
      ).toBe(recoveryContent);

      const link = path.join(f.base, "repo-link");
      symlinkSync(f.repo, link);
      expect(() =>
        restoreCodeFromRecovery({
          manifest: f.manifest,
          runtimeRoot: f.runtimeRoot,
          targetPath: path.join(link, "restored"),
          expectedBaseCommit: f.firstCommit,
        }),
      ).toThrow("outside the project checkout");
      expect(existsSync(path.join(f.repo, "restored"))).toBe(false);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("bundle checksum mismatch and missing bundle reject restoration", () => {
    const f = fixture({ localCommit: true });
    try {
      expect(f.manifest.recovery?.bundle).toBeDefined();
      const bundlePath = f.manifest.recovery!.bundle!.path;
      const original = readFileSync(bundlePath);
      writeFileSync(bundlePath, "tampered bundle");
      const corruptTarget = path.join(f.base, "restore-bundle-corrupt");
      const corrupt = restoreCodeFromRecovery({
        manifest: f.manifest,
        runtimeRoot: f.runtimeRoot,
        targetPath: corruptTarget,
        expectedBaseCommit: f.firstCommit,
      });
      expect(corrupt.proof.verified).toBe(false);
      expect(corrupt.proof.reasons).toContain("corrupt");
      expect(existsSync(corruptTarget)).toBe(false);

      writeFileSync(bundlePath, original);
      rmSync(bundlePath);
      const missingTarget = path.join(f.base, "restore-bundle-missing");
      const missing = restoreCodeFromRecovery({
        manifest: f.manifest,
        runtimeRoot: f.runtimeRoot,
        targetPath: missingTarget,
        expectedBaseCommit: f.firstCommit,
      });
      expect(missing.proof.verified).toBe(false);
      expect(missing.proof.reasons).toContain("incomplete");
      expect(existsSync(missingTarget)).toBe(false);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("restoration event idempotency key distinguishes reference checksum and file count", () => {
    const baseCommit = "a".repeat(40);
    const first = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: {
        baseCommit,
        checksum: codeRestorationChecksum([]),
        files: [],
      },
      observation: null,
    });
    const second = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: {
        baseCommit,
        checksum: codeRestorationChecksum([
          { path: "a.txt", checksum: "b".repeat(64), bytes: 1 },
        ]),
        files: [{ path: "a.txt", checksum: "b".repeat(64), bytes: 1 }],
      },
      observation: null,
    });
    expect(first.reasons).toEqual(["missing"]);
    expect(second.reasons).toEqual(["missing"]);
    expect(
      restorationEventIdempotencyKey("run-1", first),
    ).not.toBe(restorationEventIdempotencyKey("run-1", second));
  });
});
