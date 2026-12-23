import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { normalizeManifestReports } from "@software-factory/core";
import type { RunnerClient } from "./client";
import {
  collectManifestReports,
  manifestReportsSignature,
  reportRunnerManifests,
} from "./reconciliation";
import { baseManifest, persistedProof, tempRoot } from "./test-fixtures";
import { writeManifest, type RunManifest } from "./runtime";

describe("runner manifest reporting", () => {
  test("reports every valid manifest phase for this runner without prompts or content", () => {
    const root = tempRoot("sf-report-");
    try {
      const phases: RunManifest["phase"][] = [
        "allocated",
        "running",
        "delivered",
        "cleanup-deferred",
        "cleaned",
        "failed",
      ];
      const otherRunId = crypto.randomUUID();
      mkdirSync(path.join(root, "runs", otherRunId), { recursive: true });
      writeManifest(
        baseManifest(root, otherRunId, {
          runnerId: "runner-b",
          phase: "running",
        }),
      );
      for (const phase of phases) {
        const runId = crypto.randomUUID();
        const runRoot = path.join(root, "runs", runId);
        mkdirSync(path.join(runRoot, "worktree"), { recursive: true });
        const recoveryPath = path.join(root, "recovery", runId, "worktree");
        writeManifest(
          baseManifest(root, runId, {
            runnerId: "runner-a",
            phase,
            fencingToken: 2,
            contextFacts: {
              baseRef: "refs/remotes/origin/dev",
              task: "explore",
              ticketRef: "TICKET-1",
              prompt: "secret prompt should not leave the manifest",
            },
            deliveryProof:
              phase === "delivered" || phase === "cleaned"
                ? persistedProof
                : null,
            outcome:
              phase === "failed"
                ? {
                    status: "failed",
                    error: "local failure",
                    result: { secret: "do not report" },
                  }
                : phase === "cleaned"
                  ? { status: "succeeded", result: {} }
                  : undefined,
            recovery:
              phase === "running"
                ? {
                    path: recoveryPath,
                    reason: "recovery",
                    checksum: "a".repeat(64),
                    files: [],
                    kind: "worktree",
                    relativePath: "worktree",
                    baseCommit: null,
                    createdAt: "2026-12-18T12:00:00.000Z",
                  }
                : null,
            synced: phase === "cleaned",
          }),
        );
      }
      const reports = collectManifestReports(root, "runner-a");
      expect(reports).toHaveLength(phases.length);
      expect(reports.map((entry) => entry.phase).sort()).toEqual(
        [...phases].sort(),
      );
      expect(reports.some((entry) => entry.runId === otherRunId)).toBeFalse();
      const parsed = normalizeManifestReports(reports);
      expect(parsed.ok).toBeTrue();
      expect(JSON.stringify(reports)).not.toContain("secret");
      expect(JSON.stringify(reports)).not.toContain("do not report");
      expect(reports[0]?.fencingToken).toBe(2);
      expect(reports[0]?.runtimeAvailable).toBeTrue();
      expect(reports[0]?.worktreePresent).toBeTrue();
      const failed = reports.find((entry) => entry.phase === "failed");
      expect(failed?.outcomeStatus).toBe("failed");
      const running = reports.find((entry) => entry.phase === "running");
      expect(running?.runtimeAvailable).toBeTrue();
      expect(running?.worktreePresent).toBeTrue();
      expect(
        reports.find((entry) => entry.phase === "delivered")
          ?.deliveryPersisted,
      ).toBeTrue();
      expect(reports.find((entry) => entry.phase === "allocated")).toBeDefined();
      expect(
        reports.find((entry) => entry.phase === "cleanup-deferred"),
      ).toBeDefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("reports run directories whose runtime is absent as facts, not as cleanup", () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "sf-report-")));
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(runRoot, { recursive: true });
      writeManifest(
        baseManifest(root, runId, {
          runnerId: "runner-a",
          phase: "failed",
          outcome: {
            status: "failed",
            error: "interrupted",
            result: {},
          },
        }),
      );
      rmSync(runRoot, { recursive: true, force: true });
      // A manifest cannot be listed when its runtime root is gone; absence is
      // simply not reported as a successful or cleaned manifest.
      const reports = collectManifestReports(root, "runner-a");
      expect(reports).toEqual([]);
      expect(
        reports.some(
          (entry) => entry.phase === "cleaned" || entry.phase === "delivered",
        ),
      ).toBeFalse();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("posts reports to the Runner reconciliation endpoint with a stable signature", async () => {
    const root = tempRoot("sf-report-post-");
    try {
      const runId = crypto.randomUUID();
      const runRoot = path.join(root, "runs", runId);
      mkdirSync(runRoot, { recursive: true });
      writeManifest(
        baseManifest(root, runId, {
          runnerId: "runner a/1",
          phase: "running",
          fencingToken: 1,
        }),
      );
      const reports = collectManifestReports(root, "runner a/1");
      const calls: Array<{ url: string; body: unknown }> = [];
      const client = {
        async get() {
          return undefined;
        },
        async post(url: string, body: unknown) {
          calls.push({ url, body });
          return {
            runnerId: "runner a/1",
            reportedAt: "2026-12-18T12:00:00.000Z",
            changedRunIds: [],
          };
        },
      } as RunnerClient;
      const result = await reportRunnerManifests(
        client,
        "runner a/1",
        reports,
      );
      expect(calls).toEqual([
        {
          url: "/api/runners/runner%20a%2F1/reconcile",
          body: { manifests: reports },
        },
      ]);
      expect(result.runnerId).toBe("runner a/1");
      expect(manifestReportsSignature(reports)).toBe(
        manifestReportsSignature(collectManifestReports(root, "runner a/1")),
      );
      expect(manifestReportsSignature(reports)).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
