import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DEFAULT_CLEANUP_POLICY } from "@software-factory/core";
import { RunnerClientError, type RunnerClient } from "./client";
import { writeContextCopy } from "./context";
import { finish, stage } from "./delivery";
import { scanInventory } from "./inventory";
import { reconcileHostLoss } from "./recovery";
import {
  createReconcileState,
  reconcileRunner,
  type ReconcileDeps,
} from "./reconcile";
import {
  readManifest,
  verifyRecoveryCopy,
  writeManifest,
  type RunManifest,
} from "./runtime";
import { buildContext } from "./test-helpers";
import { baseManifest, createGitRepo, tempRoot, worktreeFixture } from "./test-fixtures";

function runFixture(base: string) {
  const repo = path.join(base, "repo");
  createGitRepo(repo, { tracked: "base" });
  const runtimeRoot = path.join(base, "runtime");
  mkdirSync(runtimeRoot, { recursive: true });
  const runId = crypto.randomUUID();
  const runRoot = path.join(runtimeRoot, "runs", runId);
  const worktreePath = path.join(runRoot, "worktree");
  mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
  const { baseCommit } = worktreeFixture(repo, "HEAD", worktreePath);
  const built = buildContext(runId, "fixture", baseCommit);
  const contextRef = writeContextCopy(runRoot, built.content, {
    version: 1,
    checksum: built.checksum,
  });
  const manifest: RunManifest = writeManifest(
    baseManifest(runtimeRoot, runId, {
      runnerId: "fixture",
      projectId: "fixture",
      repoPath: repo,
      baseCommit,
      phase: "running",
      context: contextRef,
      contextFacts: {
        baseRef: "refs/remotes/origin/dev",
        task: "explore",
        ticketRef: "TICKET-1",
        prompt: "read",
      },
    }),
  );
  return { repo, runtimeRoot, runId, runRoot, worktreePath, baseCommit, built, manifest };
}

function fakeDeliveryClient(runId: string, baseCommit: string, built: ReturnType<typeof buildContext>) {
  let state = "running";
  let statusPosts = 0;
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  const client = {
    async get(url: string) {
      if (url.includes("/context?")) {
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
        const kind = url.split("/").at(-1)!;
        const artifact = data.get(kind);
        if (!artifact) {
          const error = new Error("no verified content") as Error & { status?: number };
          error.status = 404;
          throw error;
        }
        return artifact;
      }
      return {
        run: {
          assignedRunner: "fixture",
          status: state,
          result: { baseCommit },
        },
      };
    },
    async post(url: string, body: any) {
      if (url.endsWith("/artifacts")) {
        data.set(body.kind, { content: body.content, checksum: body.checksum });
      }
      if (url.endsWith("/events")) events.push(body);
      if (url.endsWith("/status")) {
        state = body.status;
        statusPosts += 1;
      }
    },
  } as RunnerClient & {
    get<T>(url: string): Promise<T>;
    post<T>(url: string, body: unknown): Promise<T>;
  };
  const data = new Map<string, unknown>();
  return {
    client,
    state: () => state,
    events,
    data,
    get statusPosts() {
      return statusPosts;
    },
  };
}

describe("host loss reconciliation and recovery copy", () => {
  test("manifest records a verifiable recovery copy outside the checkout", async () => {
    const base = tempRoot("sf-recovery-ref-");
    try {
      const f = runFixture(base);
      stage(f.manifest, "verified", { ok: true });
      writeManifest(f.manifest);
      writeFileSync(path.join(f.worktreePath, "tracked"), "unpersisted work");
      const fake = fakeDeliveryClient(f.runId, f.baseCommit, f.built);
      await finish(readManifest(f.runRoot)!, f.runtimeRoot, fake.client);
      expect(fake.state()).toBe("blocked");

      const stored = readManifest(f.runRoot)!;
      expect(stored.recovery).toBeDefined();
      expect(stored.outcome?.result.restoration).toMatchObject({
        status: "verified",
        verified: true,
        reasons: [],
      });
      const restorationEvents = fake.events.filter(
        (event) => event.type === "restoration.verified",
      );
      expect(restorationEvents.length).toBeGreaterThanOrEqual(1);
      expect(restorationEvents.at(-1)?.data).toMatchObject({
        runnerId: "fixture",
        status: "verified",
        verified: true,
        expectedBaseCommit: f.baseCommit,
      });
      expect(JSON.stringify(restorationEvents)).not.toContain("unpersisted work");
      const recovery = stored.recovery!;
      expect(recovery.path).toBe(
        path.join(f.runtimeRoot, "recovery", f.runId, "worktree"),
      );
      expect(recovery.path.startsWith(f.repo)).toBeFalse();
      expect(recovery.path.startsWith(f.worktreePath)).toBeFalse();
      expect(recovery.kind).toBe("worktree");
      expect(recovery.relativePath).toBe("worktree");
      expect(recovery.baseCommit).toBe(f.baseCommit);
      expect(recovery.checksum).toMatch(/^[a-f0-9]{64}$/);
      expect(
        createHash("sha256")
          .update(readFileSync(path.join(recovery.path, "tracked")))
          .digest("hex"),
      ).toBe(
        recovery.files.find((file) => file.path === "tracked")?.checksum ?? "",
      );
      expect(existsSync(recovery.path)).toBeTrue();
      expect(verifyRecoveryCopy(stored).ok).toBeTrue();

      writeFileSync(path.join(recovery.path, "tracked"), "tampered");
      const invalid = verifyRecoveryCopy(stored);
      expect(invalid.ok).toBeFalse();
      expect(invalid.reasons.join(" ")).toContain("checksum");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);

  for (const phase of [
    "delivered",
    "cleanup-deferred",
    "cleaned",
    "failed",
  ] as const) {
    test(`reconciles a ${phase} manifest idempotently without false success or cleanup`, async () => {
      const base = tempRoot(`sf-host-loss-phase-${phase}-`);
      try {
        const f = runFixture(base);
        const manifest = readManifest(f.runRoot)!;
        manifest.phase = phase;
        if (phase === "cleaned" || phase === "failed") {
          manifest.outcome = {
            status: phase === "cleaned" ? "succeeded" : "failed",
            result: { baseCommit: f.baseCommit },
          };
        }
        rmSync(f.worktreePath, { recursive: true, force: true });
        if (phase === "delivered" || phase === "cleanup-deferred") {
          mkdirSync(path.join(f.runRoot, "tmp"), { recursive: true });
          writeFileSync(path.join(f.runRoot, "tmp", "unpersisted"), "keep me");
        }
        writeManifest(manifest);
        const fake = fakeDeliveryClient(f.runId, f.baseCommit, f.built);
        const nowMs = Date.parse("2026-12-18T12:00:00.000Z");
        const deps: ReconcileDeps = {
          runtimeRoot: f.runtimeRoot,
          runnerId: "fixture",
          client: fake.client,
          policy: DEFAULT_CLEANUP_POLICY,
          cleanupIntervalMs: 60_000,
          now: () => nowMs,
        };
        const state = {
          lastPeriodicCleanupAt: nowMs,
          lastPressureCleanupAt: nowMs,
        };
        const first = await reconcileRunner(deps, state);
        expect(first.complete).toBeTrue();
        const stored = readManifest(f.runRoot)!;
        expect(stored.synced).toBeTrue();
        const expectedStatus =
          phase === "cleaned" ? "succeeded" : "failed";
        expect(fake.state()).toBe(expectedStatus);
        expect(fake.statusPosts).toBe(1);
        if (phase === "delivered" || phase === "cleanup-deferred") {
          expect(stored.phase).toBe("failed");
          expect(stored.outcome?.status).toBe("failed");
          expect(stored.outcome?.result.reason).toBe("recovery");
          expect(stored.outcome?.result.recovery).toMatchObject({
            reason: "host-loss",
            missing: ["worktree"],
            worktreePreserved: false,
          });
          expect(stored.cleanup?.outcome).not.toBe("completed");
          const types = fake.events.map((event) => event.type);
          expect(types).toContain("host.lost");
          expect(types).toContain("recovery.preserved");
          expect(types).toContain("run.reconciled");
          expect(types).toContain("restoration.verified");
          expect(types).not.toContain("cleanup.completed");
        } else {
          expect(stored.phase).toBe(phase);
          expect(stored.outcome?.status).toBe(
            phase === "cleaned" ? "succeeded" : "failed",
          );
          expect(fake.events.map((event) => event.type)).not.toContain(
            "host.lost",
          );
          expect(fake.events.map((event) => event.type)).not.toContain(
            "cleanup.completed",
          );
        }
        const eventCount = fake.events.length;
        const snapshot = JSON.stringify(stored);
        const second = await reconcileRunner(deps, state);
        expect(second.complete).toBeTrue();
        expect(fake.statusPosts).toBe(1);
        expect(fake.events).toHaveLength(eventCount);
        expect(JSON.stringify(readManifest(f.runRoot))).toBe(snapshot);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    }, 20000);
  }

  test("Runner flow records a rejected restoration proof when no recovery copy exists", async () => {
    const base = tempRoot("sf-restoration-none-");
    try {
      const f = runFixture(base);
      stage(f.manifest, "verified", { ok: true });
      writeManifest(f.manifest);
      const fake = fakeDeliveryClient(f.runId, f.baseCommit, f.built);
      await finish(readManifest(f.runRoot)!, f.runtimeRoot, fake.client);
      expect(fake.state()).toBe("succeeded");
      const stored = readManifest(f.runRoot)!;
      expect(stored.outcome?.result.restoration).toMatchObject({
        status: "rejected",
        verified: false,
      });
      const proof = stored.outcome?.result.restoration as Record<string, any>;
      expect(proof.reasons).toContain("missing");
      const restorationEvents = fake.events.filter(
        (event) => event.type === "restoration.verified",
      );
      expect(restorationEvents.length).toBe(1);
      expect(restorationEvents[0]!.data).toMatchObject({
        status: "rejected",
        verified: false,
        expectedBaseCommit: f.baseCommit,
      });
      expect(restorationEvents[0]!.data.reasons).toContain("missing");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);

  test("manifest validation rejects recovery references outside the runtime recovery area", () => {
    const base = tempRoot("sf-recovery-validation-");
    try {
      const f = runFixture(base);
      const ownership = path.join(f.runRoot, "ownership.json");
      const raw = (patch: Record<string, unknown>) =>
        writeFileSync(
          ownership,
          `${JSON.stringify({ ...f.manifest, ...patch }, null, 2)}\n`,
        );
      const recovery = {
        path: path.join(base, "outside", "copy"),
        checksum: "a".repeat(64),
        reason: "preserved",
        kind: "worktree",
        relativePath: "worktree",
        baseCommit: f.baseCommit,
        files: [],
        createdAt: new Date().toISOString(),
      };
      for (const invalid of [
        recovery,
        { ...recovery, path: path.join(f.repo, "recovery") },
        { ...recovery, path: path.join(f.runtimeRoot, "recovery", f.runId, "..", "other") },
        { ...recovery, checksum: "not-a-checksum" },
        { ...recovery, relativePath: "../outside" },
        "recovery",
      ]) {
        raw({ recovery: invalid });
        expect(readManifest(f.runRoot)).toBeNull();
      }
      raw({ recovery: undefined });
      expect(readManifest(f.runRoot)).not.toBeNull();
      raw({ recovery: null });
      expect(readManifest(f.runRoot)?.recovery).toBeNull();
      expect(() =>
        writeManifest({
          ...f.manifest,
          recovery: recovery as never,
        }),
      ).toThrow("unsafe manifest recovery");

      const recoveryDir = path.join(
        f.runtimeRoot,
        "recovery",
        f.runId,
        "worktree",
      );
      const createdAt = new Date().toISOString();
      const nestedRecovery = {
        path: recoveryDir,
        checksum: "a".repeat(64),
        reason: "preserved",
        kind: "worktree" as const,
        relativePath: "worktree",
        baseCommit: f.baseCommit,
        files: [],
        createdAt,
      };
      const cleanupWith = (nested: unknown) => {
        const entry = {
          id: "worktree:worktree",
          kind: "worktree",
          path: f.worktreePath,
          outcome: "preserved",
          reasons: ["preserved"],
          freedBytes: 0,
          recovery: nested,
          recordedAt: createdAt,
        };
        return {
          outcome: "blocked",
          trigger: "run-end",
          evaluatedAt: createdAt,
          reasons: ["preserved"],
          freedBytes: 0,
          resources: [entry],
          removed: [],
          preserved: [entry],
          deferred: [],
          worktreeRemoved: false,
        };
      };
      raw({ cleanup: cleanupWith(nestedRecovery) });
      expect(readManifest(f.runRoot)).not.toBeNull();
      const invalidNested = [
        { ...nestedRecovery, path: path.join(base, "outside") },
        {
          ...nestedRecovery,
          path: path.join(f.runtimeRoot, "recovery", f.runId, "..", "other"),
        },
        { ...nestedRecovery, checksum: "not-a-checksum" },
        { ...nestedRecovery, relativePath: "../outside" },
        {
          path: recoveryDir,
          checksum: "a".repeat(64),
          reason: "preserved",
          files: [],
          createdAt,
        },
        { ...nestedRecovery, files: [{ path: "../escape", checksum: "a".repeat(64), bytes: 0 }] },
        {
          ...nestedRecovery,
          bundle: {
            path: path.join(base, "outside-bundle"),
            checksum: "a".repeat(64),
            bytes: 1,
          },
        },
      ];
      for (const nested of invalidNested) {
        raw({ cleanup: cleanupWith(nested) });
        expect(readManifest(f.runRoot)).toBeNull();
      }
      expect(() =>
        writeManifest({
          ...f.manifest,
          cleanup: cleanupWith(invalidNested[0]) as never,
        }),
      ).toThrow("unsafe manifest cleanup");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);

  test("a manifest whose worktree disappeared reconciles as host loss with distinct events and no false success", async () => {
    const base = tempRoot("sf-host-loss-manifest-");
    try {
      const f = runFixture(base);
      rmSync(f.worktreePath, { recursive: true, force: true });
      mkdirSync(path.join(f.runRoot, "tmp"), { recursive: true });
      writeFileSync(path.join(f.runRoot, "tmp", "unpersisted"), "keep me");
      const unknownDir = path.join(f.runtimeRoot, "runs", crypto.randomUUID());
      mkdirSync(unknownDir, { recursive: true });
      writeFileSync(path.join(unknownDir, "keep"), "unknown");

      const reportContent = "verified persisted report\n";
      const reportChecksum = createHash("sha256")
        .update(reportContent)
        .digest("hex");
      let state = "running";
      let statusPosts = 0;
      const events: Array<{ type: string; data: Record<string, unknown> }> = [];
      const client = {
        async get<T>(url: string): Promise<T> {
          if (url.includes("/context?")) {
            return {
              runId: f.runId,
              available: true,
              version: 1,
              checksum: f.built.checksum,
              content: f.built.content,
              context: f.built.context,
            } as T;
          }
          if (url === `/api/runs/${f.runId}`) {
            return {
              run: {
                assignedRunner: "fixture",
                status: state,
                result: { baseCommit: f.baseCommit },
              },
              artifacts: [
                {
                  id: crypto.randomUUID(),
                  runId: f.runId,
                  kind: "report",
                  path: "deliverable.md",
                  checksum: reportChecksum,
                  metadata: {},
                  createdAt: new Date().toISOString(),
                },
              ],
              events,
            } as T;
          }
          if (url.endsWith("/artifacts/report")) {
            return {
              content: reportContent,
              checksum: reportChecksum,
            } as T;
          }
          if (url.endsWith("/artifacts/run-summary")) {
            throw new RunnerClientError("GET", url, 404, "no verified content");
          }
          throw new Error(`unexpected get ${url}`);
        },
        async post<T>(url: string, body: any): Promise<T> {
          if (url.endsWith("/events")) {
            events.push({ type: body.type, data: body.data ?? {} });
            return undefined as T;
          }
          if (url.endsWith("/status")) {
            state = body.status;
            statusPosts += 1;
            return undefined as T;
          }
          throw new Error(`unexpected post ${url}`);
        },
      } as RunnerClient;
      const deps: ReconcileDeps = {
        runtimeRoot: f.runtimeRoot,
        runnerId: "fixture",
        client,
        policy: DEFAULT_CLEANUP_POLICY,
        cleanupIntervalMs: 60_000,
        now: () => Date.parse("2026-12-18T12:00:00.000Z"),
      };
      const first = await reconcileRunner(deps, createReconcileState());
      expect(first.complete).toBeTrue();
      expect(state).toBe("failed");
      expect(statusPosts).toBe(1);
      const stored = readManifest(f.runRoot)!;
      expect(stored.phase).toBe("failed");
      expect(stored.synced).toBeTrue();
      expect(stored.outcome?.status).toBe("failed");
      expect(stored.outcome?.error?.toLowerCase()).toContain("recovery");
      expect(stored.outcome?.result.reason).toBe("recovery");
      expect(stored.outcome?.result.recovery).toMatchObject({
        reason: "host-loss",
        missing: ["worktree"],
        manifestValid: true,
      });
      expect(stored.cleanup?.outcome).not.toBe("completed");
      expect(stored.recovery).toBeTruthy();
      expect(verifyRecoveryCopy(stored).ok).toBeTrue();
      expect(existsSync(path.join(unknownDir, "keep"))).toBeTrue();
      expect(readFileSync(path.join(unknownDir, "keep"), "utf8")).toBe(
        "unknown",
      );

      const types = events.map((event) => event.type);
      expect(types).toContain("host.lost");
      expect(types).toContain("recovery.preserved");
      expect(types).toContain("artifact.verified");
      expect(types).toContain("run.reconciled");
      const verified = events
        .filter((event) => event.type === "artifact.verified")
        .map((event) => event.data);
      expect(verified).toContainEqual(
        expect.objectContaining({
          kind: "report",
          verified: true,
          checksum: reportChecksum,
        }),
      );
      expect(verified).toContainEqual(
        expect.objectContaining({
          kind: "run-summary",
          verified: false,
          reason: "absent",
        }),
      );
      const eventCount = events.length;
      const snapshot = JSON.stringify(stored);

      const second = await reconcileRunner(deps, createReconcileState());
      expect(second.complete).toBeTrue();
      expect(statusPosts).toBe(1);
      expect(events).toHaveLength(eventCount);
      expect(JSON.stringify(readManifest(f.runRoot))).toBe(snapshot);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);

  test("reconciles an allocated manifest idempotently while leaving unknown runtime untouched", async () => {
    const base = tempRoot("sf-host-loss-allocated-");
    try {
      const repo = path.join(base, "repo");
      createGitRepo(repo, { tracked: "base" });
      const runtimeRoot = path.join(base, "runtime");
      const runId = crypto.randomUUID();
      const runRoot = path.join(runtimeRoot, "runs", runId);
      mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
      const built = buildContext(runId, "fixture", null);
      const contextRef = writeContextCopy(runRoot, built.content, {
        version: 1,
        checksum: built.checksum,
      });
      const manifest = writeManifest(
        baseManifest(runtimeRoot, runId, {
          runnerId: "fixture",
          projectId: "fixture",
          repoPath: repo,
          baseCommit: null,
          phase: "allocated",
          context: contextRef,
        }),
      );
      const unknownDir = path.join(runtimeRoot, "runs", crypto.randomUUID());
      mkdirSync(unknownDir, { recursive: true });
      writeFileSync(path.join(unknownDir, "keep"), "unknown");
      let state = "assigned";
      let statusPosts = 0;
      const events: Array<{ type: string; data: Record<string, unknown> }> = [];
      const client = {
        async get<T>(url: string): Promise<T> {
          if (url.includes("/context?")) {
            return {
              runId,
              available: true,
              version: 1,
              checksum: built.checksum,
              content: built.content,
              context: built.context,
            } as T;
          }
          if (url === `/api/runs/${runId}`) {
            return {
              run: {
                assignedRunner: "fixture",
                status: state,
                result: { baseCommit: null },
              },
              artifacts: [],
              events,
            } as T;
          }
          throw new Error(`unexpected get ${url}`);
        },
        async post<T>(url: string, body: any): Promise<T> {
          if (url.endsWith("/events")) {
            events.push({ type: body.type, data: body.data ?? {} });
            return undefined as T;
          }
          if (url.endsWith("/status")) {
            statusPosts += 1;
            state = body.status;
            return undefined as T;
          }
          throw new Error(`unexpected post ${url}`);
        },
      } as RunnerClient;
      const deps: ReconcileDeps = {
        runtimeRoot,
        runnerId: "fixture",
        client,
        policy: DEFAULT_CLEANUP_POLICY,
        cleanupIntervalMs: 60_000,
        now: () => Date.parse("2026-12-18T12:00:00.000Z"),
      };
      const first = await reconcileRunner(deps, createReconcileState());
      expect(first.complete).toBeTrue();
      expect(state).toBe("failed");
      expect(statusPosts).toBe(1);
      const stored = readManifest(runRoot)!;
      expect(stored.phase).toBe("failed");
      expect(stored.synced).toBeTrue();
      expect(stored.outcome?.status).toBe("failed");
      expect(stored.cleanup?.outcome).not.toBe("completed");
      expect(existsSync(path.join(unknownDir, "keep"))).toBeTrue();
      const eventCount = events.length;
      const snapshot = JSON.stringify(stored);
      const second = await reconcileRunner(deps, createReconcileState());
      expect(second.complete).toBeTrue();
      expect(statusPosts).toBe(1);
      expect(events).toHaveLength(eventCount);
      expect(JSON.stringify(readManifest(runRoot))).toBe(snapshot);
      expect(existsSync(path.join(unknownDir, "keep"))).toBeTrue();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);

  test("a returning Runner reconciles an active Run whose runtime disappeared without false success", async () => {
    const base = tempRoot("sf-host-loss-missing-");
    try {
      const runtimeRoot = path.join(base, "runtime");
      const repo = path.join(base, "repo");
      mkdirSync(runtimeRoot, { recursive: true });
      mkdirSync(repo, { recursive: true });
      const runId = crypto.randomUUID();
      const runRoot = path.join(runtimeRoot, "runs", runId);
      let active = [
        {
          id: runId,
          status: "running",
          assignedRunner: "fixture",
          result: { baseCommit: "a".repeat(40) },
        },
      ];
      let statusPosts = 0;
      const events: Array<{ type: string; data: Record<string, unknown> }> = [];
      const client = {
        async get<T>(url: string): Promise<T> {
          if (url.startsWith("/api/runs?assignedRunner=")) {
            return active as unknown as T;
          }
          if (url === `/api/runs/${runId}`) {
            return {
              run: active[0] ?? {
                id: runId,
                status: "failed",
                assignedRunner: "fixture",
              },
              artifacts: [],
              events,
            } as T;
          }
          throw new Error(`unexpected get ${url}`);
        },
        async post<T>(url: string, body: any): Promise<T> {
          if (url.endsWith("/events")) {
            events.push({ type: body.type, data: body.data ?? {} });
            return undefined as T;
          }
          if (url.endsWith("/status")) {
            statusPosts += 1;
            active = [];
            expect(body.status).toBe("failed");
            expect(body.error.toLowerCase()).toContain("recovery");
            expect(body.result.reason).toBe("recovery");
            expect(body.result.recovery).toMatchObject({
              reason: "host-loss",
              manifestValid: false,
              runtimeAvailable: false,
              worktreePreserved: false,
            });
            expect(body.result.recovery.missing).toContain("manifest");
            expect(body.result.recovery.missing).toContain("runtime");
            expect(body.result.cleanup).toBeUndefined();
            return undefined as T;
          }
          throw new Error(`unexpected post ${url}`);
        },
      } as RunnerClient;

      const result = await reconcileHostLoss({
        runtimeRoot,
        runnerId: "fixture",
        client,
      });
      expect(result.reconciled).toEqual([runId]);
      expect(result.preserved).toEqual([]);
      expect(statusPosts).toBe(1);
      expect(existsSync(runRoot)).toBeFalse();
      expect(existsSync(path.join(runtimeRoot, "recovery", runId))).toBeFalse();
      const types = events.map((event) => event.type);
      expect(types).toContain("host.lost");
      expect(types).toContain("recovery.preserved");
      expect(types).toContain("artifact.verified");
      expect(types).toContain("run.reconciled");
      expect(events.filter((event) => event.type === "artifact.verified")).toHaveLength(2);
      for (const event of events.filter(
        (event) => event.type === "artifact.verified",
      )) {
        expect(event.data).toMatchObject({ verified: false, reason: "absent" });
      }
      const eventCount = events.length;
      const again = await reconcileHostLoss({
        runtimeRoot,
        runnerId: "fixture",
        client,
      });
      expect(again.reconciled).toEqual([]);
      expect(statusPosts).toBe(1);
      expect(events).toHaveLength(eventCount);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);

  test("a fresh assigned Run without runtime is left for execution", async () => {
    const base = tempRoot("sf-host-loss-assigned-");
    try {
      const runtimeRoot = path.join(base, "runtime");
      mkdirSync(runtimeRoot, { recursive: true });
      const runId = crypto.randomUUID();
      let posts = 0;
      const client = {
        async get<T>(url: string): Promise<T> {
          if (url.startsWith("/api/runs?assignedRunner=")) {
            return [
              {
                id: runId,
                status: "assigned",
                assignedRunner: "fixture",
                result: null,
              },
            ] as unknown as T;
          }
          throw new Error(`unexpected get ${url}`);
        },
        async post<T>(): Promise<T> {
          posts += 1;
          return undefined as T;
        },
      } as RunnerClient;
      const result = await reconcileHostLoss({
        runtimeRoot,
        runnerId: "fixture",
        client,
      });
      expect(result).toEqual({ reconciled: [], preserved: [] });
      expect(posts).toBe(0);
      expect(existsSync(path.join(runtimeRoot, "runs", runId))).toBeFalse();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);

  test("an invalid manifest is preserved to recovery without touching unknown runtime and reconciles idempotently", async () => {
    const base = tempRoot("sf-host-loss-invalid-");
    try {
      const runtimeRoot = path.join(base, "runtime");
      const repo = path.join(base, "repo");
      mkdirSync(runtimeRoot, { recursive: true });
      mkdirSync(repo, { recursive: true });
      const runId = crypto.randomUUID();
      const runRoot = path.join(runtimeRoot, "runs", runId);
      mkdirSync(path.join(runRoot, "worktree"), { recursive: true });
      writeFileSync(path.join(runRoot, "ownership.json"), "{broken");
      writeFileSync(path.join(runRoot, "worktree", "lost"), "unpersisted work");
      let failStatus = true;
      let statusPosts = 0;
      let active = [
        { id: runId, status: "running", assignedRunner: "fixture", result: null },
      ];
      const events: Array<{ type: string; data: Record<string, unknown> }> = [];
      const client = {
        async get<T>(url: string): Promise<T> {
          if (url.startsWith("/api/runs?assignedRunner=")) {
            return active as unknown as T;
          }
          if (url === `/api/runs/${runId}`) {
            return {
              run: active[0],
              artifacts: [],
              events,
            } as T;
          }
          throw new Error(`unexpected get ${url}`);
        },
        async post<T>(url: string, body: any): Promise<T> {
          if (url.endsWith("/events")) {
            events.push({ type: body.type, data: body.data ?? {} });
            return undefined as T;
          }
          if (url.endsWith("/status")) {
            if (failStatus) {
              failStatus = false;
              throw new Error("offline before status sync");
            }
            statusPosts += 1;
            active = [];
            expect(body.result.recovery).toMatchObject({
              reason: "host-loss",
              manifestValid: false,
              runtimeAvailable: true,
              worktreePreserved: true,
            });
            expect(body.result.recovery.missing).toEqual(["manifest"]);
            expect(body.result.recovery.reference.path).toBe(
              path.join(runtimeRoot, "recovery", runId, "runtime"),
            );
            expect(body.result.recovery.reference.checksum).toMatch(
              /^[a-f0-9]{64}$/,
            );
            expect(
              body.result.recovery.reference.path.startsWith(repo),
            ).toBeFalse();
            return undefined as T;
          }
          throw new Error(`unexpected post ${url}`);
        },
      } as RunnerClient;

      await expect(
        reconcileHostLoss({ runtimeRoot, runnerId: "fixture", client }),
      ).rejects.toThrow("offline");
      expect(readFileSync(path.join(runRoot, "ownership.json"), "utf8")).toBe(
        "{broken",
      );
      expect(readFileSync(path.join(runRoot, "worktree", "lost"), "utf8")).toBe(
        "unpersisted work",
      );
      const recoveryPath = path.join(runtimeRoot, "recovery", runId, "runtime");
      expect(
        readFileSync(path.join(recoveryPath, "worktree", "lost"), "utf8"),
      ).toBe("unpersisted work");
      expect(existsSync(path.join(recoveryPath, ".factory-recovery.json"))).toBeTrue();
      const eventCountAfterFailure = events.length;
      expect(events.map((event) => event.type)).toContain("recovery.preserved");

      const second = await reconcileHostLoss({
        runtimeRoot,
        runnerId: "fixture",
        client,
      });
      expect(second).toEqual({ reconciled: [runId], preserved: [runId] });
      expect(statusPosts).toBe(1);
      expect(events).toHaveLength(eventCountAfterFailure);
      expect(readFileSync(path.join(runRoot, "ownership.json"), "utf8")).toBe(
        "{broken",
      );
      expect(existsSync(path.join(runRoot, "worktree", "lost"))).toBeTrue();

      const inventory = scanInventory(runtimeRoot, new Date());
      expect(
        inventory.unknown.some(
          (resource) =>
            resource.path === runRoot &&
            (resource.reasons ?? []).join(" ").includes("manifest is invalid"),
        ),
      ).toBeTrue();
      expect(inventory.owned.every((resource) => resource.path !== runRoot)).toBeTrue();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);

  function unmanifestedClient(
    runId: string,
    active: Array<Record<string, unknown>>,
  ) {
    let statusBody: Record<string, any> | null = null;
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    const client = {
      async get<T>(url: string): Promise<T> {
        if (url.startsWith("/api/runs?assignedRunner=")) {
          return active as unknown as T;
        }
        if (url === `/api/runs/${runId}`) {
          return {
            run: active[0],
            artifacts: [],
            events,
          } as T;
        }
        throw new Error(`unexpected get ${url}`);
      },
      async post<T>(url: string, body: any): Promise<T> {
        if (url.endsWith("/events")) {
          events.push({ type: body.type, data: body.data ?? {} });
          return undefined as T;
        }
        if (url.endsWith("/status")) {
          statusBody = body;
          active.length = 0;
          return undefined as T;
        }
        throw new Error(`unexpected post ${url}`);
      },
    } as RunnerClient;
    return { client, events, status: () => statusBody };
  }

  test("unmanifested runtime preserves local commits in a checksummed bundle", async () => {
    const base = tempRoot("sf-host-loss-bundle-");
    try {
      const repo = path.join(base, "repo");
      createGitRepo(repo, { tracked: "base" });
      const runtimeRoot = path.join(base, "runtime");
      const runId = crypto.randomUUID();
      const runRoot = path.join(runtimeRoot, "runs", runId);
      mkdirSync(path.join(runRoot, "evidence"), { recursive: true });
      const worktreePath = path.join(runRoot, "worktree");
      const { baseCommit } = worktreeFixture(repo, "HEAD", worktreePath);
      writeFileSync(path.join(worktreePath, "tracked"), "committed local secret");
      execFileSync("git", ["-C", worktreePath, "add", "tracked"]);
      execFileSync("git", ["-C", worktreePath, "commit", "-qm", "local"]);
      const localHead = execFileSync(
        "git",
        ["-C", worktreePath, "rev-parse", "HEAD"],
        { encoding: "utf8" },
      ).trim();
      writeFileSync(path.join(runRoot, "ownership.json"), "{broken");
      const active = [
        {
          id: runId,
          status: "running",
          assignedRunner: "fixture",
          result: { baseCommit },
        },
      ];
      const fake = unmanifestedClient(runId, active);
      const result = await reconcileHostLoss({
        runtimeRoot,
        runnerId: "fixture",
        client: fake.client,
      });
      expect(result).toEqual({ reconciled: [runId], preserved: [runId] });
      const body = fake.status();
      expect(body).not.toBeNull();
      expect(body!.result.recovery.reference).toMatchObject({
        kind: "temp-dir",
        relativePath: "runtime",
        baseCommit,
      });
      const record = body!.result.recovery.reference;
      expect(record.bundle).toBeDefined();
      expect(record.bundle.head).toBe(localHead);
      expect(existsSync(record.bundle.path)).toBeTrue();
      expect(
        createHash("sha256").update(readFileSync(record.bundle.path)).digest("hex"),
      ).toBe(record.bundle.checksum);
      const clone = path.join(base, "reconstructed");
      mkdirSync(clone);
      execFileSync("git", ["init", "-q"], { cwd: clone });
      execFileSync("git", ["fetch", "-q", record.bundle.path, "HEAD"], {
        cwd: clone,
      });
      const reconstructedHead = execFileSync(
        "git",
        ["rev-parse", "FETCH_HEAD"],
        { cwd: clone, encoding: "utf8" },
      ).trim();
      expect(reconstructedHead).toBe(localHead);
      expect(
        execFileSync("git", ["show", `${reconstructedHead}:tracked`], {
          cwd: clone,
          encoding: "utf8",
        }),
      ).toBe("committed local secret");
      expect(
        readFileSync(
          path.join(record.path, "worktree", "tracked"),
          "utf8",
        ),
      ).toBe("committed local secret");
      expect(JSON.stringify(body)).not.toContain("committed local secret");
      expect(JSON.stringify(fake.events)).not.toContain("committed local secret");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);

  test("preservation failure is surfaced safely without leaking content or paths", async () => {
    const base = tempRoot("sf-host-loss-preserve-fail-");
    try {
      const runtimeRoot = path.join(base, "runtime");
      mkdirSync(runtimeRoot, { recursive: true });
      writeFileSync(path.join(runtimeRoot, "recovery"), "blocks recovery area");
      const runId = crypto.randomUUID();
      const runRoot = path.join(runtimeRoot, "runs", runId);
      mkdirSync(path.join(runRoot, "worktree"), { recursive: true });
      writeFileSync(path.join(runRoot, "ownership.json"), "{broken");
      writeFileSync(
        path.join(runRoot, "worktree", "lost"),
        "TOP_SECRET_LOST_CONTENT",
      );
      const active = [
        {
          id: runId,
          status: "running",
          assignedRunner: "fixture",
          result: null,
        },
      ];
      const fake = unmanifestedClient(runId, active);
      const result = await reconcileHostLoss({
        runtimeRoot,
        runnerId: "fixture",
        client: fake.client,
      });
      expect(result).toEqual({ reconciled: [runId], preserved: [] });
      const body = fake.status();
      expect(body).not.toBeNull();
      expect(body!.status).toBe("failed");
      expect(body!.result.reason).toBe("recovery");
      expect(body!.result.recovery).toMatchObject({
        reason: "host-loss",
        manifestValid: false,
        runtimeAvailable: true,
        preserved: [],
      });
      expect(body!.result.recovery.reference).toBeNull();
      expect(typeof body!.result.recovery.preservationFailure).toBe("string");
      expect(body!.result.recovery.preservationFailure.length).toBeGreaterThan(0);
      const serialized = JSON.stringify({ body, events: fake.events });
      expect(serialized).not.toContain("TOP_SECRET_LOST_CONTENT");
      expect(serialized).not.toContain(runtimeRoot);
      const types = fake.events.map((event) => event.type);
      expect(types).toContain("host.lost");
      expect(types).toContain("recovery.preserved");
      expect(types).toContain("run.reconciled");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 20000);
});
