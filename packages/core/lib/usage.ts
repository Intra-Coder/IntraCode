import type { BudgetScope } from "./budgets";
import { isFallbackCause, type FallbackCause } from "./fallback-taxonomy";
import { containsSensitiveText } from "./redaction";
import type {
  ModelEffort,
  TaskKind,
  ValidationResult,
} from "./types";

export const ATTEMPT_USAGE_VERSION = 1;
export const USAGE_HISTORY_WINDOW = 5;

export const ATTEMPT_USAGE_OUTCOMES = [
  "succeeded",
  "failed",
  "blocked",
  "cancelled",
] as const;

export type AttemptUsageOutcome = (typeof ATTEMPT_USAGE_OUTCOMES)[number];

export const ATTEMPT_USAGE_TOKEN_FIELDS = [
  "input",
  "output",
  "reasoning",
  "cacheRead",
  "cacheWrite",
  "total",
] as const;

export type AttemptUsageTokenField =
  (typeof ATTEMPT_USAGE_TOKEN_FIELDS)[number];

export interface AttemptUsageTokens {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

export interface AttemptUsageReport {
  version: number;
  attempt: number;
  spec: string;
  harness: string;
  provider: string;
  model: string;
  effort: ModelEffort | null;
  tokens: AttemptUsageTokens;
  /** null means the Harness did not report a usable cost for this attempt. */
  costUsd: number | null;
  durationMs: number;
  outcome: AttemptUsageOutcome;
  failureCause: FallbackCause | null;
  reportedAt: string;
}

export interface AttemptUsageSample {
  runId: string;
  attempt: number;
  projectId: string;
  missionId?: string | null;
  task: TaskKind;
  spec: string;
  harness: string;
  provider: string;
  model: string;
  effort: ModelEffort | null;
  tokens: AttemptUsageTokens;
  costUsd: number | null;
  durationMs: number;
  outcome: AttemptUsageOutcome;
  failureCause?: FallbackCause | null;
  reportedAt: string;
}

export interface AttemptUsageSummary {
  attempts: number;
  succeeded: number;
  failed: number;
  blocked: number;
  cancelled: number;
  costUsd: number;
  durationMs: number;
  tokens: AttemptUsageTokens;
  firstReportedAt: string | null;
  lastReportedAt: string | null;
}

export interface AttemptUsageRunAggregate extends AttemptUsageSummary {
  runId: string;
  projectId: string;
  missionId: string | null;
  task: TaskKind;
}

export interface AttemptUsageProjectAggregate extends AttemptUsageSummary {
  projectId: string;
  runCount: number;
}

export interface AttemptUsageMissionAggregate extends AttemptUsageSummary {
  missionId: string;
  projectId: string;
}

export interface AttemptUsageAggregation {
  version: number;
  overall: AttemptUsageSummary;
  byRun: AttemptUsageRunAggregate[];
  byProject: AttemptUsageProjectAggregate[];
  byMission: AttemptUsageMissionAggregate[];
}

export interface UsageEstimateHistoryEntry {
  runId: string;
  attempt: number;
  missionId: string | null;
  task: TaskKind;
  spec: string;
  tokens: AttemptUsageTokens;
  costUsd: number | null;
  durationMs: number;
  outcome: AttemptUsageOutcome;
  failureCause: FallbackCause | null;
  reportedAt: string;
}

export interface UsageEstimate {
  version: number;
  projectId: string;
  task: TaskKind;
  spec: string;
  provider: string;
  model: string;
  effort: ModelEffort | null;
  windowSize: number;
  sampleCount: number;
  source: "history" | "none";
  costUsd: number | null;
  durationMs: number | null;
  tokens: AttemptUsageTokens | null;
  history: UsageEstimateHistoryEntry[];
}

export interface BudgetReconciliationScopeInput {
  scope: BudgetScope;
  scopeId: string;
  limitUsd: number;
  reservedUsd: number;
}

export interface AttemptBudgetReconciliationInput {
  reservationAmountUsd: number;
  actualCostUsd: number | null;
  outcome: AttemptUsageOutcome;
  failureCause?: FallbackCause | null;
  scopes: readonly BudgetReconciliationScopeInput[];
}

export interface AttemptBudgetReconciliationScope {
  scope: BudgetScope;
  scopeId: string;
  limitUsd: number;
  reservedBeforeUsd: number;
  reservedAfterUsd: number;
  remainingAfterUsd: number;
  settledUsd: number;
  cappedUsd: number;
}

export interface AttemptBudgetReconciliation {
  reconciled: boolean;
  reason: "reconciled" | "capped" | "no-usage" | "no-budget";
  reservationAmountUsd: number;
  actualCostUsd: number | null;
  settledUsd: number;
  cappedUsd: number;
  deltaUsd: number;
  harnessFailure: boolean;
  scopes: AttemptBudgetReconciliationScope[];
}

const REPORT_FIELDS = new Set([
  "version",
  "attempt",
  "spec",
  "harness",
  "provider",
  "model",
  "effort",
  "tokens",
  "costUsd",
  "durationMs",
  "outcome",
  "failureCause",
  "reportedAt",
]);

const TOKEN_FIELDS = new Set<string>(ATTEMPT_USAGE_TOKEN_FIELDS);
const EFFORTS = new Set(["low", "medium", "high"]);
const HARNESS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_HARNESS_LENGTH = 64;
const MAX_SPEC_LENGTH = 160;
const MAX_SPEC_SEGMENT_LENGTH = 96;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isTokenCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function roundUsageUsd(value: number): number {
  return roundTo(value, 6);
}

export function zeroAttemptTokens(): AttemptUsageTokens {
  return {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
  };
}

function tokenCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    return 0;
  return Math.round(value);
}

/**
 * Lenient conversion of Harness-reported token objects into the canonical
 * structured contract. Unknown fields are discarded so free text never
 * crosses the Harness boundary.
 */
export function normalizeHarnessTokens(raw: unknown): AttemptUsageTokens {
  if (!isPlainObject(raw)) return zeroAttemptTokens();
  const cache = isPlainObject(raw.cache) ? raw.cache : null;
  const input = tokenCount(
    raw.input ?? raw.inputTokens ?? raw.input_tokens,
  );
  const output = tokenCount(
    raw.output ?? raw.outputTokens ?? raw.output_tokens,
  );
  const reasoning = tokenCount(
    raw.reasoning ?? raw.reasoningTokens ?? raw.reasoning_tokens,
  );
  const cacheRead = tokenCount(
    raw.cacheRead ??
      raw.cache_read ??
      raw.cache_read_tokens ??
      cache?.read ??
      cache?.readTokens,
  );
  const cacheWrite = tokenCount(
    raw.cacheWrite ??
      raw.cache_write ??
      raw.cache_write_tokens ??
      cache?.write ??
      cache?.writeTokens,
  );
  const sum = input + output + reasoning + cacheRead + cacheWrite;
  return {
    input,
    output,
    reasoning,
    cacheRead,
    cacheWrite,
    total: sum,
  };
}

export function parseAttemptUsageTokens(
  raw: unknown,
): ValidationResult<AttemptUsageTokens> {
  if (raw === undefined || raw === null) {
    return { ok: true, value: zeroAttemptTokens() };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ["tokens must be an object"] };
  }
  const errors: string[] = [];
  for (const key of Object.keys(raw)) {
    if (!TOKEN_FIELDS.has(key)) {
      errors.push(`tokens.${key} is not an allowed field`);
    }
  }
  const parsed: Partial<Record<AttemptUsageTokenField, number>> = {};
  for (const field of ATTEMPT_USAGE_TOKEN_FIELDS) {
    if (raw[field] === undefined) continue;
    if (!isTokenCount(raw[field])) {
      errors.push(`tokens.${field} must be a non-negative integer`);
    } else {
      parsed[field] = raw[field] as number;
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  const input = parsed.input ?? 0;
  const output = parsed.output ?? 0;
  const reasoning = parsed.reasoning ?? 0;
  const cacheRead = parsed.cacheRead ?? 0;
  const cacheWrite = parsed.cacheWrite ?? 0;
  const total =
    parsed.total ?? input + output + reasoning + cacheRead + cacheWrite;
  return {
    ok: true,
    value: { input, output, reasoning, cacheRead, cacheWrite, total },
  };
}

export function parseUsageSpec(spec: string): {
  spec: string;
  base: string;
  provider: string;
  model: string;
  effort: ModelEffort | null;
} | null {
  if (typeof spec !== "string") return null;
  const trimmed = spec.trim();
  if (!trimmed || trimmed.length > 256) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;
  const hashIndex = trimmed.lastIndexOf("#");
  if (hashIndex <= 0) return null;
  const base = trimmed.slice(0, hashIndex);
  const effort = trimmed.slice(hashIndex + 1);
  if (!EFFORTS.has(effort) || base.includes("#")) return null;
  const slashIndex = base.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= base.length - 1) return null;
  const provider = base.slice(0, slashIndex);
  const model = base.slice(slashIndex + 1);
  if (!provider || !model) return null;
  return {
    spec: `${provider}/${model}#${effort}`,
    base: `${provider}/${model}`,
    provider,
    model,
    effort: effort as ModelEffort,
  };
}

export function parseAttemptUsageReport(
  raw: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): ValidationResult<AttemptUsageReport> {
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ["usage report must be an object"] };
  }
  const errors: string[] = [];
  for (const key of Object.keys(raw)) {
    if (!REPORT_FIELDS.has(key)) {
      errors.push(`${key} is not an allowed usage report field`);
    }
  }
  const version = raw.version ?? ATTEMPT_USAGE_VERSION;
  if (version !== ATTEMPT_USAGE_VERSION) {
    errors.push(`version must be ${ATTEMPT_USAGE_VERSION}`);
  }
  if (!Number.isSafeInteger(raw.attempt) || (raw.attempt as number) < 1) {
    errors.push("attempt must be a positive integer");
  }
  const spec = typeof raw.spec === "string" ? raw.spec.trim() : "";
  const parsedSpec = spec ? parseUsageSpec(spec) : null;
  if (!parsedSpec) {
    errors.push("spec must have the form provider/model#effort");
  } else if (
    spec.length > MAX_SPEC_LENGTH ||
    parsedSpec.provider.length > MAX_SPEC_SEGMENT_LENGTH ||
    parsedSpec.model.length > MAX_SPEC_SEGMENT_LENGTH
  ) {
    errors.push("spec exceeds the allowed provider/model length");
  }
  const harness =
    typeof raw.harness === "string" && raw.harness.trim()
      ? raw.harness.trim()
      : "opencode";
  if (
    raw.harness !== undefined &&
    (typeof raw.harness !== "string" || !raw.harness.trim())
  ) {
    errors.push("harness must be a non-empty string");
  } else if (
    harness.length > MAX_HARNESS_LENGTH ||
    !HARNESS_PATTERN.test(harness)
  ) {
    errors.push("harness must be a structured identifier");
  }
  const provider =
    typeof raw.provider === "string" && raw.provider.trim()
      ? raw.provider.trim()
      : parsedSpec?.provider ?? "";
  const model =
    typeof raw.model === "string" && raw.model.trim()
      ? raw.model.trim()
      : parsedSpec?.model ?? "";
  if (parsedSpec) {
    if (provider !== parsedSpec.provider) {
      errors.push("provider must match spec");
    }
    if (model !== parsedSpec.model) {
      errors.push("model must match spec");
    }
  }
  let effort: ModelEffort = (parsedSpec?.effort ?? "low") as ModelEffort;
  if (raw.effort !== undefined && raw.effort !== null) {
    if (
      typeof raw.effort !== "string" ||
      !EFFORTS.has(raw.effort)
    ) {
      errors.push("effort must be low, medium or high");
    } else if (parsedSpec && raw.effort !== parsedSpec.effort) {
      errors.push("effort must match spec");
    } else {
      effort = raw.effort as ModelEffort;
    }
  } else if (parsedSpec?.effort) {
    effort = parsedSpec.effort;
  }
  const tokensResult = parseAttemptUsageTokens(raw.tokens);
  if (!tokensResult.ok) errors.push(...tokensResult.errors);
  const hasCost = raw.costUsd !== undefined && raw.costUsd !== null;
  if (hasCost && !isFiniteNonNegative(raw.costUsd)) {
    errors.push("costUsd must be a non-negative finite number or null");
  }
  if (!isFiniteNonNegative(raw.durationMs)) {
    errors.push("durationMs must be a non-negative finite number");
  }
  if (
    typeof raw.outcome !== "string" ||
    !(ATTEMPT_USAGE_OUTCOMES as readonly string[]).includes(raw.outcome)
  ) {
    errors.push(
      `outcome must be one of: ${ATTEMPT_USAGE_OUTCOMES.join(", ")}`,
    );
  }
  let failureCause: FallbackCause | null = null;
  if (raw.failureCause !== undefined && raw.failureCause !== null) {
    if (!isFallbackCause(raw.failureCause)) {
      errors.push("failureCause is not a known fallback cause");
    } else {
      failureCause = raw.failureCause;
    }
  }
  let reportedAt: string | null = null;
  if (raw.reportedAt !== undefined && raw.reportedAt !== null) {
    if (typeof raw.reportedAt !== "string") {
      errors.push("reportedAt must be an ISO timestamp");
    } else {
      const parsed = new Date(raw.reportedAt);
      if (!Number.isFinite(parsed.getTime())) {
        errors.push("reportedAt must be an ISO timestamp");
      } else {
        reportedAt = parsed.toISOString();
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  const value: AttemptUsageReport = {
    version: ATTEMPT_USAGE_VERSION,
    attempt: raw.attempt as number,
    spec: parsedSpec!.spec,
    harness,
    provider,
    model,
    effort,
    tokens: tokensResult.ok ? tokensResult.value : zeroAttemptTokens(),
    costUsd: hasCost ? roundUsageUsd(raw.costUsd as number) : null,
    durationMs: roundTo(raw.durationMs as number, 3),
    outcome: raw.outcome as AttemptUsageOutcome,
    failureCause,
    reportedAt: reportedAt ?? new Date().toISOString(),
  };
  if (containsSensitiveText(JSON.stringify(value), knownSecrets)) {
    return {
      ok: false,
      errors: ["usage report must not contain secrets or private reasoning"],
    };
  }
  return { ok: true, value };
}

export function summarizeAttemptUsage(
  records: readonly AttemptUsageSample[],
): AttemptUsageSummary {
  const list = Array.isArray(records) ? records : [];
  const tokens = zeroAttemptTokens();
  const summary: AttemptUsageSummary = {
    attempts: 0,
    succeeded: 0,
    failed: 0,
    blocked: 0,
    cancelled: 0,
    costUsd: 0,
    durationMs: 0,
    tokens,
    firstReportedAt: null,
    lastReportedAt: null,
  };
  let totalCost = 0;
  let totalDuration = 0;
  for (const record of list) {
    if (!record) continue;
    summary.attempts += 1;
    if (record.outcome === "succeeded") summary.succeeded += 1;
    else if (record.outcome === "failed") summary.failed += 1;
    else if (record.outcome === "blocked") summary.blocked += 1;
    else if (record.outcome === "cancelled") summary.cancelled += 1;
    totalCost += isFiniteNonNegative(record.costUsd) ? record.costUsd : 0;
    totalDuration += isFiniteNonNegative(record.durationMs)
      ? record.durationMs
      : 0;
    const recordTokens = record.tokens;
    if (recordTokens && typeof recordTokens === "object") {
      for (const field of ATTEMPT_USAGE_TOKEN_FIELDS) {
        const value = recordTokens[field];
        if (isTokenCount(value)) tokens[field] += value;
      }
    }
    if (
      typeof record.reportedAt === "string" &&
      Number.isFinite(Date.parse(record.reportedAt))
    ) {
      const time = Date.parse(record.reportedAt);
      if (
        summary.firstReportedAt === null ||
        time < Date.parse(summary.firstReportedAt)
      ) {
        summary.firstReportedAt = new Date(time).toISOString();
      }
      if (
        summary.lastReportedAt === null ||
        time > Date.parse(summary.lastReportedAt)
      ) {
        summary.lastReportedAt = new Date(time).toISOString();
      }
    }
  }
  summary.costUsd = roundUsageUsd(totalCost);
  summary.durationMs = roundTo(totalDuration, 3);
  return summary;
}

function compareUsageSamplesForAggregation(
  left: AttemptUsageSample,
  right: AttemptUsageSample,
): number {
  if (left.runId !== right.runId) return left.runId < right.runId ? -1 : 1;
  if (left.attempt !== right.attempt) return left.attempt - right.attempt;
  const time = Date.parse(left.reportedAt) - Date.parse(right.reportedAt);
  if (Number.isFinite(time) && time !== 0) return time;
  if (left.projectId !== right.projectId)
    return left.projectId < right.projectId ? -1 : 1;
  return 0;
}

function validAggregationSample(value: unknown): value is AttemptUsageSample {
  return (
    validUsageSample(value) &&
    value.projectId.length > 0 &&
    value.task.length > 0 &&
    value.spec.length > 0
  );
}

/**
 * Deterministic aggregation of attempt usage by Run, project and Mission.
 * Every attempt contributes to the cost of its Run, including failed attempts
 * that triggered Fallback; project and Mission aggregates sum all their Runs.
 * Groups and attempts are ordered by stable identifiers, independent of the
 * input order.
 */
export function aggregateAttemptUsage(
  records: readonly AttemptUsageSample[],
): AttemptUsageAggregation {
  const samples = (Array.isArray(records) ? records : [])
    .filter(validAggregationSample)
    .sort(compareUsageSamplesForAggregation);
  const runs = new Map<string, AttemptUsageSample[]>();
  const projects = new Map<string, AttemptUsageSample[]>();
  const missions = new Map<string, AttemptUsageSample[]>();
  for (const sample of samples) {
    const runGroup = runs.get(sample.runId) ?? [];
    runGroup.push(sample);
    runs.set(sample.runId, runGroup);
    const projectGroup = projects.get(sample.projectId) ?? [];
    projectGroup.push(sample);
    projects.set(sample.projectId, projectGroup);
    if (typeof sample.missionId === "string" && sample.missionId.length > 0) {
      const missionGroup = missions.get(sample.missionId) ?? [];
      missionGroup.push(sample);
      missions.set(sample.missionId, missionGroup);
    }
  }
  const byRun: AttemptUsageRunAggregate[] = [...runs.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([runId, group]) => {
      const missionIds = [
        ...new Set(
          group
            .map((entry) => entry.missionId)
            .filter(
              (missionId): missionId is string =>
                typeof missionId === "string" && missionId.length > 0,
            ),
        ),
      ].sort();
      return {
        runId,
        projectId: group[0]!.projectId,
        missionId: missionIds[0] ?? null,
        task: group[0]!.task,
        ...summarizeAttemptUsage(group),
      };
    });
  const byProject: AttemptUsageProjectAggregate[] = [...projects.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([projectId, group]) => ({
      projectId,
      runCount: new Set(group.map((entry) => entry.runId)).size,
      ...summarizeAttemptUsage(group),
    }));
  const byMission: AttemptUsageMissionAggregate[] = [...missions.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([missionId, group]) => {
      const projectIds = [
        ...new Set(group.map((entry) => entry.projectId)),
      ].sort();
      return {
        missionId,
        projectId: projectIds[0] ?? "",
        ...summarizeAttemptUsage(group),
      };
    });
  return {
    version: ATTEMPT_USAGE_VERSION,
    overall: summarizeAttemptUsage(samples),
    byRun,
    byProject,
    byMission,
  };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function validUsageSample(value: unknown): value is AttemptUsageSample {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.runId === "string" &&
    value.runId.length > 0 &&
    Number.isSafeInteger(value.attempt) &&
    (value.attempt as number) >= 1 &&
    typeof value.projectId === "string" &&
    typeof value.task === "string" &&
    typeof value.spec === "string" &&
    (value.costUsd === null || isFiniteNonNegative(value.costUsd)) &&
    isFiniteNonNegative(value.durationMs) &&
    typeof value.outcome === "string" &&
    (ATTEMPT_USAGE_OUTCOMES as readonly string[]).includes(value.outcome) &&
    typeof value.reportedAt === "string" &&
    Number.isFinite(Date.parse(value.reportedAt))
  );
}

function compareUsageSamplesNewestFirst(
  left: AttemptUsageSample,
  right: AttemptUsageSample,
): number {
  const time = Date.parse(right.reportedAt) - Date.parse(left.reportedAt);
  if (Number.isFinite(time) && time !== 0) return time;
  if (left.runId !== right.runId) return left.runId < right.runId ? 1 : -1;
  return right.attempt - left.attempt;
}

function normalizeSampleTokens(value: unknown): AttemptUsageTokens {
  const tokens = isPlainObject(value) ? value : {};
  const result = zeroAttemptTokens();
  for (const field of ATTEMPT_USAGE_TOKEN_FIELDS) {
    const raw = tokens[field];
    result[field] = isTokenCount(raw) ? raw : 0;
  }
  return result;
}

export function recalibrateUsageEstimate(input: {
  projectId: string;
  task: TaskKind;
  spec: string;
  history?: readonly AttemptUsageSample[];
  windowSize?: number;
}): UsageEstimate {
  const windowSize =
    typeof input.windowSize === "number" &&
    Number.isSafeInteger(input.windowSize) &&
    input.windowSize >= 1
      ? input.windowSize
      : USAGE_HISTORY_WINDOW;
  const parsedSpec = parseUsageSpec(input.spec);
  const matching = (Array.isArray(input.history) ? input.history : [])
    .filter(
      (entry): entry is AttemptUsageSample =>
        validUsageSample(entry) &&
        entry.projectId === input.projectId &&
        entry.task === input.task &&
        entry.spec === input.spec,
    )
    .sort(compareUsageSamplesNewestFirst)
    .slice(0, windowSize);
  const base: UsageEstimate = {
    version: ATTEMPT_USAGE_VERSION,
    projectId: input.projectId,
    task: input.task,
    spec: input.spec,
    provider: parsedSpec?.provider ?? "",
    model: parsedSpec?.model ?? "",
    effort: parsedSpec?.effort ?? null,
    windowSize,
    sampleCount: matching.length,
    source: matching.length > 0 ? "history" : "none",
    costUsd: null,
    durationMs: null,
    tokens: null,
    history: [],
  };
  if (matching.length === 0) return base;
  const tokenFields = ATTEMPT_USAGE_TOKEN_FIELDS.map((field) =>
    matching.map((entry) => normalizeSampleTokens(entry.tokens)[field]),
  );
  const tokens = zeroAttemptTokens();
  ATTEMPT_USAGE_TOKEN_FIELDS.forEach((field, index) => {
    tokens[field] = Math.round(median(tokenFields[index]!));
  });
  const costSamples = matching
    .map((entry) => entry.costUsd)
    .filter((value): value is number => isFiniteNonNegative(value));
  return {
    ...base,
    costUsd:
      costSamples.length > 0
        ? roundUsageUsd(median(costSamples))
        : null,
    durationMs: roundTo(
      median(matching.map((entry) => entry.durationMs)),
      3,
    ),
    tokens,
    history: matching.map((entry) => ({
      runId: entry.runId,
      attempt: entry.attempt,
      missionId: entry.missionId ?? null,
      task: entry.task,
      spec: entry.spec,
      tokens: normalizeSampleTokens(entry.tokens),
      costUsd: isFiniteNonNegative(entry.costUsd) ? entry.costUsd : null,
      durationMs: entry.durationMs,
      outcome: entry.outcome,
      failureCause: isFallbackCause(entry.failureCause)
        ? entry.failureCause
        : null,
      reportedAt: entry.reportedAt,
    })),
  };
}

export function evaluateAttemptBudgetReconciliation(
  input: AttemptBudgetReconciliationInput,
): AttemptBudgetReconciliation {
  const scopes = Array.isArray(input.scopes) ? input.scopes : [];
  const reservationAmountUsd = roundUsageUsd(
    isFiniteNonNegative(input.reservationAmountUsd)
      ? input.reservationAmountUsd
      : 0,
  );
  const actualCostUsd = isFiniteNonNegative(input.actualCostUsd)
    ? roundUsageUsd(input.actualCostUsd)
    : null;
  const harnessFailure = input.outcome === "failed";
  const unchanged = scopes.map((scope) => {
    const limitUsd = roundUsageUsd(
      isFiniteNonNegative(scope.limitUsd) ? scope.limitUsd : 0,
    );
    const reservedBeforeUsd = roundUsageUsd(
      isFiniteNonNegative(scope.reservedUsd) ? scope.reservedUsd : 0,
    );
    return {
      scope: scope.scope,
      scopeId: scope.scopeId,
      limitUsd,
      reservedBeforeUsd,
      reservedAfterUsd: reservedBeforeUsd,
      remainingAfterUsd: roundUsageUsd(
        Math.max(0, limitUsd - reservedBeforeUsd),
      ),
      settledUsd: reservationAmountUsd,
      cappedUsd: 0,
    };
  });
  if (scopes.length === 0) {
    return {
      reconciled: false,
      reason: "no-budget",
      reservationAmountUsd,
      actualCostUsd,
      settledUsd: 0,
      cappedUsd: 0,
      deltaUsd: 0,
      harnessFailure,
      scopes: [],
    };
  }
  if (actualCostUsd === null) {
    return {
      reconciled: false,
      reason: "no-usage",
      reservationAmountUsd,
      actualCostUsd: null,
      settledUsd: reservationAmountUsd,
      cappedUsd: 0,
      deltaUsd: 0,
      harnessFailure,
      scopes: unchanged,
    };
  }
  let available = Number.POSITIVE_INFINITY;
  for (const scope of unchanged) {
    const scopeAvailable = Math.min(
      scope.limitUsd,
      Math.max(
        0,
        scope.limitUsd - (scope.reservedBeforeUsd - reservationAmountUsd),
      ),
    );
    if (scopeAvailable < available) available = scopeAvailable;
  }
  if (!Number.isFinite(available)) available = 0;
  available = roundUsageUsd(Math.max(0, available));
  const settledUsd = roundUsageUsd(Math.min(actualCostUsd, available));
  const cappedUsd = roundUsageUsd(Math.max(0, actualCostUsd - settledUsd));
  const deltaUsd = roundUsageUsd(settledUsd - reservationAmountUsd);
  const reason = cappedUsd > 0 ? "capped" : "reconciled";
  return {
    reconciled: true,
    reason,
    reservationAmountUsd,
    actualCostUsd,
    settledUsd,
    cappedUsd,
    deltaUsd,
    harnessFailure,
    scopes: scopes.map((scope) => {
      const limitUsd = roundUsageUsd(
        isFiniteNonNegative(scope.limitUsd) ? scope.limitUsd : 0,
      );
      const reservedBeforeUsd = roundUsageUsd(
        isFiniteNonNegative(scope.reservedUsd) ? scope.reservedUsd : 0,
      );
      const reservedAfterUsd = roundUsageUsd(
        Math.min(
          limitUsd,
          Math.max(0, reservedBeforeUsd - reservationAmountUsd + settledUsd),
        ),
      );
      return {
        scope: scope.scope,
        scopeId: scope.scopeId,
        limitUsd,
        reservedBeforeUsd,
        reservedAfterUsd,
        remainingAfterUsd: roundUsageUsd(
          Math.max(0, limitUsd - reservedAfterUsd),
        ),
        settledUsd,
        cappedUsd,
      };
    }),
  };
}
