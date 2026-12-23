import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cleanupRunResources } from "./cleanup";
import {
  provisionRunDatabase,
  runDatabaseMarker,
} from "./database";
import { finish } from "./delivery";
import { scanInventory } from "./inventory";
import {
  manifestResourceEntries,
  processDisplayName,
} from "./ownership";
import {
  observeRunProcessGroup,
  recordHarnessProcess,
} from "./process-observe";
import { failRun } from "./reconcile";
import { manifestPath, readManifest, writeManifest } from "./runtime";
import {
  baseManifest,
  fakeDatabaseAdapter,
  fakeRunnerClient,
  pathEntry,
  persistedManifest,
  persistedProof,
  tempRoot,
  waitForIdentity,
  writePersistedEvidence,
} from "./test-fixtures";

describe("database provisioning and legacy manifest resources", () => {
  test("provisionRunDatabase registers a Run-bound proof in the manifest", () => {
    const root = tempRoot("sf-db-provision-");
    try {
      const runId = crypto.randomUUID();
      const manifest = baseManifest(root, runId, {
        resources: [pathEntry("temp-dir", runId, path.join(root, "runs", runId), "tmp")],
      });
      mkdirSync(path.join(root, "runs", runId, "tmp"), { recursive: true });
      writeManifest(manifest);
      const db = fakeDatabaseAdapter();
      const result = provisionRunDatabase(manifest, db.adapter);
      expect(result.ok).toBeTrue();
      if (!result.ok) return;
      expect(result.marker).toBe(runDatabaseMarker(runId));
      expect(db.databases.get(result.database)?.marker).toBe(result.marker);
      expect(
        manifest.resources?.some(
          (resource) =>
            resource.kind === "database" &&
            resource.proof.type === "database" &&
            resource.proof.database === result.database &&
            resource.proof.provenance === "postgres-marker",
        ),
      ).toBeTrue();
      writeManifest(manifest);
      const stored = readManifest(manifest.runRoot)!;
      expect(
        stored.resources?.some(
          (resource) =>
            resource.kind === "database" &&
            resource.name === result.database,
        ),
      ).toBeTrue();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("observing Run databases materializes legacy resources so failRun never drops them", async () => {
    const root = tempRoot("sf-legacy-db-");
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(path.join(runRoot, "worktree"), { recursive: true });
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      writeFileSync(path.join(runRoot, "worktree", "file"), "legacy");
      const manifest = baseManifest(root, runId, {
        resources: undefined,
        phase: "running",
        baseCommit: null,
      });
      writeManifest(manifest);
      expect(JSON.parse(JSON.stringify(manifest)).resources).toBeUndefined();
      const marker = runDatabaseMarker(runId);
      const db = fakeDatabaseAdapter({
        observed_legacy_db: {
          marker,
          owner: "factory",
          activeConnections: 0,
        },
      });
      await failRun(manifest, root, db.adapter, "failed");
      const stored = readManifest(runRoot)!;
      const kinds = stored.resources?.map((resource) => resource.kind) ?? [];
      expect(kinds).toContain("worktree");
      expect(kinds).toContain("temp-dir");
      expect(kinds).toContain("database");
      expect(
        stored.resources?.some(
          (resource) =>
            resource.kind === "database" &&
            resource.name === "observed_legacy_db",
        ),
      ).toBeTrue();
      expect(stored.phase).toBe("failed");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("duplicate manifest resource entries yield a single cleanup outcome and event payload entry", async () => {
    const root = tempRoot("sf-dedupe-outcome-");
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      const entry = pathEntry("temp-dir", runId, runRoot, "tmp");
      const manifest = persistedManifest(root, runId, [entry, { ...entry }]);
      const record = await cleanupRunResources(
        manifest,
        root,
        manifest.deliveryProof!,
      );
      expect(record.resources).toHaveLength(1);
      expect(record.removed).toHaveLength(1);
      expect(record.resources[0]?.outcome).toBe("removed");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("production process-group observation", () => {
  test("registers descendant processes, browsers and local services with proven runtime dirs", async () => {
    const root = tempRoot("sf-observe-");
    let leader: ReturnType<typeof spawn> | undefined;
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(path.join(runRoot, "browser"), { recursive: true });
      mkdirSync(path.join(runRoot, "service"), { recursive: true });
      const browserScript = path.join(runRoot, "chromium-stub");
      writeFileSync(browserScript, "#!/bin/sh\nsleep 20\n", { mode: 0o755 });
      const serviceScript = path.join(runRoot, "service-stub");
      writeFileSync(serviceScript, "#!/bin/sh\nsleep 20\n", { mode: 0o755 });
      leader = spawn(
        "sh",
        [
          "-c",
          `${JSON.stringify(browserScript)} & ${JSON.stringify(serviceScript)} & wait`,
        ],
        { detached: true, stdio: "ignore" },
      );
      const leaderIdentity = await waitForIdentity(leader.pid!);
      // Wait until descendants are visible in the leader's process group.
      let manifest = baseManifest(root, runId, {
        resources: [
          {
            kind: "process",
            name: leaderIdentity.command,
            proof: { type: "process", identity: leaderIdentity },
            createdAt: new Date().toISOString(),
          },
        ],
      });
      let added: ReturnType<typeof observeRunProcessGroup> = [];
      for (let attempt = 0; attempt < 50 && added.length < 2; attempt += 1) {
        added = observeRunProcessGroup(manifest, leaderIdentity.pgid, {
          leaderPid: leaderIdentity.pid,
        });
        if (added.length < 2) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const kinds = (manifest.resources ?? []).map((resource) => resource.kind);
      expect(kinds).toContain("browser");
      expect(kinds).toContain("local-service");
      const browser = manifest.resources!.find(
        (resource) => resource.kind === "browser",
      )!;
      expect(browser.proof.type).toBe("process-and-path");
      if (browser.proof.type === "process-and-path") {
        expect(browser.proof.relativePath).toBe("browser");
        expect(browser.path).toBe(path.join(runRoot, "browser"));
        expect(browser.proof.identity.pgid).toBe(leaderIdentity.pgid);
        expect(browser.proof.identity.command).toContain("chromium-stub");
      }
      const service = manifest.resources!.find(
        (resource) => resource.kind === "local-service",
      )!;
      if (service.proof.type === "process-and-path") {
        expect(service.proof.relativePath).toBe("service");
        expect(service.proof.identity.pgid).toBe(leaderIdentity.pgid);
      }
      // Observing again does not duplicate recorded identities.
      expect(
        observeRunProcessGroup(manifest, leaderIdentity.pgid, {
          leaderPid: leaderIdentity.pid,
        }),
      ).toEqual([]);
    } finally {
      if (leader?.pid) {
        try {
          process.kill(-leader.pid, "SIGKILL");
        } catch {
          // Already exited.
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  }, 10000);

  test("an incomplete Harness identity is not recorded, so the manifest stays valid for reconciliation", () => {
    const root = tempRoot("sf-harness-identity-");
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      const resources = [pathEntry("temp-dir", runId, runRoot, "tmp")];
      const manifest = baseManifest(root, runId, {
        phase: "running",
        resources: [...resources],
      });
      // `captureProcessIdentity` returns this shape when `ps` fails after spawn.
      const incomplete = { pid: 4242, pgid: 4242, startedAt: "", command: "" };
      expect(recordHarnessProcess(manifest, incomplete)).toBeFalse();
      expect(manifest.process).toBeNull();
      expect(manifest.resources).toEqual(resources);
      writeManifest(manifest);
      expect(readManifest(runRoot)?.phase).toBe("running");

      const complete = {
        pid: 4242,
        pgid: 4242,
        startedAt: "Fri Dec 18 05:00:00 2026",
        command: "opencode run",
      };
      expect(recordHarnessProcess(manifest, complete)).toBeTrue();
      expect(manifest.process).toEqual(complete);
      expect(
        manifest.resources?.filter((resource) => resource.kind === "process"),
      ).toHaveLength(1);
      writeManifest(manifest);
      expect(readManifest(runRoot)?.process).toEqual(complete);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("process resource names", () => {
  test("keep the executable and drop Harness arguments such as the prompt", () => {
    const root = tempRoot("sf-process-name-");
    try {
      const m = baseManifest(root, crypto.randomUUID());
      const recorded = recordHarnessProcess(m, {
        pid: 4242,
        pgid: 4242,
        startedAt: "Fri Dec 18 10:00:00 2026",
        command: "/usr/local/bin/opencode run --model x secret-prompt-value",
      });
      expect(recorded).toBe(true);
      const entry = m.resources?.find((resource) => resource.kind === "process");
      expect(entry?.name).toBe("opencode");
      expect(JSON.stringify({ ...entry, proof: undefined })).not.toContain(
        "secret-prompt-value",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("legacy manifest entries keep only the executable while proof keeps the command", () => {
    const root = tempRoot("sf-process-name-legacy-");
    try {
      const command =
        "/usr/local/bin/opencode run --model x secret-prompt-value";
      const m = baseManifest(root, crypto.randomUUID(), {
        resources: undefined,
        process: {
          pid: 4242,
          pgid: 4242,
          startedAt: "Fri Dec 18 10:00:00 2026",
          command,
        },
      });
      const entry = manifestResourceEntries(m).find(
        (resource) => resource.kind === "process",
      );
      expect(entry?.name).toBe("opencode");
      expect(entry?.proof.type).toBe("process");
      if (entry?.proof.type === "process") {
        expect(entry.proof.identity.command).toBe(command);
      }
      expect(JSON.stringify({ ...entry, proof: undefined })).not.toContain(
        "secret-prompt-value",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("observed process resources keep only the executable and drop arguments", async () => {
    const root = tempRoot("sf-process-name-observe-");
    let child: ReturnType<typeof spawn> | undefined;
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      const script = path.join(runRoot, "tmp", "process-stub");
      writeFileSync(script, "#!/bin/sh\nsleep 20\n", { mode: 0o755 });
      child = spawn(script, ["secret-prompt-value"], {
        detached: true,
        stdio: "ignore",
      });
      const identity = await waitForIdentity(child.pid!);
      expect(identity.command).toContain("secret-prompt-value");
      const m = baseManifest(root, runId, { resources: [] });
      const added = observeRunProcessGroup(m, identity.pgid);
      const observed = added.find(
        (entry) =>
          entry.proof.type === "process" &&
          entry.proof.identity.pid === identity.pid,
      );
      expect(observed?.name).toBe(processDisplayName(identity.command));
      expect(observed?.name).not.toContain("secret-prompt-value");
      expect(
        JSON.stringify(added.map((entry) => ({ ...entry, proof: undefined }))),
      ).not.toContain("secret-prompt-value");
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
  }, 10000);

  test("persisted legacy names are sanitized before cleanup events and API results", async () => {
    const root = tempRoot("sf-process-name-cleanup-");
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      const command =
        "/usr/local/bin/opencode run --model x secret-prompt-value";
      const startedAt = "Fri Dec 18 10:00:00 2026";
      const outcomeId = `process:999999:${startedAt}`;
      const staleOutcome = {
        id: outcomeId,
        kind: "process" as const,
        name: command,
        outcome: "absent" as const,
        reasons: ["process already exited"],
        freedBytes: 0,
        recordedAt: new Date().toISOString(),
      };
      const manifest = baseManifest(root, runId, {
        phase: "cleanup-deferred",
        synced: true,
        baseCommit: "abc123",
        artifacts: writePersistedEvidence(runRoot),
        deliveryProof: persistedProof,
        resources: [
          {
            kind: "process",
            name: command,
            proof: {
              type: "process",
              identity: {
                pid: 999999,
                pgid: 999999,
                startedAt,
                command,
              },
            },
            createdAt: new Date().toISOString(),
          },
        ],
        cleanup: {
          outcome: "completed",
          evaluatedAt: new Date().toISOString(),
          reasons: ["delivery persisted; owned resources cleared"],
          freedBytes: 0,
          resources: [staleOutcome],
          removed: [],
          preserved: [],
          deferred: [],
          worktreeRemoved: true,
        },
      });
      mkdirSync(runRoot, { recursive: true });
      writeFileSync(manifestPath(runRoot), JSON.stringify(manifest));
      const loaded = readManifest(runRoot)!;
      expect(loaded.resources?.[0]?.name).toBe("opencode");
      expect(loaded.cleanup?.resources[0]?.name).toBe("opencode");
      if (loaded.resources?.[0]?.proof.type === "process") {
        expect(loaded.resources[0].proof.identity.command).toBe(command);
      }
      const fake = fakeRunnerClient("abc123");
      await finish(loaded, root, fake.client);
      expect(JSON.stringify(fake.events)).not.toContain("secret-prompt-value");
      const cleanupEvent = fake.events.find((event) =>
        event.type.startsWith("cleanup."),
      );
      expect(
        (
          cleanupEvent?.data.resources as Array<{
            kind: string;
            name?: string;
          }>
        ).find((resource) => resource.kind === "process")?.name,
      ).toBe("opencode");
      expect(JSON.stringify(fake.postedOutcome)).not.toContain(
        "secret-prompt-value",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("inventory drops Harness arguments even for unnamed legacy process entries", async () => {
    const root = tempRoot("sf-process-name-inventory-");
    let child: ReturnType<typeof spawn> | undefined;
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(path.join(runRoot, "tmp"), { recursive: true });
      const script = path.join(runRoot, "tmp", "process-stub");
      writeFileSync(script, "#!/bin/sh\nsleep 20\n", { mode: 0o755 });
      child = spawn(script, ["secret-prompt-value"], {
        detached: true,
        stdio: "ignore",
      });
      const identity = await waitForIdentity(child.pid!);
      expect(identity.command).toContain("secret-prompt-value");
      const manifest = baseManifest(root, runId, {
        phase: "running",
        resources: [
          {
            kind: "process",
            proof: { type: "process", identity },
            createdAt: new Date().toISOString(),
          },
        ],
      });
      writeFileSync(manifestPath(runRoot), JSON.stringify(manifest));
      const scan = scanInventory(root);
      const owned = scan.owned.find((resource) => resource.kind === "process");
      expect(owned?.name).toBe(processDisplayName(identity.command));
      expect(JSON.stringify(scan)).not.toContain("secret-prompt-value");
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
  }, 10000);
});
