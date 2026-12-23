import { containsSensitiveText } from "./redaction";
import type {
  SelectionQuotaEntry,
  SelectionQuotaFacts,
} from "./selection-decision";
import type { ValidationResult } from "./types";

export const QUOTA_WINDOWS = ["hour", "day", "week", "month"] as const;
export type QuotaWindow = (typeof QUOTA_WINDOWS)[number];

export const QUOTA_WILDCARD = "*";
export const QUOTA_ATTEMPT_UNITS = 1;
export const MAX_QUOTA_FIELD_LENGTH = 128;
export const QUOTA_FIELD_PATTERN = /^[A-Za-z0-9*][A-Za-z0-9*._:@+/-]*$/;

export interface QuotaDraft {
  provider: string;
  account: string;
  model: string;
  window: QuotaWindow;
  limitUnits: number;
}

export interface QuotaWindowBounds {
  window: QuotaWindow;
  startedAt: string;
  resetsAt: string;
}

export interface QuotaSnapshot {
  provider: string;
  account: string;
  model: string;
  window: QuotaWindow;
  limitUnits: number;
  usedUnits: number;
  windowStartedAt?: string | null;
  windowResetsAt?: string | null;
}

export interface QuotaEvaluation {
  provider: string;
  account: string;
  model: string;
  window: QuotaWindow;
  limitUnits: number;
  usedUnits: number;
  remainingUnits: number;
  units: number;
  usedBeforeUnits: number;
  usedAfterUnits: number;
  remainingAfterUnits: number;
  sufficient: boolean;
  resetApplied: boolean;
  windowStartedAt: string;
  windowResetsAt: string;
}

export type AttemptQuotaDecisionReason = "allowed" | "exhausted";

export interface AttemptQuotaDecision {
  allowed: boolean;
  reason: AttemptQuotaDecisionReason;
  units: number;
  matched: number;
  entries: QuotaEvaluation[];
  message: string | null;
}

export interface PolicyQuotaAvailability {
  total: number;
  availableSpecs: string[];
  exhaustedSpecs: string[];
  allExhausted: boolean;
  message: string | null;
}

export type QuotaInputValidation = ValidationResult<QuotaDraft>;

export function quotaWindowBounds(
  window: QuotaWindow,
  now: Date | string = new Date(),
): QuotaWindowBounds {
  const instant = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError("invalid quota evaluation time");
  }
  const year = instant.getUTCFullYear();
  const month = instant.getUTCMonth();
  const day = instant.getUTCDate();
  const hour = instant.getUTCHours();
  let startMs: number;
  let endMs: number;
  if (window === "hour") {
    startMs = Date.UTC(year, month, day, hour, 0, 0, 0);
    endMs = startMs + 60 * 60 * 1000;
  } else if (window === "day") {
    startMs = Date.UTC(year, month, day, 0, 0, 0, 0);
    endMs = Date.UTC(year, month, day + 1, 0, 0, 0, 0);
  } else if (window === "week") {
    const weekday = instant.getUTCDay();
    const daysSinceMonday = (weekday + 6) % 7;
    startMs = Date.UTC(year, month, day - daysSinceMonday, 0, 0, 0, 0);
    endMs = Date.UTC(
      year,
      month,
      day - daysSinceMonday + 7,
      0,
      0,
      0,
      0,
    );
  } else {
    startMs = Date.UTC(year, month, 1, 0, 0, 0, 0);
    endMs = Date.UTC(year, month + 1, 1, 0, 0, 0, 0);
  }
  return {
    window,
    startedAt: new Date(startMs).toISOString(),
    resetsAt: new Date(endMs).toISOString(),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isQuotaWindow(value: unknown): value is QuotaWindow {
  return (
    typeof value === "string" &&
    (QUOTA_WINDOWS as readonly string[]).includes(value)
  );
}

export function normalizeQuotaField(value: unknown): string | null {
  if (value === undefined || value === null) return QUOTA_WILDCARD;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : QUOTA_WILDCARD;
}

export function validateQuotaField(value: string): string | null {
  if (!value) return "is required";
  if (value.length > MAX_QUOTA_FIELD_LENGTH) {
    return `must be at most ${MAX_QUOTA_FIELD_LENGTH} characters`;
  }
  if (!QUOTA_FIELD_PATTERN.test(value)) {
    return `must match ${QUOTA_FIELD_PATTERN.source}`;
  }
  return null;
}

export function validateQuotaInput(
  input: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): QuotaInputValidation {
  if (!isPlainRecord(input)) {
    return { ok: false, errors: ["quota input must be an object"] };
  }
  const errors: string[] = [];
  const provider =
    typeof input.provider === "string" ? input.provider.trim() : "";
  const providerError = validateQuotaField(provider);
  if (providerError) {
    errors.push(
      provider
        ? `provider ${providerError}`
        : "provider is required",
    );
  }
  const account = normalizeQuotaField(input.account);
  if (account === null) {
    errors.push("account must be a string");
  } else {
    const accountError = validateQuotaField(account);
    if (accountError) errors.push(`account ${accountError}`);
  }
  const model = normalizeQuotaField(input.model);
  if (model === null) {
    errors.push("model must be a string");
  } else {
    const modelError = validateQuotaField(model);
    if (modelError) errors.push(`model ${modelError}`);
  }
  const window = input.window;
  if (!isQuotaWindow(window)) {
    errors.push(`window must be one of: ${QUOTA_WINDOWS.join(", ")}`);
  }
  const limitUnits = input.limitUnits;
  if (
    typeof limitUnits !== "number" ||
    !Number.isSafeInteger(limitUnits) ||
    limitUnits < 0
  ) {
    errors.push("limitUnits must be a non-negative integer");
  }
  if (errors.length > 0) return { ok: false, errors };
  const value: QuotaDraft = {
    provider,
    account: account as string,
    model: model as string,
    window: window as QuotaWindow,
    limitUnits: limitUnits as number,
  };
  if (containsSensitiveText(JSON.stringify(value), knownSecrets)) {
    return {
      ok: false,
      errors: ["quota input must not contain secrets"],
    };
  }
  return { ok: true, value };
}

interface ParsedQuotaSpec {
  provider: string;
  model: string;
}

function parseQuotaSpec(raw: string): ParsedQuotaSpec | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const hashIndex = trimmed.indexOf("#");
  const base = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const slashIndex = base.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= base.length - 1) return null;
  const provider = base.slice(0, slashIndex).trim();
  const model = base.slice(slashIndex + 1).trim();
  if (!provider || !model) return null;
  return { provider, model };
}

function quotaMatches(
  quota: Pick<QuotaSnapshot, "provider" | "account" | "model">,
  target: { provider: string; model: string; account: string | null },
): boolean {
  if (quota.provider !== target.provider) return false;
  if (quota.model !== QUOTA_WILDCARD && quota.model !== target.model)
    return false;
  if (
    quota.account !== QUOTA_WILDCARD &&
    target.account !== null &&
    quota.account !== target.account
  ) {
    return false;
  }
  return true;
}

function effectiveQuotaState(
  quota: QuotaSnapshot,
  now: Date | string,
): {
  bounds: QuotaWindowBounds;
  resetApplied: boolean;
  usedUnits: number;
  remainingUnits: number;
} {
  const bounds = quotaWindowBounds(quota.window, now);
  const resetApplied =
    typeof quota.windowStartedAt !== "string" ||
    quota.windowStartedAt !== bounds.startedAt;
  const rawUsed =
    typeof quota.usedUnits === "number" &&
    Number.isFinite(quota.usedUnits) &&
    quota.usedUnits > 0
      ? Math.floor(quota.usedUnits)
      : 0;
  const usedUnits = resetApplied ? 0 : rawUsed;
  const limit =
    typeof quota.limitUnits === "number" &&
    Number.isFinite(quota.limitUnits) &&
    quota.limitUnits > 0
      ? Math.floor(quota.limitUnits)
      : 0;
  return {
    bounds,
    resetApplied,
    usedUnits,
    remainingUnits: Math.max(0, limit - usedUnits),
  };
}

function quotaScopeLabel(
  quota: Pick<QuotaSnapshot, "provider" | "account" | "model" | "window">,
): string {
  return `${quota.provider}/${quota.account}/${quota.model}/${quota.window}`;
}

export function evaluateAttemptQuotaReservation(input: {
  quotas: readonly QuotaSnapshot[];
  spec: string;
  account?: string | null;
  now?: Date | string;
  units?: number;
}): AttemptQuotaDecision {
  const quotas = Array.isArray(input.quotas) ? input.quotas : [];
  const parsed = parseQuotaSpec(input.spec);
  if (!parsed || quotas.length === 0) {
    return {
      allowed: true,
      reason: "allowed",
      units: 0,
      matched: 0,
      entries: [],
      message: null,
    };
  }
  const now = input.now ?? new Date();
  const requestedUnits =
    typeof input.units === "number" &&
    Number.isSafeInteger(input.units) &&
    input.units > 0
      ? input.units
      : QUOTA_ATTEMPT_UNITS;
  const account =
    typeof input.account === "string" && input.account.trim()
      ? input.account.trim()
      : null;
  const matched = quotas.filter((quota) =>
    quotaMatches(quota, { ...parsed, account }),
  );
  if (matched.length === 0) {
    return {
      allowed: true,
      reason: "allowed",
      units: 0,
      matched: 0,
      entries: [],
      message: null,
    };
  }
  const entries: QuotaEvaluation[] = matched.map((quota) => {
    const state = effectiveQuotaState(quota, now);
    const limitUnits = Math.max(
      0,
      Math.floor(
        Number.isFinite(quota.limitUnits) ? quota.limitUnits : 0,
      ),
    );
    const sufficient = state.remainingUnits >= requestedUnits;
    const usedAfterUnits = sufficient
      ? state.usedUnits + requestedUnits
      : state.usedUnits;
    return {
      provider: quota.provider,
      account: quota.account,
      model: quota.model,
      window: quota.window,
      limitUnits,
      usedUnits: state.usedUnits,
      remainingUnits: state.remainingUnits,
      units: requestedUnits,
      usedBeforeUnits: state.usedUnits,
      usedAfterUnits,
      remainingAfterUnits: Math.max(0, limitUnits - usedAfterUnits),
      sufficient,
      resetApplied: state.resetApplied,
      windowStartedAt: state.bounds.startedAt,
      windowResetsAt: state.bounds.resetsAt,
    };
  });
  const exhausted = entries.filter((entry) => !entry.sufficient);
  if (exhausted.length > 0) {
    const labels = exhausted
      .map((entry) => quotaScopeLabel(entry))
      .join(", ");
    return {
      allowed: false,
      reason: "exhausted",
      units: 0,
      matched: entries.length,
      entries: entries.map((entry) => ({
        ...entry,
        usedAfterUnits: entry.usedBeforeUnits,
        remainingAfterUnits: entry.remainingUnits,
      })),
      message: `quota exhausted for ${labels}: no remaining units`,
    };
  }
  return {
    allowed: true,
    reason: "allowed",
    units: requestedUnits,
    matched: entries.length,
    entries,
    message: null,
  };
}

export function selectionQuotaFacts(
  quotas: readonly QuotaSnapshot[],
  now: Date | string = new Date(),
): SelectionQuotaFacts | null {
  if (!Array.isArray(quotas) || quotas.length === 0) return null;
  const entries: SelectionQuotaEntry[] = quotas.map((quota) => {
    const state = effectiveQuotaState(quota, now);
    return {
      provider: quota.provider,
      ...(quota.model !== QUOTA_WILDCARD ? { model: quota.model } : {}),
      ...(quota.account !== QUOTA_WILDCARD
        ? { account: quota.account }
        : {}),
      window: quota.window,
      exhausted: state.remainingUnits <= 0,
      remaining: state.remainingUnits,
    };
  });
  return { entries };
}

export function evaluatePolicyQuotaAvailability(input: {
  quotas: readonly QuotaSnapshot[];
  allowedModels: readonly string[];
  now?: Date | string;
}): PolicyQuotaAvailability {
  const quotas = Array.isArray(input.quotas) ? input.quotas : [];
  const allowedModels = Array.isArray(input.allowedModels)
    ? input.allowedModels
    : [];
  const now = input.now ?? new Date();
  const availableSpecs: string[] = [];
  const exhaustedSpecs: string[] = [];
  const blockingLabels = new Set<string>();
  for (const raw of allowedModels) {
    if (typeof raw !== "string") continue;
    const parsed = parseQuotaSpec(raw);
    if (!parsed) {
      availableSpecs.push(raw);
      continue;
    }
    const matched = quotas.filter((quota) =>
      quotaMatches(quota, { ...parsed, account: null }),
    );
    const blocking = matched.filter((quota) => {
      const state = effectiveQuotaState(quota, now);
      return state.remainingUnits < QUOTA_ATTEMPT_UNITS;
    });
    if (blocking.length > 0) {
      exhaustedSpecs.push(raw);
      for (const quota of blocking) blockingLabels.add(quotaScopeLabel(quota));
    } else {
      availableSpecs.push(raw);
    }
  }
  const total = availableSpecs.length + exhaustedSpecs.length;
  const allExhausted = total > 0 && exhaustedSpecs.length === total;
  return {
    total,
    availableSpecs,
    exhaustedSpecs,
    allExhausted,
    message:
      exhaustedSpecs.length > 0
        ? `quota exhausted for ${[...blockingLabels].join(", ") || "configured providers"}`
        : null,
  };
}

export function formatQuotaLine(
  quota: QuotaSnapshot & { remainingUnits?: number },
): string {
  const remaining =
    typeof quota.remainingUnits === "number"
      ? quota.remainingUnits
      : Math.max(0, quota.limitUnits - quota.usedUnits);
  const reset = quota.windowResetsAt
    ? ` · reinicia ${quota.windowResetsAt}`
    : "";
  return `Cota provider:${quota.provider} · conta:${quota.account} · modelo:${quota.model} · janela:${quota.window} · usado ${quota.usedUnits}/${quota.limitUnits} · restante ${remaining}${reset}`;
}

export function formatQuotaLines(
  quotas: readonly QuotaSnapshot[],
): string[] {
  if (!Array.isArray(quotas) || quotas.length === 0) return [];
  return quotas.map((quota) => formatQuotaLine(quota));
}
