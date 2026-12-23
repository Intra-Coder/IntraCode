import {
  cleanBaseAttestationPending,
  evaluateTaskAuthorization,
  resolveWriteOrigin,
  taskChangeNature,
  type WriteOrigin,
} from "@software-factory/core";
import type { GitHubClientAdapter } from "@software-factory/github";
import type { FactoryStore, RunRecord } from "@software-factory/store";
import { restorationProofFromRunResult } from "./authorization";
import { listReservations } from "./reconcile";

export async function evaluateRunAuthorization(
  store: FactoryStore,
  adapter: GitHubClientAdapter,
  env: Record<string, string | undefined>,
  run: RunRecord,
  project: { policy: Record<string, unknown>; baseBranch: string },
  options: { allowPendingCleanBase?: boolean } = {},
) {
  const reservations = await listReservations(store, adapter, env, {
    state: "active",
    runId: run.id,
  });
  return evaluateTaskAuthorization({
    task: run.task,
    policy: project.policy,
    base: project.baseBranch,
    restoration: restorationProofFromRunResult(run.result),
    origin: await writeOriginOf(store, run),
    allowPendingCleanBase: options.allowPendingCleanBase === true,
    sharedResources: run.requirements.sharedResources ?? [],
    reservations,
    runId: run.id,
  });
}

/** Which proof a write Run needs, from its persisted lineage. */
export async function writeOriginOf(
  store: FactoryStore,
  run: RunRecord,
): Promise<WriteOrigin | null> {
  if (
    taskChangeNature(run.task) !== "write" ||
    typeof store.listRunAncestors !== "function"
  )
    return null;
  return resolveWriteOrigin(
    run,
    run.previousRunId ? await store.listRunAncestors(run.id) : [],
  );
}

export async function cleanBaseRequired(
  store: FactoryStore,
  run: RunRecord,
): Promise<boolean> {
  const origin = await writeOriginOf(store, run);
  return origin !== null && cleanBaseAttestationPending(origin);
}
