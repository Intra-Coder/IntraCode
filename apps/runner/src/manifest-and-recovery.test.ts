import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { cleanupRunResources, preserveRunForRecovery } from "./cleanup";
import { RunnerClientError } from "./client";
import { writeContextCopy } from "./context";
import { stage } from "./delivery";
import { scanInventory } from "./inventory";
import { readManifest, writeManifest } from "./runtime";
import { sweepRunResources } from "./sweep";
import {
  attachRunContext,
  baseManifest,
  createGitRepo,
  fakeRunnerClient,
  persistedManifest,
  persistedProof,
  tempRoot,
  writePersistedEvidence, worktreeFixture } from "./test-fixtures";
import { DEFAULT_CLEANUP_POLICY, type CleanupPolicy } from "@software-factory/core";
import { finish } from "./delivery";
import { buildContext } from "./test-helpers";

const basePolicy: CleanupPolicy = {
  ...DEFAULT_CLEANUP_POLICY,
  ttlSeconds: { ...DEFAULT_CLEANUP_POLICY.ttlSeconds, "temp-dir": 60, cache: 60 },
  cacheBudgetBytes: 1024 * 1024,
};

describe("manifest schema validation", () => {
  test("rejects malformed cleanup, resources, deliveryProof, artifacts and process so they never reach cleanup or sweep", async () => {
    const root = tempRoot("sf-schema-");
    try {
      const validCases: Array<(manifest: Record<string, any>, runRoot: string) => void> = [
        (m) => {
          m.cleanup = { outcome: "completed" };
        },
        (m) => {
          m.resources = [{ kind: "cache", path: "/tmp/x" }];
        },
        (m) => {
          m.deliveryProof = { artifactPersisted: "yes" };
        },
        (m) => {
          m.artifacts = [{ kind: "report", path: 5, checksum: null }];
        },
        (m) => {
          m.process = { pid: 10, pgid: 0, startedAt: "x", command: "y" };
        },
      ];
      for (const tamper of validCases) {
        const runId = crypto.randomUUID();
        const runtimeRoot = path.join(root, crypto.randomUUID());
        mkdirSync(path.join(runtimeRoot, "runs"), { recursive: true });
        const manifest = persistedManifest(runtimeRoot, runId, []);
        const runRoot = path.join(runtimeRoot, "runs", runId);
        mkdirSync(path.join(runRoot, "cache"), { recursive: true });
        writeFileSync(path.join(runRoot, "cache", "data"), "keep");
        manifest.resources = [
          {
            kind: "cache",
            path: path.join(runRoot, "cache"),
            proof: { type: "run-path", runId, relativePath: "cache" },
            createdAt: manifest.createdAt,
          },
        ];
        writeManifest(manifest);
        const raw = JSON.parse(
          readFileSync(path.join(runRoot, "ownership.json"), "utf8"),
        );
        tamper(raw, runRoot);
        writeFileSync(path.join(runRoot, "ownership.json"), JSON.stringify(raw));

        expect(readManifest(runRoot)).toBeNull();
        const scan = scanInventory(runtimeRoot);
        expect(
          scan.unknown.some(
            (resource) =>
              resource.path === runRoot &&
              resource.reasons?.join(" ").includes("manifest is invalid"),
          ),
        ).toBeTrue();
        const swept = await sweepRunResources({
          runtimeRoot,
          policy: basePolicy,
          trigger: "periodic",
          now: new Date(),
        });
        expect(swept.evaluated).toEqual([]);
        expect(existsSync(path.join(runRoot, "cache", "data"))).toBeTrue();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("accepts valid cleanup records and rejects a malformed resource outcome", () => {
    const root = tempRoot("sf-schema-valid-");
    try {
      const runId = crypto.randomUUID();
      const manifest = persistedManifest(root, runId, []);
      const outcome = {
        id: "temp-dir:tmp",
        kind: "temp-dir" as const,
        outcome: "removed" as const,
        reasons: ["ok"],
        freedBytes: 1,
        recordedAt: new Date().toISOString(),
      };
      manifest.cleanup = {
        outcome: "completed",
        trigger: "periodic",
        evaluatedAt: new Date().toISOString(),
        reasons: ["ok"],
        freedBytes: 1,
        resources: [outcome],
        removed: [outcome],
        preserved: [],
        deferred: [],
        worktreeRemoved: true,
      };
      writeManifest(manifest);
      expect(readManifest(manifest.runRoot)?.cleanup?.outcome).toBe("completed");

      const raw = JSON.parse(
        readFileSync(path.join(manifest.runRoot, "ownership.json"), "utf8"),
      );
      raw.cleanup.resources[0].freedBytes = -1;
      writeFileSync(
        path.join(manifest.runRoot, "ownership.json"),
        JSON.stringify(raw),
      );
      expect(readManifest(manifest.runRoot)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("periodic sweep delivery re-verification", () => {
  test("does not authorize cleanup when evidence artifact content or delivery proof is tampered", async () => {
    const root = tempRoot("sf-sweep-proof-");
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const old = "2026-12-17T11:58:00.000Z";
      const makeCacheRun = () => {
        const runId = crypto.randomUUID();
        const runRoot = path.join(root, "runs", runId);
        mkdirSync(path.join(runRoot, "cache", "vitest"), { recursive: true });
        writeFileSync(path.join(runRoot, "cache", "vitest", "data"), "cache");
        const resources = [
          {
            kind: "cache" as const,
            path: path.join(runRoot, "cache", "vitest"),
            proof: {
              type: "run-path" as const,
              runId,
              relativePath: "cache/vitest",
            },
            createdAt: old,
          },
        ];
        const manifest = persistedManifest(root, runId, resources);
        return { runId, runRoot, resources, manifest };
      };

      const tamperedArtifact = makeCacheRun();
      writeFileSync(tamperedArtifact.manifest.artifacts[0]!.path, "tampered");
      await sweepRunResources({
        runtimeRoot: root,
        policy: basePolicy,
        trigger: "periodic",
        now,
      });
      expect(
        existsSync(path.join(tamperedArtifact.runRoot, "cache", "vitest")),
      ).toBeTrue();
      const stored = readManifest(tamperedArtifact.runRoot)!;
      expect(stored.cleanup?.outcome).toBe("deferred");
      expect(stored.cleanup?.deferred[0]?.reasons.join(" ")).toContain(
        "no verified artifact",
      );

      const tamperedProof = makeCacheRun();
      tamperedProof.manifest.deliveryProof = {
        ...persistedProof,
        changesPresent: true,
      };
      writeManifest(tamperedProof.manifest);
      await sweepRunResources({
        runtimeRoot: root,
        policy: basePolicy,
        trigger: "periodic",
        now,
      });
      expect(
        existsSync(path.join(tamperedProof.runRoot, "cache", "vitest")),
      ).toBeTrue();
      expect(readManifest(tamperedProof.runRoot)?.cleanup?.outcome).toBe(
        "deferred",
      );

      const valid = makeCacheRun();
      await sweepRunResources({
        runtimeRoot: root,
        policy: basePolicy,
        trigger: "periodic",
        now,
      });
      expect(
        existsSync(path.join(valid.runRoot, "cache", "vitest")),
      ).toBeFalse();
      expect(readManifest(valid.runRoot)?.cleanup?.outcome).toBe("completed");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("cleanup event retries after a lost response reuse the idempotency key and do not duplicate events", async () => {
    const root = tempRoot("sf-event-idem-");
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const old = "2026-12-17T11:58:00.000Z";
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      const resources = [
        {
          kind: "temp-dir" as const,
          path: path.join(runRoot, "tmp"),
          proof: {
            type: "run-path" as const,
            runId,
            relativePath: "tmp",
          },
          createdAt: old,
        },
      ];
      const manifest = persistedManifest(root, runId, resources);
      manifest.cleanup = {
        outcome: "completed",
        trigger: "periodic",
        evaluatedAt: old,
        reasons: ["delivery persisted; owned resources cleared"],
        freedBytes: 0,
        resources: [
          {
            id: "temp-dir:tmp",
            kind: "temp-dir",
            path: path.join(runRoot, "tmp"),
            outcome: "removed",
            reasons: ["ok"],
            freedBytes: 0,
            recordedAt: old,
          },
        ],
        removed: [],
        preserved: [],
        deferred: [],
        worktreeRemoved: true,
      };
      writeManifest(manifest);
      const fake = fakeRunnerClient("", {
        throwAfterEventOnce: new Error("response lost"),
        dedupeEventsByIdempotencyKey: true,
      });
      await expect(
        sweepRunResources({
          runtimeRoot: root,
          policy: basePolicy,
          trigger: "periodic",
          now,
          client: fake.client,
        }),
      ).rejects.toThrow("response lost");
      expect(fake.events).toHaveLength(1);
      expect(fake.events[0]?.idempotencyKey).toStartWith(`cleanup:${runId}:`);
      expect(readManifest(runRoot)?.cleanupEventSignature).toBeUndefined();

      await sweepRunResources({
        runtimeRoot: root,
        policy: basePolicy,
        trigger: "periodic",
        now,
        client: fake.client,
      });
      expect(fake.events).toHaveLength(1);
      expect(readManifest(runRoot)?.cleanupEventSignature).toBeString();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("records rejected cleanup events from a fenced old holder without blocking future sweeps", async () => {
    const root = tempRoot("sf-event-fenced-");
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const old = "2026-12-17T11:58:00.000Z";
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      const manifest = persistedManifest(root, runId, [
        {
          kind: "temp-dir" as const,
          path: path.join(runRoot, "tmp"),
          proof: {
            type: "run-path" as const,
            runId,
            relativePath: "tmp",
          },
          createdAt: old,
        },
      ]);
      manifest.cleanup = {
        outcome: "completed",
        trigger: "periodic",
        evaluatedAt: old,
        reasons: ["delivery persisted; owned resources cleared"],
        freedBytes: 0,
        resources: [
          {
            id: "temp-dir:tmp",
            kind: "temp-dir",
            path: path.join(runRoot, "tmp"),
            outcome: "removed",
            reasons: ["ok"],
            freedBytes: 0,
            recordedAt: old,
          },
        ],
        removed: [],
        preserved: [],
        deferred: [],
        worktreeRemoved: true,
      };
      writeManifest(manifest);
      let posts = 0;
      const client = {
        async get<T>(): Promise<T> {
          return { run: { assignedRunner: "new-runner" } } as T;
        },
        async post<T>(): Promise<T> {
          posts += 1;
          throw new RunnerClientError(
            "POST",
            `/api/runs/${runId}/events`,
            409,
            "stale fencing token; write rejected",
          );
        },
      };
      await sweepRunResources({
        runtimeRoot: root,
        policy: basePolicy,
        trigger: "periodic",
        now,
        client,
      });
      expect(posts).toBe(1);
      const manifestAfter = readManifest(runRoot);
      expect(manifestAfter?.cleanupEventSignature).toBeUndefined();
      expect(manifestAfter?.cleanupEventRejected).toMatchObject({
        status: 409,
        reason: "stale-token",
      });
      expect(manifestAfter?.cleanupEventRejected?.signature).toMatch(
        /^[a-f0-9]{64}$/,
      );
      await sweepRunResources({
        runtimeRoot: root,
        policy: basePolicy,
        trigger: "periodic",
        now,
        client,
      });
      expect(posts).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("does not swallow non-fencing 403/404/409 cleanup delivery failures", async () => {
    for (const status of [403, 404, 409]) {
      const root = tempRoot(`sf-event-nonfencing-${status}-`);
      try {
        const now = new Date("2026-12-17T12:00:00.000Z");
        const old = "2026-12-17T11:58:00.000Z";
        const runId = crypto.randomUUID();
        const runRoot = path.join(root, "runs", runId);
        mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
        const manifest = persistedManifest(root, runId, [
          {
            kind: "temp-dir" as const,
            path: path.join(runRoot, "tmp"),
            proof: {
              type: "run-path" as const,
              runId,
              relativePath: "tmp",
            },
            createdAt: old,
          },
        ]);
        manifest.cleanup = {
          outcome: "completed",
          trigger: "periodic",
          evaluatedAt: old,
          reasons: ["delivery persisted; owned resources cleared"],
          freedBytes: 0,
          resources: [
            {
              id: "temp-dir:tmp",
              kind: "temp-dir",
              path: path.join(runRoot, "tmp"),
              outcome: "removed",
              reasons: ["ok"],
              freedBytes: 0,
              recordedAt: old,
            },
          ],
          removed: [],
          preserved: [],
          deferred: [],
          worktreeRemoved: true,
        };
        writeManifest(manifest);
        const client = {
          async get<T>(): Promise<T> {
            return { run: { assignedRunner: "new-runner" } } as T;
          },
          async post<T>(): Promise<T> {
            throw new RunnerClientError(
              "POST",
              `/api/runs/${runId}/events`,
              status,
              status === 409
                ? "inactive assignment"
                : status === 403
                  ? "transient gateway forbidden"
                  : "run not found",
            );
          },
        };
        await expect(
          sweepRunResources({
            runtimeRoot: root,
            policy: basePolicy,
            trigger: "periodic",
            now,
            client,
          }),
        ).rejects.toThrow();
        const manifestAfter = readManifest(runRoot);
        expect(manifestAfter?.cleanupEventSignature).toBeUndefined();
        expect(manifestAfter?.cleanupEventRejected).toBeUndefined();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  test("uses the explicit fencing reason from the response body", async () => {
    const root = tempRoot("sf-event-fencing-reason-");
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const old = "2026-12-17T11:58:00.000Z";
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      const manifest = persistedManifest(root, runId, [
        {
          kind: "temp-dir" as const,
          path: path.join(runRoot, "tmp"),
          proof: {
            type: "run-path" as const,
            runId,
            relativePath: "tmp",
          },
          createdAt: old,
        },
      ]);
      manifest.cleanup = {
        outcome: "completed",
        trigger: "periodic",
        evaluatedAt: old,
        reasons: ["delivery persisted; owned resources cleared"],
        freedBytes: 0,
        resources: [
          {
            id: "temp-dir:tmp",
            kind: "temp-dir",
            path: path.join(runRoot, "tmp"),
            outcome: "removed",
            reasons: ["ok"],
            freedBytes: 0,
            recordedAt: old,
          },
        ],
        removed: [],
        preserved: [],
        deferred: [],
        worktreeRemoved: true,
      };
      writeManifest(manifest);
      const client = {
        async get<T>(): Promise<T> {
          return { run: { assignedRunner: "new-runner" } } as T;
        },
        async post<T>(): Promise<T> {
          const error = new RunnerClientError(
            "POST",
            `/api/runs/${runId}/events`,
            409,
            "rejected",
          );
          error.fencingReason = "holder-mismatch";
          throw error;
        },
      };
      await sweepRunResources({
        runtimeRoot: root,
        policy: basePolicy,
        trigger: "periodic",
        now,
        client,
      });
      expect(readManifest(runRoot)?.cleanupEventRejected).toMatchObject({
        status: 409,
        reason: "holder-mismatch",
      });
      expect(readManifest(runRoot)?.cleanupEventSignature).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("recovery commits, overwrite protection and inventory", () => {
  test("preserves local commits in a standalone checksummed bundle reconstructable from recovery", async () => {
    const base = tempRoot("sf-recovery-bundle-");
    try {
      const repo = path.join(base, "repo");
      createGitRepo(repo, { tracked: "base" });
      const runtimeRoot = path.join(base, "runtime");
      const runId = crypto.randomUUID();
      const runRoot = path.join(runtimeRoot, "runs", runId);
      const worktreePath = path.join(runRoot, "worktree");
      mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
      const { baseCommit } = worktreeFixture(repo, "HEAD", worktreePath);
      const built = buildContext(runId, "test", baseCommit);
      const context = writeContextCopy(runRoot, built.content, {
        version: 1,
        checksum: built.checksum,
      });
      const created = new Date().toISOString();
      const manifest = baseManifest(runtimeRoot, runId, {
        projectId: "test",
        phase: "running",
        repoPath: repo,
        baseCommit,
        context,
        contextFacts: {
          baseRef: "refs/remotes/origin/dev",
          task: "explore",
          ticketRef: "TICKET-1",
          prompt: "read",
        },
        resources: [
          {
            kind: "worktree",
            path: worktreePath,
            proof: { type: "run-path", runId, relativePath: "worktree" },
            createdAt: created,
          },
        ],
        createdAt: created,
      });
      writeManifest(attachRunContext(manifest));
      writeFileSync(path.join(worktreePath, "tracked"), "local commit content");
      execFileSync("git", ["-C", worktreePath, "add", "tracked"]);
      execFileSync("git", ["-C", worktreePath, "commit", "-qm", "local"]);
      stage(manifest, "report", {});
      const fake = fakeRunnerClient(baseCommit);
      await finish(manifest, runtimeRoot, fake.client);
      expect(fake.state.status).toBe("blocked");
      const stored = readManifest(runRoot)!;
      const preserved = stored.cleanup?.preserved.find(
        (resource) => resource.kind === "worktree",
      );
      expect(preserved?.recovery?.bundle).toBeDefined();
      const bundle = preserved!.recovery!.bundle!;
      expect(existsSync(bundle.path)).toBeTrue();
      expect(bundle.checksum).toBe(
        createHash("sha256").update(readFileSync(bundle.path)).digest("hex"),
      );
      expect(preserved!.recovery!.checksum).not.toBe(
        stored.cleanup?.preserved[0]?.recovery?.files
          .map((f) => f.checksum)
          .join(""),
      );
      const clone = path.join(base, "reconstructed");
      mkdirSync(clone);
      execFileSync("git", ["init", "-q"], { cwd: clone });
      execFileSync("git", ["fetch", "-q", bundle.path, "HEAD"], { cwd: clone });
      const reconstructedHead = execFileSync(
        "git",
        ["rev-parse", "FETCH_HEAD"],
        { cwd: clone, encoding: "utf8" },
      ).trim();
      expect(reconstructedHead).toBe(bundle.head!);
      expect(reconstructedHead).not.toBe(baseCommit);
      const content = execFileSync(
        "git",
        ["show", `${reconstructedHead}:tracked`],
        { cwd: clone, encoding: "utf8" },
      );
      expect(content).toBe("local commit content");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("worktree without local commits is copied without a history bundle", async () => {
    const base = tempRoot("sf-recovery-no-commits-");
    try {
      const repo = path.join(base, "repo");
      createGitRepo(repo, { tracked: "base" });
      const runtimeRoot = path.join(base, "runtime");
      const runId = crypto.randomUUID();
      const runRoot = path.join(runtimeRoot, "runs", runId);
      const worktreePath = path.join(runRoot, "worktree");
      mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
      const { baseCommit } = worktreeFixture(repo, "HEAD", worktreePath);
      const manifest = baseManifest(runtimeRoot, runId, {
        phase: "running",
        repoPath: repo,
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
      writeManifest(manifest);
      writeFileSync(path.join(worktreePath, "tracked"), "uncommitted edit");
      const record = await preserveRunForRecovery(
        manifest,
        runtimeRoot,
        "no verified delivery; preserved for recovery",
      );
      const recovery = record.preserved.find(
        (resource) => resource.kind === "worktree",
      )?.recovery;
      expect(recovery).toBeDefined();
      expect(recovery!.head).toBe(baseCommit);
      expect(recovery!.bundle).toBeUndefined();
      expect(
        readdirSync(recovery!.path).some((name) => name.endsWith(".bundle")),
      ).toBeFalse();
      expect(
        readFileSync(path.join(recovery!.path, "tracked"), "utf8"),
      ).toBe("uncommitted edit");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("never overwrites an existing recovery copy and lists recovery areas as owned pending resources", async () => {
    const base = tempRoot("sf-recovery-overwrite-");
    try {
      const repo = path.join(base, "repo");
      createGitRepo(repo, { tracked: "base" });
      const runtimeRoot = path.join(base, "runtime");
      const runId = crypto.randomUUID();
      const runRoot = path.join(runtimeRoot, "runs", runId);
      const worktreePath = path.join(runRoot, "worktree");
      mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
      const { baseCommit } = worktreeFixture(repo, "HEAD", worktreePath);
      const manifest = baseManifest(runtimeRoot, runId, {
        phase: "running",
        repoPath: repo,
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
      writeManifest(manifest);
      writeFileSync(path.join(worktreePath, "tracked"), "first version");
      const first = await preserveRunForRecovery(
        manifest,
        runtimeRoot,
        "first preservation",
      );
      const firstRecovery = first.preserved[0]!.recovery!;
      writeFileSync(path.join(worktreePath, "tracked"), "second version");
      const second = await preserveRunForRecovery(
        manifest,
        runtimeRoot,
        "second preservation",
      );
      const secondRecovery = second.preserved[0]!.recovery!;
      expect(secondRecovery.path).not.toBe(firstRecovery.path);
      expect(existsSync(firstRecovery.path)).toBeTrue();
      expect(existsSync(secondRecovery.path)).toBeTrue();
      expect(
        readFileSync(path.join(firstRecovery.path, "tracked"), "utf8"),
      ).toBe("first version");
      expect(
        readFileSync(path.join(secondRecovery.path, "tracked"), "utf8"),
      ).toBe("second version");

      const scan = scanInventory(runtimeRoot);
      const recoveryResources = scan.owned.filter(
        (resource) => resource.path?.startsWith(path.join(runtimeRoot, "recovery")),
      );
      expect(recoveryResources.length).toBeGreaterThanOrEqual(2);
      expect(
        recoveryResources.every(
          (resource) =>
            resource.owner === "factory" &&
            resource.kind === "worktree" &&
            resource.reasons?.some((reason) =>
              reason.includes("preserved for manual recovery"),
            ),
        ),
      ).toBeTrue();
      expect(scan.summary.ownedCount).toBeGreaterThanOrEqual(2);
      expect(scan.unknown.some((resource) =>
        resource.path?.includes(`${path.sep}recovery${path.sep}`),
      )).toBeFalse();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
