import type { RunnerClient } from "./client";
import { verifyManifestContext } from "./context";
import type { DatabaseAdapter } from "./database";
import {
  assertContextReachable,
  failContextManifest,
  failManifest,
  finish,
} from "./delivery";
import { listManifests, type RunManifest } from "./runtime";

/**
 * Fails an unsynced manifest interrupted before delivery. A Run that reached
 * `running` already holds a context copy, so it is checked against the
 * Orchestrator first and a bad context is recorded as the failure reason.
 * An unreachable Orchestrator (`unavailable`) throws so the reconciliation
 * retries without recording a context failure, and a context the
 * Orchestrator already finalized (terminal Run) is accepted when its
 * execution checksum matches the local copy. Returns whether the manifest
 * was failed here.
 */
export async function failInterruptedManifest(
  m: RunManifest,
  root: string,
  client: RunnerClient,
  database?: DatabaseAdapter,
): Promise<boolean> {
  if (m.phase === "allocated") {
    await failManifest(m, root, "failed", { database });
    return true;
  }
  if (m.phase === "running") {
    const verification = await verifyManifestContext(m, client, {
      allowFinalized: true,
    });
    if (!verification.ok) {
      assertContextReachable(verification.reason);
      await failContextManifest(
        m,
        root,
        verification.reason,
        "failed",
        database,
      );
    } else {
      await failManifest(m, root, "failed", { database });
    }
    return true;
  }
  return false;
}

export async function reconcileManifests(input: {
  root: string;
  runnerId: string;
  client: RunnerClient;
  database?: DatabaseAdapter;
}): Promise<{ complete: boolean; pending: number }> {
  const { root, runnerId, client, database } = input;
  const manifests = listManifests(root).filter((m) => m.runnerId === runnerId);
  const pending = manifests.filter((m) => m.phase !== "cleaned").length;
  for (const m of manifests) {
    if (m.synced) continue;
    await failInterruptedManifest(m, root, client, database);
    await finish(m, root, client, database);
    if (!m.synced) return { complete: false, pending };
  }
  return { complete: true, pending };
}
