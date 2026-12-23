import {
  evaluateCacheBudget,
  type CacheBudgetEvaluation,
  type CacheBudgetResource,
  type CleanupPolicy,
  type CleanupTrigger,
  type DeliveryProof,
} from "@software-factory/core";
import type { RunnerClient } from "./client";
import {
  cleanupRunResources,
  manifestResourceEntries,
  resourceId,
} from "./cleanup";
import type { DatabaseAdapter } from "./database";
import {
  postCleanupEvent,
  verifyPersistedDelivery,
} from "./delivery";
import { scanInventory } from "./inventory";
import { listManifests, type RunManifest } from "./runtime";

const NO_PERSISTED_DELIVERY: DeliveryProof = {
  artifactPersisted: false,
  changesPresent: true,
  commitPersisted: false,
  bundlePersisted: false,
};

export interface SweepRunResourcesOptions {
  runtimeRoot: string;
  policy: CleanupPolicy;
  trigger: Extract<CleanupTrigger, "periodic" | "disk-pressure">;
  now?: Date;
  database?: DatabaseAdapter;
  runnerId?: string;
  client?: RunnerClient;
}

export interface SweepRunResourcesResult {
  trigger: CleanupTrigger;
  evaluated: string[];
  changed: string[];
  cacheBudget: CacheBudgetEvaluation;
}

function cacheKeyForPath(
  manifest: RunManifest,
  cachePath: string,
): string | null {
  const entries = manifestResourceEntries(manifest);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (
      typeof entry === "object" &&
      entry !== null &&
      entry.kind === "cache" &&
      entry.path === cachePath
    ) {
      return `${manifest.runId}:${resourceId(entry, index)}`;
    }
  }
  return null;
}

/**
 * Periodic/disk-pressure cleanup over valid manifests. It only evaluates
 * manifests already synced (unsynced ones are resumed by Run reconciliation),
 * and never touches manifests, resources or databases without ownership proof.
 */
export async function sweepRunResources(
  options: SweepRunResourcesOptions,
): Promise<SweepRunResourcesResult> {
  const now = options.now ?? new Date();
  const manifests = listManifests(options.runtimeRoot)
    .filter(
      (manifest) =>
        options.runnerId === undefined ||
        manifest.runnerId === options.runnerId,
    )
    .sort((left, right) => left.runId.localeCompare(right.runId));
  const byRunId = new Map(manifests.map((manifest) => [manifest.runId, manifest]));

  const scan = scanInventory(options.runtimeRoot, now);
  const cacheResources: CacheBudgetResource[] = [];
  for (const resource of scan.owned) {
    if (
      resource.kind !== "cache" ||
      !resource.runId ||
      !resource.path ||
      !resource.createdAt
    )
      continue;
    const manifest = byRunId.get(resource.runId);
    if (!manifest) continue;
    const key = cacheKeyForPath(manifest, resource.path);
    if (!key) continue;
    cacheResources.push({
      id: key,
      runId: resource.runId,
      projectId: manifest.projectId,
      approximateBytes: resource.approximateBytes,
      createdAt: resource.createdAt,
    });
  }
  const cacheBudget = evaluateCacheBudget(cacheResources, options.policy);
  const excessCacheKeys = new Set(cacheBudget.excessIds);

  const evaluated: string[] = [];
  const changed: string[] = [];
  for (const manifest of manifests) {
    if (!manifest.synced) continue;
    if (
      manifest.cleanup?.outcome === "completed" ||
      manifest.cleanup?.outcome === "blocked"
    ) {
      // Retry event delivery after a crash between saving the cleanup record
      // and posting its event; the signature prevents duplicate events.
      if (options.client && manifest.cleanup) {
        await postCleanupEvent(manifest, options.client);
      }
      continue;
    }
    evaluated.push(manifest.runId);
    const before = JSON.stringify(manifest.cleanup ?? null);
    const verifiedDelivery = await verifyPersistedDelivery(manifest, {
      client: options.client,
    });
    const proof = verifiedDelivery.ok
      ? verifiedDelivery.proof
      : {
          ...NO_PERSISTED_DELIVERY,
          verificationNote: verifiedDelivery.reasons.join("; "),
        };
    const record = await cleanupRunResources(
      manifest,
      options.runtimeRoot,
      proof,
      options.database,
      {
        trigger: options.trigger,
        policy: options.policy,
        now,
        excessCacheKeys,
        // Synced manifests already observed Run databases when finishing;
        // periodic sweeps avoid re-reading the whole cluster catalog.
        observeDatabases: false,
      },
    );
    if (JSON.stringify(record) !== before) changed.push(manifest.runId);
    if (options.client && manifest.cleanup) {
      await postCleanupEvent(manifest, options.client);
    }
  }

  return { trigger: options.trigger, evaluated, changed, cacheBudget };
}
