import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ResourceEntry } from "@software-factory/core";
import type { DatabaseAdapter } from "./database";
import {
  baseManifest,
  fakeDatabaseAdapter,
  pathEntry as sharedPathEntry,
  tempRoot,
} from "./test-fixtures";
import {
  createInventoryTracker,
  scanInventory,
} from "./inventory";
import {
  manifestPath,
  readManifest,
  runProcessGroup,
  writeManifest,
  type ProcessIdentity,
  type RunManifest,
} from "./runtime";

const created = "2026-12-17T11:55:00.000Z";
const now = new Date("2026-12-17T12:00:00.000Z");

function fixtureRoot() {
  return tempRoot("sf-inventory-");
}

function manifestFor(
  runtimeRoot: string,
  runId: string,
  resources?: ResourceEntry[],
): { runRoot: string; manifest: RunManifest } {
  const manifest = baseManifest(runtimeRoot, runId, {
    runnerId: "test-runner",
    phase: "running",
    createdAt: created,
    ...(resources === undefined ? {} : { resources }),
  });
  return { runRoot: manifest.runRoot, manifest };
}

function pathEntry(
  kind: ResourceEntry["kind"],
  runId: string,
  runRoot: string,
  relativePath: string,
): ResourceEntry {
  return sharedPathEntry(kind, runId, runRoot, relativePath, created);
}

describe("local resource inventory", () => {
  test("lists owned resources with their proofs and summarizes pending work", () => {
    const root = fixtureRoot();
    try {
      const runId = crypto.randomUUID();
      const { runRoot, manifest } = manifestFor(root, runId);
      mkdirSync(path.join(runRoot, "worktree"), { recursive: true });
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      mkdirSync(path.join(runRoot, "cache", "vitest"), { recursive: true });
      writeFileSync(path.join(runRoot, "worktree", "file.txt"), "hello");
      writeFileSync(path.join(runRoot, "tmp", "scratch"), "abc");
      writeFileSync(path.join(runRoot, "cache", "vitest", "data"), "1234567");
      manifest.resources = [
        pathEntry("worktree", runId, runRoot, "worktree"),
        pathEntry("temp-dir", runId, runRoot, "tmp"),
        pathEntry("cache", runId, runRoot, "cache/vitest"),
      ];
      writeManifest(manifest);

      const reloaded = readManifest(runRoot);
      expect(reloaded?.resources).toHaveLength(3);
      expect(reloaded?.resources?.[2]?.proof).toEqual({
        type: "run-path",
        runId,
        relativePath: "cache/vitest",
      });

      const inventory = scanInventory(root, now);
      expect(inventory.owned.map((resource) => resource.kind)).toEqual([
        "worktree",
        "temp-dir",
        "cache",
      ]);
      expect(inventory.owned.every((r) => r.owner === "factory")).toBeTrue();
      expect(inventory.owned.map((r) => r.approximateBytes)).toEqual([5, 3, 7]);
      expect(inventory.unknown).toEqual([]);
      expect(inventory.summary).toEqual({
        totalCount: 3,
        ownedCount: 3,
        unknownCount: 0,
        approximateBytes: 15,
        oldestAgeSeconds: 300,
        generatedAt: now.toISOString(),
        byKind: [
          {
            kind: "worktree",
            count: 1,
            ownedCount: 1,
            unknownCount: 0,
            approximateBytes: 5,
            oldestAgeSeconds: 300,
          },
          {
            kind: "temp-dir",
            count: 1,
            ownedCount: 1,
            unknownCount: 0,
            approximateBytes: 3,
            oldestAgeSeconds: 300,
          },
          {
            kind: "cache",
            count: 1,
            ownedCount: 1,
            unknownCount: 0,
            approximateBytes: 7,
            oldestAgeSeconds: 300,
          },
        ],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("accepts legacy v1 manifests without a resources array", () => {
    const root = fixtureRoot();
    try {
      const runId = crypto.randomUUID();
      const { runRoot, manifest } = manifestFor(root, runId);
      mkdirSync(path.join(runRoot, "worktree"), { recursive: true });
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      writeFileSync(path.join(runRoot, "worktree", "legacy"), "1234");
      writeManifest(manifest);
      const file = JSON.parse(
        execFileSync("cat", [manifestPath(runRoot)], { encoding: "utf8" }),
      );
      expect(file.resources).toBeUndefined();

      const inventory = scanInventory(root, now);
      expect(inventory.owned.map((resource) => resource.kind)).toEqual([
        "worktree",
        "temp-dir",
      ]);
      expect(inventory.unknown).toEqual([]);
      expect(inventory.summary.ownedCount).toBe(2);
      expect(inventory.summary.unknownCount).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("missing manifest, tampered manifest, symlink and outside paths are unknown only", () => {
    const root = fixtureRoot();
    try {
      const missingId = crypto.randomUUID();
      const missingRoot = path.join(root, "runs", missingId);
      mkdirSync(missingRoot, { recursive: true });
      writeFileSync(path.join(missingRoot, "leftover.txt"), "keep");

      const tamperedId = crypto.randomUUID();
      const tampered = manifestFor(root, tamperedId);
      mkdirSync(tampered.runRoot, { recursive: true });
      writeManifest(tampered.manifest);
      const raw = JSON.parse(
        execFileSync("cat", [manifestPath(tampered.runRoot)], {
          encoding: "utf8",
        }),
      );
      raw.worktreePath = path.join(root, "elsewhere");
      writeFileSync(manifestPath(tampered.runRoot), JSON.stringify(raw));

      const symlinkId = crypto.randomUUID();
      const symlinkTarget = path.join(root, "external-target");
      mkdirSync(symlinkTarget, { recursive: true });
      writeFileSync(path.join(symlinkTarget, "file"), "outside");
      mkdirSync(path.join(root, "runs"), { recursive: true });
      symlinkSync(symlinkTarget, path.join(root, "runs", symlinkId));

      const resourceId = crypto.randomUUID();
      const resource = manifestFor(root, resourceId);
      mkdirSync(path.join(resource.runRoot, "real"), { recursive: true });
      mkdirSync(path.join(root, "outside-root"), { recursive: true });
      writeFileSync(path.join(root, "outside-root", "keep"), "preserve");
      symlinkSync(
        path.join(resource.runRoot, "real"),
        path.join(resource.runRoot, "worktree"),
      );
      resource.manifest.resources = [
        pathEntry("worktree", resourceId, resource.runRoot, "worktree"),
        {
          kind: "temp-dir",
          path: path.join(root, "outside-root"),
          proof: {
            type: "run-path",
            runId: resourceId,
            relativePath: "../outside-root",
          },
          createdAt: created,
        },
        {
          kind: "cache",
          path: path.join(resource.runRoot, "real"),
          proof: { type: "run-path", runId: resourceId, relativePath: "real" },
          createdAt: created,
        },
      ];
      writeManifest(resource.manifest);

      const inventory = scanInventory(root, now);
      expect(inventory.owned.map((r) => r.path)).toEqual([
        path.join(resource.runRoot, "real"),
      ]);
      expect(inventory.owned.every((r) => r.owner === "factory")).toBeTrue();

      const unknownPaths = inventory.unknown.map((r) => r.path);
      expect(unknownPaths).toContain(missingRoot);
      expect(unknownPaths).toContain(tampered.runRoot);
      expect(unknownPaths).toContain(path.join(root, "runs", symlinkId));
      expect(unknownPaths).toContain(path.join(resource.runRoot, "worktree"));
      expect(unknownPaths).toContain(path.join(root, "outside-root"));
      expect(inventory.unknown.every((r) => r.owner === "unknown")).toBeTrue();
      expect(
        inventory.unknown.find((r) => r.path === missingRoot)?.reasons?.join(" "),
      ).toContain("manifest missing");
      expect(
        inventory.unknown.find((r) => r.path === tampered.runRoot)?.reasons?.join(" "),
      ).toContain("manifest");
      expect(
        inventory.unknown
          .find((r) => r.path === path.join(resource.runRoot, "worktree"))
          ?.reasons?.join(" "),
      ).toContain("symlink");
      expect(
        inventory.unknown.find((r) => r.path === path.join(root, "outside-root"))
          ?.reasons?.join(" "),
      ).toContain("outside");
      expect(inventory.summary.unknownCount).toBeGreaterThan(0);
      expect(
        inventory.summary.byKind.find((k) => k.kind === "temp-dir"),
      ).toMatchObject({ unknownCount: expect.any(Number) });
      expect(existsSync(path.join(missingRoot, "leftover.txt"))).toBeTrue();
      expect(existsSync(path.join(root, "outside-root", "keep"))).toBeTrue();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("proves process and database ownership by identity and provenance", async () => {
    const root = fixtureRoot();
    const controller = new AbortController();
    let running: Promise<unknown> | undefined;
    try {
      const runId = crypto.randomUUID();
      const { runRoot, manifest } = manifestFor(root, runId);
      mkdirSync(path.join(runRoot, "worktree"), { recursive: true });
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      const script = path.join(runRoot, "tmp", "opencode-stub");
      writeFileSync(script, "#!/bin/sh\nsleep 10\n", { mode: 0o755 });

      let spawned: ProcessIdentity | null = null;
      let signalSpawned!: () => void;
      const spawnedPromise = new Promise<void>((resolve) => {
        signalSpawned = resolve;
      });
      running = runProcessGroup({
        command: script,
        args: [],
        cwd: runRoot,
        env: process.env,
        stdoutPath: path.join(runRoot, "tmp", "stdout"),
        stderrPath: path.join(runRoot, "tmp", "stderr"),
        timeoutMs: 10_000,
        abortSignal: controller.signal,
        onSpawn(identity) {
          spawned = identity;
          signalSpawned();
        },
      });
      await spawnedPromise;
      expect(spawned).not.toBeNull();
      const identity = spawned!;
      expect(identity.command).not.toBe("opencode");
      expect(identity.command).toContain("opencode-stub");

      manifest.resources = [
        pathEntry("worktree", runId, runRoot, "worktree"),
        pathEntry("temp-dir", runId, runRoot, "tmp"),
        {
          kind: "process",
          name: "opencode",
          proof: { type: "process", identity },
          createdAt: created,
        },
        {
          kind: "browser",
          path: path.join(runRoot, "worktree"),
          proof: {
            type: "process-and-path",
            runId,
            identity,
            relativePath: "worktree",
          },
          createdAt: created,
        },
        {
          kind: "database",
          name: "sf_run_fixture",
          proof: {
            type: "database",
            runId,
            database: "sf_run_fixture",
            provenance: "postgres-marker",
            marker: `run:${runId}`,
          },
          createdAt: created,
        },
        {
          kind: "database",
          name: "exemplo_test_legacy",
          proof: {
            type: "database",
            runId,
            database: "exemplo_test_legacy",
            provenance: "run-binding",
            marker: "",
          },
          createdAt: created,
        },
        {
          kind: "local-service",
          path: path.join(runRoot, "worktree"),
          proof: {
            type: "run-path",
            runId,
            relativePath: "worktree",
          },
          createdAt: created,
        },
      ];
      writeManifest(manifest);

      const active = scanInventory(root, now);
      expect(active.owned.map((r) => r.kind).sort()).toEqual([
        "browser",
        "database",
        "process",
        "temp-dir",
        "worktree",
      ]);
      expect(
        active.owned.find((r) => r.kind === "database")?.name,
      ).toBe("sf_run_fixture");
      expect(
        active.unknown.some(
          (r) => r.name === "exemplo_test_legacy" && r.reasons?.join(" ").includes("incomplete"),
        ),
      ).toBeTrue();
      expect(
        active.unknown.some(
          (r) => r.kind === "local-service" && r.reasons?.join(" ").includes("proof"),
        ),
      ).toBeTrue();

      controller.abort();
      await running;
      running = undefined;
      const afterExit = scanInventory(root, now);
      expect(afterExit.owned.some((r) => r.kind === "process")).toBeFalse();
      expect(afterExit.owned.some((r) => r.kind === "browser")).toBeFalse();
      expect(afterExit.owned.some((r) => r.kind === "database")).toBeTrue();
    } finally {
      controller.abort();
      await running?.catch(() => {});
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("verifies database provenance against PostgreSQL catalog and lists unknown databases only as unknown", () => {
    const root = fixtureRoot();
    try {
      const runId = crypto.randomUUID();
      const { runRoot, manifest } = manifestFor(root, runId);
      mkdirSync(path.join(runRoot, "worktree"), { recursive: true });
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      const marker = `run:${runId}`;
      const role = `sf_run_${runId.replaceAll("-", "")}`;
      manifest.resources = [
        pathEntry("worktree", runId, runRoot, "worktree"),
        pathEntry("temp-dir", runId, runRoot, "tmp"),
        {
          kind: "database",
          name: "owned_marked_db",
          proof: {
            type: "database",
            runId,
            database: "owned_marked_db",
            provenance: "postgres-marker",
            marker,
          },
          createdAt: created,
        },
        {
          kind: "database",
          name: "owned_role_db",
          proof: {
            type: "database",
            runId,
            database: "owned_role_db",
            provenance: "run-binding",
            marker: role,
          },
          createdAt: created,
        },
        {
          kind: "database",
          name: "mismatched_marked_db",
          proof: {
            type: "database",
            runId,
            database: "mismatched_marked_db",
            provenance: "postgres-marker",
            marker,
          },
          createdAt: created,
        },
        {
          kind: "database",
          name: "already_absent_db",
          proof: {
            type: "database",
            runId,
            database: "already_absent_db",
            provenance: "postgres-marker",
            marker,
          },
          createdAt: created,
        },
      ];
      writeManifest(manifest);
      const db = fakeDatabaseAdapter({
        owned_marked_db: {
          owner: "factory",
          marker,
          activeConnections: 0,
        },
        owned_role_db: {
          owner: role,
          marker: null,
          activeConnections: 0,
        },
        mismatched_marked_db: {
          owner: "factory",
          marker: "run:another-run",
          activeConnections: 0,
        },
        exemplo_test_legacy_unknown: {
          owner: "factory",
          marker: null,
          activeConnections: 0,
        },
      });
      const adapter = db.adapter;

      const inventory = scanInventory(root, now, adapter);
      const ownedDatabases = inventory.owned.filter(
        (resource) => resource.kind === "database",
      );
      expect(ownedDatabases.map((resource) => resource.name).sort()).toEqual([
        "owned_marked_db",
        "owned_role_db",
      ]);
      expect(ownedDatabases.every((resource) => resource.owner === "factory")).toBeTrue();

      const unknownNames = inventory.unknown.map((resource) => resource.name);
      expect(unknownNames).toContain("mismatched_marked_db");
      expect(unknownNames).toContain("exemplo_test_legacy_unknown");
      expect(unknownNames).not.toContain("owned_marked_db");
      expect(unknownNames).not.toContain("already_absent_db");
      expect(
        inventory.unknown
          .find((resource) => resource.name === "mismatched_marked_db")
          ?.reasons?.join(" "),
      ).toContain("provenance");
      expect(
        inventory.unknown.find(
          (resource) => resource.name === "exemplo_test_legacy_unknown",
        )?.owner,
      ).toBe("unknown");
      expect(
        inventory.unknown.find(
          (resource) => resource.name === "exemplo_test_legacy_unknown",
        )?.reasons?.join(" "),
      ).toContain("not proven");
      const databaseSummary = inventory.summary.byKind.find(
        (kind) => kind.kind === "database",
      );
      expect(databaseSummary).toMatchObject({
        ownedCount: 2,
        unknownCount: 2,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("refreshes cached summary when manifests change", () => {
    const root = fixtureRoot();
    try {
      const tracker = createInventoryTracker(root);
      expect(tracker.refreshIfChanged(now).summary.totalCount).toBe(0);
      const runId = crypto.randomUUID();
      const { runRoot, manifest } = manifestFor(root, runId);
      mkdirSync(path.join(runRoot, "worktree"), { recursive: true });
      writeFileSync(path.join(runRoot, "worktree", "file"), "data");
      manifest.resources = [
        pathEntry("worktree", runId, runRoot, "worktree"),
      ];
      writeManifest(manifest);
      const refreshed = tracker.refreshIfChanged(now);
      expect(refreshed.summary.totalCount).toBe(1);
      expect(refreshed.summary.ownedCount).toBe(1);
      expect(tracker.refreshIfChanged(now)).toBe(refreshed);
      manifest.resources.push(pathEntry("temp-dir", runId, runRoot, "tmp"));
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      writeManifest(manifest);
      expect(tracker.refreshIfChanged(now).summary.totalCount).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
