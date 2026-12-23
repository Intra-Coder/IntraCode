import {
  DEFAULT_HEARTBEAT_TTL_MS,
  DEFAULT_OFFER_TTL_MS,
  redactSensitiveText,
} from "@software-factory/core";

export function resolveHeartbeatTtlMs(
  env: Record<string, string | undefined>,
): number {
  const raw = Number(
    env.FACTORY_HEARTBEAT_TTL_MS ??
      process.env.FACTORY_HEARTBEAT_TTL_MS ??
      DEFAULT_HEARTBEAT_TTL_MS,
  );
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_HEARTBEAT_TTL_MS;
}

export function resolveOfferTtlMs(
  env: Record<string, string | undefined>,
): number {
  const raw = Number(
    env.FACTORY_OFFER_TTL_MS ??
      process.env.FACTORY_OFFER_TTL_MS ??
      DEFAULT_OFFER_TTL_MS,
  );
  return Number.isFinite(raw) && raw > 0
    ? Math.floor(raw)
    : DEFAULT_OFFER_TTL_MS;
}

export function sanitizeError(
  error: unknown,
  token: string | undefined,
): string {
  const message = error instanceof Error ? error.message : "unknown error";
  return redactSensitiveText(message, [token]);
}

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

// Inputs that would make the run context fail as forbidden-content are
// refused before a Run exists; details carry field paths, never values.
export const forbiddenInputResponse = (details: string[]) =>
  json(
    {
      error:
        "input contains secret-like content that cannot enter the run context",
      reason: "forbidden-content",
      details,
    },
    400,
  );

export function parseOptionalPositiveInteger(
  raw: string | null,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === "") {
    return { ok: true, value: undefined };
  }
  if (!/^\d+$/.test(raw)) {
    return { ok: false, error: "must be a positive integer" };
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    return { ok: false, error: "must be a positive integer" };
  }
  return { ok: true, value };
}
