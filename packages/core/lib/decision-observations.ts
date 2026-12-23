import { containsSensitiveText } from "./redaction";
import { isRecord, redactAndTrimText } from "./decision-helpers";
import {
  DECISION_DEFINITION_ID_PATTERN,
  DECISION_MODEL_MAX_BODY_LENGTH,
  DecisionModelContractError,
  sanitizeDecisionModelInput,
  validateDecisionModelInput,
  normalizeDecisionModelCost,
  type DecisionModelAlternative,
  type DecisionModelCost,
  type DecisionModelDefinition,
  type DecisionModelFailure,
  type DecisionModelInput,
  type DecisionModelProjectFacts,
  type DecisionModelRecommendation,
  type DecisionModelReference,
  type DecisionModelTier,
} from "./decision-models";
import type {
  ModelEffort,
  ModelTier,
  RunRequirements,
  RunStatus,
  TaskKind,
  TicketClassification,
} from "./types";
import {
  failureClassificationFromResult,
  type FailureCategory,
  type FailureCause,
} from "./failures";
import { deriveRunContextCleanup } from "./projection";
import type { RunContextCleanup } from "./context";

type SecretList = readonly (string | null | undefined)[];

function redactText(value: string, knownSecrets: SecretList, maxLength = 500): string {
  return redactAndTrimText(value, knownSecrets, maxLength);
}

export const DECISION_OBSERVATION_MODE = "observation" as const;
export const DECISION_ACTIVATION_MODE = "active" as const;
export const DECISION_OBSERVATION_MODES = [
  DECISION_OBSERVATION_MODE,
  DECISION_ACTIVATION_MODE,
] as const;
export type DecisionObservationMode =
  (typeof DECISION_OBSERVATION_MODES)[number];
export const DECISION_OBSERVATION_STATUSES = [
  "pending",
  "recommended",
  "fallback",
] as const;
export type DecisionObservationStatus =
  (typeof DECISION_OBSERVATION_STATUSES)[number];

export interface DecisionObservationConfig {
  definitionId: string;
  definitionVersion: number;
}

export type DecisionObservationConfigValidation =
  | { ok: true; config: DecisionObservationConfig }
  | { ok: false; reasons: string[]; errors: string[] };

const CONFIG_KEYS = new Set(["definitionId", "definitionVersion"]);

export function parseDecisionObservationConfig(
  raw: unknown,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): DecisionObservationConfigValidation {
  const knownSecrets = options.knownSecrets ?? [];
  if (!isRecord(raw)) {
    return {
      ok: false,
      reasons: ["invalid-config"],
      errors: ["decision observation config must be an object"],
    };
  }
  const reasons = new Set<string>();
  const errors: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (!CONFIG_KEYS.has(key)) {
      reasons.add("invalid-config");
      errors.push(`unexpected key at $.${key}`);
      continue;
    }
    if (typeof value === "string" && containsSensitiveText(value, knownSecrets)) {
      reasons.add("forbidden-content");
      errors.push(`sensitive content is not allowed at $.${key}`);
    }
  }
  const definitionId = raw.definitionId;
  if (typeof definitionId !== "string" || !definitionId.trim()) {
    reasons.add("missing-field");
    errors.push("$.definitionId must be a non-empty string");
  } else if (!DECISION_DEFINITION_ID_PATTERN.test(definitionId.trim())) {
    reasons.add("invalid-config");
    errors.push("$.definitionId is not a valid definition identifier");
  }
  const definitionVersion = raw.definitionVersion;
  if (
    typeof definitionVersion !== "number" ||
    !Number.isSafeInteger(definitionVersion) ||
    definitionVersion < 1
  ) {
    reasons.add("invalid-config");
    errors.push("$.definitionVersion must be a positive integer");
  }
  if (reasons.size > 0) {
    return { ok: false, reasons: [...reasons], errors };
  }
  return {
    ok: true,
    config: {
      definitionId: (definitionId as string).trim(),
      definitionVersion: definitionVersion as number,
    },
  };
}

export interface DecisionObservationActivationReference {
  evaluationId: string;
  model: DecisionModelReference;
  decidedBy: string;
  reason: string | null;
  activatedAt: string;
}

export interface DecisionObservationPolicy {
  mode: DecisionObservationMode;
  observationOnly: boolean;
  authorizesEffect: false;
  influencesSelection: boolean;
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  autonomy: number | null;
  allowedModels: string[];
  maxAttempts: number | null;
  activation?: DecisionObservationActivationReference;
}

export function buildDecisionObservationPolicy(input: {
  definition: Pick<DecisionModelDefinition, "id" | "version" | "hash">;
  project: Pick<
    DecisionModelProjectFacts,
    "autonomy" | "allowedModels" | "maxAttempts"
  >;
  activation?: Pick<
    DecisionObservationActivationReference,
    "evaluationId" | "model" | "decidedBy" | "reason" | "activatedAt"
  > | null;
}): DecisionObservationPolicy {
  const base = {
    authorizesEffect: false as const,
    definitionId: input.definition.id,
    definitionVersion: input.definition.version,
    definitionHash: input.definition.hash,
    autonomy: input.project.autonomy,
    allowedModels: [...input.project.allowedModels],
    maxAttempts: input.project.maxAttempts,
  };
  if (input.activation) {
    return {
      mode: DECISION_ACTIVATION_MODE,
      observationOnly: false,
      influencesSelection: true,
      ...base,
      activation: {
        evaluationId: input.activation.evaluationId,
        model: { ...input.activation.model },
        decidedBy: input.activation.decidedBy,
        reason: input.activation.reason,
        activatedAt: input.activation.activatedAt,
      },
    };
  }
  return {
    mode: DECISION_OBSERVATION_MODE,
    observationOnly: true,
    influencesSelection: false,
    ...base,
  };
}

export interface DecisionObservationRunFactsInput {
  id: string;
  ticketRef: string;
  prompt: string;
  task: TaskKind;
  status: RunStatus;
  priority: number;
  modelTier: DecisionModelTier;
  requirements: RunRequirements;
  labels?: string[] | null;
  baseRef?: string | null;
  baseCommit?: string | null;
}

export function buildDecisionObservationInput(
  input: {
    run: DecisionObservationRunFactsInput;
    project: {
      id: string;
      name: string;
      baseBranch: string;
      policy?: Record<string, unknown> | null;
    };
  },
  options: { knownSecrets?: SecretList } = {},
): DecisionModelInput {
  const policy = isRecord(input.project.policy) ? input.project.policy : {};
  const sanitized = sanitizeDecisionModelInput(
    {
      ticket: {
        ref: input.run.ticketRef,
        title: input.run.ticketRef,
        // Optional ticket body is a bounded, redacted excerpt; the complete
        // Run prompt is never copied into the decision input.
        body: input.run.prompt
          ? redactAndTrimText(
              input.run.prompt,
              options.knownSecrets ?? [],
              DECISION_MODEL_MAX_BODY_LENGTH,
            ) || null
          : null,
        labels: input.run.labels ?? [],
      },
      run: {
        id: input.run.id,
        task: input.run.task,
        status: input.run.status,
        priority: input.run.priority,
        modelTier: input.run.modelTier,
        requirements: {
          diskMb: input.run.requirements.diskMb,
          memoryMb: input.run.requirements.memoryMb,
          cpuCores: input.run.requirements.cpuCores,
        },
        baseRef:
          input.run.baseRef ?? `refs/remotes/origin/${input.project.baseBranch}`,
        baseCommit: input.run.baseCommit ?? null,
      },
      project: {
        id: input.project.id,
        name: input.project.name,
        baseBranch: input.project.baseBranch,
        policy,
      },
    },
    { knownSecrets: options.knownSecrets ?? [] },
  );
  const validation = validateDecisionModelInput(sanitized);
  if (!validation.ok) {
    throw new DecisionModelContractError(
      validation.reasons[0] ?? "invalid-input",
      `decision observation input is invalid: ${validation.errors.join("; ")}`,
      validation.errors,
    );
  }
  return validation.input;
}

export interface DecisionObservationSelectionSummary {
  runnerId: string | null;
  runnerName: string | null;
  profile: string | null;
  fitRank: number | null;
  headroom: number | null;
}

export interface DecisionObservationEffectiveChoice {
  source: "deterministic" | "decision-model";
  modelTier: ModelTier;
  effort: ModelEffort | null;
  reasons: string[];
  selection: DecisionObservationSelectionSummary | null;
}

function optionalFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function buildDecisionObservationEffectiveChoice(
  input: {
    run: {
      modelTier: ModelTier;
      classification?: TicketClassification | null;
      selection?: Record<string, unknown> | null;
    };
  },
  options: { knownSecrets?: SecretList } = {},
): DecisionObservationEffectiveChoice {
  const knownSecrets = options.knownSecrets ?? [];
  const classification = input.run.classification ?? null;
  const classificationEffort =
    classification?.recommendation?.effort ?? classification?.recommendedEffort;
  const effort: ModelEffort | null =
    classificationEffort === "low" ||
    classificationEffort === "medium" ||
    classificationEffort === "high"
      ? classificationEffort
      : null;
  const rawReasons =
    classification?.recommendation?.reasons ?? classification?.reasons ?? [];
  const reasons = rawReasons
    .map((reason) => redactText(reason, knownSecrets, 300))
    .filter(Boolean)
    .slice(0, 8);
  const selectionRaw = input.run.selection;
  const selection = isRecord(selectionRaw)
    ? {
        runnerId:
          typeof selectionRaw.selectedRunnerId === "string"
            ? redactText(selectionRaw.selectedRunnerId, knownSecrets, 200)
            : null,
        runnerName:
          typeof selectionRaw.selectedRunnerName === "string"
            ? redactText(selectionRaw.selectedRunnerName, knownSecrets, 200)
            : null,
        profile:
          typeof selectionRaw.selectedProfile === "string"
            ? redactText(selectionRaw.selectedProfile, knownSecrets, 200)
            : null,
        fitRank: optionalFiniteNumber(selectionRaw.selectedFitRank),
        headroom: optionalFiniteNumber(selectionRaw.selectedHeadroom),
      }
    : null;
  const source =
    classification?.recommendation?.source === "decision-model"
      ? "decision-model"
      : "deterministic";
  return {
    source,
    modelTier: input.run.modelTier,
    effort,
    reasons,
    selection,
  };
}

export interface DecisionObservationOutcome {
  status: RunStatus;
  successful: boolean;
  finishedAt: string | null;
  error: string | null;
  effectiveModelTier?: ModelTier | null;
  effectiveEffort?: ModelEffort | null;
  failure: {
    category: FailureCategory;
    cause: FailureCause;
    functionalRegression: boolean;
    retryable: boolean;
  } | null;
}

export function buildDecisionObservationOutcome(
  input: {
    status: RunStatus;
    result?: Record<string, unknown> | null;
    error?: string | null;
    finishedAt?: string | Date | null;
    effectiveModelTier?: ModelTier | null;
    effectiveEffort?: ModelEffort | null;
  },
  options: { knownSecrets?: SecretList } = {},
): DecisionObservationOutcome {
  const knownSecrets = options.knownSecrets ?? [];
  const failure = failureClassificationFromResult(input.result ?? null);
  const error =
    typeof input.error === "string" && input.error.trim()
      ? redactText(input.error, knownSecrets, 500)
      : null;
  const finishedAt =
    input.finishedAt instanceof Date
      ? input.finishedAt.toISOString()
      : typeof input.finishedAt === "string" && input.finishedAt.trim()
        ? input.finishedAt.trim()
        : null;
  return {
    status: input.status,
    successful: input.status === "succeeded",
    finishedAt,
    error: error || null,
    effectiveModelTier: input.effectiveModelTier ?? null,
    effectiveEffort: input.effectiveEffort ?? null,
    failure: failure
      ? {
          category: failure.category,
          cause: failure.cause,
          functionalRegression: failure.functionalRegression,
          retryable: failure.retryable,
        }
      : null,
  };
}

function sanitizeStringList(
  value: unknown,
  knownSecrets: SecretList,
  maxLength = 300,
): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const cleaned = redactText(entry, knownSecrets, maxLength);
    if (cleaned) result.push(cleaned);
    if (result.length >= 32) break;
  }
  return result;
}

export function buildDecisionObservationCleanup(
  input: {
    status: RunStatus;
    result?: Record<string, unknown> | null;
    cleanupEvent?: unknown;
  },
  options: { knownSecrets?: SecretList } = {},
): RunContextCleanup {
  const knownSecrets = options.knownSecrets ?? [];
  const result = isRecord(input.result) ? input.result : {};
  const cleanupFromResult = isRecord(result.cleanup) ? result.cleanup : null;
  let cleanupRaw: Record<string, unknown> | null = cleanupFromResult;
  if (!cleanupRaw && isRecord(input.cleanupEvent)) {
    cleanupRaw = isRecord(input.cleanupEvent.cleanup)
      ? input.cleanupEvent.cleanup
      : input.cleanupEvent;
  }
  const derived = deriveRunContextCleanup({
    status: input.status,
    result: cleanupRaw ? { cleanup: cleanupRaw } : {},
  });
  return {
    state: derived.state,
    worktreeRemoved: derived.worktreeRemoved,
    reasons: sanitizeStringList(derived.reasons, knownSecrets, 300),
    resourcesRemoved: sanitizeStringList(
      derived.resourcesRemoved,
      knownSecrets,
      300,
    ),
    resourcesPreserved: sanitizeStringList(
      derived.resourcesPreserved,
      knownSecrets,
      300,
    ),
    recoveryReferences: sanitizeStringList(
      derived.recoveryReferences,
      knownSecrets,
      300,
    ),
  };
}

export interface DecisionObservationAgreement {
  comparable: boolean;
  agreed: boolean | null;
  basis:
    | "outcome-status"
    | "outcome-tier"
    | "effective-choice"
    | "no-recommendation"
    | "unmapped";
  recommendedAlternative: string | null;
  actualAlternative: string | null;
  reason: string;
}

const OUTCOME_STATUS_ALIASES: Record<RunStatus, readonly string[]> = {
  queued: ["queued"],
  assigned: ["assigned"],
  running: ["running"],
  succeeded: ["succeeded", "success"],
  failed: ["failed", "failure"],
  blocked: ["blocked"],
  cancelled: ["cancelled", "canceled"],
  expired: ["expired"],
};

function matchAlternative(
  alternatives: readonly Pick<DecisionModelAlternative, "id" | "label">[],
  tokens: readonly string[],
): string | null {
  for (const token of tokens) {
    const lowered = token.trim().toLowerCase();
    if (!lowered) continue;
    const match = alternatives.find(
      (alternative) => alternative.id.toLowerCase() === lowered,
    );
    if (match) return match.id;
  }
  return null;
}

export function evaluateDecisionObservationAgreement(input: {
  alternatives: readonly Pick<DecisionModelAlternative, "id" | "label">[];
  recommendation: Pick<{ recommendedAlternative: string }, "recommendedAlternative"> | null;
  outcome:
    | Pick<
        DecisionObservationOutcome,
        "status" | "successful" | "effectiveModelTier" | "effectiveEffort"
      >
    | null;
  effectiveChoice: Pick<DecisionObservationEffectiveChoice, "modelTier" | "effort"> | null;
}): DecisionObservationAgreement | null {
  if (!input.outcome) return null;
  const recommendation = input.recommendation?.recommendedAlternative ?? null;
  if (!recommendation) {
    return {
      comparable: false,
      agreed: null,
      basis: "no-recommendation",
      recommendedAlternative: null,
      actualAlternative: null,
      reason:
        "Sem recomendação válida; regras determinísticas permaneceram efetivas.",
    };
  }
  const outcomeAlternative = matchAlternative(
    input.alternatives,
    OUTCOME_STATUS_ALIASES[input.outcome.status] ?? [input.outcome.status],
  );
  if (outcomeAlternative) {
    const agreed = recommendation === outcomeAlternative;
    return {
      comparable: true,
      agreed,
      basis: "outcome-status",
      recommendedAlternative: recommendation,
      actualAlternative: outcomeAlternative,
      reason: agreed
        ? "Recomendação coincide com o resultado real."
        : "Recomendação diverge do resultado real.",
    };
  }
  const outcomeTierTokens = [
    input.outcome.effectiveModelTier ?? "",
    input.outcome.effectiveEffort ?? "",
  ].filter(Boolean);
  const outcomeTierAlternative = matchAlternative(
    input.alternatives,
    outcomeTierTokens,
  );
  if (outcomeTierAlternative) {
    const agreed = recommendation === outcomeTierAlternative;
    return {
      comparable: true,
      agreed,
      basis: "outcome-tier",
      recommendedAlternative: recommendation,
      actualAlternative: outcomeTierAlternative,
      reason: agreed
        ? "Recomendação coincide com o resultado real de tier/esforço."
        : "Recomendação diverge do resultado real de tier/esforço.",
    };
  }
  const choiceTokens = input.effectiveChoice
    ? [
        input.effectiveChoice.effort ?? "",
        input.effectiveChoice.modelTier,
      ].filter(Boolean)
    : [];
  const choiceAlternative = matchAlternative(input.alternatives, choiceTokens);
  if (choiceAlternative) {
    const agreed = recommendation === choiceAlternative;
    return {
      comparable: true,
      agreed,
      basis: "effective-choice",
      recommendedAlternative: recommendation,
      actualAlternative: choiceAlternative,
      reason: agreed
        ? "Recomendação coincide com a escolha determinística efetiva."
        : "Recomendação diverge da escolha determinística efetiva.",
    };
  }
  return {
    comparable: false,
    agreed: null,
    basis: "unmapped",
    recommendedAlternative: recommendation,
    actualAlternative: null,
    reason: "Resultado real não mapeia uma alternativa discreta da definição.",
  };
}

export interface DecisionObservationRecord {
  id: string;
  runId: string;
  projectId: string;
  status: DecisionObservationStatus;
  mode: DecisionObservationMode;
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  model: DecisionModelReference | null;
  input: DecisionModelInput;
  inputChecksum: string;
  policy: DecisionObservationPolicy;
  alternatives: DecisionModelAlternative[];
  recommendation: DecisionModelRecommendation | null;
  failure: DecisionModelFailure | null;
  effectiveChoice: DecisionObservationEffectiveChoice;
  outcome: DecisionObservationOutcome | null;
  cleanup: RunContextCleanup | null;
  agreement: DecisionObservationAgreement | null;
  latencyMs: number | null;
  cost: DecisionModelCost | null;
  createdAt: string;
  evaluatedAt: string | null;
  updatedAt: string;
}

export interface DecisionObservationLatencyMetrics {
  samples: number;
  totalMs: number;
  averageMs: number | null;
  maxMs: number | null;
}

export interface DecisionObservationCostMetrics {
  reported: number;
  totalByCurrency: Record<string, number>;
}

export interface DecisionObservationMetrics {
  total: number;
  pending: number;
  recommended: number;
  fallback: number;
  failures: {
    total: number;
    byReason: Record<string, number>;
  };
  agreement: {
    comparable: number;
    agreed: number;
    disagreed: number;
    rate: number | null;
  };
  latency: DecisionObservationLatencyMetrics;
  cost: DecisionObservationCostMetrics;
  byDefinition: Record<
    string,
    {
      definitionId: string;
      definitionVersion: number;
      total: number;
      recommended: number;
      fallback: number;
      comparable: number;
      agreed: number;
      agreementRate: number | null;
    }
  >;
  byModel: Record<
    string,
    {
      modelId: string;
      modelVersion: string;
      total: number;
      recommended: number;
      fallback: number;
      comparable: number;
      agreed: number;
      agreementRate: number | null;
    }
  >;
}

function aggregateBreakdown(
  records: readonly DecisionObservationRecord[],
): {
  total: number;
  recommended: number;
  fallback: number;
  comparable: number;
  agreed: number;
  agreementRate: number | null;
} {
  let recommended = 0;
  let fallback = 0;
  let comparable = 0;
  let agreed = 0;
  for (const record of records) {
    if (record.status === "recommended") recommended += 1;
    if (record.status === "fallback") fallback += 1;
    if (record.agreement?.comparable === true) {
      comparable += 1;
      if (record.agreement.agreed === true) agreed += 1;
    }
  }
  return {
    total: records.length,
    recommended,
    fallback,
    comparable,
    agreed,
    agreementRate: comparable > 0 ? agreed / comparable : null,
  };
}

function roundMetric(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function summarizeDecisionObservationMetrics(
  records: readonly DecisionObservationRecord[],
): DecisionObservationMetrics {
  let pending = 0;
  let recommended = 0;
  let fallback = 0;
  const failuresByReason: Record<string, number> = {};
  let comparable = 0;
  let agreed = 0;
  let latencySamples = 0;
  let latencyTotal = 0;
  let latencyMax: number | null = null;
  let costReported = 0;
  const totalByCurrency: Record<string, number> = {};
  const byDefinitionGroups = new Map<string, DecisionObservationRecord[]>();
  const byModelGroups = new Map<string, DecisionObservationRecord[]>();

  for (const record of records) {
    if (record.status === "pending") pending += 1;
    if (record.status === "recommended") recommended += 1;
    if (record.status === "fallback") {
      fallback += 1;
      const reason = record.failure?.reason ?? "unknown";
      failuresByReason[reason] = (failuresByReason[reason] ?? 0) + 1;
    }
    if (record.agreement?.comparable === true) {
      comparable += 1;
      if (record.agreement.agreed === true) agreed += 1;
    }
    if (
      typeof record.latencyMs === "number" &&
      Number.isFinite(record.latencyMs) &&
      record.latencyMs >= 0
    ) {
      latencySamples += 1;
      latencyTotal += record.latencyMs;
      latencyMax =
        latencyMax === null
          ? record.latencyMs
          : Math.max(latencyMax, record.latencyMs);
    }
    const cost = normalizeDecisionModelCost(record.cost);
    if (cost) {
      costReported += 1;
      totalByCurrency[cost.currency] = roundMetric(
        (totalByCurrency[cost.currency] ?? 0) + cost.amount,
      );
    }
    const definitionKey = `${record.definitionId}@${record.definitionVersion}`;
    const definitionList = byDefinitionGroups.get(definitionKey) ?? [];
    definitionList.push(record);
    byDefinitionGroups.set(definitionKey, definitionList);
    if (record.model) {
      const modelKey = `${record.model.id}@${record.model.version}`;
      const modelList = byModelGroups.get(modelKey) ?? [];
      modelList.push(record);
      byModelGroups.set(modelKey, modelList);
    }
  }

  const byDefinition: DecisionObservationMetrics["byDefinition"] = {};
  for (const [key, group] of byDefinitionGroups) {
    const first = group[0]!;
    byDefinition[key] = {
      definitionId: first.definitionId,
      definitionVersion: first.definitionVersion,
      ...aggregateBreakdown(group),
    };
  }
  const byModel: DecisionObservationMetrics["byModel"] = {};
  for (const [key, group] of byModelGroups) {
    const first = group[0]!;
    if (!first.model) continue;
    byModel[key] = {
      modelId: first.model.id,
      modelVersion: first.model.version,
      ...aggregateBreakdown(group),
    };
  }

  return {
    total: records.length,
    pending,
    recommended,
    fallback,
    failures: {
      total: fallback,
      byReason: failuresByReason,
    },
    agreement: {
      comparable,
      agreed,
      disagreed: comparable - agreed,
      rate: comparable > 0 ? roundMetric(agreed / comparable) : null,
    },
    latency: {
      samples: latencySamples,
      totalMs: latencyTotal,
      averageMs:
        latencySamples > 0 ? roundMetric(latencyTotal / latencySamples) : null,
      maxMs: latencyMax,
    },
    cost: {
      reported: costReported,
      totalByCurrency,
    },
    byDefinition,
    byModel,
  };
}
