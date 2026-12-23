import {
  DECISION_IDENTIFIER_PATTERN,
  type DecisionActivationFailureReason,
  type DecisionModelDefinition,
  type DecisionModelRecommendation,
  type DecisionModelReference,
} from "./decision-models";
import { containsSensitiveText } from "./redaction";
import {
  DECISION_FORBIDDEN_KEYS,
  isRecord,
  normalizeKey,
} from "./decision-helpers";
import { candidateChain, modelSpec } from "./scheduler";
import type {
  ModelEffort,
  ModelTier,
  TicketClassification,
} from "./types";

export const DECISION_ACTIVATION_REJECTION_REASONS = [
  "invalid-request",
  "missing-field",
  "forbidden-content",
  "project-not-found",
  "definition-not-found",
  "evaluation-not-found",
  "definition-mismatch",
  "version-mismatch",
  "hash-mismatch",
  "model-mismatch",
] as const;
export type DecisionActivationRejectionReason =
  (typeof DECISION_ACTIVATION_REJECTION_REASONS)[number];

export interface DecisionActivationRequest {
  definitionId: string;
  definitionVersion: number;
  evaluationId: string;
  model: DecisionModelReference | null;
  decidedBy: string;
  reason: string | null;
}

export interface DecisionActivationConfig {
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  evaluationId: string;
  model: DecisionModelReference;
  decidedBy: string;
  reason: string | null;
  activatedAt: string;
}

export type DecisionActivationRequestValidation =
  | { ok: true; request: DecisionActivationRequest }
  | {
      ok: false;
      reasons: DecisionActivationRejectionReason[];
      errors: string[];
    };

export type DecisionActivationConfigValidation =
  | { ok: true; config: DecisionActivationConfig }
  | {
      ok: false;
      reasons: DecisionActivationRejectionReason[];
      errors: string[];
    };

export type DecisionActivationPlan =
  | { ok: true; activation: DecisionActivationConfig }
  | {
      ok: false;
      reasons: DecisionActivationRejectionReason[];
      errors: string[];
    };

const REQUEST_KEYS = new Set([
  "definitionId",
  "definitionVersion",
  "evaluationId",
  "model",
  "decidedBy",
  "reason",
]);

const CONFIG_KEYS = new Set([
  "definitionId",
  "definitionVersion",
  "definitionHash",
  "evaluationId",
  "model",
  "decidedBy",
  "reason",
  "activatedAt",
]);

class Collector {
  reasons = new Set<DecisionActivationRejectionReason>();
  errors: string[] = [];

  add(reason: DecisionActivationRejectionReason, error: string): void {
    this.reasons.add(reason);
    this.errors.push(error);
  }

  fail(): { ok: false; reasons: DecisionActivationRejectionReason[]; errors: string[] } {
    return { ok: false, reasons: [...this.reasons], errors: this.errors };
  }
}

function hasSensitive(
  value: string,
  knownSecrets: readonly (string | null | undefined)[] = [],
): boolean {
  return containsSensitiveText(value, knownSecrets);
}

interface RawTextOptions {
  path: string;
  collector: Collector;
  maxLength: number;
  required: boolean;
  knownSecrets?: readonly (string | null | undefined)[];
}

function readText(
  value: unknown,
  options: RawTextOptions,
): string | null {
  const { path, collector, maxLength, required, knownSecrets = [] } = options;
  if (value === undefined || value === null) {
    if (required) collector.add("missing-field", `${path} is required`);
    return null;
  }
  if (typeof value !== "string") {
    collector.add("invalid-request", `${path} must be a string`);
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) collector.add("missing-field", `${path} is required`);
    return null;
  }
  if (trimmed.length > maxLength) {
    collector.add(
      "invalid-request",
      `${path} must be at most ${maxLength} characters`,
    );
    return null;
  }
  if (hasSensitive(trimmed, knownSecrets)) {
    collector.add(
      "forbidden-content",
      `sensitive content is not allowed at ${path}`,
    );
    return null;
  }
  return trimmed;
}

function readReference(
  value: unknown,
  path: string,
  collector: Collector,
  knownSecrets: readonly (string | null | undefined)[] = [],
): DecisionModelReference | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) {
    collector.add("invalid-request", `${path} must be an object`);
    return null;
  }
  for (const key of Object.keys(value)) {
    if (key !== "id" && key !== "version") {
      collector.add("invalid-request", `unexpected key at ${path}.${key}`);
    }
  }
  if (
    typeof value.id !== "string" ||
    !DECISION_IDENTIFIER_PATTERN.test(value.id.trim()) ||
    typeof value.version !== "string" ||
    !DECISION_IDENTIFIER_PATTERN.test(value.version.trim())
  ) {
    collector.add(
      "invalid-request",
      `${path} requires valid id and version identifiers`,
    );
    return null;
  }
  if (
    hasSensitive(value.id, knownSecrets) ||
    hasSensitive(value.version, knownSecrets)
  ) {
    collector.add(
      "forbidden-content",
      `sensitive content is not allowed at ${path}`,
    );
    return null;
  }
  return { id: value.id.trim(), version: value.version.trim() };
}

function readPositiveInteger(
  value: unknown,
  path: string,
  collector: Collector,
): number | null {
  if (value === undefined || value === null) {
    collector.add("missing-field", `${path} is required`);
    return null;
  }
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1
  ) {
    collector.add("invalid-request", `${path} must be a positive integer`);
    return null;
  }
  return value;
}

function scanKeys(
  raw: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  collector: Collector,
): void {
  for (const key of Object.keys(raw)) {
    if (allowed.has(key)) continue;
    const normalized = normalizeKey(key);
    if (
      DECISION_FORBIDDEN_KEYS.has(normalized) ||
      normalized.includes("secret") ||
      normalized.includes("token") ||
      normalized.includes("password") ||
      normalized.includes("credential") ||
      normalized.includes("apikey")
    ) {
      collector.add("forbidden-content", `forbidden key at $.${key}`);
    } else {
      collector.add("invalid-request", `unexpected key at $.${key}`);
    }
  }
}

export function parseDecisionActivationRequest(
  raw: unknown,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): DecisionActivationRequestValidation {
  const collector = new Collector();
  const knownSecrets = options.knownSecrets ?? [];
  if (!isRecord(raw)) {
    collector.add("invalid-request", "activation request must be an object");
    return collector.fail();
  }
  scanKeys(raw, REQUEST_KEYS, collector);
  const definitionId = readText(raw.definitionId, {
    path: "$.definitionId",
    collector,
    maxLength: 64,
    required: true,
    knownSecrets,
  });
  if (
    definitionId !== null &&
    !DECISION_IDENTIFIER_PATTERN.test(definitionId)
  ) {
    collector.add("invalid-request", "$.definitionId is not a valid identifier");
  }
  const definitionVersion = readPositiveInteger(
    raw.definitionVersion,
    "$.definitionVersion",
    collector,
  );
  const evaluationId = readText(raw.evaluationId, {
    path: "$.evaluationId",
    collector,
    maxLength: 128,
    required: true,
    knownSecrets,
  });
  const decidedBy = readText(raw.decidedBy, {
    path: "$.decidedBy",
    collector,
    maxLength: 120,
    required: true,
    knownSecrets,
  });
  const reason = readText(raw.reason, {
    path: "$.reason",
    collector,
    maxLength: 500,
    required: false,
    knownSecrets,
  });
  const model = readReference(raw.model, "$.model", collector, knownSecrets);
  if (collector.reasons.size > 0 || collector.errors.length > 0) {
    return collector.fail();
  }
  return {
    ok: true,
    request: {
      definitionId: definitionId as string,
      definitionVersion: definitionVersion as number,
      evaluationId: evaluationId as string,
      model,
      decidedBy: decidedBy as string,
      reason,
    },
  };
}

export function parseDecisionActivationConfig(
  raw: unknown,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): DecisionActivationConfigValidation {
  const collector = new Collector();
  const knownSecrets = options.knownSecrets ?? [];
  if (!isRecord(raw)) {
    collector.add("invalid-request", "activation config must be an object");
    return collector.fail();
  }
  scanKeys(raw, CONFIG_KEYS, collector);
  const definitionId = readText(raw.definitionId, {
    path: "$.definitionId",
    collector,
    maxLength: 64,
    required: true,
    knownSecrets,
  });
  if (
    definitionId !== null &&
    !DECISION_IDENTIFIER_PATTERN.test(definitionId)
  ) {
    collector.add("invalid-request", "$.definitionId is not a valid identifier");
  }
  const definitionVersion = readPositiveInteger(
    raw.definitionVersion,
    "$.definitionVersion",
    collector,
  );
  const definitionHash = readText(raw.definitionHash, {
    path: "$.definitionHash",
    collector,
    maxLength: 64,
    required: true,
    knownSecrets,
  });
  if (definitionHash !== null && !/^[a-f0-9]{64}$/.test(definitionHash)) {
    collector.add("invalid-request", "$.definitionHash must be a sha256 digest");
  }
  const evaluationId = readText(raw.evaluationId, {
    path: "$.evaluationId",
    collector,
    maxLength: 128,
    required: true,
    knownSecrets,
  });
  const model = readReference(raw.model, "$.model", collector, knownSecrets);
  if (!model) {
    collector.add("missing-field", "$.model is required");
  }
  const decidedBy = readText(raw.decidedBy, {
    path: "$.decidedBy",
    collector,
    maxLength: 120,
    required: true,
    knownSecrets,
  });
  const reason = readText(raw.reason, {
    path: "$.reason",
    collector,
    maxLength: 500,
    required: false,
    knownSecrets,
  });
  const activatedAt = readText(raw.activatedAt, {
    path: "$.activatedAt",
    collector,
    maxLength: 64,
    required: true,
    knownSecrets,
  });
  if (
    activatedAt !== null &&
    Number.isNaN(new Date(activatedAt).getTime())
  ) {
    collector.add("invalid-request", "$.activatedAt must be an ISO timestamp");
  }
  if (collector.reasons.size > 0 || collector.errors.length > 0) {
    return collector.fail();
  }
  return {
    ok: true,
    config: {
      definitionId: definitionId as string,
      definitionVersion: definitionVersion as number,
      definitionHash: definitionHash as string,
      evaluationId: evaluationId as string,
      model: model as DecisionModelReference,
      decidedBy: decidedBy as string,
      reason,
      activatedAt: activatedAt as string,
    },
  };
}

export function evaluateDecisionActivationRequest(input: {
  request: DecisionActivationRequest;
  evaluation: {
    id: string;
    definition: { id: string; version: number; hash: string };
    model: DecisionModelReference;
  } | null;
  definition: {
    definitionId: string;
    version: number;
    hash: string;
  } | null;
  now?: Date | string;
}): DecisionActivationPlan {
  const collector = new Collector();
  if (!input.evaluation) {
    collector.add(
      "evaluation-not-found",
      "decision evaluation not found; registered evaluation is required",
    );
  }
  if (!input.definition) {
    collector.add(
      "definition-not-found",
      "decision definition version not found",
    );
  }
  if (input.evaluation && input.definition) {
    if (input.evaluation.definition.id !== input.request.definitionId) {
      collector.add(
        "definition-mismatch",
        "evaluation belongs to another decision definition",
      );
    }
    if (input.evaluation.definition.version !== input.request.definitionVersion) {
      collector.add(
        "version-mismatch",
        "evaluation belongs to another decision definition version",
      );
    }
    if (
      input.definition.definitionId !== input.request.definitionId ||
      input.definition.version !== input.request.definitionVersion ||
      input.definition.hash !== input.evaluation.definition.hash ||
      input.evaluation.definition.hash !== input.definition.hash
    ) {
      collector.add(
        "hash-mismatch",
        "evaluation definition hash does not match the registered definition version",
      );
    }
    if (
      input.request.model &&
      (input.request.model.id !== input.evaluation.model.id ||
        input.request.model.version !== input.evaluation.model.version)
    ) {
      collector.add(
        "model-mismatch",
        "evaluation belongs to another decision model version",
      );
    }
  }
  // A request model reference must still be valid even when other references
  // are missing; report every applicable reason for auditability.
  if (collector.reasons.size > 0 || collector.errors.length > 0 || !input.evaluation || !input.definition) {
    return collector.fail();
  }
  const now = input.now instanceof Date ? input.now : input.now ? new Date(input.now) : new Date();
  const activatedAt = Number.isNaN(now.getTime())
    ? new Date().toISOString()
    : now.toISOString();
  return {
    ok: true,
    activation: {
      definitionId: input.request.definitionId,
      definitionVersion: input.request.definitionVersion,
      definitionHash: input.definition.hash,
      evaluationId: input.request.evaluationId,
      model: { ...input.evaluation.model },
      decidedBy: input.request.decidedBy,
      reason: input.request.reason,
      activatedAt,
    },
  };
}

const ALTERNATIVE_SELECTION: Record<
  string,
  { modelTier: ModelTier; effort: ModelEffort }
> = {
  low: { modelTier: "economy", effort: "low" },
  medium: { modelTier: "standard", effort: "medium" },
  high: { modelTier: "premium", effort: "high" },
  economy: { modelTier: "economy", effort: "low" },
  standard: { modelTier: "standard", effort: "medium" },
  premium: { modelTier: "premium", effort: "high" },
};

const TIER_RANK: Record<ModelTier, number> = {
  economy: 0,
  standard: 1,
  premium: 2,
};

const EFFORT_RANK: Record<ModelEffort, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

export interface DecisionAlternativeSelection {
  alternativeId: string;
  modelTier: ModelTier;
  effort: ModelEffort;
}

export function decisionAlternativeSelection(
  alternativeId: string,
): DecisionAlternativeSelection | null {
  const normalized = alternativeId.trim().toLowerCase();
  const mapped = ALTERNATIVE_SELECTION[normalized];
  if (!mapped) return null;
  return { alternativeId, ...mapped };
}

export function isDecisionSelectionAllowedByPolicy(input: {
  modelTier: ModelTier;
  effort: ModelEffort;
  policy: Record<string, unknown>;
}): { allowed: boolean; reason: string | null } {
  const allowedModels = Array.isArray(input.policy.allowedModels)
    ? input.policy.allowedModels.filter(
        (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
      )
    : [];
  if (allowedModels.length === 0) {
    return {
      allowed: false,
      reason: "project policy has no allowedModels",
    };
  }
  const baseShapes = allowedModels.map((spec) => {
    const index = spec.lastIndexOf("#");
    return index > 0 ? spec.slice(0, index) : spec;
  });
  const candidates = candidateChain(input.modelTier, baseShapes);
  const permitted = candidates.some(
    (candidate) =>
      candidate.effort === input.effort &&
      allowedModels.includes(modelSpec(candidate)),
  );
  if (permitted) return { allowed: true, reason: null };
  return {
    allowed: false,
    reason: `selection ${input.modelTier}/${input.effort} is not permitted by project allowedModels`,
  };
}

export interface DecisionActivationResolution {
  applied: boolean;
  modelTier: ModelTier;
  effort: ModelEffort;
  source: "deterministic" | "decision-model";
  alternativeId: string | null;
  failure: {
    reason: DecisionActivationFailureReason;
    message: string;
  } | null;
  classification: TicketClassification;
  reasons: string[];
}

function deterministicResolution(
  classification: TicketClassification,
  alternativeId: string | null,
  failure: { reason: DecisionActivationFailureReason; message: string },
): DecisionActivationResolution {
  return {
    applied: false,
    modelTier: classification.recommendation.modelTier,
    effort: classification.recommendation.effort,
    source: "deterministic",
    alternativeId,
    failure,
    classification: structuredClone(classification),
    reasons: [failure.message],
  };
}

export function resolveDecisionActivationSelection(input: {
  classification: TicketClassification;
  recommendation: Pick<
    DecisionModelRecommendation,
    | "recommendedAlternative"
    | "definitionId"
    | "definitionVersion"
    | "definitionHash"
    | "model"
  >;
  definition: Pick<DecisionModelDefinition, "id" | "version" | "hash">;
  activation: Pick<
    DecisionActivationConfig,
    | "definitionId"
    | "definitionVersion"
    | "definitionHash"
    | "evaluationId"
    | "model"
    | "decidedBy"
  >;
  policy: Record<string, unknown>;
  explicitModelTier?: boolean;
}): DecisionActivationResolution {
  const { classification, recommendation, definition, activation, policy } =
    input;
  const alternativeId = recommendation.recommendedAlternative;
  if (
    activation.definitionId !== definition.id ||
    activation.definitionVersion !== definition.version ||
    activation.definitionHash !== definition.hash ||
    recommendation.definitionId !== definition.id ||
    recommendation.definitionVersion !== definition.version ||
    recommendation.definitionHash !== definition.hash ||
    recommendation.model.id !== activation.model.id ||
    recommendation.model.version !== activation.model.version
  ) {
    return deterministicResolution(classification, alternativeId, {
      reason: "activation-mismatch",
      message:
        "active decision version or model does not match the definition and evaluation",
    });
  }
  if (input.explicitModelTier) {
    return deterministicResolution(classification, alternativeId, {
      reason: "deterministic-precedence",
      message:
        "explicit modelTier takes precedence over the decision model recommendation",
    });
  }
  const selection = decisionAlternativeSelection(alternativeId);
  if (!selection) {
    return deterministicResolution(classification, alternativeId, {
      reason: "outside-policy",
      message:
        "recommendation alternative does not map to a permitted tier or effort",
    });
  }
  const deterministic = {
    modelTier: classification.recommendation.modelTier,
    effort: classification.recommendation.effort,
  };
  if (
    TIER_RANK[selection.modelTier] < TIER_RANK[deterministic.modelTier] ||
    EFFORT_RANK[selection.effort] < EFFORT_RANK[deterministic.effort]
  ) {
    return deterministicResolution(classification, alternativeId, {
      reason: "deterministic-precedence",
      message:
        "decision model recommendation cannot lower the deterministic classification selection",
    });
  }
  const allowed = isDecisionSelectionAllowedByPolicy({
    modelTier: selection.modelTier,
    effort: selection.effort,
    policy,
  });
  if (!allowed.allowed) {
    return deterministicResolution(classification, alternativeId, {
      reason: "outside-policy",
      message: allowed.reason ?? "recommendation is outside project policy",
    });
  }
  const reason = `Modelo de decisão ativo ${definition.id} v${definition.version} (avaliação ${activation.evaluationId}, modelo ${activation.model.id}@${activation.model.version}) recomendou ${alternativeId}; seleção ${selection.modelTier}/${selection.effort} aplicada dentro da política do projeto (determinístico: ${deterministic.modelTier}/${deterministic.effort}).`;
  const updated: TicketClassification = {
    ...classification,
    recommendedModelTier: selection.modelTier,
    recommendedEffort: selection.effort,
    recommendation: {
      modelTier: selection.modelTier,
      effort: selection.effort,
      source: "decision-model",
      reasons: [reason, ...classification.recommendation.reasons],
    },
  };
  return {
    applied: true,
    modelTier: selection.modelTier,
    effort: selection.effort,
    source: "decision-model",
    alternativeId,
    failure: null,
    classification: updated,
    reasons: [reason],
  };
}
