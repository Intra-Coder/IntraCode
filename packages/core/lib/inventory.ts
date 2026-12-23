import {
  RESOURCE_KINDS,
  type InventoryResource,
  type PendingResourceSummary,
  type ResourceKindSummary,
} from "./types";

function ageSeconds(
  resource: InventoryResource,
  nowMs: number,
): number | null {
  if (!resource.createdAt) return null;
  const createdMs = Date.parse(resource.createdAt);
  if (!Number.isFinite(createdMs)) return null;
  return Math.max(0, Math.floor((nowMs - createdMs) / 1000));
}

/**
 * Aggregates the local inventory into the pending-resource summary sent in the
 * Runner heartbeat. Owned and unknown resources stay distinguishable at every
 * level so unknown resources are visible but never treated as owned.
 */
export function summarizeInventory(
  resources: InventoryResource[],
  generatedAt: string = new Date().toISOString(),
): PendingResourceSummary {
  const parsedNow = Date.parse(generatedAt);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const byKind: ResourceKindSummary[] = [];

  for (const kind of RESOURCE_KINDS) {
    const matching = resources.filter((resource) => resource.kind === kind);
    if (matching.length === 0) continue;
    let ownedCount = 0;
    let unknownCount = 0;
    let approximateBytes = 0;
    let oldestAgeSeconds: number | null = null;
    for (const resource of matching) {
      if (resource.owner === "factory") ownedCount += 1;
      else unknownCount += 1;
      const bytes = Number.isFinite(resource.approximateBytes)
        ? Math.max(0, resource.approximateBytes)
        : 0;
      approximateBytes += bytes;
      const age = ageSeconds(resource, nowMs);
      if (age !== null && (oldestAgeSeconds === null || age > oldestAgeSeconds))
        oldestAgeSeconds = age;
    }
    byKind.push({
      kind,
      count: matching.length,
      ownedCount,
      unknownCount,
      approximateBytes,
      oldestAgeSeconds,
    });
  }

  let ownedCount = 0;
  let unknownCount = 0;
  let approximateBytes = 0;
  let oldestAgeSeconds: number | null = null;
  for (const entry of byKind) {
    ownedCount += entry.ownedCount;
    unknownCount += entry.unknownCount;
    approximateBytes += entry.approximateBytes;
    if (
      entry.oldestAgeSeconds !== null &&
      (oldestAgeSeconds === null || entry.oldestAgeSeconds > oldestAgeSeconds)
    )
      oldestAgeSeconds = entry.oldestAgeSeconds;
  }

  return {
    totalCount: ownedCount + unknownCount,
    ownedCount,
    unknownCount,
    approximateBytes,
    oldestAgeSeconds,
    byKind,
    generatedAt,
  };
}
