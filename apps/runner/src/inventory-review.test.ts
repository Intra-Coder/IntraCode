import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import {
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { ResourceEntry } from "@software-factory/core";
import { cleanupRunResources } from "./cleanup";
import {
  approximateBytes,
  createInventoryTracker,
  scanInventory,
} from "./inventory";
import { writeManifest } from "./runtime";
import {
  baseManifest,
  databaseEntry,
  fakeDatabaseAdapter,
  persistedManifest,
  processPathEntry,
  tempRoot,
  waitForIdentity,
} from "./test-fixtures";
import { processMatches } from "./runtime";

describe("inventory review fixes", () => {
  test("lists identity-diverged processes and leftover service directories instead of hiding them", async () => {
    const root = tempRoot("sf-inv-diverged-");
    let child: ReturnType<typeof spawn> | undefined;
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(runRoot, { recursive: true });
      child = spawn("sleep", ["20"], { detached: true, stdio: "ignore" });
      const identity = await waitForIdentity(child.pid!);
      const serviceDir = path.join(runRoot, "service");
      mkdirSync(serviceDir, { recursive: true });
      writeFileSync(path.join(serviceDir, "state"), "leftover");
      const manifest = baseManifest(root, runId, {
        resources: [
          {
            kind: "process",
            name: "sleep",
            proof: {
              type: "process",
              identity: { ...identity, startedAt: `${identity.startedAt} stale` },
            },
            createdAt: new Date().toISOString(),
          },
          processPathEntry(
            "local-service",
            runId,
            runRoot,
            "service",
            {
              ...identity,
              startedAt: `${identity.startedAt} dead`,
            },
          ),
        ],
      });
      writeManifest(manifest);
      const scan = scanInventory(root);
      expect(
        scan.owned.some((resource) => resource.kind === "process"),
      ).toBeFalse();
      expect(
        scan.unknown.some(
          (resource) =>
            resource.kind === "process" &&
            resource.reasons?.join(" ").includes("identity diverged"),
        ),
      ).toBeTrue();
      expect(
        scan.unknown.some(
          (resource) =>
            resource.kind === "local-service" &&
            resource.path === serviceDir &&
            resource.reasons?.join(" ").includes("diverged"),
        ),
      ).toBeTrue();

      // Process gone and directory remains: list as owned pending residue.
      const deadChild = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      const deadIdentity = await waitForIdentity(deadChild.pid!);
      deadChild.kill();
      await new Promise((resolve) => setTimeout(resolve, 150));
      const runId2 = crypto.randomUUID();
      const runRoot2 = path.join(root, "runs", runId2);
      mkdirSync(path.join(runRoot2, "service"), { recursive: true });
      writeFileSync(path.join(runRoot2, "service", "state"), "leftover");
      const manifest2 = baseManifest(root, runId2, {
        resources: [
          processPathEntry(
            "local-service",
            runId2,
            runRoot2,
            "service",
            deadIdentity,
          ),
        ],
      });
      writeManifest(manifest2);
      const scan2 = scanInventory(root);
      const leftover = scan2.owned.find(
        (resource) =>
          resource.path === path.join(runRoot2, "service") &&
          resource.kind === "local-service",
      );
      expect(leftover).toBeDefined();
      expect(leftover?.reasons?.join(" ")).toContain("runtime directory remains");
    } finally {
      if (child?.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Already exited.
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("cleanup treats a browser/local-service whose process and directory are both gone as absent", async () => {
    const root = tempRoot("sf-inv-absent-");
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(runRoot, { recursive: true });
      const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      const identity = await waitForIdentity(child.pid!);
      child.kill();
      await new Promise((resolve) => setTimeout(resolve, 150));
      const resources: ResourceEntry[] = [
        processPathEntry("local-service", runId, runRoot, "service", identity),
      ];
      const manifest = persistedManifest(root, runId, resources);
      const record = await cleanupRunResources(
        manifest,
        root,
        manifest.deliveryProof!,
      );
      expect(record.outcome).toBe("completed");
      const outcome = record.resources.find(
        (resource) => resource.kind === "local-service",
      );
      expect(outcome?.outcome).toBe("absent");
      expect(outcome?.reasons.join(" ")).toContain("runtime directory already absent");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("treats an inconclusive database catalog as unknown and never owns manifest databases without live proof", () => {
    const root = tempRoot("sf-inv-catalog-");
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(runRoot, { recursive: true });
      const marker = `run:${runId}`;
      const manifest = baseManifest(root, runId, {
        resources: [databaseEntry(runId, "marked_db", "postgres-marker", marker)],
      });
      writeManifest(manifest);
      const db = fakeDatabaseAdapter(
        { marked_db: { marker, owner: "factory", activeConnections: 0 } },
        { catalogFailure: "connection refused" },
      );
      const scan = scanInventory(root, new Date(), db.adapter);
      expect(scan.owned.some((resource) => resource.kind === "database")).toBeFalse();
      const unknown = scan.unknown.find((resource) => resource.name === "marked_db");
      expect(unknown).toBeDefined();
      expect(unknown?.owner).toBe("unknown");
      expect(unknown?.reasons?.join(" ")).toContain("catalog inconclusive");
      expect(scan.databaseCatalog?.status).toBe("inconclusive");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("bounds byte estimation so outside-root paths are never traversed", () => {
    const root = tempRoot("sf-inv-bytes-");
    try {
      const runtimeRoot = path.join(root, "runtime");
      const outside = path.join(root, "outside");
      mkdirSync(runtimeRoot, { recursive: true });
      mkdirSync(path.join(outside, "nested"), { recursive: true });
      writeFileSync(path.join(outside, "nested", "big"), "x".repeat(1000));
      expect(approximateBytes(outside, runtimeRoot)).toBe(0);
      expect(approximateBytes(path.join(outside, "nested", "big"), runtimeRoot)).toBe(1000);

      const runId = crypto.randomUUID();
      const runRoot = path.join(runtimeRoot, "runs", runId);
      mkdirSync(runRoot, { recursive: true });
      const manifest = baseManifest(runtimeRoot, runId, {
        resources: [
          {
            kind: "temp-dir",
            path: outside,
            proof: {
              type: "run-path",
              runId,
              relativePath: "../outside",
            },
            createdAt: new Date().toISOString(),
          },
        ],
      });
      writeManifest(manifest);
      const scan = scanInventory(runtimeRoot);
      const unknown = scan.unknown.find((resource) => resource.path === outside);
      expect(unknown).toBeDefined();
      expect(unknown?.approximateBytes).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("tracker refreshes on nested file changes and forced refresh picks up catalog changes", () => {
    const root = tempRoot("sf-inv-tracker-");
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(path.join(runRoot, "worktree", "nested"), { recursive: true });
      writeFileSync(path.join(runRoot, "worktree", "nested", "file"), "a");
      const marker = `run:${runId}`;
      const manifest = baseManifest(root, runId, {
        resources: [
          {
            kind: "worktree",
            path: path.join(runRoot, "worktree"),
            proof: { type: "run-path", runId, relativePath: "worktree" },
            createdAt: now.toISOString(),
          },
          databaseEntry(runId, "owned_db", "postgres-marker", marker),
        ],
      });
      writeManifest(manifest);
      const db = fakeDatabaseAdapter({
        owned_db: { marker, owner: "factory", activeConnections: 0 },
        legacy_unknown_db: { marker: null, owner: "factory", activeConnections: 0 },
      });
      const tracker = createInventoryTracker(root, db.adapter);
      const first = tracker.refreshIfChanged(now);
      expect(first.summary.unknownCount).toBe(1);
      expect(
        first.owned.find((resource) => resource.kind === "worktree")
          ?.approximateBytes,
      ).toBe(1);

      writeFileSync(path.join(runRoot, "worktree", "nested", "file"), "abcdef");
      const nested = tracker.refreshIfChanged(now);
      expect(
        nested.owned.find((resource) => resource.kind === "worktree")
          ?.approximateBytes,
      ).toBe(6);

      // No signature change: cached polling result stays stale...
      db.databases.set("new_unknown_db", {
        marker: null,
        owner: "factory",
        activeConnections: 0,
      });
      const cached = tracker.refreshIfChanged(now);
      expect(cached).toBe(nested);
      expect(cached.summary.unknownCount).toBe(1);
      // ...while forced refresh on reconciliation re-evaluates the catalog.
      const forced = tracker.refresh(now);
      expect(forced.summary.unknownCount).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("process identity records real pgid and full command while accepting the legacy opencode marker", async () => {
    const root = tempRoot("sf-inv-identity-");
    let child: ReturnType<typeof spawn> | undefined;
    try {
      child = spawn("sleep", ["5"], { stdio: "ignore" });
      const identity = await waitForIdentity(child.pid!);
      expect(identity.pgid).not.toBe(identity.pid);
      expect(identity.command).toContain("sleep 5");
      expect(processMatches(identity)).toBeTrue();
      expect(processMatches({ ...identity, command: "other-command" })).toBeFalse();

      const script = path.join(root, "opencode");
      writeFileSync(script, "#!/bin/sh\nsleep 5\n", { mode: 0o755 });
      const opencodeChild = spawn(script, [], {
        detached: true,
        stdio: "ignore",
      });
      try {
        const opencodeIdentity = await waitForIdentity(opencodeChild.pid!);
        expect(opencodeIdentity.command).toContain("opencode");
        expect(
          processMatches({ ...opencodeIdentity, command: "opencode" }),
        ).toBeTrue();
      } finally {
        if (opencodeChild.pid) {
          try {
            process.kill(-opencodeChild.pid, "SIGKILL");
          } catch {
            // Already exited.
          }
        }
      }
    } finally {
      if (child?.pid) {
        try {
          process.kill(child.pid, "SIGKILL");
        } catch {
          // Already exited.
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
});
