import {
  isReservationActive,
  type SharedResourceReservation,
} from "@software-factory/core";

// Prefer the remaining validity computed by the database clock; the absolute
// `expiresAt` compared with the Runner clock is only a fallback.
function stillValid(
  reservation: SharedResourceReservation,
  now: Date,
): boolean {
  if (reservation.state !== "active") return false;
  if (typeof reservation.expiresInMs === "number")
    return reservation.expiresInMs > 0;
  return isReservationActive(reservation, now);
}

export function confirmPermitSharedResources(input: {
  runId: string;
  sharedResources?: string[];
  reservations?: SharedResourceReservation[];
  now?: Date;
}): { confirmed: boolean; missing: string[] } {
  const declared = input.sharedResources ?? [];
  if (!declared.length) return { confirmed: true, missing: [] };
  if (!Array.isArray(input.reservations))
    return { confirmed: false, missing: [...declared] };
  const now = input.now ?? new Date();
  const missing = declared.filter(
    (key) =>
      !input.reservations!.some(
        (reservation) =>
          reservation.resourceKey === key &&
          reservation.runId === input.runId &&
          stillValid(reservation, now),
      ),
  );
  return { confirmed: missing.length === 0, missing };
}
