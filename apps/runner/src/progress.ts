import type { ProgressKind } from "@software-factory/core";
import { RunnerClientError } from "./client";

export type { ProgressKind };

export interface ProgressSignal {
  kind: ProgressKind;
  seq: number;
  phase?: string;
}

export interface ProgressSendResult {
  expiresAt?: string | null;
  expiresInMs?: number | null;
  /** Runner `Date.now()` captured before the request was sent. */
  observedAt?: number;
  renewed?: Array<{
    resourceKey: string;
    expiresAt: string;
    expiresInMs?: number;
  }>;
  capacityReservation?: {
    expiresAt?: string | null;
    version?: number;
  } | null;
}

export interface ProgressReporterOptions {
  send: (signal: ProgressSignal) => Promise<ProgressSendResult | void>;
  intervalMs?: number;
  initialSeq?: number;
  now?: () => number;
  onConfirmed?: (result: ProgressSendResult | void) => void;
  onAuthorityLost?: (error: unknown) => void;
  onTransientError?: (error: unknown) => void;
}

export interface ProgressReporter {
  record(kind: ProgressKind, phase?: string, force?: boolean): void;
  flush(): Promise<void>;
  stop(): void;
  syncSequence(observed: number): void;
}

export function classifyHarnessProgressLine(
  line: string,
): ProgressKind | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return "harness-output";
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return "harness-output";
  const event = parsed as Record<string, unknown>;
  const part =
    event.part && typeof event.part === "object"
      ? (event.part as Record<string, unknown>)
      : {};
  const isStep =
    event.type === "tool" ||
    event.type === "step_start" ||
    event.type === "step_finish" ||
    part.type === "tool" ||
    part.type === "step-start" ||
    part.type === "step-finish";
  return isStep ? "harness-step" : "harness-output";
}

export function createProgressReporter(
  options: ProgressReporterOptions,
): ProgressReporter {
  const intervalMs = options.intervalMs ?? 1_000;
  const now = options.now ?? Date.now;
  let lastSentAt = Number.NEGATIVE_INFINITY;
  let seq = Math.max(0, Math.floor(options.initialSeq ?? 0));
  let stopped = false;
  let inFlight: Promise<void> | null = null;
  const authorityStatuses = new Set([403, 404, 409]);

  const send = (kind: ProgressKind, phase?: string, force = false) => {
    if (stopped || inFlight) return;
    if (!force && now() - lastSentAt < intervalMs) return;
    lastSentAt = now();
    seq += 1;
    const signal: ProgressSignal = { kind, seq };
    if (phase) signal.phase = phase;
    const run = async () => {
      try {
        const result = await options.send(signal);
        options.onConfirmed?.(result);
      } catch (error) {
        if (
          error instanceof RunnerClientError &&
          authorityStatuses.has(error.status)
        ) {
          stopped = true;
          options.onAuthorityLost?.(error);
        } else {
          options.onTransientError?.(error);
        }
      } finally {
        inFlight = null;
      }
    };
    inFlight = run();
  };

  return {
    record(kind, phase, force) {
      send(kind, phase, force === true);
    },
    async flush() {
      while (inFlight) await inFlight;
    },
    stop() {
      stopped = true;
    },
    syncSequence(observed) {
      if (Number.isSafeInteger(observed) && observed > seq) seq = observed;
    },
  };
}
