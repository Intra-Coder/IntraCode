import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  realpathSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  openSync,
  closeSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  contextPathFor,
  readManifest,
  runProcessGroup,
  writeManifest,
  type RunManifest,
} from "./runtime";
import { finish, stage } from "./delivery";
import type { RunnerClient } from "./client";
import { readVerifiedContextCopy, writeContextCopy } from "./context";
import {
  authorize,
  eligibleModels,
  DEFAULT_CAPACITY_POLICY,
  evaluateCapacity,
  type SharedResourceReservation,
} from "@software-factory/core";
import { confirmPermitSharedResources } from "./permit";
import { buildContext } from "./test-helpers";
import { worktreeFixture } from "./test-fixtures";

test("policy rejects unknown limits, missing inventory, forbidden variants and unauthorized tasks", () => {
  const name = "opencode-go/deepseek-v4.1-flash";
  const policy = { autonomy: 0, allowedModels: [name + "#low"] };
  expect(eligibleModels("economy", [name], policy)).toHaveLength(1);
  expect(eligibleModels("standard", [name], policy)).toHaveLength(0);
  expect(eligibleModels("economy", [], policy)).toHaveLength(0);
  expect(
    eligibleModels("economy", [name], { ...policy, budget: 0 }),
  ).toHaveLength(0);
  expect(authorize("automated-review", policy, "dev")).toBeTruthy();
  expect(authorize("implement", { autonomy: 4 }, "dev")).toBeTruthy();
  expect(authorize("explore", policy, "main")).toBeTruthy();
  expect(authorize("explore", policy, "dev")).toBeNull();
});
test("runner requires confirmed active reservations for declared shared resources", () => {
  const now = new Date("2026-12-17T12:00:00.000Z");
  const reservation: SharedResourceReservation = {
    id: "reservation-1",
    resourceKey: "host:dev-host/port:5432",
    scope: "host",
    runId: "run-1",
    runnerId: "runner-1",
    state: "active",
    acquiredAt: "2026-12-17T11:59:00.000Z",
    expiresAt: "2026-12-17T12:01:00.000Z",
    version: 1,
    releasedAt: null,
    fencingToken: 1,
  };
  expect(
    confirmPermitSharedResources({
      runId: "run-1",
      sharedResources: [],
      reservations: [],
      now,
    }).confirmed,
  ).toBeTrue();
  const missing = confirmPermitSharedResources({
    runId: "run-1",
    sharedResources: ["host:dev-host/port:5432"],
    reservations: [],
    now,
  });
  expect(missing.confirmed).toBeFalse();
  expect(missing.missing).toEqual(["host:dev-host/port:5432"]);
  expect(
    confirmPermitSharedResources({
      runId: "run-1",
      sharedResources: ["host:dev-host/port:5432"],
      reservations: [reservation],
      now,
    }).confirmed,
  ).toBeTrue();
  expect(
    confirmPermitSharedResources({
      runId: "run-2",
      sharedResources: ["host:dev-host/port:5432"],
      reservations: [reservation],
      now,
    }).confirmed,
  ).toBeFalse();
  expect(
    confirmPermitSharedResources({
      runId: "run-1",
      sharedResources: ["host:dev-host/port:5432"],
      reservations: [{ ...reservation, state: "released" }],
      now,
    }).confirmed,
  ).toBeFalse();
  expect(
    confirmPermitSharedResources({
      runId: "run-1",
      sharedResources: ["host:dev-host/port:5432"],
      reservations: [
        { ...reservation, expiresAt: "2026-12-17T11:59:00.000Z" },
      ],
      now,
    }).confirmed,
  ).toBeFalse();
  // Runner clock ahead of the database: the server-computed remaining validity
  // wins over comparing `expiresAt` with the local clock.
  const runnerAhead = new Date("2026-12-17T12:05:00.000Z");
  expect(
    confirmPermitSharedResources({
      runId: "run-1",
      sharedResources: ["host:dev-host/port:5432"],
      reservations: [{ ...reservation, expiresInMs: 45_000 }],
      now: runnerAhead,
    }).confirmed,
  ).toBeTrue();
  expect(
    confirmPermitSharedResources({
      runId: "run-1",
      sharedResources: ["host:dev-host/port:5432"],
      reservations: [{ ...reservation, expiresInMs: 0 }],
      now,
    }).confirmed,
  ).toBeFalse();
  expect(
    confirmPermitSharedResources({
      runId: "run-1",
      sharedResources: ["host:dev-host/port:5432"],
      reservations: [
        { ...reservation, state: "expired", expiresInMs: 45_000 },
      ],
      now,
    }).confirmed,
  ).toBeFalse();
});
test("memory pressure blocks admission", () => {
  // Fixed measurements: the verdict must not depend on the host running this.
  const assessment = evaluateCapacity(
    {
      id: "local",
      name: "local",
      host: "test",
      kind: "personal",
      workspaceRoot: tmpdir(),
      activeRuns: 0,
      totalDiskMb: 100_000,
      freeDiskMb: 20_000,
      totalMemoryMb: 16_384,
      availableMemoryMb: 1500,
      swapUsedMb: 0,
      cpuCount: 8,
      load1: 0,
      load5: 0,
      load15: 0,
      measuredAt: new Date().toISOString(),
    },
    DEFAULT_CAPACITY_POLICY,
    { cpuCores: 0.1, memoryMb: 10, diskMb: 10 },
  );
  expect(assessment.allowed).toBeFalse();
  expect(assessment.stage).toBe("pressure");
});
test("timeout stops a disposable child", async () => {
  const root = mkdtempSync(join(tmpdir(), "sf-timeout-"));
  try {
    const result = await runProcessGroup({
      command: "sleep",
      args: ["10"],
      cwd: root,
      env: process.env,
      stdoutPath: join(root, "out"),
      stderrPath: join(root, "err"),
      timeoutMs: 100,
    });
    expect(result.timedOut).toBeTrue();
    expect(result.code).not.toBe(0);
  } finally {
    rmSync(root, { recursive: true });
  }
});
test("delivery finish marks an orchestrator-reconciled terminal run as synced without cleanup", async () => {
  for (const localOutcome of ["none", "mismatch"] as const) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-reconciled-")));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, stdio: "pipe" });
      git("init", "-q");
      git("config", "user.name", "IntraCode");
      git("config", "user.email", "test@example.invalid");
      writeFileSync(join(root, "tracked"), "base");
      git("add", ".");
      git("commit", "-qm", "fixture");
      const runId = crypto.randomUUID(),
        runRoot = join(root, "runs", runId),
        worktreePath = join(runRoot, "worktree");
      mkdirSync(join(runRoot, "evidence"), { recursive: true });
      const { baseCommit } = worktreeFixture(root, "HEAD", worktreePath);
      const m: RunManifest = writeManifest({
        version: 1,
        runnerId: "test",
        owner: "factory",
        runId,
        runRoot,
        worktreePath,
        repoPath: root,
        baseCommit,
        projectId: "test",
        phase: "running",
        process: null,
        artifacts: [],
        deliveryProof: null,
        createdAt: "",
        updatedAt: "",
      });
      stage(m, "verified", { ok: true });
      if (localOutcome === "mismatch") {
        m.outcome = {
          status: "failed",
          error: "local failure",
          result: { worktreePath, worktreePreserved: true },
        };
        writeManifest(m);
      }
      let writes = 0;
      const client = {
        async get() {
          return {
            run: {
              assignedRunner: "test",
              status: "blocked",
              result: { reason: "reservation-expired" },
            },
          };
        },
        async post(url: string) {
          if (url.endsWith("status")) writes++;
        },
      } as RunnerClient;
      await finish(readManifest(runRoot)!, root, client);
      expect(readManifest(runRoot)?.synced).toBeTrue();
      expect(writes).toBe(0);
      expect(existsSync(join(worktreePath, "tracked"))).toBeTrue();
    } finally {
      rmSync(root, { recursive: true });
    }
  }
}, 20000);

test("delivery finish adopts a terminal Orchestrator outcome without writing status, with or without shared resources", async () => {
  for (const scoped of [false, true]) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-terminal-scope-")));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, stdio: "pipe" });
      git("init", "-q");
      git("config", "user.name", "IntraCode");
      git("config", "user.email", "test@example.invalid");
      writeFileSync(join(root, "tracked"), "base");
      git("add", ".");
      git("commit", "-qm", "fixture");
      const runId = crypto.randomUUID(),
        runRoot = join(root, "runs", runId),
        worktreePath = join(runRoot, "worktree");
      mkdirSync(join(runRoot, "evidence"), { recursive: true });
      const { baseCommit } = worktreeFixture(root, "HEAD", worktreePath);
      const m: RunManifest = writeManifest({
        version: 1,
        runnerId: "test",
        owner: "factory",
        runId,
        runRoot,
        worktreePath,
        repoPath: root,
        baseCommit,
        projectId: "test",
        phase: "running",
        process: null,
        artifacts: [],
        deliveryProof: null,
        createdAt: "",
        updatedAt: "",
      });
      stage(m, "verified", { ok: true });
      m.outcome = {
        status: "failed",
        error: "local failure",
        result: { worktreePath, worktreePreserved: true },
      };
      writeManifest(m);
      let writes = 0;
      const client = {
        async get() {
          return {
            run: {
              assignedRunner: "test",
              status: "cancelled",
              requirements: scoped
                ? { sharedResources: ["project:test/resource:1"] }
                : { sharedResources: [] },
              result: {},
            },
          };
        },
        async post(url: string) {
          if (url.endsWith("status")) writes++;
        },
      } as RunnerClient;
      await finish(readManifest(runRoot)!, root, client);
      expect(writes).toBe(0);
      expect(existsSync(join(worktreePath, "tracked"))).toBeTrue();
      // The Orchestrator is the persistent authority (ADR 0011): its terminal
      // outcome replaces the divergent local one and the work stays preserved.
      const adopted = readManifest(runRoot)!;
      expect(adopted.synced).toBeTrue();
      expect(adopted.outcome?.status).toBe("cancelled");
      expect(adopted.phase).toBe("failed");
      expect(adopted.contextFailure?.reason).toBe("orchestrator-cancelled");
    } finally {
      rmSync(root, { recursive: true });
    }
  }
}, 20000);

test("delivery finish completes deferred cleanup after a shared-resource run is reconciled", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-deferred-")));
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, stdio: "pipe" });
    git("init", "-q");
    git("config", "user.name", "IntraCode");
    git("config", "user.email", "test@example.invalid");
    writeFileSync(join(root, "tracked"), "base");
    git("add", ".");
    git("commit", "-qm", "fixture");
    const runId = crypto.randomUUID(),
      runRoot = join(root, "runs", runId),
      worktreePath = join(runRoot, "worktree");
    mkdirSync(join(runRoot, "evidence"), { recursive: true });
    const { baseCommit } = worktreeFixture(root, "HEAD", worktreePath);
    const built = buildContext(runId, "test", baseCommit);
    const contextRef = writeContextCopy(runRoot, built.content, {
      version: 1,
      checksum: built.checksum,
    });
    const m: RunManifest = writeManifest({
      version: 1,
      runnerId: "test",
      owner: "factory",
      runId,
      runRoot,
      worktreePath,
      repoPath: root,
      baseCommit,
      projectId: "test",
      phase: "running",
      process: null,
      artifacts: [],
      deliveryProof: null,
      context: contextRef,
      contextFacts: {
        baseRef: "refs/remotes/origin/dev",
        task: "explore",
        ticketRef: "TICKET-1",
        prompt: "read",
      },
      createdAt: "",
      updatedAt: "",
    });
    stage(m, "verified", { ok: true });
    let remote: Record<string, unknown> = {
      assignedRunner: "test",
      status: "running",
      requirements: { sharedResources: ["project:test/resource:1"] },
      result: { baseCommit },
    };
    let writes = 0;
    const data = new Map<string, unknown>();
    const contextEnvelope = {
      runId,
      available: true,
      version: 1,
      checksum: built.checksum,
      content: built.content,
      context: built.context,
    };
    const client = {
      async get(url: string) {
        if (url.includes("/context?")) return contextEnvelope;
        return data.get(url) ?? { run: remote };
      },
      async post(url: string, body: any) {
        if (url.endsWith("artifacts")) data.set(url + "/" + body.kind, body);
        if (url.endsWith("status")) writes++;
      },
    } as RunnerClient;
    const tracked = join(worktreePath, "tracked");
    const fd = openSync(tracked, "r");
    try {
      // Delivery persisted, cleanup deferred by an active consumer.
      await finish(m, root, client);
      expect(readManifest(runRoot)?.phase).toBe("cleanup-deferred");
      // The reservation expires meanwhile and the Orchestrator reconciles.
      remote = {
        ...remote,
        status: "blocked",
        result: { reason: "reservation-expired" },
      };
      await finish(readManifest(runRoot)!, root, client);
      expect(readManifest(runRoot)?.synced).toBeUndefined();
      expect(existsSync(tracked)).toBeTrue();
    } finally {
      closeSync(fd);
    }
    await finish(readManifest(runRoot)!, root, client);
    expect(readManifest(runRoot)?.synced).toBeTrue();
    expect(readManifest(runRoot)?.phase).toBe("cleaned");
    expect(existsSync(worktreePath)).toBeFalse();
    expect(writes).toBe(0);
  } finally {
    rmSync(root, { recursive: true });
  }
}, 20000);

for (const scenario of [
  "busy",
  "dirty",
  "ignored",
  "commit",
  "corrupt",
  "lost-response",
]) {
  test(`delivery recovery: ${scenario}`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-delivery-")));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, stdio: "pipe" });
      git("init", "-q");
      git("config", "user.name", "IntraCode");
      git("config", "user.email", "test@example.invalid");
      writeFileSync(join(root, "tracked"), "base");
      writeFileSync(join(root, ".gitignore"), "ignored\n");
      git("add", ".");
      git("commit", "-qm", "fixture");
      const runId = crypto.randomUUID(),
        runRoot = join(root, "runs", runId),
        worktreePath = join(runRoot, "worktree");
      mkdirSync(join(runRoot, "evidence"), { recursive: true });
      const { baseCommit } = worktreeFixture(root, "HEAD", worktreePath);
      const built = buildContext(runId, "test", baseCommit);
      const contextRef = writeContextCopy(runRoot, built.content, {
        version: 1,
        checksum: built.checksum,
      });
      const m: RunManifest = writeManifest({
        version: 1,
        runnerId: "test",
        owner: "factory",
        runId,
        runRoot,
        worktreePath,
        repoPath: root,
        baseCommit,
        projectId: "test",
        phase: "running",
        process: null,
        artifacts: [],
        deliveryProof: null,
        context: contextRef,
        contextFacts: {
          baseRef: "refs/remotes/origin/dev",
          task: "explore",
          ticketRef: "TICKET-1",
          prompt: "read",
        },
        createdAt: "",
        updatedAt: "",
      });
      stage(m, "verified", { ok: true });
      let state = "running",
        writes = 0;
      const data = new Map<string, unknown>();
      const events: Array<{ type: string; data: Record<string, unknown> }> = [];
      const contextEnvelope = {
        runId,
        available: true,
        version: 1,
        checksum: built.checksum,
        content: built.content,
        context: built.context,
      };
      const client = {
        async get(url: string) {
          if (url.includes("/context?")) return contextEnvelope;
          return (
            data.get(url) ?? {
              run: {
                assignedRunner: "test",
                status: state,
                result: { baseCommit },
              },
            }
          );
        },
        async post(url: string, body: any) {
          if (url.endsWith("artifacts")) data.set(url + "/" + body.kind, body);
          if (url.endsWith("events")) events.push(body);
          if (url.endsWith("status")) {
            state = body.status;
            writes++;
            if (scenario === "lost-response") throw Error("offline");
          }
        },
      } as RunnerClient;
      const tracked = join(worktreePath, "tracked");
      if (scenario === "busy") {
        const fd = openSync(tracked, "r");
        try {
          await finish(m, root, client);
          expect(existsSync(tracked)).toBeTrue();
          expect(state).toBe("running");
          const deferred = readManifest(runRoot)!;
          expect(deferred.phase).toBe("cleanup-deferred");
          expect(deferred.cleanup?.outcome).toBe("deferred");
          expect(
            deferred.cleanup?.deferred
              .find((resource) => resource.kind === "worktree")
              ?.reasons.join(" "),
          ).toContain("active consumer");
          expect(events).toHaveLength(1);
          expect(events[0]!.type).toBe("cleanup.deferred");
        } finally {
          closeSync(fd);
        }
      }
      if (scenario === "corrupt") {
        writeFileSync(m.artifacts[0].path, "tampered");
        await expect(finish(m, root, client)).rejects.toThrow("corrupted");
        expect(existsSync(tracked)).toBeTrue();
        const corruptManifest = readManifest(runRoot)!;
        expect(corruptManifest.phase).toBe("cleanup-deferred");
        expect(corruptManifest.outcome?.status).toBe("blocked");
        expect(corruptManifest.synced).toBeTrue();
        expect(corruptManifest.cleanup?.outcome).toBe("blocked");
        expect(state).toBe("blocked");
        expect(writes).toBe(1);
        expect(events).toHaveLength(2);
        expect(events.map((event) => event.type)).toEqual(
          expect.arrayContaining(["cleanup.blocked", "restoration.verified"]),
        );
        const preserved = corruptManifest.cleanup?.preserved.find(
          (resource) => resource.kind === "worktree",
        );
        expect(preserved?.recovery).toBeDefined();
        expect(existsSync(preserved!.recovery!.path)).toBeTrue();
        expect(preserved!.recovery!.reason).toContain("corrupt");
        expect(preserved!.recovery!.checksum.length).toBeGreaterThan(0);
        return;
      }
      if (scenario === "dirty") writeFileSync(tracked, "only copy");
      if (scenario === "ignored")
        writeFileSync(join(worktreePath, "ignored"), "only copy");
      if (scenario === "commit")
        git("-C", worktreePath, "commit", "--allow-empty", "-qm", "local");
      if (scenario === "lost-response")
        await expect(finish(m, root, client)).rejects.toThrow("offline");
      await finish(readManifest(runRoot)!, root, client);
      expect(readManifest(runRoot)?.synced).toBeTrue();
      expect(writes).toBe(1);
      const retained = ["dirty", "ignored", "commit"].includes(scenario);
      expect(existsSync(tracked)).toBe(retained);
      expect(state).toBe(retained ? "blocked" : "succeeded");
      const stored = readManifest(runRoot)!;
      if (retained) {
        expect(stored.phase).toBe("cleanup-deferred");
        expect(stored.cleanup?.outcome).toBe("blocked");
        const preserved = stored.cleanup?.preserved.find(
          (resource) => resource.kind === "worktree",
        );
        expect(preserved?.recovery).toBeDefined();
        const recovery = preserved!.recovery!;
        expect(existsSync(recovery.path)).toBeTrue();
        expect(recovery.reason).toContain("unpersisted changes");
        expect(recovery.checksum.length).toBeGreaterThan(0);
        if (scenario === "dirty") {
          expect(
            recovery.files.find((file) => file.path === "tracked")?.checksum,
          ).toBe(
            createHash("sha256").update("only copy").digest("hex"),
          );
        }
        if (scenario === "ignored") {
          expect(
            recovery.files.find((file) => file.path === "ignored")?.checksum,
          ).toBe(
            createHash("sha256").update("only copy").digest("hex"),
          );
        }
        if (scenario === "commit") {
          const head = execFileSync("git", ["-C", worktreePath, "rev-parse", "HEAD"], {
            encoding: "utf8",
          }).trim();
          expect(recovery.head).toBe(head);
          expect(head).not.toBe(baseCommit);
        }
        expect(events).toHaveLength(2);
        expect(events.map((event) => event.type)).toEqual(
          expect.arrayContaining(["cleanup.blocked", "restoration.verified"]),
        );
        expect(
          (stored.outcome?.result.cleanup as typeof stored.cleanup)?.resources,
        ).toEqual(stored.cleanup!.resources);
        await finish(readManifest(runRoot)!, root, client);
        expect(writes).toBe(1);
        expect(events).toHaveLength(2);
      }
      if (scenario === "lost-response") {
        expect(stored.cleanup?.outcome).toBe("completed");
        expect(events).toHaveLength(2);
        expect(events.map((event) => event.type)).toEqual(
          expect.arrayContaining(["cleanup.completed", "restoration.verified"]),
        );
      }
      if (scenario === "busy") {
        expect(stored.cleanup?.outcome).toBe("completed");
        expect(events.map((event) => event.type)).toEqual(
          expect.arrayContaining([
            "cleanup.deferred",
            "cleanup.completed",
            "restoration.verified",
          ]),
        );
        expect(events).toHaveLength(3);
      }
      expect(existsSync(contextPathFor(runRoot))).toBeTrue();
      const copy = readVerifiedContextCopy(
        runRoot,
        { version: 1, checksum: built.checksum },
        { runId, projectId: "test", baseCommit },
      );
      expect(copy.ok).toBeTrue();
    } finally {
      rmSync(root, { recursive: true });
    }
  }, 20000);
}

for (const scenario of [
  "legacy-manifest",
  "missing-copy",
  "corrupt-copy",
  "divergent",
  "unknown-version",
  "orchestrator-corrupt",
] as const) {
  test(`context gates delivery success and cleanup: ${scenario}`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-context-gate-")));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, stdio: "pipe" });
      git("init", "-q");
      git("config", "user.name", "IntraCode");
      git("config", "user.email", "test@example.invalid");
      writeFileSync(join(root, "tracked"), "base");
      git("add", ".");
      git("commit", "-qm", "fixture");
      const runId = crypto.randomUUID(),
        runRoot = join(root, "runs", runId),
        worktreePath = join(runRoot, "worktree");
      mkdirSync(join(runRoot, "evidence"), { recursive: true });
      const { baseCommit } = worktreeFixture(root, "HEAD", worktreePath);
      const built = buildContext(runId, "test", baseCommit);
      const different = buildContext(runId, "test", baseCommit, "other");
      let contextRef:
        | RunManifest["context"]
        | undefined = undefined;
      if (scenario !== "legacy-manifest") {
        contextRef = writeContextCopy(runRoot, built.content, {
          version: 1,
          checksum: built.checksum,
        });
      }
      if (scenario === "unknown-version") {
        contextRef = { ...contextRef!, version: 2 };
      }
      if (scenario === "missing-copy" && contextRef) {
        unlinkSync(contextRef.path);
      }
      if (scenario === "corrupt-copy" && contextRef) {
        writeFileSync(contextRef.path, built.content + "tampered", {
          mode: 0o600,
        });
      }
      const m: RunManifest = writeManifest({
        version: 1,
        runnerId: "test",
        owner: "factory",
        runId,
        runRoot,
        worktreePath,
        repoPath: root,
        baseCommit,
        projectId: "test",
        phase: "running",
        process: null,
        artifacts: [],
        deliveryProof: null,
        contextFacts: {
          baseRef: "refs/remotes/origin/dev",
          task: "explore",
          ticketRef: "TICKET-1",
          prompt: "read",
        },
        ...(contextRef !== undefined ? { context: contextRef } : {}),
        createdAt: "",
        updatedAt: "",
      });
      stage(m, "verified", { ok: true });
      let state = "running",
        writes = 0;
      const artifactPosts = { count: 0 };
      const data = new Map<string, unknown>();
      const client = {
        async get(url: string) {
          if (url.includes("/context?")) {
            if (scenario === "orchestrator-corrupt")
              return {
                runId,
                available: false,
                reason: "corrupt",
              };
            if (scenario === "divergent")
              return {
                runId,
                available: true,
                version: 1,
                checksum: different.checksum,
                content: different.content,
                context: different.context,
              };
            return {
              runId,
              available: true,
              version: 1,
              checksum: built.checksum,
              content: built.content,
              context: built.context,
            };
          }
          return (
            data.get(url) ?? {
              run: {
                assignedRunner: "test",
                status: state,
                result: { baseCommit },
              },
            }
          );
        },
        async post(url: string, body: any) {
          if (url.endsWith("artifacts")) {
            artifactPosts.count++;
            data.set(url + "/" + body.kind, body);
          }
          if (url.endsWith("status")) {
            state = body.status;
            writes++;
          }
        },
      } as RunnerClient;

      await finish(m, root, client);
      const manifest = readManifest(runRoot)!;
      expect(manifest.synced).toBeTrue();
      expect(manifest.outcome?.status).toBe("failed");
      expect(manifest.phase).toBe("failed");
      const expectedReason = {
        "legacy-manifest": "missing",
        "missing-copy": "missing",
        "corrupt-copy": "corrupt",
        divergent: "divergent",
        "unknown-version": "unsupported-version",
        "orchestrator-corrupt": "corrupt",
      }[scenario];
      expect(manifest.outcome?.error).toContain(`context ${expectedReason}`);
      expect(manifest.outcome?.result.contextReason).toBe(expectedReason);
      expect(state).toBe("failed");
      expect(writes).toBe(1);
      expect(artifactPosts.count).toBe(0);
      expect(existsSync(worktreePath)).toBeTrue();
      expect(existsSync(join(worktreePath, "tracked"))).toBeTrue();
      if (scenario === "missing-copy") {
        expect(existsSync(contextPathFor(runRoot))).toBeFalse();
      } else if (scenario === "corrupt-copy") {
        expect(readFileSync(contextPathFor(runRoot), "utf8")).toBe(
          built.content + "tampered",
        );
      } else if (scenario !== "legacy-manifest") {
        expect(readFileSync(contextPathFor(runRoot), "utf8")).toBe(
          built.content,
        );
      }
      await finish(manifest, root, client);
      expect(writes).toBe(1);
    } finally {
      rmSync(root, { recursive: true });
    }
  }, 20000);
}
