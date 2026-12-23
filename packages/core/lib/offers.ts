import type {
  OfferConfirmationDecision,
  RunnerOffer,
} from "./types";

export const DEFAULT_OFFER_TTL_MS = 10_000;

export function isOfferExpired(
  offer: Pick<RunnerOffer, "state" | "expiresAt">,
  now: Date = new Date(),
): boolean {
  if (offer.state === "expired") return true;
  if (offer.state !== "offered") return false;
  const expiresAt = Date.parse(offer.expiresAt);
  return !Number.isFinite(expiresAt) || now.getTime() >= expiresAt;
}

export function isOfferPending(
  offer: Pick<RunnerOffer, "state" | "expiresAt">,
  now: Date = new Date(),
): boolean {
  return offer.state === "offered" && !isOfferExpired(offer, now);
}

export function evaluateOfferConfirmation(
  offer: Pick<RunnerOffer, "state" | "expiresAt" | "runnerId" | "runId">,
  input: { runnerId: string; runId?: string; now?: Date },
): OfferConfirmationDecision {
  if (input.runId !== undefined && offer.runId !== input.runId)
    return { allowed: false, reason: "run-mismatch" };
  if (offer.runnerId !== input.runnerId)
    return { allowed: false, reason: "runner-mismatch" };
  if (offer.state === "confirmed")
    return { allowed: true, alreadyConfirmed: true };
  if (offer.state === "expired")
    return { allowed: false, reason: "expired" };
  if (offer.state === "released")
    return { allowed: false, reason: "released" };
  if (isOfferExpired(offer, input.now ?? new Date()))
    return { allowed: false, reason: "expired" };
  return { allowed: true, alreadyConfirmed: false };
}
