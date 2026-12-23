import {
  DEFAULT_CLEANUP_POLICY,
  RESOURCE_KINDS,
  RESOURCE_KIND_METADATA,
  type CleanupPolicy,
  type ResourceKind,
  type RunnerSnapshot,
} from "@software-factory/core";

const DEFAULT_CLEANUP_INTERVAL_MS = 60_000;

const TTL_ENV: Record<ResourceKind, string> = Object.fromEntries(
  RESOURCE_KINDS.map((kind) => [kind, RESOURCE_KIND_METADATA[kind].ttlEnv]),
) as Record<ResourceKind, string>;

function parseNonNegative(env: NodeJS.ProcessEnv, key: string): number | undefined {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function megabytesToBytes(mb: number): number {
  return Math.floor(mb * 1024 * 1024);
}

function parseProjectBudgets(
  raw: string | undefined,
): Record<string, number> | undefined {
  if (!raw || raw.trim() === "") return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return undefined;
    const budgets: Record<string, number> = {};
    for (const [projectId, value] of Object.entries(parsed)) {
      if (
        projectId.trim() === "" ||
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0
      )
        continue;
      budgets[projectId] = megabytesToBytes(value);
    }
    return Object.keys(budgets).length > 0 ? budgets : undefined;
  } catch {
    return undefined;
  }
}

export function cleanupPolicyFromEnv(env: NodeJS.ProcessEnv): CleanupPolicy {
  const ttlSeconds = { ...DEFAULT_CLEANUP_POLICY.ttlSeconds };
  for (const kind of Object.keys(TTL_ENV) as ResourceKind[]) {
    const value = parseNonNegative(env, TTL_ENV[kind]!);
    if (value !== undefined) ttlSeconds[kind] = value;
  }
  const budgetMb = parseNonNegative(env, "FACTORY_CACHE_BUDGET_MB");
  const projectBudgets = parseProjectBudgets(
    env.FACTORY_CACHE_BUDGETS_MB,
  );
  const pressureMb = parseNonNegative(
    env,
    "FACTORY_CLEANUP_DISK_PRESSURE_MB",
  );
  return {
    ttlSeconds,
    cacheBudgetBytes:
      budgetMb !== undefined
        ? megabytesToBytes(budgetMb)
        : DEFAULT_CLEANUP_POLICY.cacheBudgetBytes,
    ...(projectBudgets ? { cacheBudgetBytesByProject: projectBudgets } : {}),
    diskPressureFreeMb:
      pressureMb !== undefined
        ? pressureMb
        : DEFAULT_CLEANUP_POLICY.diskPressureFreeMb,
  };
}

export function cleanupIntervalMsFromEnv(env: NodeJS.ProcessEnv): number {
  const raw = env.FACTORY_CLEANUP_INTERVAL_MS;
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_CLEANUP_INTERVAL_MS;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : DEFAULT_CLEANUP_INTERVAL_MS;
}

export function diskPressureActive(
  snapshot: Pick<RunnerSnapshot, "freeDiskMb" | "stage">,
  policy: CleanupPolicy,
): boolean {
  if (
    snapshot.stage === "pressure" ||
    snapshot.stage === "critical" ||
    snapshot.stage === "emergency"
  ) {
    return true;
  }
  const threshold = policy.diskPressureFreeMb;
  return (
    typeof threshold === "number" &&
    Number.isFinite(threshold) &&
    threshold >= 0 &&
    typeof snapshot.freeDiskMb === "number" &&
    Number.isFinite(snapshot.freeDiskMb) &&
    snapshot.freeDiskMb <= threshold
  );
}
