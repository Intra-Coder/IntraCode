import { cleanupGuardReasons } from "./cleanup";
import { isPlainObject } from "./context";

export const RETENTION_ITEM_KINDS = [
  "artifact",
  "recovery-copy",
  "run-result",
  "recovery-area",
] as const;

export type RetentionItemKind = (typeof RETENTION_ITEM_KINDS)[number];

export interface RetentionPolicy {
  ttlSeconds: Record<RetentionItemKind, number>;
}

const HOUR_SECONDS = 60 * 60;
const DAY_SECONDS = 24 * HOUR_SECONDS;

export const DEFAULT_RETENTION_POLICY: RetentionPolicy = {
  ttlSeconds: {
    artifact: 30 * DAY_SECONDS,
    "recovery-copy": 14 * DAY_SECONDS,
    "run-result": 30 * DAY_SECONDS,
    "recovery-area": 7 * DAY_SECONDS,
  },
};

const RETENTION_KINDS = new Set<string>(RETENTION_ITEM_KINDS);

function isValidTtl(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function validateRetentionPolicy(
  policy: Record<string, unknown>,
): string[] {
  if (!isPlainObject(policy)) return ["project policy must be an object"];
  if (!("retention" in policy)) return [];
  const retention = policy.retention;
  if (!isPlainObject(retention)) {
    return ["retention must be an object with ttlSeconds"];
  }
  const errors: string[] = [];
  for (const key of Object.keys(retention)) {
    if (key !== "ttlSeconds")
      errors.push(`retention.${key} is not supported`);
  }
  if (!("ttlSeconds" in retention)) {
    if (errors.length === 0) errors.push("retention.ttlSeconds is required");
    return errors;
  }
  const ttlSeconds = retention.ttlSeconds;
  if (!isPlainObject(ttlSeconds)) {
    errors.push("retention.ttlSeconds must be an object");
    return errors;
  }
  for (const [kind, value] of Object.entries(ttlSeconds)) {
    if (!RETENTION_KINDS.has(kind)) {
      errors.push(`retention.ttlSeconds.${kind} is not supported`);
      continue;
    }
    if (!isValidTtl(value)) {
      errors.push(
        `retention.ttlSeconds.${kind} must be a non-negative finite number`,
      );
    }
  }
  return errors;
}

export function resolveRetentionPolicy(policy: unknown): RetentionPolicy {
  const ttlSeconds = { ...DEFAULT_RETENTION_POLICY.ttlSeconds };
  if (!isPlainObject(policy)) return { ttlSeconds };
  const retention = policy.retention;
  if (!isPlainObject(retention)) return { ttlSeconds };
  const overrides = retention.ttlSeconds;
  if (!isPlainObject(overrides)) return { ttlSeconds };
  for (const kind of RETENTION_ITEM_KINDS) {
    const value = overrides[kind];
    if (isValidTtl(value)) ttlSeconds[kind] = value;
  }
  return { ttlSeconds };
}

export interface RetentionExpiry {
  kind: RetentionItemKind;
  ageSeconds: number | null;
  ttlSeconds: number;
  expiresAt: string | null;
  expired: boolean;
}

function parseInstant(value: Date | string | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  return Date.now();
}

export function retentionItemExpiry(
  item: { kind: RetentionItemKind; createdAt?: string | null },
  policy: Pick<RetentionPolicy, "ttlSeconds">,
  now: Date | string = new Date(),
): RetentionExpiry {
  const ttlValue = policy.ttlSeconds[item.kind];
  const ttlSeconds = isValidTtl(ttlValue) ? ttlValue : 0;
  const nowMs = parseInstant(now);
  const createdMs =
    typeof item.createdAt === "string" ? Date.parse(item.createdAt) : Number.NaN;
  const ageSeconds =
    Number.isFinite(nowMs) && Number.isFinite(createdMs)
      ? Math.max(0, Math.floor((nowMs - createdMs) / 1000))
      : null;
  const expiresAt =
    Number.isFinite(createdMs) && Number.isFinite(nowMs)
      ? new Date(createdMs + ttlSeconds * 1000).toISOString()
      : null;
  return {
    kind: item.kind,
    ageSeconds,
    ttlSeconds,
    expiresAt,
    expired: ageSeconds !== null && ageSeconds >= ttlSeconds,
  };
}

export type RetentionLifecycle =
  | "active"
  | "in-review"
  | "in-integration"
  | "accepted"
  | "terminal"
  | "unknown";

export interface RetentionItemFacts {
  id: string;
  kind: RetentionItemKind;
  runId: string | null;
  owner: "factory" | "unknown";
  shared?: boolean;
  createdAt?: string | null;
  activeConsumers?: number;
  lifecycle?: RetentionLifecycle;
  deliveryPersisted: boolean;
  changesPresent?: boolean;
  approximateBytes?: number;
  path?: string | null;
}

export type RetentionStatus =
  | "retained"
  | "protected"
  | "expirable"
  | "deferred";

export interface RetentionEvaluation {
  id: string;
  kind: RetentionItemKind;
  runId: string | null;
  owner: "factory" | "unknown";
  shared: boolean;
  createdAt: string | null;
  approximateBytes: number;
  ageSeconds: number | null;
  ttlSeconds: number;
  expiresAt: string | null;
  expired: boolean;
  lifecycle: RetentionLifecycle;
  protected: boolean;
  protectedReasons: string[];
  cleanupCandidate: boolean;
  cleanupAllowed: boolean;
  cleanupReasons: string[];
  reasons: string[];
  status: RetentionStatus;
  reason: string;
}

const LIFECYCLE_PROTECTION: Partial<
  Record<RetentionLifecycle, string>
> = {
  active: "run is still active",
  "in-review": "delivery is in review",
  "in-integration": "delivery is in integration",
  unknown: "run lifecycle is unknown",
};

export function evaluateRetentionItem(
  facts: RetentionItemFacts,
  policy: Pick<RetentionPolicy, "ttlSeconds">,
  options: { now?: Date | string } = {},
): RetentionEvaluation {
  const now = options.now ?? new Date();
  const expiry = retentionItemExpiry(
    { kind: facts.kind, createdAt: facts.createdAt },
    policy,
    now,
  );
  const lifecycle: RetentionLifecycle = facts.lifecycle ?? "unknown";
  const shared = facts.shared === true;
  const protectedReasons: string[] = [];
  if (facts.owner !== "factory") {
    protectedReasons.push("ownership is not proven");
  }
  if (shared) {
    protectedReasons.push("shared resource is never removed");
  }
  const lifecycleReason = LIFECYCLE_PROTECTION[lifecycle];
  if (lifecycleReason) protectedReasons.push(lifecycleReason);
  const acceptedProtected =
    lifecycle === "accepted" && !expiry.expired && facts.owner === "factory";
  if (acceptedProtected) {
    protectedReasons.push("accepted delivery protected until retention deadline");
  }

  const cleanupReasons = cleanupGuardReasons(
    {
      owner: facts.owner,
      runId: facts.runId,
      activeConsumers: facts.activeConsumers ?? 0,
      shared,
      path: facts.path ?? null,
      refuseBroadProtectedPath: typeof facts.path === "string",
    },
    {
      artifactPersisted: facts.deliveryPersisted,
      changesPresent: facts.changesPresent ?? false,
      commitPersisted: true,
      bundlePersisted: false,
    },
  );

  const hardProtected = protectedReasons.length > 0;
  const cleanupAllowed =
    !hardProtected && cleanupReasons.length === 0;
  const cleanupCandidate = expiry.expired && cleanupAllowed;

  let status: RetentionStatus;
  const reasons: string[] = [];
  let reason = "";
  if (hardProtected) {
    status = "protected";
    reasons.push(...protectedReasons);
    reason = protectedReasons.join("; ");
  } else if (!expiry.expired) {
    status = "retained";
    const windowReason = `within retention window (ttl ${expiry.ttlSeconds}s${
      expiry.ageSeconds !== null ? `, age ${expiry.ageSeconds}s` : ""
    })`;
    reasons.push(windowReason);
    reason = windowReason;
  } else if (cleanupAllowed) {
    status = "expirable";
    const windowReason = `retention expired (ttl ${expiry.ttlSeconds}s, age ${
      expiry.ageSeconds ?? "unknown"
    }s); ownership proven; zero active consumers; delivery persisted`;
    reasons.push(windowReason);
    reason = windowReason;
  } else {
    status = "deferred";
    reasons.push(
      `retention expired (ttl ${expiry.ttlSeconds}s, age ${
        expiry.ageSeconds ?? "unknown"
      }s)`,
      ...cleanupReasons,
    );
    reason = cleanupReasons.join("; ");
  }

  return {
    id: facts.id,
    kind: facts.kind,
    runId: facts.runId,
    owner: facts.owner,
    shared,
    createdAt:
      typeof facts.createdAt === "string" ? facts.createdAt : null,
    approximateBytes:
      typeof facts.approximateBytes === "number" &&
      Number.isFinite(facts.approximateBytes) &&
      facts.approximateBytes > 0
        ? facts.approximateBytes
        : 0,
    ageSeconds: expiry.ageSeconds,
    ttlSeconds: expiry.ttlSeconds,
    expiresAt: expiry.expiresAt,
    expired: expiry.expired,
    lifecycle,
    protected: hardProtected,
    protectedReasons,
    cleanupCandidate,
    cleanupAllowed,
    cleanupReasons,
    reasons,
    status,
    reason,
  };
}

export interface RetentionPlan {
  generatedAt: string;
  policy: RetentionPolicy;
  items: RetentionEvaluation[];
  retained: RetentionEvaluation[];
  protected: RetentionEvaluation[];
  expirable: RetentionEvaluation[];
  deferred: RetentionEvaluation[];
  candidates: RetentionEvaluation[];
}

export function planRetention(
  items: readonly RetentionItemFacts[],
  policy: RetentionPolicy,
  options: { now?: Date | string } = {},
): RetentionPlan {
  const nowValue = options.now ?? new Date();
  const nowDate =
    nowValue instanceof Date
      ? nowValue
      : new Date(Number.isFinite(Date.parse(nowValue)) ? nowValue : Date.now());
  const evaluations = items.map((entry) =>
    evaluateRetentionItem(entry, policy, { now: nowDate }),
  );
  return {
    generatedAt: nowDate.toISOString(),
    policy,
    items: evaluations,
    retained: evaluations.filter((entry) => entry.status === "retained"),
    protected: evaluations.filter((entry) => entry.status === "protected"),
    expirable: evaluations.filter((entry) => entry.status === "expirable"),
    deferred: evaluations.filter((entry) => entry.status === "deferred"),
    candidates: evaluations.filter((entry) => entry.cleanupCandidate),
  };
}
