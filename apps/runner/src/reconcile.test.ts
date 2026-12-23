import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEFAULT_CLEANUP_POLICY,
  type CleanupPolicy,
  type DeliveryProof,
  type ResourceEntry,
} from "@software-factory/core";
import { RunnerClientError, type RunnerClient } from "./client";
import { writeContextCopy } from "./context";
import { stage } from "./delivery";
import {
  createReconcileState,
  reconcileRunner,
  type ReconcileDeps,
} from "./reconcile";
import {
  attachRunContext,
  baseManifest,
  fixtureContextEnvelope,
  writePersistedEvidence,
} from "./test-fixtures";
import { pathResource, readManifest, writeManifest, type RunManifest } from "./runtime";
import { buildContext } from "./test-helpers";

const persisted: DeliveryProof = {
  artifactPersisted: true,
  changesPresent: false,
  commitPersisted: false,
  bundlePersisted: false,
};

const basePolicy: CleanupPolicy = {
  ...DEFAULT_CLEANUP_POLICY,
  ttlSeconds: {
    ...DEFAULT_CLEANUP_POLICY.ttlSeconds,
    "temp-dir": 60,
    cache: 60,
  },
  cacheBudgetBytes: 1024 * 1024,
  diskPressureFreeMb: 100,
};

function fixture() {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "sf-reconcile-")));
  const runtimeRoot = path.join(base, "runtime");
  mkdirSync(runtimeRoot, { recursive: true });
  return { base, runtimeRoot };
}

function pendingManifest(
  runtimeRoot: string,
  runId: string,
  resources: ResourceEntry[],
  extra: Partial<RunManifest> = {},
): RunManifest {
  const runRoot = path.join(runtimeRoot, "runs", runId);
  mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
  return writeManifest(
    baseManifest(runtimeRoot, runId, {
      phase: "cleanup-deferred",
      synced: true,
      artifacts: writePersistedEvidence(runRoot),
      deliveryProof: persisted,
      resources,
      ...extra,
    }),
  );
}

function fakeClient(baseCommit: string, runId = "no-worktree") {
  const state = { status: "running" };
  const artifacts = new Map<string, unknown>();
  const events: Array<{ url: string; body: Record<string, unknown> }> = [];
  let statusPosts = 0;
  const client = {
    async get(url: string) {
      if (url.includes("/context?")) {
        const built = buildContext(runId, "fixture", baseCommit);
        return {
          runId,
          available: true,
          version: 1,
          checksum: built.checksum,
          content: built.content,
          context: built.context,
        };
      }
      if (url.includes("/artifacts/")) {
        return artifacts.get(url.split("/").at(-1)!);
      }
      const context = fixtureContextEnvelope(url);
      if (context) return context;
      return {
        run: {
          assignedRunner: "test",
          status: state.status,
          result: { baseCommit },
        },
      };
    },
    async post(url: string, body: Record<string, unknown>) {
      if (url.endsWith("/artifacts")) artifacts.set(body.kind as string, body);
      if (url.endsWith("/events")) events.push({ url, body });
      if (url.endsWith("/status")) {
        state.status = body.status as string;
        statusPosts += 1;
      }
      return undefined;
    },
  } as RunnerClient;
  return { client, state, events, get statusPosts() { return statusPosts; } };
}

// Running manifest left behind by a restart, with its local context copy.
function interruptedRun(runtimeRoot: string) {
  const runId = crypto.randomUUID();
  const runRoot = path.join(runtimeRoot, "runs", runId);
  mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
  mkdirSync(path.join(runRoot, "worktree"));
  const built = buildContext(runId, "fixture", null);
  writeManifest(
    baseManifest(runtimeRoot, runId, {
      phase: "running",
      context: writeContextCopy(runRoot, built.content, {
        version: 1,
        checksum: built.checksum,
      }),
      contextFacts: {
        baseRef: "refs/remotes/origin/dev",
        task: "explore",
        ticketRef: "TICKET-1",
        prompt: "read",
      },
    }),
  );
  const envelope = {
    runId,
    available: true,
    version: 1,
    checksum: built.checksum,
    content: built.content,
    context: built.context,
  };
  return { runId, runRoot, built, envelope };
}

function contextClient(context: () => unknown): RunnerClient {
  return {
    async get(url: string) {
      if (url.includes("/context?")) return context();
      return { run: { assignedRunner: "test", status: "blocked", result: {} } };
    },
    async post() {
      return undefined;
    },
  } as unknown as RunnerClient;
}

function reconcile(runtimeRoot: string, client: RunnerClient) {
  return reconcileRunner({
    runtimeRoot,
    runnerId: "test",
    client,
    policy: basePolicy,
    cleanupIntervalMs: 60_000,
    now: () => Date.parse("2026-12-17T12:00:00.000Z"),
  });
}

describe("runner reconciliation, restart resume and periodic triggers", () => {
  test("leaves an interrupted run pending while the orchestrator cannot serve its context", async () => {
    const f = fixture();
    try {
      const run = interruptedRun(f.runtimeRoot);
      const result = await reconcile(
        f.runtimeRoot,
        contextClient(() => {
          throw new RunnerClientError("GET", "/context", 500, "unavailable");
        }),
      );
      expect(result.complete).toBeFalse();
      expect(result.failed).toEqual([run.runId]);
      const pending = readManifest(run.runRoot)!;
      expect(pending.phase).toBe("running");
      expect(pending.outcome).toBeUndefined();
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  });

  test("fails an interrupted run without a context reason when the orchestrator already finalized it", async () => {
    const f = fixture();
    try {
      const run = interruptedRun(f.runtimeRoot);
      await reconcile(
        f.runtimeRoot,
        contextClient(() => ({
          ...run.envelope,
          finalized: true,
          executionChecksum: run.built.checksum,
        })),
      );
      const manifest = readManifest(run.runRoot)!;
      expect(manifest.synced).toBeTrue();
      expect(manifest.outcome?.status).toBe("blocked");
      expect(manifest.outcome?.result.contextReason).toBeUndefined();
      expect(existsSync(path.join(run.runRoot, "worktree"))).toBeTrue();
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  });

  test("resumes unsynced delivered manifest after crash without duplicating outcomes", async () => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), "sf-recon-crash-")));
    const runtimeRoot = path.join(base, "runtime");
    try {
      const repo = path.join(base, "repo");
      mkdirSync(repo);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo, stdio: "pipe" });
      git("init", "-q");
      git("config", "user.name", "IntraCode");
      git("config", "user.email", "test@example.invalid");
      writeFileSync(path.join(repo, "tracked"), "base");
      git("add", ".");
      git("commit", "-qm", "fixture");
      const runId = crypto.randomUUID();
      const runRoot = path.join(runtimeRoot, "runs", runId);
      const worktreePath = path.join(runRoot, "worktree");
      mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
      mkdirSync(path.join(runRoot, "tmp"));
      mkdirSync(path.join(runRoot, "cache", "vitest"), { recursive: true });
      writeFileSync(path.join(runRoot, "cache", "vitest", "data"), "cache");
      const addWorktree = execFileSync(
        "git",
        ["-C", repo, "worktree", "add", "--detach", worktreePath, "HEAD"],
        { encoding: "utf8" },
      );
      const baseCommit = execFileSync(
        "git",
        ["-C", worktreePath, "rev-parse", "HEAD"],
        { encoding: "utf8" },
      ).trim();
      expect(addWorktree).toBeDefined();
      const built = buildContext(runId, "fixture", baseCommit);
      const context = writeContextCopy(runRoot, built.content, {
        version: 1,
        checksum: built.checksum,
      });
      const createdAt = new Date().toISOString();
      const m = writeManifest(attachRunContext({
        version: 1,
        runnerId: "test",
        owner: "factory",
        runId,
        projectId: "fixture",
        repoPath: repo,
        runRoot,
        worktreePath,
        phase: "running",
        baseCommit,
        process: null,
        artifacts: [],
        deliveryProof: null,
        context,
        contextFacts: {
          baseRef: "refs/remotes/origin/dev",
          task: "explore",
          ticketRef: "TICKET-1",
          prompt: "read",
        },
        resources: [
          pathResource("worktree", runId, runRoot, "worktree", createdAt),
          pathResource("temp-dir", runId, runRoot, "tmp", createdAt),
          pathResource("cache", runId, runRoot, "cache/vitest", createdAt),
        ],
        createdAt,
        updatedAt: "",
      }));
      stage(m, "verified", { ok: true });
      writeManifest(m);
      const fake = fakeClient(baseCommit, runId);
      const now = () => Date.parse("2026-12-17T12:00:00.000Z");
      const deps: ReconcileDeps = {
        runtimeRoot,
        runnerId: "test",
        client: fake.client,
        policy: basePolicy,
        cleanupIntervalMs: 60_000,
        now,
      };
      const first = await reconcileRunner(deps, createReconcileState());
      expect(first.complete).toBeTrue();
      expect(fake.state.status).toBe("succeeded");
      expect(fake.statusPosts).toBe(1);
      expect(existsSync(worktreePath)).toBeFalse();
      expect(existsSync(path.join(runRoot, "tmp"))).toBeFalse();
      expect(existsSync(path.join(runRoot, "cache", "vitest"))).toBeFalse();
      expect(
        fake.events.filter((event) => event.body.type === "cleanup.completed"),
      ).toHaveLength(1);
      const stored = readManifest(runRoot)!;
      expect(stored.phase).toBe("cleaned");
      expect(stored.synced).toBeTrue();
      expect(stored.cleanup?.outcome).toBe("completed");
      expect(stored.cleanup?.trigger).toBe("run-end");
      const cleanupSnapshot = JSON.stringify(stored.cleanup);

      const reopened = readManifest(runRoot)!;
      expect(reopened.synced).toBeTrue();
      const restarted = await reconcileRunner(
        deps,
        createReconcileState(),
      );
      expect(restarted.complete).toBeTrue();
      expect(fake.statusPosts).toBe(1);
      expect(
        fake.events.filter((event) => event.body.type === "cleanup.completed"),
      ).toHaveLength(1);
      expect(JSON.stringify(readManifest(runRoot)!.cleanup)).toBe(cleanupSnapshot);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);

  test("resumes partial cleanup of a valid manifest after restart without duplicating terminal outcomes", async () => {
    const f = fixture();
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const old = "2026-12-17T11:58:00.000Z";
      const runRoot = path.join(f.runtimeRoot, "runs", crypto.randomUUID());
      const runId = path.basename(runRoot);
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      const cachePath = path.join(runRoot, "cache", "vitest");
      const tmpPath = path.join(runRoot, "tmp");
      const priorRemoved = {
        id: "cache:cache/vitest",
        kind: "cache" as const,
        path: cachePath,
        outcome: "removed" as const,
        reasons: ["ownership proven; delivery persisted; no active consumers"],
        freedBytes: 42,
        recordedAt: "2026-12-17T10:00:00.000Z",
      };
      const m = pendingManifest(
        f.runtimeRoot,
        runId,
        [
          pathResource("temp-dir", runId, runRoot, "tmp", old),
          pathResource("cache", runId, runRoot, "cache/vitest", old),
        ],
        {
          cleanup: {
            outcome: "deferred",
            trigger: "periodic",
            evaluatedAt: "2026-12-17T10:00:00.000Z",
            reasons: ["resource has not expired"],
            freedBytes: 42,
            resources: [
              priorRemoved,
              {
                id: "temp-dir:tmp",
                kind: "temp-dir",
                path: tmpPath,
                outcome: "deferred",
                reasons: ["resource has not expired"],
                freedBytes: 0,
                recordedAt: "2026-12-17T10:00:00.000Z",
              },
            ],
            removed: [priorRemoved],
            preserved: [],
            deferred: [],
            worktreeRemoved: true,
          },
        },
      );
      expect(m.cleanup).toBeDefined();
      const unknownDir = path.join(
        f.runtimeRoot,
        "runs",
        crypto.randomUUID(),
      );
      mkdirSync(unknownDir, { recursive: true });
      writeFileSync(path.join(unknownDir, "keep"), "unknown");
      const fake = fakeClient("no-worktree");
      const deps: ReconcileDeps = {
        runtimeRoot: f.runtimeRoot,
        runnerId: "test",
        client: fake.client,
        policy: basePolicy,
        cleanupIntervalMs: 1_000,
        now: () => now.getTime(),
      };
      const state = createReconcileState();
      const first = await reconcileRunner(deps, state);
      expect(first.swept?.trigger).toBe("periodic");
      expect(first.swept?.changed).toEqual([runId]);
      expect(existsSync(tmpPath)).toBeFalse();
      expect(existsSync(cachePath)).toBeFalse();
      expect(existsSync(path.join(unknownDir, "keep"))).toBeTrue();
      const stored = readManifest(runRoot)!;
      expect(stored.cleanup?.outcome).toBe("completed");
      expect(stored.cleanup?.resources).toHaveLength(2);
      expect(stored.cleanup?.removed).toHaveLength(2);
      expect(
        stored.cleanup?.removed.find(
          (resource) => resource.id === "cache:cache/vitest",
        ),
      ).toEqual(priorRemoved);
      expect(
        fake.events.filter((event) => event.body.type === "cleanup.completed"),
      ).toHaveLength(1);

      const restarted = await reconcileRunner(
        deps,
        createReconcileState(),
      );
      expect(restarted.swept?.changed).toEqual([]);
      expect(
        fake.events.filter((event) => event.body.type === "cleanup.completed"),
      ).toHaveLength(1);
      expect(readManifest(runRoot)!.cleanup).toEqual(stored.cleanup);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("isolates a per-manifest failure so remaining manifests can still be reported", async () => {
    const f = fixture();
    try {
      const firstId = crypto.randomUUID();
      const secondId = crypto.randomUUID();
      for (const runId of [firstId, secondId]) {
        const runRoot = path.join(f.runtimeRoot, "runs", runId);
        mkdirSync(runRoot, { recursive: true });
        writeManifest(
          baseManifest(f.runtimeRoot, runId, {
            phase: "allocated",
            synced: false,
          }),
        );
      }
      const client = {
        async get() {
          throw new Error("orchestrator unavailable for this manifest");
        },
        async post() {
          return undefined;
        },
      } as unknown as RunnerClient;
      const result = await reconcileRunner(
        {
          runtimeRoot: f.runtimeRoot,
          runnerId: "test",
          client,
          policy: basePolicy,
          cleanupIntervalMs: 60_000,
          now: () => Date.parse("2026-12-17T12:00:00.000Z"),
        },
        createReconcileState(),
      );
      expect(result.complete).toBeFalse();
      expect(result.failed).toEqual(expect.arrayContaining([firstId, secondId]));
      expect(result.reports.map((report) => report.runId)).toEqual(
        expect.arrayContaining([firstId, secondId]),
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  });

  test("periodic cleanup is driven by injected clock without timers hanging tests", async () => {
    const f = fixture();
    try {
      let nowMs = Date.parse("2026-12-17T12:00:00.000Z");
      const old = "2026-12-17T11:58:00.000Z";
      const runId = crypto.randomUUID();
      const runRoot = path.join(f.runtimeRoot, "runs", runId);
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      pendingManifest(f.runtimeRoot, runId, [
        pathResource("temp-dir", runId, runRoot, "tmp", old),
      ]);
      const fake = fakeClient("no-worktree");
      const deps: ReconcileDeps = {
        runtimeRoot: f.runtimeRoot,
        runnerId: "test",
        client: fake.client,
        policy: basePolicy,
        cleanupIntervalMs: 1_000,
        now: () => nowMs,
      };
      const state = createReconcileState();
      const first = await reconcileRunner(deps, state, {
        snapshot: { freeDiskMb: 50_000, stage: "normal" },
      });
      expect(first.swept?.trigger).toBe("periodic");
      expect(existsSync(path.join(runRoot, "tmp"))).toBeFalse();

      const secondId = crypto.randomUUID();
      const secondRoot = path.join(f.runtimeRoot, "runs", secondId);
      mkdirSync(path.join(secondRoot, "tmp"), { recursive: true });
      pendingManifest(f.runtimeRoot, secondId, [
        pathResource("temp-dir", secondId, secondRoot, "tmp", old),
      ]);
      const gated = await reconcileRunner(deps, state, {
        snapshot: { freeDiskMb: 50_000, stage: "normal" },
      });
      expect(gated.swept).toBeNull();
      expect(existsSync(path.join(secondRoot, "tmp"))).toBeTrue();

      nowMs += 999;
      const almost = await reconcileRunner(deps, state, {
        snapshot: { freeDiskMb: 50_000, stage: "normal" },
      });
      expect(almost.swept).toBeNull();
      nowMs += 1;
      const due = await reconcileRunner(deps, state, {
        snapshot: { freeDiskMb: 50_000, stage: "normal" },
      });
      expect(due.swept?.trigger).toBe("periodic");
      expect(existsSync(path.join(secondRoot, "tmp"))).toBeFalse();
      expect(readManifest(secondRoot)?.cleanup?.trigger).toBe("periodic");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("disk pressure triggers cleanup with the same policy and is throttled deterministically", async () => {
    const f = fixture();
    try {
      let nowMs = Date.parse("2026-12-17T12:00:00.000Z");
      const old = "2026-12-17T11:58:00.000Z";
      const firstId = crypto.randomUUID();
      const firstRoot = path.join(f.runtimeRoot, "runs", firstId);
      mkdirSync(path.join(firstRoot, "tmp"), { recursive: true });
      pendingManifest(f.runtimeRoot, firstId, [
        pathResource("temp-dir", firstId, firstRoot, "tmp", old),
      ]);
      const freshId = crypto.randomUUID();
      const freshRoot = path.join(f.runtimeRoot, "runs", freshId);
      mkdirSync(path.join(freshRoot, "tmp"), { recursive: true });
      pendingManifest(f.runtimeRoot, freshId, [
        pathResource(
          "temp-dir",
          freshId,
          freshRoot,
          "tmp",
          "2026-12-17T11:59:50.000Z",
        ),
      ]);
      const fake = fakeClient("no-worktree");
      const deps: ReconcileDeps = {
        runtimeRoot: f.runtimeRoot,
        runnerId: "test",
        client: fake.client,
        policy: basePolicy,
        cleanupIntervalMs: 1_000,
        now: () => nowMs,
      };
      const state = createReconcileState();
      const pressure = {
        snapshot: {
          freeDiskMb: 50_000,
          stage: "pressure" as const,
        },
      };
      const first = await reconcileRunner(deps, state, pressure);
      expect(first.swept?.trigger).toBe("disk-pressure");
      expect(existsSync(path.join(firstRoot, "tmp"))).toBeFalse();
      expect(existsSync(path.join(freshRoot, "tmp"))).toBeTrue();
      expect(readManifest(firstRoot)?.cleanup?.trigger).toBe("disk-pressure");
      expect(
        readManifest(freshRoot)?.cleanup?.deferred[0]?.reasons.join(" "),
      ).toContain("not expired");

      const secondId = crypto.randomUUID();
      const secondRoot = path.join(f.runtimeRoot, "runs", secondId);
      mkdirSync(path.join(secondRoot, "tmp"), { recursive: true });
      pendingManifest(f.runtimeRoot, secondId, [
        pathResource("temp-dir", secondId, secondRoot, "tmp", old),
      ]);
      const throttled = await reconcileRunner(deps, state, pressure);
      expect(throttled.swept).toBeNull();
      expect(existsSync(path.join(secondRoot, "tmp"))).toBeTrue();
      nowMs += 1_000;
      const next = await reconcileRunner(deps, state, pressure);
      expect(next.swept?.trigger).toBe("disk-pressure");
      expect(existsSync(path.join(secondRoot, "tmp"))).toBeFalse();
      expect(readManifest(secondRoot)?.cleanup?.trigger).toBe("disk-pressure");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);
});
