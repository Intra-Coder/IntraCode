import { describe, expect, test } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RunnerClient } from "./client";
import { writeContextCopy } from "./context";
import { cleanupRunResources } from "./cleanup";
import { finish, stage } from "./delivery";
import {
  attachRunContext,
  databaseEntry,
  fakeDatabaseAdapter,
  fakeRunnerClient,
  processPathEntry,
  waitFor,
  waitForIdentity, worktreeFixture } from "./test-fixtures";
import {
  captureProcessIdentity,
  pathResource,
  processAlive,
  processGroupAlive,
  processMatches,
  processResource,
  readManifest,
  writeManifest,
  type RunManifest,
} from "./runtime";
import { buildContext } from "./test-helpers";

function fixture() {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "sf-cleanup-")));
  const repo = path.join(base, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "IntraCode");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(path.join(repo, "tracked"), "base");
  writeFileSync(path.join(repo, ".gitignore"), "ignored\n");
  git("add", ".");
  git("commit", "-qm", "fixture");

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
  const createdAt = new Date().toISOString();
  const m: RunManifest = writeManifest(attachRunContext({
    version: 1,
    runnerId: "test",
    owner: "factory",
    runId,
    projectId: "test",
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
  mkdirSync(path.join(runRoot, "tmp"));
  mkdirSync(path.join(runRoot, "cache", "vitest"), { recursive: true });
  writeFileSync(path.join(runRoot, "cache", "vitest", "data"), "1234567");
  return {
    base,
    repo,
    runtimeRoot,
    runId,
    runRoot,
    worktreePath,
    baseCommit,
    manifest: m,
  };
}

describe("idempotent resource cleanup", () => {
  test("removes owned worktree, temp-dir and cache and records one outcome everywhere", async () => {
    const f = fixture();
    try {
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      // The fake GET artifact endpoint returns the stored content/checksum.
      await finish(f.manifest, f.runtimeRoot, fake.client);

      expect(fake.state.status).toBe("succeeded");
      expect(existsSync(f.worktreePath)).toBeFalse();
      expect(existsSync(path.join(f.runRoot, "tmp"))).toBeFalse();
      expect(existsSync(path.join(f.runRoot, "cache", "vitest"))).toBeFalse();

      const stored = readManifest(f.runRoot)!;
      expect(stored.cleanup?.outcome).toBe("completed");
      expect(stored.cleanup?.resources).toHaveLength(3);
      expect(
        stored.cleanup?.resources.every((r) => r.outcome === "removed"),
      ).toBeTrue();
      expect(stored.cleanup?.removed).toHaveLength(3);
      expect(stored.cleanup?.freedBytes).toBeGreaterThan(0);
      expect(stored.cleanup?.reasons.length).toBeGreaterThan(0);
      expect(stored.cleanup?.worktreeRemoved).toBeTrue();

      const outcome = fake.postedOutcome as {
        status: string;
        result: { cleanup: unknown };
      };
      expect(outcome.status).toBe("succeeded");
      expect(outcome.result.cleanup).toEqual(stored.cleanup);
      expect(fake.statusPosts).toBe(1);
      expect(fake.events.map((event) => event.type)).toEqual(
        expect.arrayContaining(["cleanup.completed", "restoration.verified"]),
      );
      expect(fake.events).toHaveLength(2);
      const cleanupEvent = fake.events.find(
        (event) => event.type === "cleanup.completed",
      );
      expect(cleanupEvent?.data.cleanup).toEqual(stored.cleanup);

      const repeated = await cleanupRunResources(
        stored,
        f.runtimeRoot,
        stored.deliveryProof!,
      );
      expect(repeated).toEqual(stored.cleanup!);
      expect(existsSync(f.worktreePath)).toBeFalse();

      await finish(stored, f.runtimeRoot, fake.client);
      expect(fake.statusPosts).toBe(1);
      expect(fake.events).toHaveLength(2);
      const unchanged = readManifest(f.runRoot)!;
      expect(unchanged.cleanup).toEqual(stored.cleanup);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("preserves dirty worktree in recovery outside the checkout with checksum and reason", async () => {
    const f = fixture();
    try {
      const tracked = path.join(f.worktreePath, "tracked");
      writeFileSync(tracked, "only copy");
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client);

      expect(fake.state.status).toBe("blocked");
      expect(existsSync(tracked)).toBeTrue();
      const stored = readManifest(f.runRoot)!;
      expect(stored.phase).toBe("cleanup-deferred");
      expect(stored.cleanup?.outcome).toBe("blocked");
      expect(stored.cleanup?.preserved).toHaveLength(1);
      const preserved = stored.cleanup!.preserved[0]!;
      expect(preserved.kind).toBe("worktree");
      expect(preserved.recovery).toBeDefined();
      const recovery = preserved.recovery!;
      expect(recovery.path).not.toContain(`${f.repo}${path.sep}`);
      expect(existsSync(recovery.path)).toBeTrue();
      const recovered = path.join(recovery.path, "tracked");
      expect(readFileSync(recovered, "utf8")).toBe("only copy");
      const trackedFile = recovery.files.find((file) => file.path === "tracked");
      expect(trackedFile?.checksum).toBe(
        createHash("sha256").update("only copy").digest("hex"),
      );
      expect(recovery.reason).toContain("unpersisted changes");
      expect(fake.events).toHaveLength(2);
      expect(fake.events.map((event) => event.type)).toEqual(
        expect.arrayContaining(["cleanup.blocked", "restoration.verified"]),
      );
      expect(stored.outcome?.status).toBe("blocked");
      expect(
        (stored.outcome?.result.cleanup as typeof stored.cleanup)?.resources,
      ).toEqual(stored.cleanup!.resources);

      const eventCount = fake.events.length;
      const filesBefore = readFileSync(recovered, "utf8");
      await finish(readManifest(f.runRoot)!, f.runtimeRoot, fake.client);
      expect(fake.events).toHaveLength(eventCount);
      expect(fake.statusPosts).toBe(1);
      expect(readFileSync(recovered, "utf8")).toBe(filesBefore);
      expect(readManifest(f.runRoot)?.cleanup).toEqual(stored.cleanup);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("preserves unpersisted temp-dir contents in recovery and blocks completion", async () => {
    const f = fixture();
    try {
      const scratch = path.join(f.runRoot, "tmp", "scratch.txt");
      writeFileSync(scratch, "unpersisted scratch");
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client);

      expect(fake.state.status).toBe("blocked");
      expect(existsSync(scratch)).toBeTrue();
      expect(existsSync(f.worktreePath)).toBeFalse();
      const stored = readManifest(f.runRoot)!;
      expect(stored.phase).toBe("cleanup-deferred");
      expect(stored.cleanup?.outcome).toBe("blocked");
      const preserved = stored.cleanup?.preserved.find(
        (resource) => resource.kind === "temp-dir",
      );
      expect(preserved).toBeDefined();
      const recovery = preserved!.recovery!;
      expect(existsSync(recovery.path)).toBeTrue();
      const recovered = path.join(recovery.path, "scratch.txt");
      expect(readFileSync(recovered, "utf8")).toBe("unpersisted scratch");
      expect(
        recovery.files.find((file) => file.path === "scratch.txt")?.checksum,
      ).toBe(
        createHash("sha256").update("unpersisted scratch").digest("hex"),
      );
      expect(preserved!.reasons.join(" ")).toContain("unpersisted");
      expect(stored.cleanup?.worktreeRemoved).toBeTrue();
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("active consumer defers resource removal until the consumer closes", async () => {
    const f = fixture();
    try {
      const cache = path.join(f.runRoot, "cache", "vitest");
      const data = path.join(cache, "data");
      const fd = openSync(data, "r");
      try {
        stage(f.manifest, "verified", { ok: true });
        const fake = fakeRunnerClient(f.baseCommit);
        await finish(f.manifest, f.runtimeRoot, fake.client);
        expect(fake.state.status).toBe("running");
        expect(existsSync(cache)).toBeTrue();
        const deferredManifest = readManifest(f.runRoot)!;
        expect(deferredManifest.phase).toBe("cleanup-deferred");
        expect(deferredManifest.cleanup?.outcome).toBe("deferred");
        const deferred = deferredManifest.cleanup?.deferred.find(
          (resource) => resource.kind === "cache",
        );
        expect(deferred?.reasons.join(" ")).toContain("active consumer");
        expect(fake.events).toHaveLength(1);
        expect(fake.events[0].type).toBe("cleanup.deferred");

        closeSync(fd);
        await finish(readManifest(f.runRoot)!, f.runtimeRoot, fake.client);
        expect(fake.state.status).toBe("succeeded");
        expect(existsSync(cache)).toBeFalse();
        const stored = readManifest(f.runRoot)!;
        expect(stored.cleanup?.outcome).toBe("completed");
        expect(stored.cleanup?.removed.map((r) => r.kind).sort()).toEqual([
          "cache",
          "temp-dir",
          "worktree",
        ]);
        expect(stored.cleanup?.deferred).toEqual([]);
        expect(
          fake.events.filter((event) => event.type === "cleanup.completed"),
        ).toHaveLength(1);
        expect(
          fake.events.filter((event) => event.type === "cleanup.deferred"),
        ).toHaveLength(1);
      } finally {
        try {
          closeSync(fd);
        } catch {
          // Already closed after the successful retry.
        }
      }
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("symlink or outside-root resource is deferred and never removed", async () => {
    const f = fixture();
    try {
      const outside = path.join(f.base, "outside");
      mkdirSync(outside);
      writeFileSync(path.join(outside, "keep"), "safe");
      const real = path.join(f.runRoot, "real-cache");
      mkdirSync(real);
      writeFileSync(path.join(real, "data"), "cache");
      const link = path.join(f.runRoot, "cache-link");
      symlinkSync(real, link);
      f.manifest.resources!.push(
        {
          kind: "cache",
          path: link,
          proof: { type: "run-path", runId: f.runId, relativePath: "cache-link" },
          createdAt: new Date().toISOString(),
        },
        {
          kind: "temp-dir",
          path: outside,
          proof: { type: "run-path", runId: f.runId, relativePath: "../outside" },
          createdAt: new Date().toISOString(),
        },
      );
      writeManifest(f.manifest);
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client);
      expect(fake.state.status).toBe("running");
      expect(existsSync(link)).toBeTrue();
      expect(existsSync(real)).toBeTrue();
      expect(existsSync(path.join(outside, "keep"))).toBeTrue();
      const stored = readManifest(f.runRoot)!;
      expect(stored.cleanup?.outcome).toBe("deferred");
      expect(
        stored.cleanup?.deferred.some((resource) =>
          resource.reasons.join(" ").includes("symlink"),
        ),
      ).toBeTrue();
      expect(
        stored.cleanup?.deferred.some((resource) =>
          resource.reasons.join(" ").includes("outside"),
        ),
      ).toBeTrue();
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("terminates verified child process group only after persisted delivery", async () => {
    const f = fixture();
    let child: ReturnType<typeof spawn> | undefined;
    try {
      const pidFile = path.join(f.base, "child.pid");
      child = spawn(
        "sh",
        ["-c", `sleep 30 & echo $! > ${JSON.stringify(pidFile)}; wait`],
        { detached: true, stdio: "ignore" },
      );
      const identity = await waitForIdentity(child.pid!);
      const childPid = await waitFor(async () => {
        if (!existsSync(pidFile)) return null;
        const raw = readFileSync(pidFile, "utf8").trim();
        return raw ? Number(raw) : null;
      });
      expect(processAlive(childPid)).toBeTrue();
      f.manifest.resources = [processResource(identity)];
      writeManifest(f.manifest);
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client);
      expect(fake.state.status).toBe("succeeded");
      expect(processAlive(identity.pid)).toBeFalse();
      expect(processAlive(childPid)).toBeFalse();
      expect(processGroupAlive(identity.pgid)).toBeFalse();
      const stored = readManifest(f.runRoot)!;
      const outcome = stored.cleanup?.resources.find(
        (resource) => resource.kind === "process",
      );
      expect(outcome?.outcome).toBe("removed");
      expect(outcome?.reasons.join(" ")).toContain("terminated");
      expect(stored.cleanup?.outcome).toBe("completed");
    } finally {
      if (child?.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Already terminated by cleanup.
        }
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("identity divergence or reused PID is never terminated", async () => {
    const f = fixture();
    let child: ReturnType<typeof spawn> | undefined;
    try {
      child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      const identity = await waitForIdentity(child.pid!);
      f.manifest.resources = [
        processResource({ ...identity, startedAt: `${identity.startedAt} stale` }),
      ];
      writeManifest(f.manifest);
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client);
      expect(fake.state.status).toBe("running");
      expect(processAlive(identity.pid)).toBeTrue();
      expect(processMatches(identity)).toBeTrue();
      const stored = readManifest(f.runRoot)!;
      expect(stored.phase).toBe("cleanup-deferred");
      expect(stored.cleanup?.outcome).toBe("deferred");
      const outcome = stored.cleanup?.deferred.find(
        (resource) => resource.kind === "process",
      );
      expect(outcome?.reasons.join(" ")).toContain("identity");
      expect(outcome?.reasons.join(" ")).toContain("diverged");
      expect(fake.postedOutcome).toBeNull();
    } finally {
      if (child?.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Already exited.
        }
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("already absent process is a successful idempotent no-op", async () => {
    const f = fixture();
    try {
      const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      const identity = await waitForIdentity(child.pid!);
      // Killed only now: one that ends between two readings never has an identity.
      child.kill();
      await waitFor(async () => {
        if (!processAlive(identity.pid) && !processGroupAlive(identity.pgid))
          return true;
        return null;
      });
      f.manifest.resources = [processResource(identity)];
      writeManifest(f.manifest);
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client);
      expect(fake.state.status).toBe("succeeded");
      const stored = readManifest(f.runRoot)!;
      expect(stored.cleanup?.outcome).toBe("completed");
      const outcome = stored.cleanup?.resources.find(
        (resource) => resource.kind === "process",
      );
      expect(outcome?.outcome).toBe("absent");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);
});

describe("database cleanup", () => {
  test("removes Run-owned database with verified PostgreSQL marker and zero connections", async () => {
    const f = fixture();
    try {
      const database = "exemplo_test_not_a_prefix_proof";
      const marker = `run:${f.runId}`;
      f.manifest.resources!.push(
        databaseEntry(f.runId, database, "postgres-marker", marker),
      );
      writeManifest(f.manifest);
      const db = fakeDatabaseAdapter({
        [database]: { marker, owner: "factory", activeConnections: 0 },
      });
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client, db.adapter);

      expect(fake.state.status).toBe("succeeded");
      expect(db.databases.has(database)).toBeFalse();
      expect(db.removeCalls).toEqual([database]);
      const stored = readManifest(f.runRoot)!;
      expect(stored.cleanup?.outcome).toBe("completed");
      const outcome = stored.cleanup?.resources.find(
        (resource) => resource.kind === "database",
      );
      expect(outcome?.outcome).toBe("removed");
      expect(outcome?.name).toBe(database);

      const repeated = await cleanupRunResources(
        stored,
        f.runtimeRoot,
        stored.deliveryProof!,
        db.adapter,
      );
      expect(repeated).toEqual(stored.cleanup!);
      expect(db.removeCalls).toEqual([database]);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("active connection defers database removal until the session closes", async () => {
    const f = fixture();
    try {
      const database = "pilot_run_database";
      const marker = `run:${f.runId}`;
      f.manifest.resources!.push(
        databaseEntry(f.runId, database, "postgres-marker", marker),
      );
      writeManifest(f.manifest);
      const db = fakeDatabaseAdapter({
        [database]: { marker, owner: "factory", activeConnections: 1 },
      });
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client, db.adapter);

      expect(fake.state.status).toBe("running");
      expect(db.databases.has(database)).toBeTrue();
      expect(db.removeCalls).toEqual([]);
      let stored = readManifest(f.runRoot)!;
      expect(stored.phase).toBe("cleanup-deferred");
      expect(stored.cleanup?.outcome).toBe("deferred");
      const deferred = stored.cleanup?.deferred.find(
        (resource) => resource.kind === "database",
      );
      expect(deferred?.reasons.join(" ")).toContain("active consumer");
      expect(fake.events).toHaveLength(1);
      expect(fake.events[0].type).toBe("cleanup.deferred");

      db.databases.get(database)!.activeConnections = 0;
      await finish(readManifest(f.runRoot)!, f.runtimeRoot, fake.client, db.adapter);
      expect(fake.state.status).toBe("succeeded");
      expect(db.databases.has(database)).toBeFalse();
      expect(db.removeCalls).toEqual([database]);
      stored = readManifest(f.runRoot)!;
      expect(stored.cleanup?.outcome).toBe("completed");
      expect(
        stored.cleanup?.removed.some((resource) => resource.kind === "database"),
      ).toBeTrue();
      expect(
        fake.events.map((event) => event.type),
      ).toEqual(
        expect.arrayContaining([
          "cleanup.deferred",
          "cleanup.completed",
          "restoration.verified",
        ]),
      );
      expect(fake.events).toHaveLength(3);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("requires live PostgreSQL provenance marker or Run role binding, never the manifest alone", async () => {
    const f = fixture();
    try {
      const marker = `run:${f.runId}`;
      const role = `sf_run_${f.runId.replaceAll("-", "")}`;
      const mismatched = "tampered_marker_db";
      const bound = "bound_to_run_role";
      f.manifest.resources!.push(
        databaseEntry(f.runId, mismatched, "postgres-marker", marker),
        databaseEntry(f.runId, bound, "run-binding", role),
      );
      writeManifest(f.manifest);
      const db = fakeDatabaseAdapter({
        [mismatched]: {
          marker: "run:someone-else",
          owner: "factory",
          activeConnections: 0,
        },
        [bound]: { marker: null, owner: role, activeConnections: 0 },
      });
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client, db.adapter);

      expect(fake.state.status).toBe("running");
      expect(db.databases.has(mismatched)).toBeTrue();
      expect(db.databases.has(bound)).toBeFalse();
      expect(db.removeCalls).toEqual([bound]);
      const stored = readManifest(f.runRoot)!;
      expect(stored.cleanup?.outcome).toBe("deferred");
      const deferred = stored.cleanup?.deferred.find(
        (resource) => resource.name === mismatched,
      );
      expect(deferred?.reasons.join(" ")).toContain("provenance");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("observes and removes databases marked for the Run but never touches unknown ones", async () => {
    const f = fixture();
    try {
      const observed = "observed_db_with_run_marker";
      const unknown = "exemplo_test_legacy_without_marker";
      const marker = `run:${f.runId}`;
      const db = fakeDatabaseAdapter({
        [observed]: { marker, owner: "factory", activeConnections: 0 },
        [unknown]: { marker: null, owner: "factory", activeConnections: 0 },
      });
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client, db.adapter);

      expect(fake.state.status).toBe("succeeded");
      expect(db.databases.has(observed)).toBeFalse();
      expect(db.databases.has(unknown)).toBeTrue();
      expect(db.removeCalls).toEqual([observed]);
      const stored = readManifest(f.runRoot)!;
      const observedEntry = stored.resources?.find(
        (resource) =>
          resource.kind === "database" &&
          resource.proof.type === "database" &&
          resource.proof.database === observed,
      );
      expect(observedEntry).toBeDefined();
      expect(
        observedEntry?.proof.type === "database"
          ? {
              provenance: observedEntry.proof.provenance,
              marker: observedEntry.proof.marker,
            }
          : null,
      ).toEqual({ provenance: "postgres-marker", marker });
      expect(
        stored.resources?.some(
          (resource) =>
            resource.kind === "database" && resource.name === unknown,
        ),
      ).toBeFalse();
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("inconclusive inspection, unavailable adapter and absent database defer or no-op safely", async () => {
    const f = fixture();
    try {
      const database = "inspection_subject";
      const marker = `run:${f.runId}`;
      f.manifest.resources!.push(
        databaseEntry(f.runId, database, "postgres-marker", marker),
      );
      writeManifest(f.manifest);
      const db = fakeDatabaseAdapter({
        [database]: { marker, owner: "factory", activeConnections: 0 },
      });
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);

      await finish(f.manifest, f.runtimeRoot, fake.client);
      expect(fake.state.status).toBe("running");
      expect(db.databases.has(database)).toBeTrue();
      let stored = readManifest(f.runRoot)!;
      expect(
        stored.cleanup?.deferred
          .find((resource) => resource.kind === "database")
          ?.reasons.join(" "),
      ).toContain("adapter unavailable");

      db.setUnavailable(true);
      await finish(readManifest(f.runRoot)!, f.runtimeRoot, fake.client, db.adapter);
      expect(fake.state.status).toBe("running");
      stored = readManifest(f.runRoot)!;
      expect(
        stored.cleanup?.deferred
          .find((resource) => resource.kind === "database")
          ?.reasons.join(" "),
      ).toContain("inconclusive");

      db.setUnavailable(false);
      db.databases.delete(database);
      await finish(readManifest(f.runRoot)!, f.runtimeRoot, fake.client, db.adapter);
      expect(fake.state.status).toBe("succeeded");
      expect(db.removeCalls).toEqual([]);
      stored = readManifest(f.runRoot)!;
      expect(
        stored.cleanup?.resources.find((resource) => resource.kind === "database")
          ?.outcome,
      ).toBe("absent");
      expect(stored.cleanup?.outcome).toBe("completed");
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);
});

describe("browser and local-service cleanup", () => {
  test("terminates verified browser and local-service process groups with proven runtime directories", async () => {
    const f = fixture();
    let browser: ReturnType<typeof spawn> | undefined;
    let service: ReturnType<typeof spawn> | undefined;
    try {
      const browserDir = path.join(f.runRoot, "browser-profile");
      const serviceDir = path.join(f.runRoot, "service");
      mkdirSync(browserDir);
      mkdirSync(serviceDir);
      browser = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      service = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      const browserIdentity = await waitForIdentity(browser.pid!);
      const serviceIdentity = await waitForIdentity(service.pid!);
      f.manifest.resources!.push(
        processPathEntry(
          "browser",
          f.runId,
          f.runRoot,
          "browser-profile",
          browserIdentity,
        ),
        processPathEntry(
          "local-service",
          f.runId,
          f.runRoot,
          "service",
          serviceIdentity,
        ),
      );
      writeManifest(f.manifest);
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client);

      expect(fake.state.status).toBe("succeeded");
      expect(processAlive(browserIdentity.pid)).toBeFalse();
      expect(processAlive(serviceIdentity.pid)).toBeFalse();
      expect(processGroupAlive(browserIdentity.pgid)).toBeFalse();
      expect(processGroupAlive(serviceIdentity.pgid)).toBeFalse();
      expect(existsSync(browserDir)).toBeTrue();
      expect(existsSync(serviceDir)).toBeTrue();
      const stored = readManifest(f.runRoot)!;
      const outcomes = stored.cleanup?.resources.filter(
        (resource) =>
          resource.kind === "browser" || resource.kind === "local-service",
      );
      expect(outcomes).toHaveLength(2);
      expect(outcomes?.every((resource) => resource.outcome === "removed")).toBeTrue();
      expect(
        outcomes?.every((resource) =>
          resource.reasons.join(" ").includes("terminated"),
        ),
      ).toBeTrue();
      expect(stored.cleanup?.outcome).toBe("completed");
    } finally {
      for (const child of [browser, service]) {
        if (!child?.pid) continue;
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Already terminated by cleanup.
        }
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);

  test("refuses to terminate when process identity diverges or runtime directory proof fails", async () => {
    const f = fixture();
    let browser: ReturnType<typeof spawn> | undefined;
    let service: ReturnType<typeof spawn> | undefined;
    try {
      const browserDir = path.join(f.runRoot, "browser-profile");
      mkdirSync(browserDir);
      const serviceTarget = path.join(f.runRoot, "service-target");
      mkdirSync(serviceTarget);
      const serviceLink = path.join(f.runRoot, "service");
      symlinkSync(serviceTarget, serviceLink);
      browser = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      service = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      const browserIdentity = await waitForIdentity(browser.pid!);
      const serviceIdentity = await waitForIdentity(service.pid!);
      f.manifest.resources!.push(
        processPathEntry("browser", f.runId, f.runRoot, "browser-profile", {
          ...browserIdentity,
          startedAt: `${browserIdentity.startedAt} stale`,
        }),
        processPathEntry(
          "local-service",
          f.runId,
          f.runRoot,
          "service",
          serviceIdentity,
        ),
      );
      writeManifest(f.manifest);
      stage(f.manifest, "verified", { ok: true });
      const fake = fakeRunnerClient(f.baseCommit);
      await finish(f.manifest, f.runtimeRoot, fake.client);

      expect(fake.state.status).toBe("running");
      expect(processAlive(browserIdentity.pid)).toBeTrue();
      expect(processAlive(serviceIdentity.pid)).toBeTrue();
      const stored = readManifest(f.runRoot)!;
      expect(stored.phase).toBe("cleanup-deferred");
      expect(stored.cleanup?.outcome).toBe("deferred");
      const browserOutcome = stored.cleanup?.deferred.find(
        (resource) => resource.kind === "browser",
      );
      expect(browserOutcome?.reasons.join(" ")).toContain("identity");
      expect(browserOutcome?.reasons.join(" ")).toContain("diverged");
      const serviceOutcome = stored.cleanup?.deferred.find(
        (resource) => resource.kind === "local-service",
      );
      expect(serviceOutcome?.reasons.join(" ")).toContain("symlink");
    } finally {
      for (const child of [browser, service]) {
        if (!child?.pid) continue;
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Already exited.
        }
      }
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 20000);
});

