import type { SharedResourceReservation } from "@software-factory/core";

export interface AuthorityWatchdog {
  update(expiresAt: string | number | null | undefined): void;
  stop(): void;
  deadline(): number | null;
}

function toDeadline(value: string | number | null | undefined): number | null {
  if (typeof value === "number")
    return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function earliestDeadline(
  ...values: Array<string | number | null | undefined>
): number | null {
  const deadlines = values
    .map((value) => toDeadline(value))
    .filter((value): value is number => value !== null);
  if (!deadlines.length) return null;
  return Math.min(...deadlines);
}

/**
 * Earliest local deadline among the declared reservations. `observedAt` is the
 * Runner's `Date.now()` captured before sending the request that returned the
 * reservations: with the server-computed `expiresInMs`, the deadline is
 * `observedAt + expiresInMs`, which never lands after the database expiry and
 * does not depend on clock agreement between hosts. Without both values it
 * falls back to the absolute `expiresAt`.
 */
export function earliestAuthorityExpiry(
  reservations:
    | readonly Pick<
        SharedResourceReservation,
        "resourceKey" | "expiresAt" | "expiresInMs"
      >[]
    | undefined,
  declaredKeys: readonly string[] | undefined,
  observedAt?: number,
): number | null {
  if (!reservations || !declaredKeys?.length) return null;
  const declared = new Set(
    declaredKeys.map((key) => key.trim().toLowerCase()),
  );
  const deadlines = reservations
    .filter((reservation) =>
      declared.has(reservation.resourceKey.trim().toLowerCase()),
    )
    .map((reservation) =>
      typeof observedAt === "number" &&
      Number.isFinite(observedAt) &&
      typeof reservation.expiresInMs === "number" &&
      Number.isFinite(reservation.expiresInMs)
        ? observedAt + Math.max(0, reservation.expiresInMs)
        : toDeadline(reservation.expiresAt),
    )
    .filter((value): value is number => value !== null);
  if (!deadlines.length) return null;
  return Math.min(...deadlines);
}

export function createAuthorityWatchdog(options: {
  expiresAt: string | number | null | undefined;
  onExpired: () => void;
  now?: () => number;
}): AuthorityWatchdog {
  const now = options.now ?? Date.now;
  let deadline = toDeadline(options.expiresAt);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const schedule = () => {
    clear();
    if (stopped || deadline === null) return;
    const delay = Math.max(0, deadline - now());
    timer = setTimeout(() => {
      timer = null;
      if (stopped || deadline === null) return;
      if (now() >= deadline) {
        deadline = null;
        stopped = true;
        options.onExpired();
        return;
      }
      schedule();
    }, delay);
    timer.unref?.();
  };

  schedule();

  return {
    update(expiresAt) {
      if (stopped) return;
      const next = toDeadline(expiresAt);
      if (next === null) return;
      deadline = next;
      schedule();
    },
    stop() {
      stopped = true;
      clear();
    },
    deadline() {
      return deadline;
    },
  };
}
