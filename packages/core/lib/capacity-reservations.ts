import {
  CAPACITY_LOST_RESERVATION_REASONS,
  type CapacityBlockedRunPlan,
  type CapacityLostReservationReason,
  type CapacityReconciliationPlan,
  type CapacityReservation,
  type CapacityReservationRenewalDecision,
  type ReconciliationRunSlice,
} from "./types";

export const DEFAULT_CAPACITY_RESERVATION_TTL_MS = 60_000;
export const MIN_CAPACITY_RESERVATION_TTL_MS = 1_000;
export const MAX_CAPACITY_RESERVATION_TTL_MS = 86_400_000;

function validTtl(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= MIN_CAPACITY_RESERVATION_TTL_MS &&
    value <= MAX_CAPACITY_RESERVATION_TTL_MS
  );
}

export function validateCapacityReservationTtlPolicy(
  policy: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  if ("capacityReservationTtlMs" in policy) {
    if (!validTtl(policy.capacityReservationTtlMs))
      errors.push(
        `capacityReservationTtlMs must be an integer between ${MIN_CAPACITY_RESERVATION_TTL_MS} and ${MAX_CAPACITY_RESERVATION_TTL_MS}`,
      );
  }
  return errors;
}

export function resolveCapacityReservationTtlMs(
  policy: Record<string, unknown>,
): number {
  if (validTtl(policy.capacityReservationTtlMs))
    return policy.capacityReservationTtlMs;
  return DEFAULT_CAPACITY_RESERVATION_TTL_MS;
}

function toTimestamp(value: Date | string | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  return Number.NaN;
}

export function isCapacityReservationExpired(
  reservation: Pick<CapacityReservation, "expiresAt">,
  now: Date | string = new Date(),
): boolean {
  const expiresAt = toTimestamp(reservation.expiresAt);
  const nowMs = toTimestamp(now);
  if (!Number.isFinite(expiresAt) || !Number.isFinite(nowMs)) return true;
  return expiresAt <= nowMs;
}

export function isCapacityReservationActive(
  reservation: Pick<CapacityReservation, "state" | "expiresAt">,
  now: Date | string = new Date(),
): boolean {
  return (
    reservation.state === "active" &&
    !isCapacityReservationExpired(reservation, now)
  );
}

export function evaluateCapacityReservationRenewal(
  reservation: Pick<CapacityReservation, "state" | "expiresAt">,
  options: { now?: Date | string; progressConfirmed: boolean },
): CapacityReservationRenewalDecision {
  const now = options.now ?? new Date();
  if (reservation.state === "released")
    return { renewable: false, reason: "released" };
  if (reservation.state === "pending")
    return { renewable: false, reason: "pending" };
  if (
    reservation.state !== "active" ||
    isCapacityReservationExpired(reservation, now)
  )
    return { renewable: false, reason: "expired" };
  if (!options.progressConfirmed)
    return { renewable: false, reason: "no-progress" };
  return { renewable: true, reason: "renewed" };
}

export function capacityReservationLostError(
  reason: CapacityLostReservationReason,
): string {
  const label =
    reason === "capacity-reservation-missing" ? "missing" : "expired";
  return `capacity reservation ${label}; run reconciled preserving work`;
}

export function isCapacityLostReservationReason(
  value: unknown,
): value is CapacityLostReservationReason {
  return (
    typeof value === "string" &&
    (CAPACITY_LOST_RESERVATION_REASONS as readonly string[]).includes(value)
  );
}

const TERMINAL_RUN_STATUSES = new Set([
  "blocked",
  "succeeded",
  "failed",
  "cancelled",
  "expired",
]);

export function planCapacityReconciliation(input: {
  reservations: readonly CapacityReservation[];
  runs: readonly ReconciliationRunSlice[];
  now?: Date | string;
}): CapacityReconciliationPlan {
  const now = input.now ?? new Date();
  const runById = new Map(input.runs.map((run) => [run.id, run]));
  const rowsByRun = new Map<string, CapacityReservation[]>();
  for (const reservation of input.reservations) {
    const list = rowsByRun.get(reservation.runId) ?? [];
    list.push(reservation);
    rowsByRun.set(reservation.runId, list);
  }
  const expire: CapacityReservation[] = [];
  const releaseTerminal: CapacityReservation[] = [];
  for (const reservation of input.reservations) {
    if (reservation.state !== "active" && reservation.state !== "pending")
      continue;
    if (isCapacityReservationExpired(reservation, now)) {
      expire.push(reservation);
      continue;
    }
    const owner = runById.get(reservation.runId);
    if (owner && TERMINAL_RUN_STATUSES.has(owner.status)) {
      releaseTerminal.push(reservation);
    }
  }
  const blockRuns: CapacityBlockedRunPlan[] = [];
  for (const run of input.runs) {
    if (run.status !== "assigned" && run.status !== "running") continue;
    const rows = rowsByRun.get(run.id) ?? [];
    const authorizing = rows.some((reservation) => {
      if (isCapacityReservationExpired(reservation, now)) return false;
      if (reservation.state === "active") return true;
      return reservation.state === "pending" && run.status === "assigned";
    });
    if (authorizing) continue;
    const expiredRow = rows.find(
      (reservation) =>
        reservation.state === "expired" ||
        ((reservation.state === "active" ||
          reservation.state === "pending") &&
          isCapacityReservationExpired(reservation, now)),
    );
    const reason: CapacityLostReservationReason = expiredRow
      ? "capacity-reservation-expired"
      : "capacity-reservation-missing";
    blockRuns.push({
      runId: run.id,
      runnerId: run.assignedRunner ?? null,
      reservationId: expiredRow?.id ?? rows[0]?.id ?? null,
      reason,
      error: capacityReservationLostError(reason),
    });
  }
  return { expire, releaseTerminal, blockRuns };
}
