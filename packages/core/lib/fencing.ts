import { isCapacityReservationExpired } from "./capacity-reservations";
import { isOfferPending } from "./offers";
import type {
  CapacityReservation,
  FencingDecision,
  FencingRejectionReason,
  RunHolder,
  RunHolderInput,
  RunnerOffer,
} from "./types";

export function isFencingRejectionReason(
  value: unknown,
): value is FencingRejectionReason {
  return (
    typeof value === "string" &&
    [
      "missing-token",
      "stale-token",
      "invalid-token",
      "holder-mismatch",
    ].includes(value)
  );
}

export function fencingRejectionMessage(
  reason: FencingRejectionReason,
): string {
  switch (reason) {
    case "missing-token":
      return "fencing token is required; write rejected";
    case "stale-token":
      return "stale fencing token; write rejected";
    case "invalid-token":
      return "invalid fencing token; write rejected";
    case "holder-mismatch":
      return "fencing token does not belong to the current holder; write rejected";
  }
}

function normalizePresentedToken(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value)
    ? value
    : null;
}

export function evaluateFencingToken(input: {
  currentToken: number;
  presentedToken: unknown;
}): FencingDecision {
  const current =
    Number.isSafeInteger(input.currentToken) && input.currentToken >= 0
      ? input.currentToken
      : 0;
  const presented = input.presentedToken;
  if (
    typeof presented !== "number" ||
    !Number.isSafeInteger(presented) ||
    presented < 1
  ) {
    return {
      accepted: false,
      reason: "missing-token",
      presentedToken: normalizePresentedToken(presented),
    };
  }
  if (presented < current)
    return {
      accepted: false,
      reason: "stale-token",
      presentedToken: presented,
    };
  if (presented > current)
    return {
      accepted: false,
      reason: "invalid-token",
      presentedToken: presented,
    };
  return { accepted: true, fencingToken: presented };
}

function newestOffer(offers: readonly RunnerOffer[]): RunnerOffer | null {
  return (
    [...offers].sort((left, right) => {
      const byTime =
        Date.parse(right.offeredAt) - Date.parse(left.offeredAt);
      if (Number.isFinite(byTime) && byTime !== 0) return byTime;
      return left.id.localeCompare(right.id);
    })[0] ?? null
  );
}

function newestReservation(
  reservations: readonly CapacityReservation[],
): CapacityReservation | null {
  return (
    [...reservations].sort((left, right) => {
      const byTime =
        Date.parse(right.acquiredAt) - Date.parse(left.acquiredAt);
      if (Number.isFinite(byTime) && byTime !== 0) return byTime;
      return left.id.localeCompare(right.id);
    })[0] ?? null
  );
}

/**
 * Describes the holder state for the Run's current fencing epoch. Offers and
 * capacity reservations from previous epochs are ignored so stale data never
 * masquerades as the current holder.
 */
export function resolveRunHolder(input: RunHolderInput): RunHolder {
  const now =
    input.now instanceof Date
      ? input.now
      : typeof input.now === "string"
        ? new Date(input.now)
        : new Date();
  const token = input.fencingToken;
  const offer = newestOffer(
    input.offers.filter(
      (entry) => entry.runId === input.runId && entry.fencingToken === token,
    ),
  );
  const reservation = newestReservation(
    input.capacityReservations.filter(
      (entry) => entry.runId === input.runId && entry.fencingToken === token,
    ),
  );
  const runnerId = input.assignedRunner;
  const sameHolder =
    !!runnerId &&
    (!offer || offer.runnerId === runnerId) &&
    (!reservation || reservation.runnerId === runnerId);
  const offerActive =
    !!offer &&
    (offer.state === "confirmed" || isOfferPending(offer, now)) &&
    offer.runnerId === runnerId;
  const capacityActive =
    !!reservation &&
    !isCapacityReservationExpired(reservation, now) &&
    reservation.runnerId === runnerId &&
    ((input.status === "assigned" &&
      (reservation.state === "pending" ||
        reservation.state === "active")) ||
      (input.status === "running" && reservation.state === "active"));
  const active =
    (input.status === "assigned" || input.status === "running") &&
    sameHolder &&
    offerActive &&
    capacityActive;
  return {
    runId: input.runId,
    runnerId,
    fencingToken: token,
    active,
    offerId: offer?.id ?? null,
    offerState: offer?.state ?? null,
    leaseExpiresAt: offer?.expiresAt ?? null,
    capacityReservationId: reservation?.id ?? null,
    capacityReservationState: reservation?.state ?? null,
    expiresAt: reservation?.expiresAt ?? null,
  };
}
