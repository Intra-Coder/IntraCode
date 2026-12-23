import { existsSync } from "node:fs";
import type {
  CleanupPolicy,
  RunnerManifestReport,
  RunnerSnapshot,
} from "@software-factory/core";
import type { RunnerClient } from "./client";
import { collectManifestReportsFromManifests } from "./reconciliation";
import { preserveRunForRecovery } from "./cleanup";
import { verifyManifestContext } from "./context";
import { observeRunDatabases, type DatabaseAdapter } from "./database";
import {
  assertContextReachable,
  failContextManifest,
  finish,
} from "./delivery";
import { diskPressureActive } from "./policy";
import { observeRunProcessGroup } from "./process-observe";
import {
  buildHostLossDescriptor,
  manifestRecoveryReference,
  preservedFromCleanup,
} from "./recovery";
import {
  listManifests,
  terminateProcessGroup,
  writeManifest,
  type RunManifest,
} from "./runtime";
import {
  sweepRunResources,
  type SweepRunResourcesResult,
} from "./sweep";

export interface ReconcileState {
  lastPeriodicCleanupAt: number | null;
  lastPressureCleanupAt: number | null;
}

export function createReconcileState(): ReconcileState {
  return { lastPeriodicCleanupAt: null, lastPressureCleanupAt: null };
}

export interface ReconcileDeps {
  runtimeRoot: string;
  runnerId: string;
  client: RunnerClient;
  database?: DatabaseAdapter;
  policy: CleanupPolicy;
  cleanupIntervalMs: number;
  pressureIntervalMs?: number;
  now?: () => number;
}

export interface ReconcileOptions {
  snapshot?: Pick<RunnerSnapshot, "freeDiskMb" | "stage">;
}

export interface ReconcileResult {
  complete: boolean;
  pending: number;
  failed: string[];
  swept: SweepRunResourcesResult | null;
  reports: RunnerManifestReport[];
}

export interface FailRunOptions {
  client?: RunnerClient;
  hostLoss?: { missing: string[] };
  error?: string;
}

export async function failRun(
  m: RunManifest,
  runtimeRoot: string,
  database: DatabaseAdapter | undefined,
  status: "cancelled" | "failed",
  options: FailRunOptions | string = {},
): Promise<void> {
  const failOptions: FailRunOptions =
    typeof options === "string" ? { error: options } : options;
  if (m.process) {
    observeRunProcessGroup(m, m.process.pgid, { leaderPid: m.process.pid });
    terminateProcessGroup(m.process);
  }
  if (database) {
    try {
      observeRunDatabases(m, database);
    } catch {
      // Cleanup retries observation when the adapter becomes available.
    }
  }
  const hostLoss = failOptions.hostLoss !== undefined;
  const reason = hostLoss
    ? "recovery: host lost; no verified delivery; preserved for recovery"
    : "no verified delivery; preserved for recovery";
  let cleanup = m.cleanup;
  if (!cleanup) {
    cleanup = await preserveRunForRecovery(m, runtimeRoot, reason);
  }
  const recoveryDescriptor =
    hostLoss && failOptions.client
      ? await buildHostLossDescriptor({
          client: failOptions.client,
          runId: m.runId,
          missing: failOptions.hostLoss!.missing,
          manifestValid: true,
          runtimeAvailable: existsSync(m.runRoot),
          worktreePreserved: existsSync(m.worktreePath),
          reference: manifestRecoveryReference(m),
          preserved: preservedFromCleanup(m),
        })
      : null;
  m.phase = "failed";
  m.outcome = {
    status,
    error:
      failOptions.error ??
      (hostLoss
        ? "recovery: host loss; no verified delivery; preserved evidence"
        : "no verified delivery; inspect preserved runtime"),
    result: {
      ...(m.baseCommit ? { baseCommit: m.baseCommit } : {}),
      worktreePath: m.worktreePath,
      worktreePreserved: existsSync(m.worktreePath),
      cleanup,
      ...(recoveryDescriptor
        ? { reason: "recovery", recovery: recoveryDescriptor }
        : {}),
    },
  };
  writeManifest(m);
}

function worktreeMissingUnexpectedly(m: RunManifest): boolean {
  if (existsSync(m.worktreePath)) return false;
  if (!["running", "delivered", "cleanup-deferred"].includes(m.phase))
    return false;
  if (m.phase === "cleanup-deferred") {
    const recorded = m.cleanup?.resources.find(
      (resource) => resource.kind === "worktree",
    );
    if (recorded?.outcome === "removed" || recorded?.outcome === "absent")
      return false;
  }
  return true;
}

/**
 * Reconcile this Runner's valid manifests and, on the configured cadence or
 * under disk pressure, sweep pending owned resources with the same cleanup
 * proofs. The clock is injectable so tests stay deterministic and timer-free.
 */
export async function reconcileRunner(
  deps: ReconcileDeps,
  state: ReconcileState = createReconcileState(),
  options: ReconcileOptions = {},
): Promise<ReconcileResult> {
  const manifests = listManifests(deps.runtimeRoot).filter(
    (manifest) => manifest.runnerId === deps.runnerId,
  );
  const pending = manifests.filter((manifest) => manifest.phase !== "cleaned")
    .length;
  let complete = true;
  const failed: string[] = [];
  for (const manifest of manifests) {
    if (manifest.synced) continue;
    try {
      const hostLost = worktreeMissingUnexpectedly(manifest);
      if (manifest.phase === "allocated") {
        await failRun(manifest, deps.runtimeRoot, deps.database, "failed");
        failed.push(manifest.runId);
      } else if (manifest.phase === "running") {
        const verification = await verifyManifestContext(
          manifest,
          deps.client,
          { allowFinalized: true },
        );
        if (!verification.ok) {
          assertContextReachable(verification.reason);
          await failContextManifest(
            manifest,
            deps.runtimeRoot,
            verification.reason,
            "failed",
            deps.database,
          );
        } else if (hostLost) {
          await failRun(
            manifest,
            deps.runtimeRoot,
            deps.database,
            "failed",
            { client: deps.client, hostLoss: { missing: ["worktree"] } },
          );
        } else {
          await failRun(manifest, deps.runtimeRoot, deps.database, "failed");
        }
        failed.push(manifest.runId);
      } else if (
        hostLost &&
        (manifest.phase === "delivered" ||
          manifest.phase === "cleanup-deferred")
      ) {
        await failRun(
          manifest,
          deps.runtimeRoot,
          deps.database,
          "failed",
          { client: deps.client, hostLoss: { missing: ["worktree"] } },
        );
        failed.push(manifest.runId);
      }
      await finish(manifest, deps.runtimeRoot, deps.client, deps.database);
      if (!manifest.synced) complete = false;
    } catch (error) {
      // A single manifest failure must not prevent reporting this Runner's
      // remaining manifests and clearing its reconciliation gate.
      complete = false;
      if (!failed.includes(manifest.runId)) failed.push(manifest.runId);
      console.error(
        `[runner] reconcile failed for ${manifest.runId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  const nowMs = (deps.now ?? Date.now)();
  const pressure = options.snapshot
    ? diskPressureActive(options.snapshot, deps.policy)
    : false;
  const pressureIntervalMs =
    deps.pressureIntervalMs ?? Math.min(deps.cleanupIntervalMs, 5_000);
  const pressureDue =
    pressure &&
    (state.lastPressureCleanupAt === null ||
      nowMs - state.lastPressureCleanupAt >= pressureIntervalMs);
  const periodicDue =
    state.lastPeriodicCleanupAt === null ||
    nowMs - state.lastPeriodicCleanupAt >= deps.cleanupIntervalMs;

  let swept: SweepRunResourcesResult | null = null;
  if (pressureDue || periodicDue) {
    const trigger = pressureDue ? "disk-pressure" : "periodic";
    swept = await sweepRunResources({
      runtimeRoot: deps.runtimeRoot,
      policy: deps.policy,
      trigger,
      now: new Date(nowMs),
      database: deps.database,
      runnerId: deps.runnerId,
      client: deps.client,
    });
    if (pressureDue) state.lastPressureCleanupAt = nowMs;
    state.lastPeriodicCleanupAt = nowMs;
  }

  return {
    complete,
    pending,
    failed,
    swept,
    reports: collectManifestReportsFromManifests(
      manifests,
      deps.runnerId,
    ),
  };
}
