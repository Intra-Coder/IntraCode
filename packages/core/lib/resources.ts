import {
  CAPACITY_LOST_RESERVATION_REASONS,
  LOST_RESERVATION_REASONS,
  type BlockedRunPlan,
  type LostReservationReason,
  type ReconciliationRunSlice,
  type ResourceAcquisitionDecision,
  type ResourceConflict,
  type ResourceReconciliationPlan,
  type ReservationRenewalDecision,
  type SharedResourceReservation,
  type SharedResourceScope,
} from "./types";

// `opencode run --format json` stays silent for a whole model step (text is
// emitted only when the part ends), so the default must cover the longest
// silent step. It matches the default FACTORY_OPENCODE_TIMEOUT_MS; projects
// that want faster takeover after a Runner crash lower it in their policy.
export const DEFAULT_RESOURCE_TTL_MS = 600_000;
export const MIN_RESOURCE_TTL_MS = 1_000;
export const MAX_RESOURCE_TTL_MS = 86_400_000;
export const MAX_SHARED_RESOURCE_KEY_LENGTH = 200;
const RESOURCE_SCOPES: readonly SharedResourceScope[] = [
  "host",
  "project",
  "global",
];

function validTtl(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= MIN_RESOURCE_TTL_MS &&
    value <= MAX_RESOURCE_TTL_MS
  );
}

export function validateResourceTtlPolicy(
  policy: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  if ("sharedResourceTtlMs" in policy) {
    if (!validTtl(policy.sharedResourceTtlMs))
      errors.push(
        `sharedResourceTtlMs must be an integer between ${MIN_RESOURCE_TTL_MS} and ${MAX_RESOURCE_TTL_MS}`,
      );
  }
  if ("sharedResourceTtlByScopeMs" in policy) {
    const byScope = policy.sharedResourceTtlByScopeMs;
    if (
      !byScope ||
      typeof byScope !== "object" ||
      Array.isArray(byScope)
    ) {
      errors.push("sharedResourceTtlByScopeMs must be an object");
    } else {
      for (const [scope, value] of Object.entries(
        byScope as Record<string, unknown>,
      )) {
        if (!RESOURCE_SCOPES.includes(scope as SharedResourceScope))
          errors.push(`sharedResourceTtlByScopeMs has unknown scope ${scope}`);
        else if (!validTtl(value))
          errors.push(
            `sharedResourceTtlByScopeMs.${scope} must be an integer between ${MIN_RESOURCE_TTL_MS} and ${MAX_RESOURCE_TTL_MS}`,
          );
      }
    }
  }
  return errors;
}

export function resolveResourceTtlMs(
  policy: Record<string, unknown>,
  scope: SharedResourceScope = "global",
): number {
  const byScope = policy.sharedResourceTtlByScopeMs;
  if (byScope && typeof byScope === "object" && !Array.isArray(byScope)) {
    const override = (byScope as Record<string, unknown>)[scope];
    if (validTtl(override)) return override;
  }
  if (validTtl(policy.sharedResourceTtlMs)) return policy.sharedResourceTtlMs;
  return DEFAULT_RESOURCE_TTL_MS;
}

const KEY_BODY = /^[a-z0-9][a-z0-9._:/-]*$/;
const SEGMENT = /^[a-z0-9][a-z0-9._:-]*$/;
const SECRET_LIKE_PATTERNS = [
  /(?:password|passwd|secret|token|api[_-]?key|apikey|authorization|credential|private[_-]?key)\s*[:=]/i,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}\b/,
  /\bsk-[A-Za-z0-9_-]{8,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN/,
  /\/\/[^/\s]*:[^/\s]*@/,
];

export interface SharedResourcesNormalization {
  keys: string[];
  errors: string[];
}

type ReservationSlice = Pick<
  SharedResourceReservation,
  "resourceKey" | "runId" | "state" | "expiresAt"
>;

function keySyntaxError(key: string): string | null {
  if (
    !KEY_BODY.test(key) ||
    key.endsWith("/") ||
    key.includes("//") ||
    key.includes("..")
  )
    return "has invalid characters or path syntax";
  return null;
}

function segmentLooksPortLike(segment: string): boolean {
  return (
    segment === "port" ||
    segment.startsWith("port:") ||
    segment.startsWith("port-") ||
    segment.startsWith("port_")
  );
}

function isPortLikeKey(key: string): boolean {
  if (key.startsWith("host:")) return false;
  let body = key;
  if (key.startsWith("project:")) {
    const rest = key.slice("project:".length);
    const slash = rest.indexOf("/");
    body = slash > 0 ? rest.slice(slash + 1) : "";
  } else if (key.startsWith("global:")) {
    body = key.slice("global:".length);
  }
  return body.split("/").some(segmentLooksPortLike);
}

function scopeSyntaxError(key: string): string | null {
  if (key.startsWith("host:") || key.startsWith("project:")) {
    const rest = key.slice(key.indexOf(":") + 1);
    const slash = rest.indexOf("/");
    if (slash <= 0) return "has invalid scope syntax";
    const identity = rest.slice(0, slash);
    const resource = rest.slice(slash + 1);
    if (
      !SEGMENT.test(identity) ||
      !resource ||
      resource.startsWith("/") ||
      keySyntaxError(resource)
    )
      return "has invalid scope syntax";
    if (isPortLikeKey(key))
      return "looks like a host-bound resource; use host:<host>/<resource>";
    return null;
  }
  if (key.startsWith("global:")) {
    const resource = key.slice("global:".length);
    if (!resource || keySyntaxError(resource))
      return "has invalid scope syntax";
    if (isPortLikeKey(key))
      return "looks like a host-bound resource; use host:<host>/<resource>";
    return null;
  }
  if (isPortLikeKey(key))
    return "looks like a host-bound resource; use host:<host>/<resource>";
  return null;
}

function normalizeKeyCandidate(
  raw: unknown,
  label: string,
): { key?: string; error?: string } {
  if (typeof raw !== "string") return { error: `${label} must be a string` };
  const trimmed = raw.trim();
  if (!trimmed) return { error: `${label} is empty` };
  if (/[\u0000-\u001f\u007f]/.test(raw))
    return { error: `${label} contains control characters` };
  if (/\s/.test(trimmed)) return { error: `${label} contains whitespace` };
  if (trimmed.length > MAX_SHARED_RESOURCE_KEY_LENGTH)
    return {
      error: `${label} exceeds ${MAX_SHARED_RESOURCE_KEY_LENGTH} characters`,
    };
  if (SECRET_LIKE_PATTERNS.some((pattern) => pattern.test(trimmed)))
    return { error: `${label} looks like a secret and is not allowed` };
  const key = trimmed.toLowerCase();
  const syntaxError = keySyntaxError(key);
  if (syntaxError) return { error: `${label} ${syntaxError}` };
  const scopeError = scopeSyntaxError(key);
  if (scopeError) return { error: `${label} ${scopeError}` };
  return { key };
}

export function normalizeSharedResources(
  raw: unknown,
): SharedResourcesNormalization {
  if (raw === undefined) return { keys: [], errors: [] };
  if (!Array.isArray(raw))
    return { keys: [], errors: ["sharedResources must be a list of strings"] };
  const keys: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  raw.forEach((entry, index) => {
    const result = normalizeKeyCandidate(
      entry,
      `shared resource key at index ${index}`,
    );
    if (result.error || !result.key) {
      errors.push(
        result.error ?? `shared resource key at index ${index} is invalid`,
      );
      return;
    }
    if (seen.has(result.key)) return;
    seen.add(result.key);
    keys.push(result.key);
  });
  return { keys, errors };
}

function requireSegment(value: string, label: string): string {
  if (typeof value !== "string") throw new Error(`invalid ${label}`);
  const normalized = value.trim().toLowerCase();
  if (!SEGMENT.test(normalized)) throw new Error(`invalid ${label}`);
  return normalized;
}

function requireResourceName(value: string): string {
  if (typeof value !== "string") throw new Error("invalid shared resource name");
  const normalized = value.trim().toLowerCase();
  if (!normalized || keySyntaxError(normalized))
    throw new Error("invalid shared resource name");
  return normalized;
}

function normalizeKeyOrThrow(candidate: string): string {
  const normalized = normalizeKeyCandidate(candidate, "shared resource key");
  if (!normalized.key)
    throw new Error(normalized.error ?? "invalid shared resource key");
  return normalized.key;
}

export function hostResourceKey(host: string, resource: string): string {
  const identity = requireSegment(host, "host identity");
  const name = requireResourceName(resource);
  return normalizeKeyOrThrow(`host:${identity}/${name}`);
}

export function projectResourceKey(
  projectId: string,
  resource: string,
): string {
  const identity = requireSegment(projectId, "project identity");
  const name = requireResourceName(resource);
  return normalizeKeyOrThrow(`project:${identity}/${name}`);
}

export function globalResourceKey(resource: string): string {
  return normalizeKeyOrThrow(`global:${requireResourceName(resource)}`);
}

export function sharedResourceScope(key: string): SharedResourceScope {
  const normalized = typeof key === "string" ? key.trim().toLowerCase() : "";
  if (normalized.startsWith("host:")) return "host";
  if (normalized.startsWith("project:")) return "project";
  return "global";
}

function scopedIdentity(key: string, prefix: "host:" | "project:"): string {
  const rest = key.slice(prefix.length);
  const slash = rest.indexOf("/");
  return slash > 0 ? rest.slice(0, slash) : "";
}

function normalizeIdentity(value: string): string {
  return value.trim().toLowerCase();
}

export function validateResourceKeysForRun(
  keys: readonly string[],
  options: { projectId?: string; host?: string | null; requireHost?: boolean },
): string[] {
  const errors: string[] = [];
  const expectedProject = options.projectId
    ? normalizeIdentity(options.projectId)
    : undefined;
  const expectedHost =
    typeof options.host === "string" && options.host.trim()
      ? normalizeIdentity(options.host)
      : undefined;
  for (const raw of keys) {
    if (typeof raw !== "string") continue;
    const key = raw.trim().toLowerCase();
    if (key.startsWith("project:")) {
      if (!expectedProject) {
        errors.push(`shared resource key ${key} requires a project identity`);
        continue;
      }
      if (scopedIdentity(key, "project:") !== expectedProject)
        errors.push(
          `shared resource key ${key} does not belong to project ${expectedProject}`,
        );
    } else if (key.startsWith("host:")) {
      if (!expectedHost) {
        if (options.requireHost)
          errors.push(
            `shared resource key ${key} cannot be validated: runner host unavailable`,
          );
        continue;
      }
      if (scopedIdentity(key, "host:") !== expectedHost)
        errors.push(
          `shared resource key ${key} does not belong to runner host ${expectedHost}`,
        );
    }
  }
  return errors;
}

export function intersectSharedResources(
  first: readonly string[],
  second: readonly string[],
): string[] {
  const right = new Set(
    second
      .filter((key): key is string => typeof key === "string")
      .map((key) => key.trim().toLowerCase()),
  );
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of first) {
    if (typeof raw !== "string") continue;
    const key = raw.trim().toLowerCase();
    if (!right.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push(key);
  }
  return result;
}

function toTimestamp(value: Date | string | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  return Number.NaN;
}

export function isReservationExpired(
  reservation: Pick<SharedResourceReservation, "expiresAt">,
  now: Date | string = new Date(),
): boolean {
  const expiresAt = toTimestamp(reservation.expiresAt);
  const nowMs = toTimestamp(now);
  if (!Number.isFinite(expiresAt) || !Number.isFinite(nowMs)) return true;
  return expiresAt <= nowMs;
}

export function isReservationActive(
  reservation: Pick<SharedResourceReservation, "state" | "expiresAt">,
  now: Date | string = new Date(),
): boolean {
  return reservation.state === "active" && !isReservationExpired(reservation, now);
}

function normalizedUniqueKeys(keys: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of keys) {
    if (typeof raw !== "string") continue;
    const key = raw.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(key);
  }
  return result;
}

export function evaluateResourceAcquisition(
  requiredKeys: readonly string[],
  reservations: readonly ReservationSlice[],
  options: { runId?: string; now?: Date | string } = {},
): ResourceAcquisitionDecision {
  const now = options.now ?? new Date();
  const requested = normalizedUniqueKeys(requiredKeys);
  if (!requested.length) return { allowed: true };
  const activeReservations = reservations.filter((reservation) =>
    isReservationActive(reservation, now),
  );
  const activeKeys = activeReservations
    .filter(
      (reservation) => typeof reservation.resourceKey === "string",
    )
    .map((reservation) => reservation.resourceKey.trim().toLowerCase());
  const conflictingKeys = intersectSharedResources(requested, activeKeys);
  const conflicts: ResourceConflict[] = [];
  const seenConflicts = new Set<string>();
  for (const key of conflictingKeys) {
    for (const reservation of activeReservations) {
      if (
        typeof reservation.resourceKey !== "string" ||
        reservation.resourceKey.trim().toLowerCase() !== key
      )
        continue;
      if (options.runId && reservation.runId === options.runId) continue;
      const dedupeKey = `${key}\u0000${reservation.runId}`;
      if (seenConflicts.has(dedupeKey)) continue;
      seenConflicts.add(dedupeKey);
      conflicts.push({
        resourceKey: key,
        runId: reservation.runId,
        expiresAt: reservation.expiresAt,
      });
    }
  }
  if (conflicts.length) return { allowed: false, conflicts };
  return { allowed: true };
}

export function evaluateRunResourceAuthority(
  declaredKeys: readonly string[],
  reservations: readonly ReservationSlice[],
  options: { runId?: string; now?: Date | string } = {},
): { authorized: boolean; missing: string[] } {
  const now = options.now ?? new Date();
  const declared = normalizedUniqueKeys(declaredKeys);
  if (!declared.length) return { authorized: true, missing: [] };
  const authorized = new Set(
    reservations
      .filter(
        (reservation) =>
          isReservationActive(reservation, now) &&
          (!options.runId || reservation.runId === options.runId) &&
          typeof reservation.resourceKey === "string",
      )
      .map((reservation) => reservation.resourceKey.trim().toLowerCase()),
  );
  const missing = declared.filter((key) => !authorized.has(key));
  return { authorized: missing.length === 0, missing };
}

export function resourceConflictReason(
  conflicts: readonly ResourceConflict[],
): string {
  if (!conflicts.length) return "shared resource unavailable";
  return conflicts
    .map(
      (conflict) =>
        `shared resource unavailable: ${conflict.resourceKey} held by run ${conflict.runId}`,
    )
    .join("; ");
}

export function isLostReservationReason(
  value: unknown,
): value is LostReservationReason {
  return (
    typeof value === "string" &&
    ((LOST_RESERVATION_REASONS as readonly string[]).includes(value) ||
      (CAPACITY_LOST_RESERVATION_REASONS as readonly string[]).includes(
        value,
      ))
  );
}

export function reservationLostError(
  keys: readonly string[],
  reason: LostReservationReason,
): string {
  const sorted = normalizedUniqueKeys(keys).sort();
  const label = reason === "reservation-missing" ? "missing" : "expired";
  return `shared resource reservation ${label}: ${sorted.join(", ")}; run reconciled preserving work`;
}

export function evaluateReservationRenewal(
  reservation: Pick<SharedResourceReservation, "state" | "expiresAt">,
  options: { now?: Date | string; progressConfirmed: boolean },
): ReservationRenewalDecision {
  const now = options.now ?? new Date();
  if (reservation.state === "released")
    return { renewable: false, reason: "released" };
  if (
    reservation.state !== "active" ||
    isReservationExpired(reservation, now)
  )
    return { renewable: false, reason: "expired" };
  if (!options.progressConfirmed)
    return { renewable: false, reason: "no-progress" };
  return { renewable: true, reason: "renewed" };
}

export function canRenewReservation(
  reservation: Pick<SharedResourceReservation, "state" | "expiresAt">,
  options: { now?: Date | string; progressConfirmed: boolean },
): boolean {
  return evaluateReservationRenewal(reservation, options).renewable;
}

const TERMINAL_RUN_STATUSES = new Set([
  "blocked",
  "succeeded",
  "failed",
  "cancelled",
  "expired",
]);

export function planResourceReconciliation(input: {
  reservations: readonly SharedResourceReservation[];
  runs: readonly ReconciliationRunSlice[];
  now?: Date | string;
}): ResourceReconciliationPlan {
  const now = input.now ?? new Date();
  const runById = new Map(input.runs.map((run) => [run.id, run]));
  const expire: SharedResourceReservation[] = [];
  const releaseTerminal: SharedResourceReservation[] = [];
  const byRun = new Map<string, SharedResourceReservation[]>();
  for (const reservation of input.reservations) {
    const list = byRun.get(reservation.runId) ?? [];
    list.push(reservation);
    byRun.set(reservation.runId, list);
    if (reservation.state !== "active") continue;
    const owner = runById.get(reservation.runId);
    if (isReservationExpired(reservation, now)) {
      expire.push(reservation);
      continue;
    }
    if (owner && TERMINAL_RUN_STATUSES.has(owner.status))
      releaseTerminal.push(reservation);
  }
  const blockRuns: BlockedRunPlan[] = [];
  for (const run of input.runs) {
    if (run.status !== "assigned" && run.status !== "running") continue;
    const declared = normalizedUniqueKeys(run.sharedResources ?? []);
    if (!declared.length) continue;
    const rows = byRun.get(run.id) ?? [];
    const authorizing = new Set(
      rows
        .filter((reservation) => isReservationActive(reservation, now))
        .map((reservation) => reservation.resourceKey.trim().toLowerCase()),
    );
    const lost = new Set<string>();
    let expiredSeen = false;
    for (const reservation of rows) {
      const key =
        typeof reservation.resourceKey === "string"
          ? reservation.resourceKey.trim().toLowerCase()
          : "";
      if (!key) continue;
      if (
        reservation.state === "expired" ||
        (reservation.state === "active" &&
          isReservationExpired(reservation, now))
      ) {
        expiredSeen = true;
        lost.add(key);
      }
    }
    for (const key of declared) if (!authorizing.has(key)) lost.add(key);
    if (!lost.size) continue;
    const keys = [...lost].sort();
    const reason: LostReservationReason = expiredSeen
      ? "reservation-expired"
      : "reservation-missing";
    blockRuns.push({
      runId: run.id,
      runnerId: run.assignedRunner ?? null,
      keys,
      reason,
      error: reservationLostError(keys, reason),
    });
  }
  return { expire, releaseTerminal, blockRuns };
}
