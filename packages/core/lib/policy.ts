import {
  RESOURCE_KINDS,
  RESOURCE_KIND_METADATA,
  type CacheBudgetEvaluation,
  type CacheBudgetProjectSummary,
  type CacheBudgetResource,
  type CleanupEligibility,
  type CleanupPolicy,
  type CleanupTrigger,
  type ResourceExpiry,
  type ResourceKind,
} from "./types";

const DEFAULT_TTL_SECONDS = Object.fromEntries(
  RESOURCE_KINDS.map((kind) => [
    kind,
    RESOURCE_KIND_METADATA[kind].defaultTtlSeconds,
  ]),
) as Record<ResourceKind, number>;

export const DEFAULT_CLEANUP_POLICY: CleanupPolicy = {
  ttlSeconds: DEFAULT_TTL_SECONDS,
  cacheBudgetBytes: 1024 * 1024 * 1024,
  diskPressureFreeMb: 8 * 1024,
};

function parseInstant(value: Date | string | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  return Date.now();
}

export function resourceExpiry(
  resource: { kind: ResourceKind; createdAt?: string | null },
  policy: Pick<CleanupPolicy, "ttlSeconds">,
  now: Date | string = new Date(),
): ResourceExpiry {
  const ttlValue = policy.ttlSeconds[resource.kind];
  const ttlSeconds =
    typeof ttlValue === "number" && Number.isFinite(ttlValue) && ttlValue >= 0
      ? ttlValue
      : 0;
  const nowMs = parseInstant(now);
  const createdMs =
    typeof resource.createdAt === "string"
      ? Date.parse(resource.createdAt)
      : Number.NaN;
  const ageSeconds =
    Number.isFinite(nowMs) && Number.isFinite(createdMs)
      ? Math.max(0, Math.floor((nowMs - createdMs) / 1000))
      : null;
  const expired = ageSeconds !== null && ageSeconds >= ttlSeconds;
  return { kind: resource.kind, ageSeconds, ttlSeconds, expired };
}

/**
 * Expiry and cache-budget excess only make a resource eligible for evaluation.
 * Ownership, active consumers and persisted delivery are checked separately by
 * `evaluateCleanup`.
 */
export function evaluateCleanupEligibility(
  resource: { kind: ResourceKind; createdAt?: string | null },
  policy: CleanupPolicy,
  options: {
    trigger?: CleanupTrigger;
    now?: Date | string;
    cacheExcess?: boolean;
  } = {},
): CleanupEligibility {
  const expiry = resourceExpiry(resource, policy, options.now ?? new Date());
  const cacheExcess = resource.kind === "cache" && options.cacheExcess === true;
  const gated =
    options.trigger === "periodic" || options.trigger === "disk-pressure";
  if (!gated) {
    return {
      expired: expiry.expired,
      cacheExcess,
      eligible: true,
      reasons: [],
      expiry,
    };
  }
  if (expiry.expired || cacheExcess) {
    return {
      expired: expiry.expired,
      cacheExcess,
      eligible: true,
      reasons: [],
      expiry,
    };
  }
  const reason =
    resource.kind === "cache"
      ? "cache is within budget and has not expired"
      : `resource has not expired (ttl ${expiry.ttlSeconds}s)`;
  return {
    expired: false,
    cacheExcess: false,
    eligible: false,
    reasons: [reason],
    expiry,
  };
}

function validBudget(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

function parseInstantMs(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function evaluateCacheBudget(
  resources: CacheBudgetResource[],
  policy: Pick<CleanupPolicy, "cacheBudgetBytes" | "cacheBudgetBytesByProject">,
): CacheBudgetEvaluation {
  const groups = new Map<string | null, Array<{ resource: CacheBudgetResource; index: number }>>();
  resources.forEach((resource, index) => {
    const projectId =
      typeof resource.projectId === "string" && resource.projectId
        ? resource.projectId
        : null;
    const group = groups.get(projectId) ?? [];
    group.push({ resource, index });
    groups.set(projectId, group);
  });

  const byProject: CacheBudgetProjectSummary[] = [];
  const excessIds: string[] = [];
  let totalBytes = 0;
  let budgetBytes = 0;
  let excessBytes = 0;

  const orderedProjects = [...groups.keys()].sort((left, right) =>
    (left ?? "").localeCompare(right ?? ""),
  );
  for (const projectId of orderedProjects) {
    const entries = groups.get(projectId) ?? [];
    const override =
      projectId !== null
        ? policy.cacheBudgetBytesByProject?.[projectId]
        : undefined;
    const budget = validBudget(override ?? policy.cacheBudgetBytes);
    let groupTotal = 0;
    for (const { resource } of entries) {
      groupTotal += validBudget(resource.approximateBytes);
    }
    const groupExcess = Math.max(0, groupTotal - budget);
    const selected = new Set<string>();
    if (groupExcess > 0) {
      const oldestFirst = [...entries].sort((left, right) => {
        const age = parseInstantMs(left.resource.createdAt) - parseInstantMs(right.resource.createdAt);
        if (age !== 0) return age;
        const leftId = left.resource.id ?? `resource:${left.index}`;
        const rightId = right.resource.id ?? `resource:${right.index}`;
        return leftId.localeCompare(rightId);
      });
      let remaining = groupTotal;
      for (const { resource, index } of oldestFirst) {
        if (remaining <= budget) break;
        const id = resource.id ?? `resource:${index}`;
        selected.add(id);
        remaining -= validBudget(resource.approximateBytes);
      }
    }
    const groupIds = [...selected];
    excessIds.push(...groupIds);
    totalBytes += groupTotal;
    budgetBytes += budget;
    excessBytes += groupExcess;
    byProject.push({
      projectId,
      totalBytes: groupTotal,
      budgetBytes: budget,
      excessBytes: groupExcess,
      overBudget: groupExcess > 0,
      excessIds: groupIds,
    });
  }

  return {
    totalBytes,
    budgetBytes:
      groups.size === 0 ? validBudget(policy.cacheBudgetBytes) : budgetBytes,
    excessBytes,
    overBudget: excessBytes > 0,
    excessIds,
    byProject,
  };
}
