import {
  comparableEvidence,
  DELIVERY_EVIDENCE_MINIMUM,
  type DeliveryEvidence,
} from "./delivery-evidence";
import { minimumAutonomyForTask } from "./authorization";
import { decisionAlternativeSelection } from "./decision-activations";
import {
  FALLBACK_DIMENSIONS,
  FALLBACK_TAXONOMY_VERSION,
  getFallbackCauseDefinition,
  isFallbackCause,
  type FallbackCause,
  type FallbackDimension,
  type FallbackRestriction,
} from "./fallback-taxonomy";
import { DEFAULT_MODEL_CHAINS } from "./scheduler";
import { selectRunnerForRun } from "./selection";
import type {
  ConsumptionSample,
  ModelEffort,
  ModelTier,
  RunnerSelectionCandidate,
  RunnerSelectionResult,
  RunnerSelectionRun,
  TaskKind,
  TicketClassification,
} from "./types";

export const SELECTION_DECISION_VERSION = 1;
export const SELECTION_COST_HISTORY_WINDOW = 5;

export const SELECTION_EFFORTS = ["low", "medium", "high"] as const;
export const SELECTION_QUALITIES = ["low", "medium", "high"] as const;
export const SELECTION_PRIVACY_LEVELS = [
  "standard",
  "restricted",
  "local-only",
] as const;

export type SelectionQuality = (typeof SELECTION_QUALITIES)[number];
export type SelectionPrivacy = (typeof SELECTION_PRIVACY_LEVELS)[number];

export interface HarnessCatalogEntry {
  harness?: string;
  provider: string;
  model: string;
  /** Supported efforts. Omitted means every policy effort is supported. */
  efforts?: readonly ModelEffort[];
  quality?: SelectionQuality;
  privacy?: SelectionPrivacy;
  permissions?: readonly string[];
  requiredPermissions?: readonly string[];
  minAutonomy?: number;
  available?: boolean;
  account?: string;
  estimatedCostUsd?: number | null;
  estimatedDurationMs?: number | null;
}

export type SelectionCatalogEntry = string | HarnessCatalogEntry;

export interface SelectionRunnerCandidateEvaluation {
  runnerId: string;
  runnerName?: string | null;
  profile?: string | null;
  eligible: boolean;
  selected: boolean;
  reasons: readonly string[];
}

export interface SelectionRunnerDecision {
  selectedRunnerId: string | null;
  selectedRunnerName?: string | null;
  selectedProfile?: string | null;
  selectedFitRank?: number | null;
  selectedHeadroom?: number | null;
  evaluations?: readonly SelectionRunnerCandidateEvaluation[];
  reasons?: readonly string[];
}

export interface SelectionBudgetFacts {
  exhausted?: boolean;
  remainingUsd?: number | null;
  maxAttemptCostUsd?: number | null;
}

export interface SelectionQuotaEntry {
  provider: string;
  model?: string | null;
  account?: string | null;
  window?: string | null;
  exhausted?: boolean;
  remaining?: number | null;
}

export interface SelectionQuotaFacts {
  entries?: readonly SelectionQuotaEntry[];
  exhaustedProviders?: readonly string[];
  exhaustedModels?: readonly string[];
}

export type SelectionEstimateOutcome =
  | "succeeded"
  | "failed"
  | "blocked"
  | "cancelled";

export interface SelectionCostObservation {
  id?: string;
  runId?: string;
  attempt?: number;
  missionId?: string | null;
  spec?: string;
  harness?: string;
  provider?: string;
  model?: string;
  effort?: ModelEffort;
  costUsd: number;
  durationMs?: number | null;
  observedAt?: string;
  outcome?: SelectionEstimateOutcome;
  failureCause?: FallbackCause | null;
  successful?: boolean;
}

export interface SelectionEstimateHistoryEntry {
  id: string | null;
  runId: string | null;
  attempt: number | null;
  missionId: string | null;
  spec: string | null;
  harness: string | null;
  provider: string | null;
  model: string | null;
  effort: ModelEffort | null;
  costUsd: number;
  durationMs: number | null;
  outcome: SelectionEstimateOutcome | null;
  failureCause: FallbackCause | null;
  observedAt: string | null;
}

export interface SelectionModelRecommendation {
  alternativeId?: string | null;
  modelTier?: ModelTier | null;
  effort?: ModelEffort | null;
  definitionId?: string | null;
  definitionVersion?: number | null;
  evaluationId?: string | null;
}

export interface SelectionFallbackPrevious {
  runnerId?: string | null;
  harness?: string | null;
  provider?: string | null;
  model?: string | null;
  account?: string | null;
  effort?: ModelEffort | null;
  spec?: string | null;
}

export interface SelectionFallbackContext {
  cause: FallbackCause;
  previous: SelectionFallbackPrevious;
}

export interface SelectionFallbackSummary {
  taxonomyVersion: number;
  cause: FallbackCause;
  fallbackAllowed: boolean;
  allowedDimensions: FallbackDimension[];
  restrictions: FallbackRestriction[];
  previous: SelectionFallbackPrevious;
  changedDimensions: FallbackDimension[];
  outcome: "selected" | "blocked";
  blockedReason: string | null;
}

export interface SelectionEstimate {
  costUsd: number | null;
  durationMs: number | null;
  source: "observed" | "catalog" | "unknown";
  sampleCount: number;
  /** Observed attempts used to recalibrate the estimate, newest first. */
  history: SelectionEstimateHistoryEntry[];
}

export interface SelectionChoice {
  runnerId: string | null;
  runnerName: string | null;
  runnerProfile: string | null;
  harness: string;
  provider: string;
  model: string;
  account: string | null;
  effort: ModelEffort;
  spec: string;
  tier: ModelTier;
  estimate: SelectionEstimate;
  reasons: string[];
}

export interface SelectionAlternative extends SelectionChoice {
  selected: boolean;
  rank: number;
  effortDistance: number;
}

export type SelectionRejectionSource =
  | "catalog"
  | "policy"
  | "runner"
  | "cost"
  | "quota"
  | "attempt"
  | "fallback";

export interface SelectionRejectedAlternative {
  source: SelectionRejectionSource;
  runnerId: string | null;
  harness: string | null;
  provider: string | null;
  model: string | null;
  effort: ModelEffort | null;
  spec: string | null;
  eligible: false;
  selected: false;
  reasons: string[];
  reason: string;
  /** Recalibrated usage estimate that justified a cost/quota rejection. */
  estimate?: SelectionEstimate;
}

export interface SelectionDecisionModelSummary {
  present: boolean;
  applied: boolean;
  source: "deterministic" | "decision-model";
  recommendation: SelectionModelRecommendation | null;
  recommendedTier: ModelTier | null;
  recommendedEffort: ModelEffort | null;
  failureReason: "outside-policy" | "deterministic-precedence" | null;
  reasons: string[];
}

/** How past deliveries took part in the first choice of a Run. */
export interface SelectionTelemetrySummary {
  applied: boolean;
  reason: "cost-per-accepted-delivery" | "single-option" | "insufficient-sample";
  minimumDeliveries: number;
  /** Only the models that competed for this choice. */
  evidence: DeliveryEvidence[];
}

export interface SelectionDecision {
  version: number;
  deterministic: true;
  source: "deterministic" | "decision-model";
  evaluatedAt: string | null;
  choice: SelectionAlternative | null;
  alternatives: SelectionAlternative[];
  rejected: SelectionRejectedAlternative[];
  reasons: string[];
  modelDecision: SelectionDecisionModelSummary;
  fallback: SelectionFallbackSummary | null;
  telemetry: SelectionTelemetrySummary | null;
  summary: string;
  policyErrors: string[];
}

export interface SelectExecutionInput {
  task: TaskKind;
  policy: Record<string, unknown>;
  catalog: readonly SelectionCatalogEntry[];
  classification?: TicketClassification | null;
  modelTier?: ModelTier | null;
  explicitModelTier?: boolean;
  attempted?: readonly string[];
  runnerSelection?: SelectionRunnerDecision | null;
  budget?: SelectionBudgetFacts | null;
  quota?: SelectionQuotaFacts | null;
  costObservations?: readonly SelectionCostObservation[];
  /** Past deliveries by the model that started them; first choice only. */
  deliveryEvidence?: readonly DeliveryEvidence[] | null;
  maxDurationMs?: number | null;
  modelRecommendation?: SelectionModelRecommendation | null;
  fallback?: SelectionFallbackContext | null;
  now?: Date | string;
}

interface ParsedPolicy {
  raw: Record<string, unknown>;
  allowedModels: string[];
  allowedSpecs: ParsedSpec[];
  forbiddenProviders: string[];
  forbiddenModels: string[];
  allowedHarnesses: string[] | null;
  forbiddenHarnesses: string[];
  privacy: SelectionPrivacy | null;
  allowedPermissions: string[] | null;
  deniedPermissions: string[];
  minQuality: SelectionQuality | null;
  allowedEfforts: ModelEffort[] | null;
  maxAttemptCostUsd: number | null;
  maxAttempts: number;
  autonomy: number | null;
  errors: string[];
}

interface ParsedSpec {
  spec: string;
  base: string;
  provider: string;
  model: string;
  effort: ModelEffort;
}

interface NormalizedCatalogEntry {
  harness: string;
  provider: string;
  model: string;
  base: string;
  efforts: ModelEffort[] | null;
  quality: SelectionQuality | null;
  privacy: SelectionPrivacy | null;
  permissions: string[];
  minAutonomy: number | null;
  available: boolean;
  account: string | null;
  estimatedCostUsd: number | null;
  estimatedDurationMs: number | null;
  invalidReason: string | null;
}

interface CandidateDraft {
  runnerId: string | null;
  runnerName: string | null;
  runnerProfile: string | null;
  harness: string;
  provider: string;
  model: string;
  effort: ModelEffort;
  spec: string;
  base: string;
  policyIndex: number;
  tier: ModelTier;
  estimate: SelectionEstimate;
  quality: SelectionQuality | null;
  account: string | null;
  reasons: string[];
}

const EFFORT_RANK: Record<ModelEffort, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

const QUALITY_RANK: Record<SelectionQuality, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

const PRIVACY_RANK: Record<SelectionPrivacy, number> = {
  standard: 0,
  restricted: 1,
  "local-only": 2,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEffort(value: unknown): value is ModelEffort {
  return (
    typeof value === "string" &&
    (SELECTION_EFFORTS as readonly string[]).includes(value)
  );
}

function isTier(value: unknown): value is ModelTier {
  return (
    typeof value === "string" &&
    ["economy", "standard", "premium"].includes(value)
  );
}

function isQuality(value: unknown): value is SelectionQuality {
  return (
    typeof value === "string" &&
    (SELECTION_QUALITIES as readonly string[]).includes(value)
  );
}

function isPrivacy(value: unknown): value is SelectionPrivacy {
  return (
    typeof value === "string" &&
    (SELECTION_PRIVACY_LEVELS as readonly string[]).includes(value)
  );
}

function isFiniteNonNegative(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0
  );
}

function stringListOrNull(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    const trimmed = entry.trim();
    if (!trimmed) return null;
    result.push(trimmed);
  }
  return result;
}

function stringList(value: unknown): string[] {
  return stringListOrNull(value) ?? [];
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function parseSpec(raw: string): ParsedSpec | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const hashIndex = trimmed.lastIndexOf("#");
  if (hashIndex <= 0) return null;
  const base = trimmed.slice(0, hashIndex);
  const effort = trimmed.slice(hashIndex + 1);
  if (!isEffort(effort)) return null;
  const slashIndex = base.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= base.length - 1) return null;
  const provider = base.slice(0, slashIndex).trim();
  const model = base.slice(slashIndex + 1).trim();
  if (!provider || !model || /\s/.test(provider) || /\s/.test(model))
    return null;
  return {
    spec: `${provider}/${model}#${effort}`,
    base: `${provider}/${model}`,
    provider,
    model,
    effort,
  };
}

function parseBase(raw: string): { provider: string; model: string; base: string } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const hashIndex = trimmed.indexOf("#");
  const base = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const slashIndex = base.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= base.length - 1) return null;
  const provider = base.slice(0, slashIndex).trim();
  const model = base.slice(slashIndex + 1).trim();
  if (!provider || !model || /\s/.test(provider) || /\s/.test(model))
    return null;
  return { provider, model, base: `${provider}/${model}` };
}

export function validateSelectionDecisionPolicy(
  policy: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  if (!isRecord(policy)) return ["project policy must be an object"];
  if ("allowedModels" in policy) {
    if (!Array.isArray(policy.allowedModels)) {
      errors.push("allowedModels must be an array of provider/model#effort");
    } else {
      for (const entry of policy.allowedModels) {
        if (typeof entry !== "string" || !parseSpec(entry)) {
          errors.push(
            `allowedModels entry must be provider/model#low|medium|high: ${String(entry)}`,
          );
        }
      }
    }
  }
  for (const key of [
    "forbiddenProviders",
    "forbiddenModels",
    "allowedHarnesses",
    "forbiddenHarnesses",
    "allowedPermissions",
    "deniedPermissions",
  ]) {
    if (!(key in policy)) continue;
    if (stringListOrNull(policy[key]) === null)
      errors.push(`${key} must be an array of non-empty strings`);
  }
  if ("privacy" in policy) {
    const value = policy.privacy;
    if (
      !isPrivacy(value) &&
      !(
        isRecord(value) &&
        (isPrivacy(value.level) || isPrivacy(value.minimum))
      )
    ) {
      errors.push(
        `privacy must be one of ${SELECTION_PRIVACY_LEVELS.join(", ")}`,
      );
    }
  }
  if ("minQuality" in policy && !isQuality(policy.minQuality)) {
    errors.push(
      `minQuality must be one of ${SELECTION_QUALITIES.join(", ")}`,
    );
  }
  if ("allowedEfforts" in policy) {
    const value = policy.allowedEfforts;
    if (!Array.isArray(value) || !value.every(isEffort)) {
      errors.push(
        `allowedEfforts must be an array of ${SELECTION_EFFORTS.join(", ")}`,
      );
    }
  }
  if (
    "maxAttemptCostUsd" in policy &&
    !isFiniteNonNegative(policy.maxAttemptCostUsd)
  ) {
    errors.push("maxAttemptCostUsd must be a non-negative finite number");
  }
  if ("maxAttempts" in policy) {
    const value = policy.maxAttempts;
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 1
    ) {
      errors.push("maxAttempts must be a positive integer");
    }
  }
  return errors;
}

function normalizePolicy(policy: Record<string, unknown>): ParsedPolicy {
  const raw = isRecord(policy) ? policy : {};
  const errors = validateSelectionDecisionPolicy(raw);
  const allowedModels = Array.isArray(raw.allowedModels)
    ? raw.allowedModels
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
    : [];
  const allowedSpecs: ParsedSpec[] = [];
  for (const entry of allowedModels) {
    const parsed = parseSpec(entry);
    if (!parsed) continue;
    if (allowedSpecs.some((spec) => spec.spec === parsed.spec)) continue;
    allowedSpecs.push(parsed);
  }
  const privacyRaw = raw.privacy;
  const privacy = isPrivacy(privacyRaw)
    ? privacyRaw
    : isRecord(privacyRaw)
      ? isPrivacy(privacyRaw.level)
        ? privacyRaw.level
        : isPrivacy(privacyRaw.minimum)
          ? privacyRaw.minimum
          : null
      : null;
  const maxAttempts =
    typeof raw.maxAttempts === "number" &&
    Number.isSafeInteger(raw.maxAttempts) &&
    raw.maxAttempts >= 1
      ? raw.maxAttempts
      : 2;
  const autonomy =
    typeof raw.autonomy === "number" &&
    Number.isSafeInteger(raw.autonomy) &&
    raw.autonomy >= 0 &&
    raw.autonomy <= 4
      ? raw.autonomy
      : null;
  const allowedEffortsRaw = Array.isArray(raw.allowedEfforts)
    ? raw.allowedEfforts.filter(isEffort)
    : null;
  const allowedEfforts =
    allowedEffortsRaw && allowedEffortsRaw.length > 0
      ? (uniqueStrings(allowedEffortsRaw) as ModelEffort[])
      : allowedEffortsRaw
        ? []
        : null;
  return {
    raw,
    allowedModels,
    allowedSpecs,
    forbiddenProviders: uniqueStrings(stringList(raw.forbiddenProviders)),
    forbiddenModels: uniqueStrings(stringList(raw.forbiddenModels)),
    allowedHarnesses: Array.isArray(raw.allowedHarnesses)
      ? uniqueStrings(stringList(raw.allowedHarnesses))
      : null,
    forbiddenHarnesses: uniqueStrings(stringList(raw.forbiddenHarnesses)),
    privacy,
    allowedPermissions: Array.isArray(raw.allowedPermissions)
      ? uniqueStrings(stringList(raw.allowedPermissions))
      : null,
    deniedPermissions: uniqueStrings(stringList(raw.deniedPermissions)),
    minQuality: isQuality(raw.minQuality) ? raw.minQuality : null,
    allowedEfforts,
    maxAttemptCostUsd: isFiniteNonNegative(raw.maxAttemptCostUsd)
      ? raw.maxAttemptCostUsd
      : null,
    maxAttempts,
    autonomy,
    errors,
  };
}

function normalizeCatalogEntry(raw: SelectionCatalogEntry): NormalizedCatalogEntry {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const hashIndex = trimmed.lastIndexOf("#");
    if (hashIndex > 0) {
      const parsed = parseSpec(trimmed);
      if (!parsed) {
        return {
          harness: "opencode",
          provider: "",
          model: "",
          base: trimmed,
          efforts: null,
          quality: null,
          privacy: null,
          permissions: [],
          minAutonomy: null,
          available: false,
          account: null,
          estimatedCostUsd: null,
          estimatedDurationMs: null,
          invalidReason: "invalid harness catalog entry",
        };
      }
      return {
        harness: "opencode",
        provider: parsed.provider,
        model: parsed.model,
        base: parsed.base,
        efforts: [parsed.effort],
        quality: null,
        privacy: null,
        permissions: [],
        minAutonomy: null,
        available: true,
        account: null,
        estimatedCostUsd: null,
        estimatedDurationMs: null,
        invalidReason: null,
      };
    }
    const parsedBase = parseBase(trimmed);
    if (!parsedBase) {
      return {
        harness: "opencode",
        provider: "",
        model: "",
        base: trimmed,
        efforts: null,
        quality: null,
        privacy: null,
        permissions: [],
        minAutonomy: null,
        available: false,
        account: null,
        estimatedCostUsd: null,
        estimatedDurationMs: null,
        invalidReason: "invalid harness catalog entry",
      };
    }
    return {
      harness: "opencode",
      provider: parsedBase.provider,
      model: parsedBase.model,
      base: parsedBase.base,
      efforts: null,
      quality: null,
      privacy: null,
      permissions: [],
      minAutonomy: null,
      available: true,
      account: null,
      estimatedCostUsd: null,
      estimatedDurationMs: null,
      invalidReason: null,
    };
  }
  if (!isRecord(raw)) {
    return {
      harness: "opencode",
      provider: "",
      model: "",
      base: "",
      efforts: null,
      quality: null,
      privacy: null,
      permissions: [],
      minAutonomy: null,
      available: false,
      account: null,
      estimatedCostUsd: null,
      estimatedDurationMs: null,
      invalidReason: "invalid harness catalog entry",
    };
  }
  const harness =
    typeof raw.harness === "string" && raw.harness.trim()
      ? raw.harness.trim()
      : "opencode";
  const provider =
    typeof raw.provider === "string" ? raw.provider.trim() : "";
  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  if (!provider || !model || /\s/.test(provider) || /\s/.test(model)) {
    return {
      harness,
      provider,
      model,
      base: provider && model ? `${provider}/${model}` : "",
      efforts: null,
      quality: null,
      privacy: null,
      permissions: [],
      minAutonomy: null,
      available: false,
      account: null,
      estimatedCostUsd: null,
      estimatedDurationMs: null,
      invalidReason: "invalid harness catalog entry: provider and model are required",
    };
  }
  let efforts: ModelEffort[] | null = null;
  if (Array.isArray(raw.efforts)) {
    efforts = uniqueStrings(
      raw.efforts.filter((entry): entry is ModelEffort => isEffort(entry)),
    ) as ModelEffort[];
  }
  const rawPermissions = Array.isArray(raw.permissions)
    ? raw.permissions
    : Array.isArray(raw.requiredPermissions)
      ? raw.requiredPermissions
      : [];
  return {
    harness,
    provider,
    model,
    base: `${provider}/${model}`,
    efforts,
    quality: isQuality(raw.quality) ? raw.quality : null,
    privacy: isPrivacy(raw.privacy) ? raw.privacy : null,
    permissions: uniqueStrings(
      rawPermissions.filter(
        (entry): entry is string =>
          typeof entry === "string" && entry.trim().length > 0,
      ),
    ),
    minAutonomy:
      typeof raw.minAutonomy === "number" &&
      Number.isSafeInteger(raw.minAutonomy) &&
      raw.minAutonomy >= 0 &&
      raw.minAutonomy <= 4
        ? raw.minAutonomy
        : null,
    available: raw.available !== false,
    account:
      typeof raw.account === "string" && raw.account.trim()
        ? raw.account.trim()
        : null,
    estimatedCostUsd: isFiniteNonNegative(raw.estimatedCostUsd)
      ? raw.estimatedCostUsd
      : null,
    estimatedDurationMs: isFiniteNonNegative(raw.estimatedDurationMs)
      ? raw.estimatedDurationMs
      : null,
    invalidReason: null,
  };
}

function catalogSortKey(entry: NormalizedCatalogEntry): string {
  return [
    entry.harness,
    entry.provider,
    entry.model,
    entry.available ? "1" : "0",
    entry.efforts ? [...entry.efforts].sort().join(",") : "*",
    entry.account ?? "",
  ].join("|");
}

function roundCost(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function medianValue(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function formatUsd(value: number): string {
  return `$${Number.isInteger(value) ? value : value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
}

function observationMatches(
  observation: SelectionCostObservation,
  candidate: {
    harness: string;
    provider: string;
    model: string;
    effort: ModelEffort;
    spec: string;
    base: string;
  },
): boolean {
  if (!isFiniteNonNegative(observation.costUsd)) return false;
  const spec =
    typeof observation.spec === "string" ? observation.spec.trim() : "";
  if (spec) {
    if (spec === candidate.spec) return true;
    if (spec === candidate.base) {
      return (
        observation.effort === undefined ||
        observation.effort === candidate.effort
      );
    }
    const parsed = parseSpec(spec);
    if (parsed) {
      if (parsed.spec !== candidate.spec) return false;
    } else if (spec !== candidate.spec && spec !== candidate.base) {
      return false;
    }
  }
  if (
    observation.harness !== undefined &&
    observation.harness !== candidate.harness
  )
    return false;
  if (
    observation.provider !== undefined &&
    observation.provider !== candidate.provider
  )
    return false;
  if (
    observation.model !== undefined &&
    observation.model !== candidate.model
  )
    return false;
  if (
    observation.effort !== undefined &&
    observation.effort !== candidate.effort
  )
    return false;
  return (
    observation.harness !== undefined ||
    observation.provider !== undefined ||
    observation.model !== undefined ||
    observation.effort !== undefined
  );
}

const SELECTION_ESTIMATE_OUTCOMES: readonly SelectionEstimateOutcome[] = [
  "succeeded",
  "failed",
  "blocked",
  "cancelled",
];

function observationOutcome(
  observation: SelectionCostObservation,
): SelectionEstimateOutcome | null {
  if (
    typeof observation.outcome === "string" &&
    (SELECTION_ESTIMATE_OUTCOMES as readonly string[]).includes(
      observation.outcome,
    )
  ) {
    return observation.outcome;
  }
  if (typeof observation.successful === "boolean") {
    return observation.successful ? "succeeded" : "failed";
  }
  return null;
}

function observationHistoryEntry(
  observation: SelectionCostObservation,
): SelectionEstimateHistoryEntry {
  const observedAt =
    typeof observation.observedAt === "string" &&
    Number.isFinite(Date.parse(observation.observedAt))
      ? observation.observedAt
      : null;
  const attempt =
    typeof observation.attempt === "number" &&
    Number.isSafeInteger(observation.attempt) &&
    observation.attempt >= 1
      ? observation.attempt
      : null;
  return {
    id: typeof observation.id === "string" ? observation.id : null,
    runId: typeof observation.runId === "string" ? observation.runId : null,
    attempt,
    missionId:
      typeof observation.missionId === "string" &&
      observation.missionId.length > 0
        ? observation.missionId
        : null,
    spec: typeof observation.spec === "string" ? observation.spec : null,
    harness:
      typeof observation.harness === "string" ? observation.harness : null,
    provider:
      typeof observation.provider === "string" ? observation.provider : null,
    model: typeof observation.model === "string" ? observation.model : null,
    effort: isEffort(observation.effort) ? observation.effort : null,
    costUsd: roundCost(observation.costUsd),
    durationMs: isFiniteNonNegative(observation.durationMs)
      ? Math.round(observation.durationMs)
      : null,
    outcome: observationOutcome(observation),
    failureCause: isFallbackCause(observation.failureCause)
      ? observation.failureCause
      : null,
    observedAt,
  };
}

function estimateForCandidate(
  candidate: {
    harness: string;
    provider: string;
    model: string;
    effort: ModelEffort;
    spec: string;
    base: string;
  },
  entry: NormalizedCatalogEntry,
  observations: readonly SelectionCostObservation[],
): SelectionEstimate {
  const matching = observations
    .filter((observation) => observationMatches(observation, candidate))
    .slice()
    .sort((left, right) => {
      const leftAt = left.observedAt ? Date.parse(left.observedAt) : 0;
      const rightAt = right.observedAt ? Date.parse(right.observedAt) : 0;
      const leftTime = Number.isFinite(leftAt) ? leftAt : 0;
      const rightTime = Number.isFinite(rightAt) ? rightAt : 0;
      if (leftTime !== rightTime) return rightTime - leftTime;
      const leftId = left.id ?? left.spec ?? "";
      const rightId = right.id ?? right.spec ?? "";
      return rightId < leftId ? -1 : rightId > leftId ? 1 : 0;
    })
    .slice(0, SELECTION_COST_HISTORY_WINDOW);
  if (matching.length > 0) {
    const durations = matching
      .map((entryObs) => entryObs.durationMs)
      .filter((value): value is number => isFiniteNonNegative(value));
    return {
      costUsd: roundCost(medianValue(matching.map((entryObs) => entryObs.costUsd))),
      durationMs:
        durations.length > 0
          ? Math.round(medianValue(durations))
          : entry.estimatedDurationMs,
      source: "observed",
      sampleCount: matching.length,
      history: matching.map(observationHistoryEntry),
    };
  }
  if (
    entry.estimatedCostUsd !== null ||
    entry.estimatedDurationMs !== null
  ) {
    return {
      costUsd:
        entry.estimatedCostUsd === null
          ? null
          : roundCost(entry.estimatedCostUsd),
      durationMs:
        entry.estimatedDurationMs === null
          ? null
          : Math.round(entry.estimatedDurationMs),
      source: "catalog",
      sampleCount: 0,
      history: [],
    };
  }
  return {
    costUsd: null,
    durationMs: null,
    source: "unknown",
    sampleCount: 0,
    history: [],
  };
}

function policyFilterReasons(input: {
  policy: ParsedPolicy;
  spec: ParsedSpec;
  entry: NormalizedCatalogEntry;
  task: TaskKind;
}): string[] {
  const { policy, spec, entry, task } = input;
  const reasons: string[] = [];
  if (entry.invalidReason) reasons.push(entry.invalidReason);
  const minimumTaskAutonomy = minimumAutonomyForTask(task);
  if (policy.autonomy === null) {
    reasons.push("autonomy not configured by project policy");
  } else {
    if (policy.autonomy < minimumTaskAutonomy)
      reasons.push(
        `autonomy ${policy.autonomy} below task ${task} minimum ${minimumTaskAutonomy}`,
      );
    if (entry.minAutonomy !== null && policy.autonomy < entry.minAutonomy)
      reasons.push(
        `autonomy ${policy.autonomy} below candidate minimum ${entry.minAutonomy}`,
      );
  }
  if (policy.allowedHarnesses && !policy.allowedHarnesses.includes(entry.harness))
    reasons.push(`harness ${entry.harness} not allowed by policy`);
  if (policy.forbiddenHarnesses.includes(entry.harness))
    reasons.push(`harness ${entry.harness} forbidden by policy`);
  if (policy.forbiddenProviders.includes(spec.provider))
    reasons.push(`provider ${spec.provider} forbidden by policy`);
  if (
    policy.forbiddenModels.some((forbidden) => {
      const normalized = forbidden.trim();
      return (
        normalized === spec.base ||
        normalized === spec.spec ||
        normalized === spec.model
      );
    })
  )
    reasons.push(`model ${spec.spec} forbidden by policy`);
  if (policy.allowedEfforts && !policy.allowedEfforts.includes(spec.effort))
    reasons.push(`effort ${spec.effort} not allowed by policy`);
  if (!entry.available) reasons.push("model unavailable in harness catalog");
  if (policy.privacy !== null) {
    if (entry.privacy === null) {
      reasons.push(
        `privacy level not declared by catalog; policy requires ${policy.privacy}`,
      );
    } else if (PRIVACY_RANK[entry.privacy] < PRIVACY_RANK[policy.privacy]) {
      reasons.push(
        `privacy ${entry.privacy} below policy minimum ${policy.privacy}`,
      );
    }
  }
  if (policy.allowedPermissions !== null) {
    for (const permission of entry.permissions) {
      if (!policy.allowedPermissions.includes(permission))
        reasons.push(`permission ${permission} not allowed by policy`);
    }
  }
  for (const permission of entry.permissions) {
    if (policy.deniedPermissions.includes(permission))
      reasons.push(`permission ${permission} forbidden by policy`);
  }
  if (policy.minQuality !== null) {
    if (entry.quality === null) {
      reasons.push(
        `quality not declared by catalog; policy requires at least ${policy.minQuality}`,
      );
    } else if (QUALITY_RANK[entry.quality] < QUALITY_RANK[policy.minQuality]) {
      reasons.push(
        `quality ${entry.quality} below policy minimum ${policy.minQuality}`,
      );
    }
  }
  return uniqueStrings(reasons);
}

function costAndQuotaReasons(input: {
  candidate: CandidateDraft;
  policy: ParsedPolicy;
  budget: SelectionBudgetFacts | null;
  quota: SelectionQuotaFacts | null;
  maxDurationMs: number | null;
}): string[] {
  const { candidate, policy, budget, quota, maxDurationMs } = input;
  const reasons: string[] = [];
  const cost = candidate.estimate.costUsd;
  const duration = candidate.estimate.durationMs;
  if (budget?.exhausted === true) reasons.push("budget exhausted");
  if (budget && typeof budget.remainingUsd === "number") {
    if (!Number.isFinite(budget.remainingUsd) || budget.remainingUsd <= 0) {
      reasons.push("budget exhausted (no remaining budget)");
    } else if (cost !== null && cost > budget.remainingUsd) {
      reasons.push(
        `estimated cost ${formatUsd(cost)} exceeds remaining budget ${formatUsd(budget.remainingUsd)}`,
      );
    }
  }
  const attemptCap =
    policy.maxAttemptCostUsd ??
    (budget && isFiniteNonNegative(budget.maxAttemptCostUsd)
      ? budget.maxAttemptCostUsd
      : null);
  if (attemptCap !== null && cost !== null && cost > attemptCap) {
    reasons.push(
      `estimated cost ${formatUsd(cost)} exceeds max attempt cost ${formatUsd(attemptCap)}`,
    );
  }
  if (
    maxDurationMs !== null &&
    duration !== null &&
    duration > maxDurationMs
  ) {
    reasons.push(
      `estimated duration ${duration}ms exceeds deadline ${maxDurationMs}ms`,
    );
  }
  if (quota) {
    const exhaustedProviders = new Set(
      stringList(quota.exhaustedProviders).map((entry) => entry.trim()),
    );
    if (exhaustedProviders.has(candidate.provider)) {
      reasons.push(`quota exhausted for provider ${candidate.provider}`);
    }
    const exhaustedModels = stringList(quota.exhaustedModels);
    if (
      exhaustedModels.some(
        (model) =>
          model === candidate.model ||
          model === candidate.spec ||
          model === candidate.base,
      )
    ) {
      reasons.push(`quota exhausted for model ${candidate.spec}`);
    }
    for (const entry of quota.entries ?? []) {
      if (!isRecord(entry)) continue;
      const exhausted =
        entry.exhausted === true ||
        (typeof entry.remaining === "number" &&
          Number.isFinite(entry.remaining) &&
          entry.remaining <= 0);
      if (!exhausted) continue;
      const provider =
        typeof entry.provider === "string" ? entry.provider.trim() : "";
      if (!provider || provider !== candidate.provider) continue;
      const model =
        typeof entry.model === "string" && entry.model.trim()
          ? entry.model.trim()
          : null;
      if (
        model !== null &&
        model !== candidate.model &&
        model !== candidate.spec &&
        model !== candidate.base
      )
        continue;
      const account =
        typeof entry.account === "string" && entry.account.trim()
          ? entry.account.trim()
          : null;
      if (account !== null && candidate.account !== null && account !== candidate.account)
        continue;
      const window =
        typeof entry.window === "string" && entry.window.trim()
          ? entry.window.trim()
          : null;
      const scope = [
        `provider ${provider}`,
        model ? `model ${model}` : null,
        account ? `account ${account}` : null,
        window ? `window ${window}` : null,
      ]
        .filter(Boolean)
        .join("/");
      reasons.push(`quota exhausted for ${scope}`);
    }
  }
  return uniqueStrings(reasons);
}

function compareNullableAscending(
  left: number | null,
  right: number | null,
): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left - right;
}

function compareNullableDescending(
  left: number | null,
  right: number | null,
): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return right - left;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function chainRankFor(
  tier: ModelTier,
  spec: string,
  base: string,
  effort: ModelEffort,
): number | null {
  const chain = DEFAULT_MODEL_CHAINS[tier] ?? [];
  const exact = chain.findIndex(
    (entry) =>
      `${entry.provider}/${entry.model}#${entry.effort}` === spec,
  );
  if (exact >= 0) return exact;
  const baseAndEffort = chain.findIndex(
    (entry) =>
      `${entry.provider}/${entry.model}` === base &&
      entry.effort === effort,
  );
  if (baseAndEffort >= 0) return baseAndEffort;
  const baseOnly = chain.findIndex(
    (entry) => `${entry.provider}/${entry.model}` === base,
  );
  return baseOnly >= 0 ? baseOnly + chain.length : null;
}

function effortForTier(tier: ModelTier): ModelEffort {
  if (tier === "premium") return "high";
  if (tier === "standard") return "medium";
  return "low";
}

function normalizeBudget(
  value: SelectionBudgetFacts | null | undefined,
): SelectionBudgetFacts | null {
  if (!isRecord(value)) return null;
  return {
    ...(typeof value.exhausted === "boolean"
      ? { exhausted: value.exhausted }
      : {}),
    ...(typeof value.remainingUsd === "number"
      ? { remainingUsd: value.remainingUsd }
      : value.remainingUsd === null
        ? { remainingUsd: null }
        : {}),
    ...(typeof value.maxAttemptCostUsd === "number"
      ? { maxAttemptCostUsd: value.maxAttemptCostUsd }
      : {}),
  };
}

function normalizeQuota(
  value: SelectionQuotaFacts | null | undefined,
): SelectionQuotaFacts | null {
  if (!isRecord(value)) return null;
  return {
    ...(Array.isArray(value.entries)
      ? {
          entries: value.entries.filter(isRecord).map((entry) => ({
            provider:
              typeof entry.provider === "string" ? entry.provider : "",
            ...(typeof entry.model === "string" || entry.model === null
              ? { model: entry.model }
              : {}),
            ...(typeof entry.account === "string" || entry.account === null
              ? { account: entry.account }
              : {}),
            ...(typeof entry.window === "string" || entry.window === null
              ? { window: entry.window }
              : {}),
            ...(typeof entry.exhausted === "boolean"
              ? { exhausted: entry.exhausted }
              : {}),
            ...(typeof entry.remaining === "number" || entry.remaining === null
              ? { remaining: entry.remaining }
              : {}),
          })),
        }
      : {}),
    ...(Array.isArray(value.exhaustedProviders)
      ? {
          exhaustedProviders: value.exhaustedProviders.filter(
            (entry): entry is string => typeof entry === "string",
          ),
        }
      : {}),
    ...(Array.isArray(value.exhaustedModels)
      ? {
          exhaustedModels: value.exhaustedModels.filter(
            (entry): entry is string => typeof entry === "string",
          ),
        }
      : {}),
  };
}

function isoNow(value: Date | string | undefined): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return null;
}

function normalizeFallbackPrevious(
  value: unknown,
): SelectionFallbackPrevious {
  if (!isRecord(value)) return {};
  const stringField = (
    key: string,
  ): string | null | undefined => {
    const entry = value[key];
    if (typeof entry === "string") {
      const trimmed = entry.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    return entry === null ? null : undefined;
  };
  const effort = isEffort(value.effort)
    ? value.effort
    : value.effort === null
      ? null
      : undefined;
  return {
    ...(stringField("runnerId") !== undefined
      ? { runnerId: stringField("runnerId") }
      : {}),
    ...(stringField("harness") !== undefined
      ? { harness: stringField("harness") }
      : {}),
    ...(stringField("provider") !== undefined
      ? { provider: stringField("provider") }
      : {}),
    ...(stringField("model") !== undefined
      ? { model: stringField("model") }
      : {}),
    ...(stringField("account") !== undefined
      ? { account: stringField("account") }
      : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(stringField("spec") !== undefined
      ? { spec: stringField("spec") }
      : {}),
  };
}

function normalizeFallback(
  value: SelectionFallbackContext | null | undefined,
): { context: SelectionFallbackContext | null; error: string | null } {
  if (value === null || value === undefined)
    return { context: null, error: null };
  if (!isRecord(value))
    return { context: null, error: "invalid fallback context" };
  if (!isFallbackCause(value.cause))
    return {
      context: null,
      error: "fallback cause is not a known fallback cause",
    };
  if (
    value.previous !== undefined &&
    value.previous !== null &&
    !isRecord(value.previous)
  )
    return { context: null, error: "invalid fallback previous context" };
  return {
    context: {
      cause: value.cause,
      previous: normalizeFallbackPrevious(value.previous),
    },
    error: null,
  };
}

function fallbackPreviousValue(
  previous: SelectionFallbackPrevious,
  dimension: FallbackDimension,
): string | null | undefined {
  switch (dimension) {
    case "runner":
      return previous.runnerId;
    case "harness":
      return previous.harness;
    case "provider":
      return previous.provider;
    case "model":
      return previous.model;
    case "effort":
      return previous.effort;
  }
}

function draftingValue(
  draft: {
    runnerId: string | null;
    harness: string;
    provider: string;
    model: string;
    effort: ModelEffort;
  },
  dimension: FallbackDimension,
): string | null {
  switch (dimension) {
    case "runner":
      return draft.runnerId;
    case "harness":
      return draft.harness;
    case "provider":
      return draft.provider;
    case "model":
      return draft.model;
    case "effort":
      return draft.effort;
  }
}

function fallbackConstraintReasons(input: {
  cause: FallbackCause;
  definition: {
    fallbackAllowed: boolean;
    dimensions: readonly FallbackDimension[];
  };
  previous: SelectionFallbackPrevious;
  draft: {
    runnerId: string | null;
    harness: string;
    provider: string;
    model: string;
    effort: ModelEffort;
  };
}): string[] {
  const { cause, definition, previous, draft } = input;
  if (!definition.fallbackAllowed)
    return [`${cause} does not allow fallback`];
  const reasons: string[] = [];
  const allowed = new Set(definition.dimensions);
  for (const dimension of FALLBACK_DIMENSIONS) {
    if (allowed.has(dimension)) continue;
    const before = fallbackPreviousValue(previous, dimension);
    if (before === undefined || before === null) continue;
    const after = draftingValue(draft, dimension);
    if (after !== before)
      reasons.push(
        `fallback cause ${cause} cannot change ${dimension} (${before} -> ${after ?? "none"})`,
      );
  }
  if (
    cause === "quota-exhausted" &&
    typeof previous.provider === "string" &&
    previous.provider.length > 0 &&
    draft.provider === previous.provider
  ) {
    reasons.push(
      `fallback cause quota-exhausted cannot repeat provider ${previous.provider}`,
    );
  }
  const comparable = definition.dimensions.some((dimension) => {
    const before = fallbackPreviousValue(previous, dimension);
    return before !== undefined && before !== null;
  });
  if (definition.dimensions.length > 0 && !comparable) {
    reasons.push(
      `fallback cause ${cause} requires previous values for at least one of ${definition.dimensions.join(", ")}`,
    );
  } else if (definition.dimensions.length > 0 && comparable) {
    const changed = definition.dimensions.some((dimension) => {
      const before = fallbackPreviousValue(previous, dimension);
      if (before === undefined || before === null) return false;
      return draftingValue(draft, dimension) !== before;
    });
    if (!changed)
      reasons.push(
        `fallback cause ${cause} must change one of ${definition.dimensions.join(", ")}`,
      );
  }
  return reasons;
}

function fallbackChangedDimensions(
  previous: SelectionFallbackPrevious,
  choice: {
    runnerId: string | null;
    harness: string;
    provider: string;
    model: string;
    effort: ModelEffort;
  },
): FallbackDimension[] {
  const changed: FallbackDimension[] = [];
  for (const dimension of FALLBACK_DIMENSIONS) {
    const before = fallbackPreviousValue(previous, dimension);
    if (before === undefined || before === null) continue;
    if (draftingValue(choice, dimension) !== before) changed.push(dimension);
  }
  return changed;
}

export function selectExecution(
  input: SelectExecutionInput,
): SelectionDecision {
  const policy = normalizePolicy(input.policy);
  const rawCatalog = Array.isArray(input.catalog) ? input.catalog : [];
  const catalog = rawCatalog
    .map(normalizeCatalogEntry)
    .sort((left, right) =>
      compareText(catalogSortKey(left), catalogSortKey(right)),
    );
  const observations = Array.isArray(input.costObservations)
    ? input.costObservations
    : [];
  const budget = normalizeBudget(input.budget);
  const quota = normalizeQuota(input.quota);
  const normalizedFallback = normalizeFallback(input.fallback);
  const fallback = normalizedFallback.context;
  const fallbackInputError = normalizedFallback.error;
  const fallbackDefinition = fallback
    ? getFallbackCauseDefinition(fallback.cause)
    : null;
  const attempted = Array.isArray(input.attempted)
    ? input.attempted.filter((entry): entry is string => typeof entry === "string")
    : [];
  const attemptedSet = new Set(attempted);
  const rejected: SelectionRejectedAlternative[] = [];
  const rejectedKeys = new Set<string>();
  const addRejected = (
    entry: Omit<SelectionRejectedAlternative, "reason" | "eligible" | "selected">,
  ): void => {
    const reasons = uniqueStrings(entry.reasons);
    if (reasons.length === 0) return;
    const key = [
      entry.source,
      entry.runnerId ?? "",
      entry.harness ?? "",
      entry.provider ?? "",
      entry.model ?? "",
      entry.effort ?? "",
      entry.spec ?? "",
      [...reasons].sort().join("|"),
    ].join("::");
    if (rejectedKeys.has(key)) return;
    rejectedKeys.add(key);
    rejected.push({
      ...entry,
      eligible: false,
      selected: false,
      reasons,
      reason: reasons.join("; "),
    });
  };

  let runnerId: string | null = null;
  let runnerName: string | null = null;
  let runnerProfile: string | null = null;
  const runnerSelection = input.runnerSelection ?? null;
  if (runnerSelection) {
    for (const evaluation of runnerSelection.evaluations ?? []) {
      if (evaluation.eligible) continue;
      addRejected({
        source: "runner",
        runnerId: evaluation.runnerId,
        harness: null,
        provider: null,
        model: null,
        effort: null,
        spec: null,
        reasons:
          evaluation.reasons.length > 0
            ? [...evaluation.reasons]
            : ["runner not eligible"],
      });
    }
    runnerId = runnerSelection.selectedRunnerId ?? null;
    runnerName = runnerSelection.selectedRunnerName ?? null;
    runnerProfile = runnerSelection.selectedProfile ?? null;
    if (!runnerId) {
      const reasons =
        runnerSelection.reasons && runnerSelection.reasons.length > 0
          ? [...runnerSelection.reasons]
          : ["no eligible runner"];
      addRejected({
        source: "runner",
        runnerId: null,
        harness: null,
        provider: null,
        model: null,
        effort: null,
        spec: null,
        reasons,
      });
    }
  }

  const classification = input.classification ?? null;
  const tier: ModelTier =
    input.modelTier && isTier(input.modelTier)
      ? input.modelTier
      : classification?.recommendedModelTier ?? "economy";
  const deterministicEffort: ModelEffort =
    input.explicitModelTier === true || !classification
      ? effortForTier(tier)
      : classification.recommendedEffort ??
        classification.recommendation?.effort ??
        effortForTier(tier);

  const maxDurationMs =
    typeof input.maxDurationMs === "number" &&
    Number.isFinite(input.maxDurationMs) &&
    input.maxDurationMs > 0
      ? input.maxDurationMs
      : null;

  for (const error of policy.errors) {
    addRejected({
      source: "policy",
      runnerId: null,
      harness: null,
      provider: null,
      model: null,
      effort: null,
      spec: null,
      reasons: [`invalid project policy: ${error}`],
    });
  }

  if (policy.allowedSpecs.length === 0 && policy.errors.length === 0) {
    addRejected({
      source: "policy",
      runnerId: null,
      harness: null,
      provider: null,
      model: null,
      effort: null,
      spec: null,
      reasons: ["project policy has no allowedModels"],
    });
  }

  if (fallbackInputError) {
    addRejected({
      source: "fallback",
      runnerId: null,
      harness: null,
      provider: null,
      model: null,
      effort: null,
      spec: null,
      reasons: [`invalid fallback context: ${fallbackInputError}`],
    });
  }
  const fallbackBlocksAll =
    fallbackInputError !== null ||
    (fallback !== null &&
      fallbackDefinition !== null &&
      !fallbackDefinition.fallbackAllowed);
  if (
    fallback !== null &&
    fallbackDefinition !== null &&
    !fallbackDefinition.fallbackAllowed
  ) {
    addRejected({
      source: "fallback",
      runnerId: fallback.previous.runnerId ?? null,
      harness: fallback.previous.harness ?? null,
      provider: fallback.previous.provider ?? null,
      model: fallback.previous.model ?? null,
      effort: isEffort(fallback.previous.effort)
        ? fallback.previous.effort
        : null,
      spec: fallback.previous.spec ?? null,
      reasons: [`${fallback.cause} does not allow fallback`],
    });
  }

  const allowedBases = new Set(policy.allowedSpecs.map((spec) => spec.base));
  for (const entry of catalog) {
    if (entry.invalidReason) {
      addRejected({
        source: "catalog",
        runnerId: null,
        harness: entry.harness,
        provider: null,
        model: null,
        effort: null,
        spec: entry.base || null,
        reasons: [entry.invalidReason],
      });
      continue;
    }
    if (allowedBases.has(entry.base)) continue;
    const reasons: string[] = [];
    if (policy.forbiddenProviders.includes(entry.provider))
      reasons.push(`provider ${entry.provider} forbidden by policy`);
    else if (
      policy.forbiddenModels.some(
        (forbidden) =>
          forbidden === entry.base ||
          forbidden === entry.model ||
          forbidden === `${entry.base}#*`,
      )
    )
      reasons.push(`model ${entry.base} forbidden by policy`);
    else if (
      policy.allowedHarnesses &&
      !policy.allowedHarnesses.includes(entry.harness)
    )
      reasons.push(`harness ${entry.harness} not allowed by policy`);
    else if (policy.forbiddenHarnesses.includes(entry.harness))
      reasons.push(`harness ${entry.harness} forbidden by policy`);
    else reasons.push(`model ${entry.base} not in allowedModels`);
    addRejected({
      source: "policy",
      runnerId: null,
      harness: entry.harness,
      provider: entry.provider,
      model: entry.model,
      effort: null,
      spec: entry.base,
      reasons,
    });
  }

  const drafts: CandidateDraft[] = [];
  for (
    let policyIndex = 0;
    policy.errors.length === 0 &&
    !fallbackBlocksAll &&
    policyIndex < policy.allowedSpecs.length;
    policyIndex += 1
  ) {
    const spec = policy.allowedSpecs[policyIndex]!;
    const matchingEntries = catalog.filter(
      (entry) =>
        entry.harness.length > 0 &&
        entry.provider === spec.provider &&
        entry.model === spec.model &&
        !entry.invalidReason,
    );
    if (matchingEntries.length === 0) {
      addRejected({
        source: "catalog",
        runnerId: null,
        harness: "opencode",
        provider: spec.provider,
        model: spec.model,
        effort: spec.effort,
        spec: spec.spec,
        reasons: [
          `model ${spec.base} not available in harness catalog`,
        ],
      });
      continue;
    }
    const compatibleEntries = matchingEntries.filter(
      (entry) =>
        entry.efforts === null || entry.efforts.includes(spec.effort),
    );
    if (compatibleEntries.length === 0) {
      addRejected({
        source: "catalog",
        runnerId: null,
        harness: "opencode",
        provider: spec.provider,
        model: spec.model,
        effort: spec.effort,
        spec: spec.spec,
        reasons: [
          `effort ${spec.effort} not supported by harness catalog for ${spec.base}`,
        ],
      });
      continue;
    }
    for (const entry of compatibleEntries) {
      const policyReasons = policyFilterReasons({
        policy,
        spec,
        entry,
        task: input.task,
      });
      if (policyReasons.length > 0) {
        addRejected({
          source: "policy",
          runnerId: null,
          harness: entry.harness,
          provider: entry.provider,
          model: entry.model,
          effort: spec.effort,
          spec: spec.spec,
          reasons: policyReasons,
        });
        continue;
      }
      if (fallback && fallbackDefinition) {
        const fallbackReasons = fallbackConstraintReasons({
          cause: fallback.cause,
          definition: fallbackDefinition,
          previous: fallback.previous,
          draft: {
            runnerId,
            harness: entry.harness,
            provider: entry.provider,
            model: entry.model,
            effort: spec.effort,
          },
        });
        if (fallbackReasons.length > 0) {
          addRejected({
            source: "fallback",
            runnerId,
            harness: entry.harness,
            provider: entry.provider,
            model: entry.model,
            effort: spec.effort,
            spec: spec.spec,
            reasons: fallbackReasons,
          });
          continue;
        }
      }
      const estimate = estimateForCandidate(
        {
          harness: entry.harness,
          provider: entry.provider,
          model: entry.model,
          effort: spec.effort,
          spec: spec.spec,
          base: spec.base,
        },
        entry,
        observations,
      );
      const draft: CandidateDraft = {
        runnerId,
        runnerName,
        runnerProfile,
        harness: entry.harness,
        provider: entry.provider,
        model: entry.model,
        effort: spec.effort,
        spec: spec.spec,
        base: spec.base,
        policyIndex,
        tier,
        estimate,
        quality: entry.quality,
        account: entry.account,
        reasons: [],
      };
      const costReasons = costAndQuotaReasons({
        candidate: draft,
        policy,
        budget,
        quota,
        maxDurationMs,
      });
      if (costReasons.length > 0) {
        addRejected({
          source: costReasons.some((reason) =>
            reason.startsWith("quota exhausted"),
          )
            ? "quota"
            : "cost",
          runnerId: null,
          harness: entry.harness,
          provider: entry.provider,
          model: entry.model,
          effort: spec.effort,
          spec: spec.spec,
          reasons: costReasons,
          estimate: draft.estimate,
        });
        continue;
      }
      if (attemptedSet.has(spec.spec)) {
        const runnerOnlyFallback =
          fallback !== null &&
          fallbackDefinition !== null &&
          fallbackDefinition.dimensions.includes("runner") &&
          typeof fallback.previous.runnerId === "string" &&
          runnerId !== null &&
          runnerId !== fallback.previous.runnerId;
        if (!runnerOnlyFallback) {
          addRejected({
            source: "attempt",
            runnerId: null,
            harness: entry.harness,
            provider: entry.provider,
            model: entry.model,
            effort: spec.effort,
            spec: spec.spec,
            reasons: [`already attempted: ${spec.spec}`],
            estimate: draft.estimate,
          });
          continue;
        }
      }
      drafts.push(draft);
    }
  }

  const policyEligible = drafts.slice();
  const recommendation = input.modelRecommendation ?? null;
  let recommendedEffort: ModelEffort | null = null;
  let recommendedTier: ModelTier | null = null;
  if (recommendation) {
    if (isEffort(recommendation.effort))
      recommendedEffort = recommendation.effort;
    if (isTier(recommendation.modelTier))
      recommendedTier = recommendation.modelTier;
    if (!recommendedEffort && typeof recommendation.alternativeId === "string") {
      const mapped = decisionAlternativeSelection(recommendation.alternativeId);
      if (mapped) {
        recommendedEffort = mapped.effort;
        recommendedTier ??= mapped.modelTier;
      }
    }
    if (!recommendedEffort && recommendedTier) {
      recommendedEffort = effortForTier(recommendedTier);
    }
  }

  let preferredEffort = deterministicEffort;
  const modelDecision: SelectionDecisionModelSummary = {
    present: recommendation !== null,
    applied: false,
    source: "deterministic",
    recommendation:
      recommendation === null
        ? null
        : {
            ...(recommendation.alternativeId !== undefined
              ? { alternativeId: recommendation.alternativeId }
              : {}),
            ...(recommendation.modelTier !== undefined
              ? { modelTier: recommendation.modelTier }
              : {}),
            ...(recommendation.effort !== undefined
              ? { effort: recommendation.effort }
              : {}),
            ...(recommendation.definitionId !== undefined
              ? { definitionId: recommendation.definitionId }
              : {}),
            ...(recommendation.definitionVersion !== undefined
              ? { definitionVersion: recommendation.definitionVersion }
              : {}),
            ...(recommendation.evaluationId !== undefined
              ? { evaluationId: recommendation.evaluationId }
              : {}),
          },
    recommendedTier,
    recommendedEffort,
    failureReason: null,
    reasons: [],
  };
  if (recommendation) {
    if (input.explicitModelTier === true) {
      modelDecision.failureReason = "deterministic-precedence";
      modelDecision.reasons.push(
        "explicit modelTier takes precedence over the decision model recommendation",
      );
    } else if (
      recommendedEffort !== null &&
      policyEligible.some(
        (candidate) => candidate.effort === recommendedEffort,
      )
    ) {
      preferredEffort = recommendedEffort;
      modelDecision.applied = true;
      modelDecision.source = "decision-model";
      modelDecision.reasons.push(
        `decision model recommendation ${recommendedEffort} applied within project policy`,
      );
    } else {
      modelDecision.failureReason = "outside-policy";
      modelDecision.reasons.push(
        "decision model recommendation is outside project policy or catalog",
      );
    }
  }
  if (!recommendation) {
    modelDecision.reasons.push(
      "deterministic rules selected without an active decision model",
    );
  }

  let eligible = drafts.slice();
  if (attempted.length >= policy.maxAttempts) {
    const attemptReason = `attempt limit reached (${attempted.length}/${policy.maxAttempts})`;
    for (const draft of eligible) {
      addRejected({
        source: "attempt",
        runnerId: null,
        harness: draft.harness,
        provider: draft.provider,
        model: draft.model,
        effort: draft.effort,
        spec: draft.spec,
        reasons: [attemptReason],
        estimate: draft.estimate,
      });
    }
    eligible = [];
  }

  const preferredRank = EFFORT_RANK[preferredEffort];
  // Evidence only orders the options that would tie on effort: a cheap model
  // must not win a hard ticket because easy tickets went well.
  const effortDistanceOf = (draft: CandidateDraft) =>
    Math.abs(EFFORT_RANK[draft.effort] - preferredRank);
  const nearest = Math.min(...eligible.map(effortDistanceOf));
  const competing = uniqueStrings(
    eligible
      .filter((draft) => effortDistanceOf(draft) === nearest)
      .map(({ spec }) => spec),
  );
  const deliveryEvidence = input.deliveryEvidence ?? null;
  const comparable =
    deliveryEvidence && competing.length > 1
      ? comparableEvidence(competing, deliveryEvidence)
      : null;
  const telemetry: SelectionTelemetrySummary | null =
    deliveryEvidence && competing.length > 0
      ? {
          applied: comparable !== null,
          reason: comparable
            ? "cost-per-accepted-delivery"
            : competing.length === 1
              ? "single-option"
              : "insufficient-sample",
          minimumDeliveries: DELIVERY_EVIDENCE_MINIMUM,
          evidence: deliveryEvidence.filter(({ spec }) =>
            competing.includes(spec),
          ),
        }
      : null;
  const deliveryCost = (spec: string): number =>
    comparable?.get(spec)?.costPerAcceptedUsd ?? Infinity;
  const alternatives = eligible
    .map((draft) => ({
      draft,
      effortDistance: effortDistanceOf(draft),
      chainRank: chainRankFor(
        draft.tier,
        draft.spec,
        draft.base,
        draft.effort,
      ),
    }))
    .sort((left, right) => {
      if (left.effortDistance !== right.effortDistance)
        return left.effortDistance - right.effortDistance;
      const leftDelivery = deliveryCost(left.draft.spec);
      const rightDelivery = deliveryCost(right.draft.spec);
      if (leftDelivery !== rightDelivery)
        return leftDelivery < rightDelivery ? -1 : 1;
      const cost = compareNullableAscending(
        left.draft.estimate.costUsd,
        right.draft.estimate.costUsd,
      );
      if (cost !== 0) return cost;
      const chain = compareNullableAscending(
        left.chainRank,
        right.chainRank,
      );
      if (chain !== 0) return chain;
      if (left.draft.policyIndex !== right.draft.policyIndex)
        return left.draft.policyIndex - right.draft.policyIndex;
      const duration = compareNullableAscending(
        left.draft.estimate.durationMs,
        right.draft.estimate.durationMs,
      );
      if (duration !== 0) return duration;
      const quality = compareNullableDescending(
        left.draft.quality === null ? null : QUALITY_RANK[left.draft.quality],
        right.draft.quality === null ? null : QUALITY_RANK[right.draft.quality],
      );
      if (quality !== 0) return quality;
      return (
        compareText(left.draft.harness, right.draft.harness) ||
        compareText(left.draft.provider, right.draft.provider) ||
        compareText(left.draft.model, right.draft.model) ||
        compareText(left.draft.effort, right.draft.effort) ||
        compareText(left.draft.spec, right.draft.spec)
      );
    })
    .map(({ draft, effortDistance }, index): SelectionAlternative => {
      const reasons: string[] = [];
      if (runnerId)
        reasons.push(
          `runner ${runnerId}${runnerProfile ? ` (${runnerProfile})` : ""} selected`,
        );
      reasons.push(`harness ${draft.harness} allowed by policy`);
      reasons.push(
        `effort ${draft.effort} chosen from classification ${deterministicEffort} and policy`,
      );
      if (modelDecision.applied && draft.effort === recommendedEffort)
        reasons.push(
          `decision model recommendation ${recommendedEffort} applied within policy`,
        );
      if (fallback && fallbackDefinition) {
        const changed = fallbackChangedDimensions(fallback.previous, {
          runnerId: draft.runnerId,
          harness: draft.harness,
          provider: draft.provider,
          model: draft.model,
          effort: draft.effort,
        });
        reasons.push(
          `fallback ${fallback.cause} changed ${changed.join(",") || "no dimension"} within policy, quality, permissions, privacy and budget`,
        );
      }
      reasons.push(
        draft.estimate.costUsd === null
          ? "cost estimate unavailable"
          : `estimated cost ${formatUsd(draft.estimate.costUsd)} (${draft.estimate.source}, ${draft.estimate.sampleCount} sample(s))`,
      );
      reasons.push(
        draft.estimate.durationMs === null
          ? "duration estimate unavailable"
          : `estimated duration ${draft.estimate.durationMs}ms`,
      );
      return {
        runnerId: draft.runnerId,
        runnerName: draft.runnerName,
        runnerProfile: draft.runnerProfile,
        harness: draft.harness,
        provider: draft.provider,
        model: draft.model,
        account: draft.account,
        effort: draft.effort,
        spec: draft.spec,
        tier: draft.tier,
        estimate: draft.estimate,
        reasons,
        selected: index === 0,
        rank: index,
        effortDistance,
      };
    });

  const runnerReady = !runnerSelection || runnerId !== null;
  const finalAlternatives = runnerReady ? alternatives : [];
  const choice = finalAlternatives[0] ?? null;
  if (choice) choice.selected = true;
  const source: SelectionDecision["source"] =
    modelDecision.applied && choice?.effort === recommendedEffort
      ? "decision-model"
      : "deterministic";
  modelDecision.source = source;
  const sortedRejected = rejected.slice().sort((left, right) => {
    const source = compareText(left.source, right.source);
    if (source !== 0) return source;
    const runner = compareText(left.runnerId ?? "", right.runnerId ?? "");
    if (runner !== 0) return runner;
    const spec = compareText(left.spec ?? "", right.spec ?? "");
    if (spec !== 0) return spec;
    return compareText(left.reason, right.reason);
  });
  const reasons = uniqueStrings(
    sortedRejected.flatMap((entry) => entry.reasons),
  );
  const fallbackChanged =
    choice && fallback
      ? fallbackChangedDimensions(fallback.previous, choice)
      : [];
  const fallbackSummary: SelectionFallbackSummary | null =
    fallback && fallbackDefinition
      ? {
          taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
          cause: fallback.cause,
          fallbackAllowed: fallbackDefinition.fallbackAllowed,
          allowedDimensions: [...fallbackDefinition.dimensions],
          restrictions: [...fallbackDefinition.restrictions],
          previous: { ...fallback.previous },
          changedDimensions: fallbackChanged,
          outcome: choice ? "selected" : "blocked",
          blockedReason: choice
            ? null
            : !fallbackDefinition.fallbackAllowed
              ? `${fallback.cause} does not allow fallback`
              : "no-eligible-alternative",
        }
      : null;
  const evaluateSummary = (): string => {
    if (choice) {
      const cost =
        choice.estimate.costUsd === null
          ? "custo não estimado"
          : `custo estimado ${formatUsd(choice.estimate.costUsd)}`;
      const duration =
        choice.estimate.durationMs === null
          ? "prazo não estimado"
          : `prazo estimado ${choice.estimate.durationMs}ms`;
      const fallbackText = fallbackSummary
        ? ` · fallback ${fallbackSummary.cause}: ${fallbackSummary.changedDimensions.join(",") || "sem dimensão alterada"}`
        : "";
      return `Seleção determinística (${source}): ${choice.runnerId ?? "runner único"} · ${choice.harness} · ${choice.spec} · esforço ${choice.effort} · ${cost} · ${duration} · ${finalAlternatives.length} alternativa(s) elegível(is) · ${sortedRejected.length} rejeitada(s)${fallbackText}`;
    }
    const fallbackText = fallbackSummary
      ? ` (fallback ${fallbackSummary.cause}: ${fallbackSummary.blockedReason})`
      : "";
    return `Seleção determinística${fallbackText}: nenhuma alternativa elegível — ${reasons.join("; ") || "sem candidatos"}`;
  };
  return {
    version: SELECTION_DECISION_VERSION,
    deterministic: true,
    source,
    evaluatedAt: isoNow(input.now),
    choice,
    alternatives: finalAlternatives,
    rejected: sortedRejected,
    reasons: choice ? [] : reasons,
    modelDecision,
    fallback: fallbackSummary,
    telemetry,
    summary: evaluateSummary(),
    policyErrors: [...policy.errors],
  };
}

export interface SelectRunnerFallbackExecutionInput {
  run: RunnerSelectionRun;
  candidates: readonly RunnerSelectionCandidate[];
  policy?: Record<string, unknown>;
  now?: Date;
  heartbeatTtlMs?: number;
  history?: readonly ConsumptionSample[];
  excludedRunnerId: string;
  selection: Omit<SelectExecutionInput, "policy" | "runnerSelection" | "fallback">;
  fallback: SelectionFallbackContext;
}

export interface SelectRunnerFallbackExecutionResult {
  runnerSelection: SelectionRunnerDecision;
  result: RunnerSelectionResult;
  decision: SelectionDecision;
}

/**
 * Deterministic Runner selection for a Runner-only Fallback (for example
 * runner-saturation). The saturated Runner is excluded, the remaining
 * candidates pass through healthy heartbeat, capacity, reconciliation and
 * project policy filters, and selectExecution keeps every other dimension
 * locked to the previous attempt.
 */
export function selectRunnerFallbackExecution(
  input: SelectRunnerFallbackExecutionInput,
): SelectRunnerFallbackExecutionResult {
  const policy = input.policy ?? {};
  const selectionNow = input.selection.now;
  const now =
    input.now ??
    (selectionNow instanceof Date
      ? selectionNow
      : typeof selectionNow === "string"
        ? new Date(selectionNow)
        : new Date());
  const excluded = input.candidates.find(
    (entry) => entry.id === input.excludedRunnerId,
  );
  const remaining = input.candidates.filter(
    (entry) => entry.id !== input.excludedRunnerId,
  );
  const result = selectRunnerForRun({
    run: input.run,
    candidates: remaining,
    policy,
    now,
    heartbeatTtlMs: input.heartbeatTtlMs,
    history: input.history,
  });
  const exclusionReason = `fallback cause ${input.fallback.cause} must change one of runner (previous ${input.excludedRunnerId})`;
  const evaluations: SelectionRunnerCandidateEvaluation[] = [
    {
      runnerId: input.excludedRunnerId,
      runnerName: excluded?.name ?? null,
      profile: excluded?.profile ?? null,
      eligible: false,
      selected: false,
      reasons: [exclusionReason],
    },
    ...result.evaluations.map((evaluation) => ({
      runnerId: evaluation.runnerId,
      runnerName: evaluation.runnerName,
      profile: evaluation.profile,
      eligible: evaluation.eligible,
      selected: evaluation.selected,
      reasons: [...evaluation.reasons],
    })),
  ];
  const runnerSelection: SelectionRunnerDecision = {
    selectedRunnerId: result.selectedRunnerId,
    selectedRunnerName: result.selectedRunnerName,
    selectedProfile: result.selectedProfile,
    selectedFitRank: result.selectedFitRank,
    selectedHeadroom: result.selectedHeadroom,
    evaluations,
    reasons: result.selectedRunnerId
      ? []
      : uniqueStrings([exclusionReason, ...result.reasons]),
  };
  const decision = selectExecution({
    ...input.selection,
    policy,
    runnerSelection,
    fallback: input.fallback,
    now,
  });
  if (decision.choice && result.selectedRunnerId) {
    const otherEligibleRunners = result.evaluations
      .filter(
        (evaluation) =>
          evaluation.eligible &&
          evaluation.runnerId !== result.selectedRunnerId,
      )
      .map((evaluation) => evaluation.runnerId);
    if (otherEligibleRunners.length > 0) {
      const base = decision.choice;
      const runnerAlternatives: SelectionAlternative[] =
        otherEligibleRunners.map((runnerId, index) => {
          const evaluation = result.evaluations.find(
            (entry) => entry.runnerId === runnerId,
          )!;
          return {
            ...base,
            runnerId,
            runnerName: evaluation.runnerName,
            runnerProfile: evaluation.profile,
            selected: false,
            rank: decision.alternatives.length + index,
            reasons: [
              `runner ${runnerId}${evaluation.profile ? ` (${evaluation.profile})` : ""} eligible alternative for fallback ${input.fallback.cause}`,
              ...base.reasons.filter(
                (reason) => !reason.startsWith("runner "),
              ),
            ],
          };
        });
      decision.alternatives = [...decision.alternatives, ...runnerAlternatives];
      if (decision.summary) {
        decision.summary = decision.summary.replace(
          `${decision.alternatives.length - runnerAlternatives.length} alternativa(s) elegível(is)`,
          `${decision.alternatives.length} alternativa(s) elegível(is)`,
        );
      }
    }
  }
  return { runnerSelection, result, decision };
}

/**
 * Canonical audit payload for a `selection.decided` event. Shared by the
 * Orchestrator permit path and the Runner-saturation transfer transaction so
 * the decision and its event are persisted atomically with the same shape.
 */
export function selectionDecisionEventData(
  run: { id: string; projectId: string; task: string },
  decision: SelectionDecision,
  attempt: number,
): Record<string, unknown> {
  const summarizeChoice = (
    choice: SelectionDecision["choice"],
  ): Record<string, unknown> | null =>
    choice
      ? {
          runnerId: choice.runnerId,
          harness: choice.harness,
          provider: choice.provider,
          model: choice.model,
          account: choice.account,
          effort: choice.effort,
          spec: choice.spec,
          tier: choice.tier,
          estimate: choice.estimate,
        }
      : null;
  return {
    runId: run.id,
    projectId: run.projectId,
    task: run.task,
    attempt,
    outcome: decision.choice ? "selected" : "rejected",
    selectionVersion: decision.version,
    source: decision.source,
    choice: summarizeChoice(decision.choice),
    alternatives: decision.alternatives.slice(0, 32).map((entry) => ({
      runnerId: entry.runnerId,
      harness: entry.harness,
      provider: entry.provider,
      model: entry.model,
      effort: entry.effort,
      spec: entry.spec,
      tier: entry.tier,
      estimate: entry.estimate,
      rank: entry.rank,
      selected: entry.selected,
    })),
    rejected: decision.rejected.slice(0, 32).map((entry) => ({
      source: entry.source,
      runnerId: entry.runnerId,
      harness: entry.harness,
      provider: entry.provider,
      model: entry.model,
      effort: entry.effort,
      spec: entry.spec,
      reasons: entry.reasons.slice(0, 16).map((reason) => reason.slice(0, 512)),
      ...(entry.estimate ? { estimate: entry.estimate } : {}),
    })),
    reasons: decision.reasons.slice(0, 32).map((reason) => reason.slice(0, 512)),
    modelDecision: {
      ...decision.modelDecision,
      reasons: decision.modelDecision.reasons
        .slice(0, 16)
        .map((reason) => reason.slice(0, 512)),
    },
    fallback: decision.fallback ?? null,
    telemetry: decision.telemetry ?? null,
    summary:
      typeof decision.summary === "string"
        ? decision.summary.slice(0, 1024)
        : "",
  };
}

export function formatSelectionDecisionLines(
  decision: SelectionDecision | null | undefined,
): string[] {
  if (!decision) return ["Seleção: nenhuma decisão registrada"];
  const lines: string[] = [];
  const choice = decision.choice;
  if (!choice) {
    lines.push(
      `Seleção: nenhuma alternativa elegível${decision.reasons.length ? ` — ${decision.reasons.join("; ")}` : ""}`,
    );
  } else {
    const estimate = choice.estimate;
    const cost =
      estimate.costUsd === null
        ? "custo —"
        : `custo ${formatUsd(estimate.costUsd)}`;
    const duration =
      estimate.durationMs === null ? "prazo —" : `prazo ${estimate.durationMs}ms`;
    lines.push(
      `Seleção: ${decision.source === "decision-model" ? "modelo de decisão ativo" : "determinística"} · ${choice.runnerId ?? "runner único"} · ${choice.harness} · ${choice.spec} · tier ${choice.tier} · esforço ${choice.effort} · ${cost} · ${duration}`,
    );
    const origin =
      estimate.source === "observed"
        ? `origem observed (${estimate.sampleCount} amostra(s))`
        : `origem ${estimate.source}`;
    lines.push(
      `  Estimativa de uso: ${cost} · ${duration} · ${origin}`,
    );
    for (const entry of estimate.history) {
      const parts = [
        entry.runId !== null ? `run=${entry.runId}` : null,
        entry.attempt !== null ? `tentativa=${entry.attempt}` : null,
        entry.missionId !== null ? `missão=${entry.missionId}` : null,
        `custo=${formatUsd(entry.costUsd)}`,
        entry.durationMs !== null
          ? `duração=${entry.durationMs}ms`
          : null,
        entry.outcome !== null ? `resultado=${entry.outcome}` : null,
        entry.failureCause !== null ? `causa=${entry.failureCause}` : null,
        entry.observedAt !== null ? `horário=${entry.observedAt}` : null,
      ].filter((part): part is string => part !== null);
      lines.push(`    histórico: ${parts.join(" · ")}`);
    }
  }
  if (decision.fallback) {
    const fallback = decision.fallback;
    lines.push(
      `  Fallback: causa=${fallback.cause} taxonomia=v${fallback.taxonomyVersion} permitido=${fallback.fallbackAllowed ? "sim" : "não"} dimensões=${fallback.allowedDimensions.join(",") || "nenhuma"} alteradas=${fallback.changedDimensions.join(",") || "nenhuma"} restrições=${fallback.restrictions.join(",")} resultado=${fallback.outcome}${fallback.blockedReason ? ` (${fallback.blockedReason})` : ""}`,
    );
  }
  if (decision.telemetry) {
    const { applied, reason, minimumDeliveries, evidence } = decision.telemetry;
    lines.push(
      `  Histórico de entregas: ${
        applied
          ? "ordenou a escolha pelo custo por Entrega aceita"
          : reason === "single-option"
            ? "não usado, só há uma opção"
            : `não usado, menos de ${minimumDeliveries} entregas com custo conhecido por modelo`
      }`,
      ...evidence.map(
        (entry) =>
          `    ${entry.spec}: ${entry.accepted}/${entry.deliveries} aceitas, ${
            entry.costPerAcceptedUsd === null
              ? "sem custo por aceita"
              : `${formatUsd(entry.costPerAcceptedUsd)} por aceita`
          }`,
      ),
    );
  }
  if (decision.alternatives.length > 1) {
    lines.push(
      `  Alternativas: ${decision.alternatives
        .map(
          (entry, index) =>
            `${index + 1}. ${entry.spec}${entry.runnerId ? `@${entry.runnerId}` : ""}`,
        )
        .join("; ")}`,
    );
  } else if (decision.alternatives.length === 1) {
    lines.push(
      `  Alternativas: 1. ${decision.alternatives[0]!.spec}${decision.alternatives[0]!.runnerId ? `@${decision.alternatives[0]!.runnerId}` : ""}`,
    );
  }
  if (decision.rejected.length > 0) {
    lines.push(`  Rejeitadas (${decision.rejected.length}):`);
    for (const entry of decision.rejected) {
      lines.push(
        `    - ${entry.spec ?? entry.runnerId ?? "candidato"}: ${entry.reason}`,
      );
    }
  }
  lines.push(
    `  Modelo de decisão: ${decision.modelDecision.applied ? "aplicado" : "determinística"}${decision.modelDecision.failureReason ? ` (${decision.modelDecision.failureReason})` : ""}${decision.modelDecision.reasons.length ? ` — ${decision.modelDecision.reasons.join("; ")}` : ""}`,
  );
  return lines;
}
