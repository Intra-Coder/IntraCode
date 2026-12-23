import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  createCodeDeliveryContract,
  DEFAULT_CLEANUP_POLICY,
} from "@software-factory/core";
import type { RunnerClient } from "./client";
import { cleanupRunResources } from "./cleanup";
import { stage } from "./delivery";
import {
  pathResource,
  writeManifest,
  type RunManifest,
} from "./runtime";
import { sweepRunResources } from "./sweep";
import { createGitRepo, tempRoot, worktreeFixture } from "./test-fixtures";

function fixture() {
  const base = tempRoot("sf-published-cleanup-");
  const repo = path.join(base, "repo");
  createGitRepo(repo, { "tracked.txt": "base\n" });
  const runtimeRoot = path.join(base, "runtime");
  const runId = crypto.randomUUID();
  const runRoot = path.join(runtimeRoot, "runs", runId);
  const worktreePath = path.join(runRoot, "worktree");
  mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
  const { baseCommit } = worktreeFixture(repo, "HEAD", worktreePath);
  writeFileSync(path.join(worktreePath, "tracked.txt"), "published\n");
  execFileSync("git", ["-C", worktreePath, "add", "."]);
  execFileSync("git", ["-C", worktreePath, "commit", "-qm", "published"]);
  const createdAt = new Date().toISOString();
  const manifest = writeManifest({
    version: 1,
    runnerId: "test",
    owner: "factory",
    runId,
    projectId: "fixture",
    repoPath: repo,
    runRoot,
    worktreePath,
    phase: "delivered",
    baseCommit,
    process: null,
    artifacts: [],
    deliveryProof: null,
    resources: [
      pathResource("worktree", runId, runRoot, "worktree", createdAt),
    ],
    createdAt,
    updatedAt: "",
  } satisfies RunManifest);
  stage(manifest, "verified", { ok: true });
  return { base, runtimeRoot, runId, runRoot, worktreePath, manifest };
}

describe("cleanup after verified publication", () => {
  test("removes the Run worktree once the commit is published and verified remotely", async () => {
    const f = fixture();
    try {
      const cleanup = await cleanupRunResources(f.manifest, f.runtimeRoot, {
        artifactPersisted: true,
        changesPresent: false,
        commitPersisted: true,
        bundlePersisted: false,
      });
      expect(cleanup.outcome).toBe("completed");
      expect(cleanup.worktreeRemoved).toBe(true);
      expect(existsSync(f.worktreePath)).toBe(false);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("still preserves a clean worktree whose commit was not published", async () => {
    const f = fixture();
    try {
      const cleanup = await cleanupRunResources(f.manifest, f.runtimeRoot, {
        artifactPersisted: true,
        changesPresent: false,
        commitPersisted: false,
        bundlePersisted: false,
      });
      expect(cleanup.outcome).toBe("blocked");
      expect(cleanup.worktreeRemoved).toBe(false);
      expect(existsSync(f.worktreePath)).toBe(true);
      const preserved = cleanup.preserved.find(
        (resource) => resource.kind === "worktree",
      );
      expect(preserved?.recovery?.bundle?.head).toBeTruthy();
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("sweep re-checks the Orchestrator publication instead of trusting manifest commitPersisted", async () => {
    const makeCommittedFixture = () => {
      const f = fixture();
      const head = execFileSync(
        "git",
        ["-C", f.worktreePath, "rev-parse", "HEAD"],
        { encoding: "utf8" },
      ).trim();
      const diff = execFileSync(
        "git",
        [
          "-C",
          f.worktreePath,
          "diff",
          "--no-color",
          "--no-ext-diff",
          `${f.manifest.baseCommit}..HEAD`,
        ],
        { encoding: "utf8" },
      );
      const reportChecksum = f.manifest.artifacts.find(
        (artifact) => artifact.kind === "report",
      )!.checksum;
      const summaryChecksum = f.manifest.artifacts.find(
        (artifact) => artifact.kind === "run-summary",
      )!.checksum;
      const contract = createCodeDeliveryContract({
        runId: f.runId,
        task: "implement",
        baseSha: f.manifest.baseCommit!,
        commitSha: head,
        diff,
        checks: [
          {
            name: "diff-check",
            command: `git diff --check ${f.manifest.baseCommit}..${head}`,
            source: "runner",
            status: "passed",
            exitCode: 0,
            timedOut: false,
            outputChecksum: createHash("sha256").update("").digest("hex"),
            durationMs: 1,
          },
        ],
        evidence: [
          {
            kind: "diff",
            checksum: createHash("sha256").update(diff).digest("hex"),
            bytes: Buffer.byteLength(diff),
          },
          { kind: "report", checksum: reportChecksum, bytes: 1 },
          { kind: "run-summary", checksum: summaryChecksum, bytes: 1 },
        ],
      });
      const artifactContent = JSON.stringify(contract);
      const deliveryPath = path.join(
        f.runRoot,
        "evidence",
        "code-delivery.json",
      );
      writeFileSync(deliveryPath, artifactContent);
      f.manifest.artifacts.push({
        kind: "code-delivery",
        path: deliveryPath,
        checksum: createHash("sha256").update(artifactContent).digest("hex"),
      });
      f.manifest.deliveryProof = {
        artifactPersisted: true,
        changesPresent: false,
        commitPersisted: true,
        bundlePersisted: false,
      };
      f.manifest.synced = true;
      writeManifest(f.manifest);
      return { ...f, head };
    };

    const unverified = makeCommittedFixture();
    try {
      const now = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
      const noPublicationClient = {
        async get() {
          throw new Error("publication not found");
        },
        async post() {},
      } as unknown as RunnerClient;
      await sweepRunResources({
        runtimeRoot: unverified.runtimeRoot,
        policy: DEFAULT_CLEANUP_POLICY,
        trigger: "periodic",
        now,
        client: noPublicationClient,
      });
      expect(existsSync(unverified.worktreePath)).toBe(true);
    } finally {
      rmSync(unverified.base, { recursive: true, force: true });
    }

    const verified = makeCommittedFixture();
    try {
      const now = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
      const publishedClient = {
        async get<T>(url: string): Promise<T> {
          if (!url.endsWith("/publication")) throw new Error("unexpected GET");
          return {
            status: "published",
            branch: `factory/run/${verified.runId}`,
            commitSha: verified.head,
            remoteCommitSha: verified.head,
            prNumber: 41,
            prUrl: "https://github.example/acme/app/pull/41",
          } as T;
        },
        async post() {},
      } as unknown as RunnerClient;
      await sweepRunResources({
        runtimeRoot: verified.runtimeRoot,
        policy: DEFAULT_CLEANUP_POLICY,
        trigger: "periodic",
        now,
        client: publishedClient,
      });
      expect(existsSync(verified.worktreePath)).toBe(false);
    } finally {
      rmSync(verified.base, { recursive: true, force: true });
    }
  }, 20000);
});
