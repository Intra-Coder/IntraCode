import { createHash } from "node:crypto";
import {
  RUN_STATUSES,
  TASK_KINDS,
  type RunStatus,
  type TaskKind,
} from "./types";
import { containsSensitiveText, redactSensitiveText } from "./redaction";
import {
  DECISION_FORBIDDEN_KEYS,
  isRecord,
  normalizeKey,
  redactAndTrimText,
  scanForbiddenContent,
} from "./decision-helpers";

export const DECISION_MODEL_INPUT_VERSION = 1;
export const DECISION_MODEL_INPUT_KIND = "decision-input";
export const DECISION_MODEL_MAX_TITLE_LENGTH = 300;
export const DECISION_MODEL_MAX_BODY_LENGTH = 2_000;
export const DECISION_MODEL_MAX_JUSTIFICATION_LENGTH = 280;
export const DECISION_MODEL_TIERS = ["economy", "standard", "premium"] as const;
export type DecisionModelTier = (typeof DECISION_MODEL_TIERS)[number];

export type DecisionModelInputRejectionReason =
  | "invalid-input"
  | "missing-field"
  | "forbidden-content";

export interface DecisionModelTicketFacts {
  ref: string;
  title: string;
  body: string | null;
  labels: string[];
}

export interface DecisionModelRequirementsFacts {
  diskMb: number;
  memoryMb: number;
  cpuCores: number;
}

export interface DecisionModelRunFacts {
  id: string;
  task: TaskKind;
  status: RunStatus;
  priority: number;
  modelTier: DecisionModelTier;
  requirements: DecisionModelRequirementsFacts;
  baseRef: string | null;
  baseCommit: string | null;
}

export interface DecisionModelProjectFacts {
  id: string;
  name: string;
  baseBranch: string;
  autonomy: number | null;
  allowedModels: string[];
  maxAttempts: number | null;
}

export interface DecisionModelInput {
  version: 1;
  kind: "decision-input";
  ticket: DecisionModelTicketFacts;
  run: DecisionModelRunFacts;
  project: DecisionModelProjectFacts;
}

export type DecisionModelInputValidation =
  | { ok: true; input: DecisionModelInput }
  | {
      ok: false;
      reasons: DecisionModelInputRejectionReason[];
      errors: string[];
    };

export class DecisionModelContractError extends Error {
  readonly reason: string;
  readonly errors: string[];

  constructor(reason: string, message: string, errors: string[] = []) {
    super(message);
    this.name = "DecisionModelContractError";
    this.reason = reason;
    this.errors = errors;
  }
}

export const DECISION_DEFINITION_ID_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const DECISION_IDENTIFIER_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const DECISION_THRESHOLD_OPERATORS = [">=", ">", "<=", "<", "=="] as const;
export type DecisionThresholdOperator =
  (typeof DECISION_THRESHOLD_OPERATORS)[number];

export const DECISION_DEFINITION_REJECTION_REASONS = [
  "invalid-definition",
  "missing-field",
  "duplicate-id",
  "duplicate-label",
  "invalid-threshold",
  "forbidden-content",
  "hash-mismatch",
  "version-invalid",
] as const;
export type DecisionDefinitionRejectionReason =
  (typeof DECISION_DEFINITION_REJECTION_REASONS)[number];

export interface DecisionModelAlternative {
  id: string;
  label: string;
  description: string | null;
}

export interface DecisionModelThreshold {
  id: string;
  metric: string;
  operator: DecisionThresholdOperator;
  value: number;
  description: string | null;
}

export interface DecisionModelDefinitionContent {
  id: string;
  title: string;
  description: string | null;
  question: string;
  alternatives: DecisionModelAlternative[];
  thresholds: DecisionModelThreshold[];
}

export interface DecisionModelDefinition extends DecisionModelDefinitionContent {
  version: number;
  hash: string;
}

export interface DecisionModelDefinitionInput {
  id: string;
  title?: string;
  description?: string | null;
  question: string;
  alternatives: Array<{
    id: string;
    label: string;
    description?: string | null;
  }>;
  thresholds?: Array<{
    id: string;
    metric: string;
    operator: string;
    value: number;
    description?: string | null;
  }>;
}

export type DecisionModelDefinitionContentValidation =
  | { ok: true; content: DecisionModelDefinitionContent }
  | {
      ok: false;
      reasons: DecisionDefinitionRejectionReason[];
      errors: string[];
    };

export type DecisionModelDefinitionValidation =
  | { ok: true; definition: DecisionModelDefinition }
  | {
      ok: false;
      reasons: DecisionDefinitionRejectionReason[];
      errors: string[];
    };

export type DecisionModelDefinitionRegistration =
  | {
      ok: true;
      content: DecisionModelDefinitionContent;
      requestedVersion: number | null;
    }
  | {
      ok: false;
      reasons: DecisionDefinitionRejectionReason[];
      errors: string[];
    };

export type DecisionDefinitionVersionPlan =
  | {
      ok: true;
      action: "created" | "existing";
      definition: DecisionModelDefinition;
    }
  | {
      ok: false;
      reason: "version-conflict" | "invalid-version";
      error: string;
    };

const CONTENT_KEYS = [
  "id",
  "title",
  "description",
  "question",
  "alternatives",
  "thresholds",
] as const;

class Collector {
  reasons = new Set<DecisionDefinitionRejectionReason>();
  errors: string[] = [];

  add(reason: DecisionDefinitionRejectionReason, error: string): void {
    this.reasons.add(reason);
    this.errors.push(error);
  }
}

function scanForbiddenKeysAndSecrets(
  value: unknown,
  path: string,
  collector: Collector,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): void {
  scanForbiddenContent(value, path, collector, {
    reason: "forbidden-content",
    knownSecrets: options.knownSecrets,
    forbiddenKeys: DECISION_FORBIDDEN_KEYS,
  });
}

function normalizeOptionalText(
  value: unknown,
  path: string,
  collector: Collector,
  options: { maxLength: number },
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    collector.add("invalid-definition", `${path} must be a string`);
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > options.maxLength) {
    collector.add(
      "invalid-definition",
      `${path} must be at most ${options.maxLength} characters`,
    );
    return null;
  }
  return trimmed;
}

function normalizeRequiredText(
  value: unknown,
  path: string,
  collector: Collector,
  options: { maxLength: number },
): string | null {
  if (typeof value !== "string") {
    collector.add(
      value === undefined || value === null ? "missing-field" : "invalid-definition",
      `${path} must be a non-empty string`,
    );
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    collector.add("missing-field", `${path} must be a non-empty string`);
    return null;
  }
  if (trimmed.length > options.maxLength) {
    collector.add(
      "invalid-definition",
      `${path} must be at most ${options.maxLength} characters`,
    );
    return null;
  }
  return trimmed;
}

function normalizeIdentifier(
  value: unknown,
  path: string,
  collector: Collector,
): string | null {
  const text = normalizeRequiredText(value, path, collector, { maxLength: 64 });
  if (text === null) return null;
  if (!DECISION_IDENTIFIER_PATTERN.test(text)) {
    collector.add("invalid-definition", `${path} is not a valid identifier`);
    return null;
  }
  return text;
}

function validateDefinitionContentInternal(
  raw: unknown,
  collector: Collector,
  options: {
    allowedExtraKeys?: readonly string[];
    knownSecrets?: readonly (string | null | undefined)[];
  } = {},
): DecisionModelDefinitionContent | null {
  if (!isRecord(raw)) {
    collector.add("invalid-definition", "definition must be an object");
    return null;
  }
  const allowed = new Set<string>([...CONTENT_KEYS, ...(options.allowedExtraKeys ?? [])]);
  for (const key of Object.keys(raw)) {
    if (allowed.has(key)) continue;
    if (DECISION_FORBIDDEN_KEYS.has(normalizeKey(key))) {
      collector.add("forbidden-content", `forbidden key at $.${key}`);
    } else {
      collector.add("invalid-definition", `unexpected key at $.${key}`);
    }
  }
  scanForbiddenKeysAndSecrets(raw, "$", collector, {
    knownSecrets: options.knownSecrets,
  });

  const id = normalizeRequiredText(raw.id, "$.id", collector, { maxLength: 64 });
  if (id !== null && !DECISION_DEFINITION_ID_PATTERN.test(id)) {
    collector.add("invalid-definition", "$.id is not a valid identifier");
  }

  let title: string | null;
  if (raw.title === undefined || raw.title === null) {
    title = id;
  } else {
    title = normalizeRequiredText(raw.title, "$.title", collector, {
      maxLength: 160,
    });
  }
  const description = normalizeOptionalText(
    raw.description,
    "$.description",
    collector,
    { maxLength: 500 },
  );
  const question = normalizeRequiredText(raw.question, "$.question", collector, {
    maxLength: 500,
  });

  const alternatives: DecisionModelAlternative[] = [];
  if (!Array.isArray(raw.alternatives)) {
    collector.add(
      raw.alternatives === undefined ? "missing-field" : "invalid-definition",
      "$.alternatives must be a non-empty array",
    );
  } else {
    if (raw.alternatives.length < 2) {
      collector.add(
        "invalid-definition",
        "$.alternatives must contain at least two discrete alternatives",
      );
    }
    if (raw.alternatives.length > 32) {
      collector.add(
        "invalid-definition",
        "$.alternatives must contain at most 32 alternatives",
      );
    }
    const seen = new Set<string>();
    const seenLabels = new Set<string>();
    raw.alternatives.forEach((entry, index) => {
      const path = `$.alternatives[${index}]`;
      if (!isRecord(entry)) {
        collector.add("invalid-definition", `${path} must be an object`);
        return;
      }
      for (const key of Object.keys(entry)) {
        if (!["id", "label", "description"].includes(key)) {
          if (DECISION_FORBIDDEN_KEYS.has(normalizeKey(key))) {
            collector.add("forbidden-content", `forbidden key at ${path}.${key}`);
          } else {
            collector.add("invalid-definition", `unexpected key at ${path}.${key}`);
          }
        }
      }
      const alternativeId = normalizeIdentifier(
        entry.id,
        `${path}.id`,
        collector,
      );
      if (alternativeId !== null) {
        if (seen.has(alternativeId)) {
          collector.add(
            "duplicate-id",
            `duplicate alternative id at ${path}.id`,
          );
        }
        seen.add(alternativeId);
      }
      const label = normalizeRequiredText(entry.label, `${path}.label`, collector, {
        maxLength: 120,
      });
      if (label !== null) {
        if (seenLabels.has(label)) {
          collector.add(
            "duplicate-label",
            `duplicate alternative label at ${path}.label`,
          );
        }
        seenLabels.add(label);
      }
      const altDescription = normalizeOptionalText(
        entry.description,
        `${path}.description`,
        collector,
        { maxLength: 240 },
      );
      if (alternativeId !== null && label !== null) {
        alternatives.push({
          id: alternativeId,
          label,
          description: altDescription,
        });
      }
    });
  }

  const thresholds: DecisionModelThreshold[] = [];
  const rawThresholds = raw.thresholds ?? [];
  if (!Array.isArray(rawThresholds)) {
    collector.add("invalid-threshold", "$.thresholds must be an array");
  } else {
    if (rawThresholds.length > 32) {
      collector.add(
        "invalid-threshold",
        "$.thresholds must contain at most 32 thresholds",
      );
    }
    const seen = new Set<string>();
    rawThresholds.forEach((entry, index) => {
      const path = `$.thresholds[${index}]`;
      if (!isRecord(entry)) {
        collector.add("invalid-threshold", `${path} must be an object`);
        return;
      }
      for (const key of Object.keys(entry)) {
        if (!["id", "metric", "operator", "value", "description"].includes(key)) {
          if (DECISION_FORBIDDEN_KEYS.has(normalizeKey(key))) {
            collector.add("forbidden-content", `forbidden key at ${path}.${key}`);
          } else {
            collector.add("invalid-threshold", `unexpected key at ${path}.${key}`);
          }
        }
      }
      const thresholdId = normalizeIdentifier(
        entry.id,
        `${path}.id`,
        collector,
      );
      if (thresholdId !== null) {
        if (seen.has(thresholdId)) {
          collector.add("duplicate-id", `duplicate threshold id at ${path}.id`);
        }
        seen.add(thresholdId);
      }
      const metric =
        typeof entry.metric === "string"
          ? entry.metric.trim()
          : "";
      if (!metric || !DECISION_IDENTIFIER_PATTERN.test(metric)) {
        collector.add(
          "invalid-threshold",
          `${path}.metric must be a non-empty metric identifier`,
        );
      }
      const operator =
        typeof entry.operator === "string" &&
        (DECISION_THRESHOLD_OPERATORS as readonly string[]).includes(
          entry.operator,
        )
          ? (entry.operator as DecisionThresholdOperator)
          : null;
      if (operator === null) {
        collector.add(
          "invalid-threshold",
          `${path}.operator must be one of >=, >, <=, <, ==`,
        );
      }
      const value = entry.value;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        collector.add("invalid-threshold", `${path}.value must be a finite number`);
      }
      const thresholdDescription = normalizeOptionalText(
        entry.description,
        `${path}.description`,
        collector,
        { maxLength: 240 },
      );
      if (
        thresholdId !== null &&
        metric &&
        operator !== null &&
        typeof value === "number" &&
        Number.isFinite(value)
      ) {
        thresholds.push({
          id: thresholdId,
          metric,
          operator,
          value,
          description: thresholdDescription,
        });
      }
    });
  }

  if (
    id === null ||
    title === null ||
    question === null ||
    alternatives.length === 0 ||
    collector.reasons.size > 0
  ) {
    return null;
  }
  return {
    id,
    title,
    description,
    question,
    alternatives,
    thresholds,
  };
}

export function validateDecisionModelDefinitionContent(
  raw: unknown,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): DecisionModelDefinitionContentValidation {
  const collector = new Collector();
  const content = validateDefinitionContentInternal(raw, collector, options);
  if (!collector.errors.length && content) {
    return { ok: true, content };
  }
  return {
    ok: false,
    reasons: [...collector.reasons],
    errors: collector.errors,
  };
}

function canonicalDefinitionPayload(
  content: DecisionModelDefinitionContent,
  version: number,
): string {
  return JSON.stringify({
    id: content.id,
    version,
    title: content.title,
    description: content.description,
    question: content.question,
    alternatives: content.alternatives.map((alternative) => ({
      id: alternative.id,
      label: alternative.label,
      description: alternative.description,
    })),
    thresholds: content.thresholds.map((threshold) => ({
      id: threshold.id,
      metric: threshold.metric,
      operator: threshold.operator,
      value: threshold.value,
      description: threshold.description,
    })),
  });
}

export function decisionModelDefinitionHash(
  content: DecisionModelDefinitionContent,
  version: number,
): string {
  return createHash("sha256")
    .update(canonicalDefinitionPayload(content, version), "utf8")
    .digest("hex");
}

export function decisionDefinitionFromRecord(record: {
  definitionId: string;
  version: number;
  hash: string;
  title: string;
  description: string | null;
  question: string;
  alternatives: DecisionModelAlternative[];
  thresholds: DecisionModelThreshold[];
}): DecisionModelDefinition {
  return {
    id: record.definitionId,
    version: record.version,
    hash: record.hash,
    title: record.title,
    description: record.description,
    question: record.question,
    alternatives: record.alternatives,
    thresholds: record.thresholds,
  };
}

export function buildDecisionModelDefinition(
  input: DecisionModelDefinitionInput,
  version: number,
): DecisionModelDefinition {
  const validated = validateDecisionModelDefinitionContent(input);
  if (!validated.ok) {
    throw new Error(
      `invalid decision model definition: ${validated.errors.join("; ")}`,
    );
  }
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error("decision model definition version must be a positive integer");
  }
  return {
    ...validated.content,
    version,
    hash: decisionModelDefinitionHash(validated.content, version),
  };
}

export function validateDecisionModelDefinition(
  raw: unknown,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): DecisionModelDefinitionValidation {
  const collector = new Collector();
  if (!isRecord(raw)) {
    collector.add("invalid-definition", "definition must be an object");
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  const allowed = new Set<string>([...CONTENT_KEYS, "version", "hash"]);
  for (const key of Object.keys(raw)) {
    if (allowed.has(key)) continue;
    if (DECISION_FORBIDDEN_KEYS.has(normalizeKey(key))) {
      collector.add("forbidden-content", `forbidden key at $.${key}`);
    } else {
      collector.add("invalid-definition", `unexpected key at $.${key}`);
    }
  }
  scanForbiddenKeysAndSecrets(raw, "$", collector, options);
  const content = validateDefinitionContentInternal(raw, collector, {
    allowedExtraKeys: ["version", "hash"],
    knownSecrets: options.knownSecrets,
  });
  const version = raw.version;
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  ) {
    collector.add(
      "version-invalid",
      "$.version must be a positive integer",
    );
  }
  const hash = raw.hash;
  if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) {
    collector.add("hash-mismatch", "$.hash must be a sha256 hex digest");
  }
  if (
    content &&
    typeof version === "number" &&
    Number.isSafeInteger(version) &&
    version >= 1 &&
    typeof hash === "string"
  ) {
    const expected = decisionModelDefinitionHash(content, version);
    if (hash !== expected) {
      collector.add(
        "hash-mismatch",
        "$.hash does not match the definition content and version",
      );
    }
  }
  if (collector.errors.length || !content) {
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  return {
    ok: true,
    definition: {
      ...content,
      version: version as number,
      hash: hash as string,
    },
  };
}

export function parseDecisionModelDefinitionRegistration(
  raw: unknown,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): DecisionModelDefinitionRegistration {
  const collector = new Collector();
  if (!isRecord(raw)) {
    collector.add("invalid-definition", "definition must be an object");
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  const allowed = new Set<string>([...CONTENT_KEYS, "version"]);
  for (const key of Object.keys(raw)) {
    if (allowed.has(key)) continue;
    if (DECISION_FORBIDDEN_KEYS.has(normalizeKey(key))) {
      collector.add("forbidden-content", `forbidden key at $.${key}`);
    } else {
      collector.add("invalid-definition", `unexpected key at $.${key}`);
    }
  }
  scanForbiddenKeysAndSecrets(raw, "$", collector, options);
  let requestedVersion: number | null = null;
  if (raw.version !== undefined && raw.version !== null) {
    if (
      typeof raw.version !== "number" ||
      !Number.isSafeInteger(raw.version) ||
      raw.version < 1
    ) {
      collector.add(
        "version-invalid",
        "$.version must be a positive integer",
      );
    } else {
      requestedVersion = raw.version;
    }
  }
  const content = validateDefinitionContentInternal(raw, collector, {
    allowedExtraKeys: ["version"],
    knownSecrets: options.knownSecrets,
  });
  if (collector.errors.length || !content) {
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  return { ok: true, content, requestedVersion };
}

export function planDecisionDefinitionVersion(input: {
  content: DecisionModelDefinitionContent;
  existing: readonly DecisionModelDefinition[];
  requestedVersion?: number | null;
}): DecisionDefinitionVersionPlan {
  const existing = [...input.existing].sort(
    (left, right) => left.version - right.version,
  );
  const latest = existing[existing.length - 1] ?? null;
  const requested =
    input.requestedVersion === undefined || input.requestedVersion === null
      ? null
      : input.requestedVersion;
  if (requested !== null) {
    if (!Number.isSafeInteger(requested) || requested < 1) {
      return {
        ok: false,
        reason: "invalid-version",
        error: "decision model definition version must be a positive integer",
      };
    }
    const candidate = buildDecisionModelDefinition(input.content, requested);
    const matching = existing.find((entry) => entry.version === requested);
    if (matching) {
      if (matching.hash === candidate.hash) {
        return { ok: true, action: "existing", definition: matching };
      }
      return {
        ok: false,
        reason: "version-conflict",
        error: `decision model definition version ${requested} is immutable; register a new version`,
      };
    }
    const expected = latest ? latest.version + 1 : 1;
    if (requested !== expected) {
      return {
        ok: false,
        reason: "version-conflict",
        error: `decision model definition version must be the next version (${expected})`,
      };
    }
    return { ok: true, action: "created", definition: candidate };
  }

  if (!latest) {
    return {
      ok: true,
      action: "created",
      definition: buildDecisionModelDefinition(input.content, 1),
    };
  }
  const sameAsLatest = buildDecisionModelDefinition(
    input.content,
    latest.version,
  );
  if (sameAsLatest.hash === latest.hash) {
    return { ok: true, action: "existing", definition: latest };
  }
  return {
    ok: true,
    action: "created",
    definition: buildDecisionModelDefinition(input.content, latest.version + 1),
  };
}

const INPUT_TICKET_KEYS = ["ref", "title", "body", "labels"] as const;
const INPUT_RUN_KEYS = [
  "id",
  "task",
  "status",
  "priority",
  "modelTier",
  "requirements",
  "baseRef",
  "baseCommit",
] as const;
const INPUT_PROJECT_KEYS = [
  "id",
  "name",
  "baseBranch",
  "autonomy",
  "allowedModels",
  "maxAttempts",
] as const;
const INPUT_TOP_LEVEL_KEYS = [
  "version",
  "kind",
  "ticket",
  "run",
  "project",
] as const;
const INPUT_REQUIREMENT_KEYS = ["diskMb", "memoryMb", "cpuCores"] as const;

function sanitizeStringList(
  value: unknown,
  knownSecrets: readonly (string | null | undefined)[],
  options: { maxItemLength: number; maxItems: number },
): string[] {
  if (!Array.isArray(value)) return [];
  const result = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const sanitized = redactAndTrimText(entry, knownSecrets, options.maxItemLength);
    if (sanitized) result.add(sanitized);
    if (result.size >= options.maxItems) break;
  }
  return [...result].sort();
}

function numberOrNull(value: unknown, options: { integer: boolean; min: number }): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (options.integer && !Number.isInteger(value)) return null;
  if (value < options.min) return null;
  return value;
}

function sanitizeRequirements(
  value: unknown,
): DecisionModelRequirementsFacts {
  if (!isRecord(value)) {
    throw new DecisionModelContractError(
      "invalid-input",
      "decision input run.requirements is required",
    );
  }
  const diskMb = value.diskMb;
  const memoryMb = value.memoryMb;
  const cpuCores = value.cpuCores;
  if (
    typeof diskMb !== "number" ||
    !Number.isFinite(diskMb) ||
    typeof memoryMb !== "number" ||
    !Number.isFinite(memoryMb) ||
    typeof cpuCores !== "number" ||
    !Number.isFinite(cpuCores)
  ) {
    throw new DecisionModelContractError(
      "invalid-input",
      "decision input run.requirements requires finite diskMb, memoryMb and cpuCores",
    );
  }
  return { diskMb, memoryMb, cpuCores };
}

export function sanitizeDecisionModelInput(
  raw: unknown,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): DecisionModelInput {
  if (!isRecord(raw)) {
    throw new DecisionModelContractError(
      "invalid-input",
      "decision input must be an object",
    );
  }
  const knownSecrets = options.knownSecrets ?? [];
  const ticketRaw = raw.ticket;
  if (!isRecord(ticketRaw)) {
    throw new DecisionModelContractError(
      "missing-field",
      "decision input requires ticket facts",
    );
  }
  const rawRef =
    typeof ticketRaw.ref === "string"
      ? ticketRaw.ref
      : typeof ticketRaw.ticketRef === "string"
        ? ticketRaw.ticketRef
        : "";
  const ref = redactAndTrimText(rawRef, knownSecrets, 200);
  const rawTitle =
    typeof ticketRaw.title === "string" ? ticketRaw.title : "";
  const title = redactAndTrimText(
    rawTitle,
    knownSecrets,
    DECISION_MODEL_MAX_TITLE_LENGTH,
  );
  if (!ref || !title) {
    throw new DecisionModelContractError(
      "missing-field",
      "decision input requires ticket.ref and ticket.title",
    );
  }
  const rawBody =
    typeof ticketRaw.body === "string"
      ? redactAndTrimText(
          ticketRaw.body,
          knownSecrets,
          DECISION_MODEL_MAX_BODY_LENGTH,
        )
      : null;

  const runRaw = raw.run;
  if (!isRecord(runRaw)) {
    throw new DecisionModelContractError(
      "missing-field",
      "decision input requires run facts",
    );
  }
  const runId =
    typeof runRaw.id === "string"
      ? redactAndTrimText(runRaw.id, knownSecrets, 200)
      : "";
  if (!runId) {
    throw new DecisionModelContractError(
      "missing-field",
      "decision input requires run.id",
    );
  }
  const task =
    typeof runRaw.task === "string" &&
    (TASK_KINDS as readonly string[]).includes(runRaw.task)
      ? (runRaw.task as TaskKind)
      : null;
  if (!task) {
    throw new DecisionModelContractError(
      "invalid-input",
      "decision input run.task is invalid",
    );
  }
  const status =
    typeof runRaw.status === "string" &&
    (RUN_STATUSES as readonly string[]).includes(runRaw.status)
      ? (runRaw.status as RunStatus)
      : null;
  if (!status) {
    throw new DecisionModelContractError(
      "invalid-input",
      "decision input run.status is invalid",
    );
  }
  const priority =
    typeof runRaw.priority === "number" &&
    Number.isFinite(runRaw.priority) &&
    Number.isInteger(runRaw.priority)
      ? runRaw.priority
      : runRaw.priority === undefined
        ? 50
        : null;
  if (priority === null) {
    throw new DecisionModelContractError(
      "invalid-input",
      "decision input run.priority must be an integer",
    );
  }
  const modelTier =
    typeof runRaw.modelTier === "string" &&
    (DECISION_MODEL_TIERS as readonly string[]).includes(runRaw.modelTier)
      ? (runRaw.modelTier as DecisionModelTier)
      : runRaw.modelTier === undefined
        ? "standard"
        : null;
  if (!modelTier) {
    throw new DecisionModelContractError(
      "invalid-input",
      "decision input run.modelTier is invalid",
    );
  }
  const requirements = sanitizeRequirements(runRaw.requirements);
  const baseRef =
    typeof runRaw.baseRef === "string"
      ? redactAndTrimText(runRaw.baseRef, knownSecrets, 300) || null
      : null;
  const baseCommit =
    typeof runRaw.baseCommit === "string"
      ? redactAndTrimText(runRaw.baseCommit, knownSecrets, 100) || null
      : null;

  const projectRaw = raw.project;
  if (!isRecord(projectRaw)) {
    throw new DecisionModelContractError(
      "missing-field",
      "decision input requires project facts",
    );
  }
  const projectId =
    typeof projectRaw.id === "string"
      ? redactAndTrimText(projectRaw.id, knownSecrets, 200)
      : "";
  const projectName =
    typeof projectRaw.name === "string"
      ? redactAndTrimText(projectRaw.name, knownSecrets, 200)
      : "";
  const baseBranch =
    typeof projectRaw.baseBranch === "string"
      ? redactAndTrimText(projectRaw.baseBranch, knownSecrets, 200)
      : "";
  if (!projectId || !projectName || !baseBranch) {
    throw new DecisionModelContractError(
      "missing-field",
      "decision input requires project.id, project.name and project.baseBranch",
    );
  }
  const policy = isRecord(projectRaw.policy) ? projectRaw.policy : {};
  const autonomy = numberOrNull(
    policy.autonomy ?? projectRaw.autonomy,
    { integer: true, min: 0 },
  );
  const maxAttempts = numberOrNull(
    policy.maxAttempts ?? projectRaw.maxAttempts,
    { integer: true, min: 1 },
  );
  const allowedModels = sanitizeStringList(
    policy.allowedModels ?? projectRaw.allowedModels,
    knownSecrets,
    { maxItemLength: 200, maxItems: 64 },
  );

  return {
    version: DECISION_MODEL_INPUT_VERSION,
    kind: DECISION_MODEL_INPUT_KIND,
    ticket: {
      ref,
      title,
      body: rawBody || null,
      labels: sanitizeStringList(ticketRaw.labels, knownSecrets, {
        maxItemLength: 100,
        maxItems: 64,
      }),
    },
    run: {
      id: runId,
      task,
      status,
      priority,
      modelTier,
      requirements,
      baseRef,
      baseCommit,
    },
    project: {
      id: projectId,
      name: projectName,
      baseBranch,
      autonomy,
      allowedModels,
      maxAttempts,
    },
  };
}

class InputCollector {
  reasons = new Set<DecisionModelInputRejectionReason>();
  errors: string[] = [];

  add(reason: DecisionModelInputRejectionReason, error: string): void {
    this.reasons.add(reason);
    this.errors.push(error);
  }
}

function scanInputForbidden(
  value: unknown,
  path: string,
  collector: InputCollector,
  options: {
    knownSecrets?: readonly (string | null | undefined)[];
    seen?: WeakSet<object>;
  } = {},
): void {
  const seen = options.seen ?? new WeakSet<object>();
  if (typeof value === "string") {
    if (containsSensitiveText(value, options.knownSecrets ?? []))
      collector.add(
        "forbidden-content",
        `sensitive content is not allowed at ${path}`,
      );
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      scanInputForbidden(entry, `${path}[${index}]`, collector, {
        ...options,
        seen,
      }),
    );
    return;
  }
  if (!isRecord(value)) return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (DECISION_FORBIDDEN_KEYS.has(normalizeKey(key))) {
      collector.add("forbidden-content", `forbidden key at ${path}.${key}`);
      continue;
    }
    scanInputForbidden(child, `${path}.${key}`, collector, {
      ...options,
      seen,
    });
  }
}

function checkObjectKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  collector: InputCollector,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (allowedSet.has(key)) continue;
    if (DECISION_FORBIDDEN_KEYS.has(normalizeKey(key))) {
      collector.add("forbidden-content", `forbidden key at ${path}.${key}`);
    } else {
      collector.add("invalid-input", `unexpected key at ${path}.${key}`);
    }
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function validateDecisionModelInput(
  raw: unknown,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): DecisionModelInputValidation {
  const collector = new InputCollector();
  if (!isRecord(raw)) {
    collector.add("invalid-input", "decision input must be an object");
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  checkObjectKeys(raw, INPUT_TOP_LEVEL_KEYS, "$", collector);
  scanInputForbidden(raw, "$", collector, options);
  if (raw.version !== DECISION_MODEL_INPUT_VERSION) {
    collector.add(
      "invalid-input",
      "$.version must be decision input version 1",
    );
  }
  if (raw.kind !== DECISION_MODEL_INPUT_KIND) {
    collector.add("invalid-input", "$.kind must be decision-input");
  }

  const ticket = raw.ticket;
  if (!isRecord(ticket)) {
    collector.add("missing-field", "$.ticket must be an object");
  } else {
    checkObjectKeys(ticket, INPUT_TICKET_KEYS, "$.ticket", collector);
    if (!isNonEmptyString(ticket.ref))
      collector.add("missing-field", "$.ticket.ref is required");
    if (!isNonEmptyString(ticket.title))
      collector.add("missing-field", "$.ticket.title is required");
    if (
      ticket.body !== null &&
      (typeof ticket.body !== "string" ||
        ticket.body.length > DECISION_MODEL_MAX_BODY_LENGTH)
    ) {
      collector.add(
        "invalid-input",
        `$.ticket.body must be null or at most ${DECISION_MODEL_MAX_BODY_LENGTH} characters`,
      );
    }
    if (
      !Array.isArray(ticket.labels) ||
      ticket.labels.some((entry) => !isNonEmptyString(entry))
    ) {
      collector.add("invalid-input", "$.ticket.labels must be a string array");
    }
  }

  const run = raw.run;
  if (!isRecord(run)) {
    collector.add("missing-field", "$.run must be an object");
  } else {
    checkObjectKeys(run, INPUT_RUN_KEYS, "$.run", collector);
    if (!isNonEmptyString(run.id))
      collector.add("missing-field", "$.run.id is required");
    if (
      typeof run.task !== "string" ||
      !(TASK_KINDS as readonly string[]).includes(run.task)
    ) {
      collector.add("invalid-input", "$.run.task is invalid");
    }
    if (
      typeof run.status !== "string" ||
      !(RUN_STATUSES as readonly string[]).includes(run.status)
    ) {
      collector.add("invalid-input", "$.run.status is invalid");
    }
    if (
      typeof run.priority !== "number" ||
      !Number.isFinite(run.priority) ||
      !Number.isInteger(run.priority)
    ) {
      collector.add("invalid-input", "$.run.priority must be an integer");
    }
    if (
      typeof run.modelTier !== "string" ||
      !(DECISION_MODEL_TIERS as readonly string[]).includes(run.modelTier)
    ) {
      collector.add("invalid-input", "$.run.modelTier is invalid");
    }
    if (!isRecord(run.requirements)) {
      collector.add("missing-field", "$.run.requirements must be an object");
    } else {
      checkObjectKeys(
        run.requirements,
        INPUT_REQUIREMENT_KEYS,
        "$.run.requirements",
        collector,
      );
      for (const key of INPUT_REQUIREMENT_KEYS) {
        const value = run.requirements[key];
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
          collector.add(
            "invalid-input",
            `$.run.requirements.${key} must be a non-negative finite number`,
          );
        }
      }
    }
    if (
      run.baseRef !== null &&
      (!isNonEmptyString(run.baseRef) || run.baseRef.length > 300)
    ) {
      collector.add(
        "invalid-input",
        "$.run.baseRef must be null or a non-empty string",
      );
    }
    if (
      run.baseCommit !== null &&
      (typeof run.baseCommit !== "string" ||
        !/^[a-f0-9]{40}$/.test(run.baseCommit))
    ) {
      collector.add(
        "invalid-input",
        "$.run.baseCommit must be null or a 40-character hex commit",
      );
    }
  }

  const project = raw.project;
  if (!isRecord(project)) {
    collector.add("missing-field", "$.project must be an object");
  } else {
    checkObjectKeys(project, INPUT_PROJECT_KEYS, "$.project", collector);
    if (!isNonEmptyString(project.id))
      collector.add("missing-field", "$.project.id is required");
    if (!isNonEmptyString(project.name))
      collector.add("missing-field", "$.project.name is required");
    if (!isNonEmptyString(project.baseBranch))
      collector.add("missing-field", "$.project.baseBranch is required");
    if (
      project.autonomy !== null &&
      (typeof project.autonomy !== "number" ||
        !Number.isSafeInteger(project.autonomy) ||
        project.autonomy < 0)
    ) {
      collector.add(
        "invalid-input",
        "$.project.autonomy must be null or a non-negative integer",
      );
    }
    if (
      !Array.isArray(project.allowedModels) ||
      project.allowedModels.some((entry) => !isNonEmptyString(entry))
    ) {
      collector.add(
        "invalid-input",
        "$.project.allowedModels must be a string array",
      );
    }
    if (
      project.maxAttempts !== null &&
      (typeof project.maxAttempts !== "number" ||
        !Number.isSafeInteger(project.maxAttempts) ||
        project.maxAttempts < 1)
    ) {
      collector.add(
        "invalid-input",
        "$.project.maxAttempts must be null or a positive integer",
      );
    }
  }

  if (collector.errors.length) {
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  return { ok: true, input: raw as unknown as DecisionModelInput };
}

function canonicalJsonValue(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJsonValue(entry)).join(",")}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJsonValue(value[key])}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function decisionModelInputChecksum(input: DecisionModelInput): string {
  return createHash("sha256")
    .update(canonicalJsonValue(input), "utf8")
    .digest("hex");
}

export const DECISION_MODEL_OUTPUT_REJECTION_REASONS = [
  "invalid-output",
  "missing-field",
  "ambiguous",
  "definition-mismatch",
  "version-mismatch",
  "hash-mismatch",
  "unknown-alternative",
  "invalid-confidence",
  "invalid-justification",
  "threshold-violated",
  "invalid-model",
  "forbidden-content",
  "timeout",
  "unavailable",
  "api-error",
  "invalid-response",
] as const;
export type DecisionModelOutputRejectionReason =
  (typeof DECISION_MODEL_OUTPUT_REJECTION_REASONS)[number];

export const DECISION_MODEL_ADAPTER_FAILURE_REASONS = [
  "timeout",
  "unavailable",
  "api-error",
  "invalid-response",
] as const;
export type DecisionModelAdapterFailureReason =
  (typeof DECISION_MODEL_ADAPTER_FAILURE_REASONS)[number];

export const DECISION_ACTIVATION_FAILURE_REASONS = [
  "outside-policy",
  "activation-mismatch",
  "deterministic-precedence",
] as const;
export type DecisionActivationFailureReason =
  (typeof DECISION_ACTIVATION_FAILURE_REASONS)[number];

export const DECISION_MODEL_FAILURE_REASONS = [
  ...DECISION_MODEL_ADAPTER_FAILURE_REASONS,
  ...DECISION_ACTIVATION_FAILURE_REASONS,
] as const;
export type DecisionModelFailureReason =
  (typeof DECISION_MODEL_FAILURE_REASONS)[number];

export interface DecisionModelFailure {
  reason: DecisionModelFailureReason;
  retryable: boolean;
  status: number | null;
  message: string;
  outputReasons: DecisionModelOutputRejectionReason[];
}

export interface DecisionModelAdapterErrorInit {
  reason: DecisionModelAdapterFailureReason;
  message: string;
  status?: number | null;
  retryable?: boolean;
  outputReasons?: DecisionModelOutputRejectionReason[];
}

export class DecisionModelAdapterError extends Error {
  readonly reason: DecisionModelAdapterFailureReason;
  readonly status: number | null;
  readonly retryable: boolean;
  readonly outputReasons: DecisionModelOutputRejectionReason[];

  constructor(init: DecisionModelAdapterErrorInit) {
    super(init.message);
    this.name = "DecisionModelAdapterError";
    this.reason = init.reason;
    this.status = init.status ?? null;
    this.retryable =
      init.retryable ??
      (init.reason === "timeout" ||
        init.reason === "unavailable" ||
        (init.reason === "api-error" &&
          init.status !== undefined &&
          init.status !== null &&
          (init.status === 429 || init.status >= 500)));
    this.outputReasons = [...(init.outputReasons ?? [])];
  }
}

export interface DecisionModelReference {
  id: string;
  version: string;
}

export interface DecisionModelCost {
  amount: number;
  currency: string;
}

export function normalizeDecisionModelCost(raw: unknown): DecisionModelCost | null {
  if (!isRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.some((key) => key !== "amount" && key !== "currency")) return null;
  const amount = raw.amount;
  const currency = raw.currency;
  if (
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    amount < 0
  ) {
    return null;
  }
  if (
    typeof currency !== "string" ||
    !/^[A-Za-z][A-Za-z0-9_-]{0,15}$/.test(currency.trim())
  ) {
    return null;
  }
  return { amount, currency: currency.trim().toUpperCase() };
}

export interface DecisionModelRecommendation {
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  model: DecisionModelReference;
  recommendedAlternative: string;
  alternativeLabel: string;
  confidence: number;
  justification: string;
  advisoryOnly: true;
  authorizesEffect: false;
}

export type DecisionModelOutputValidation =
  | { ok: true; recommendation: DecisionModelRecommendation }
  | {
      ok: false;
      reasons: DecisionModelOutputRejectionReason[];
      errors: string[];
    };

export type DecisionModelEvaluation =
  | { ok: true; recommendation: DecisionModelRecommendation }
  | {
      ok: false;
      reasons: DecisionModelOutputRejectionReason[];
      errors: string[];
      failure: DecisionModelFailure;
    };

const OUTPUT_KEYS = [
  "definitionId",
  "definitionVersion",
  "definitionHash",
  "model",
  "recommendedAlternative",
  "confidence",
  "justification",
] as const;
const OUTPUT_AMBIGUOUS_KEYS = new Set([
  "recommendations",
  "recommendedAlternatives",
  "answers",
]);

class OutputCollector {
  reasons = new Set<DecisionModelOutputRejectionReason>();
  errors: string[] = [];

  add(reason: DecisionModelOutputRejectionReason, error: string): void {
    this.reasons.add(reason);
    this.errors.push(error);
  }
}

function scanOutputForbidden(
  value: unknown,
  path: string,
  collector: OutputCollector,
  knownSecrets: readonly (string | null | undefined)[] = [],
  seen = new WeakSet<object>(),
): void {
  if (typeof value === "string") {
    if (containsSensitiveText(value, knownSecrets))
      collector.add(
        "forbidden-content",
        `sensitive content is not allowed at ${path}`,
      );
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      scanOutputForbidden(
        entry,
        `${path}[${index}]`,
        collector,
        knownSecrets,
        seen,
      ),
    );
    return;
  }
  if (!isRecord(value)) return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (DECISION_FORBIDDEN_KEYS.has(normalizeKey(key))) {
      collector.add("forbidden-content", `forbidden key at ${path}.${key}`);
      continue;
    }
    scanOutputForbidden(child, `${path}.${key}`, collector, knownSecrets, seen);
  }
}

function thresholdHolds(
  confidence: number,
  operator: DecisionThresholdOperator,
  value: number,
): boolean {
  switch (operator) {
    case ">=":
      return confidence >= value;
    case ">":
      return confidence > value;
    case "<=":
      return confidence <= value;
    case "<":
      return confidence < value;
    case "==":
      return confidence === value;
  }
}

export function validateDecisionModelOutput(
  raw: unknown,
  definition: DecisionModelDefinition,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): DecisionModelOutputValidation {
  const collector = new OutputCollector();
  if (!isRecord(raw)) {
    collector.add("invalid-output", "decision model output must be an object");
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  scanOutputForbidden(raw, "$", collector, options.knownSecrets ?? []);
  const allowed = new Set<string>(OUTPUT_KEYS);
  for (const key of Object.keys(raw)) {
    if (allowed.has(key)) continue;
    if (DECISION_FORBIDDEN_KEYS.has(normalizeKey(key))) {
      collector.add("forbidden-content", `forbidden key at $.${key}`);
    } else if (OUTPUT_AMBIGUOUS_KEYS.has(key)) {
      collector.add("ambiguous", `ambiguous multiple-answer field at $.${key}`);
    } else {
      collector.add("invalid-output", `unexpected key at $.${key}`);
    }
  }

  const has = (key: string) =>
    Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined;
  for (const key of OUTPUT_KEYS) {
    if (!has(key) || raw[key] === null) {
      collector.add("missing-field", `$.${key} is required`);
    }
  }

  if (has("definitionId") && raw.definitionId !== null) {
    if (typeof raw.definitionId !== "string" || !raw.definitionId.trim()) {
      collector.add("invalid-output", "$.definitionId must be a non-empty string");
    } else if (raw.definitionId.trim() !== definition.id) {
      collector.add(
        "definition-mismatch",
        "$.definitionId does not match the definition used",
      );
    }
  }
  if (has("definitionVersion") && raw.definitionVersion !== null) {
    if (
      typeof raw.definitionVersion !== "number" ||
      !Number.isSafeInteger(raw.definitionVersion) ||
      raw.definitionVersion < 1
    ) {
      collector.add(
        "invalid-output",
        "$.definitionVersion must be a positive integer",
      );
    } else if (raw.definitionVersion !== definition.version) {
      collector.add(
        "version-mismatch",
        "$.definitionVersion does not match the definition used",
      );
    }
  }
  if (has("definitionHash") && raw.definitionHash !== null) {
    if (
      typeof raw.definitionHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(raw.definitionHash)
    ) {
      collector.add("hash-mismatch", "$.definitionHash must be a sha256 digest");
    } else if (raw.definitionHash !== definition.hash) {
      collector.add(
        "hash-mismatch",
        "$.definitionHash does not match the definition used",
      );
    }
  }

  let model: DecisionModelReference | null = null;
  if (has("model") && raw.model !== null) {
    if (!isRecord(raw.model)) {
      collector.add("invalid-model", "$.model must be an object");
    } else {
      const modelKeys = Object.keys(raw.model);
      if (
        modelKeys.some((key) => !["id", "version"].includes(key)) ||
        typeof raw.model.id !== "string" ||
        !DECISION_IDENTIFIER_PATTERN.test(raw.model.id) ||
        typeof raw.model.version !== "string" ||
        !DECISION_IDENTIFIER_PATTERN.test(raw.model.version)
      ) {
        collector.add(
          "invalid-model",
          "$.model requires valid id and version strings",
        );
      } else {
        model = { id: raw.model.id, version: raw.model.version };
      }
    }
  }

  let recommendedAlternative: string | null = null;
  let alternativeLabel: string | null = null;
  if (has("recommendedAlternative") && raw.recommendedAlternative !== null) {
    if (Array.isArray(raw.recommendedAlternative)) {
      collector.add(
        "ambiguous",
        "$.recommendedAlternative must be a single alternative",
      );
    } else if (
      typeof raw.recommendedAlternative !== "string" ||
      !raw.recommendedAlternative.trim()
    ) {
      collector.add(
        "invalid-output",
        "$.recommendedAlternative must be a non-empty string",
      );
    } else {
      const alternativeId = raw.recommendedAlternative.trim();
      const alternative = definition.alternatives.find(
        (entry) => entry.id === alternativeId,
      );
      if (!alternative) {
        collector.add(
          "unknown-alternative",
          "$.recommendedAlternative is not part of the definition",
        );
      } else {
        recommendedAlternative = alternative.id;
        alternativeLabel = alternative.label;
      }
    }
  }

  let confidence: number | null = null;
  if (has("confidence") && raw.confidence !== null) {
    if (
      typeof raw.confidence !== "number" ||
      !Number.isFinite(raw.confidence) ||
      raw.confidence < 0 ||
      raw.confidence > 1
    ) {
      collector.add(
        "invalid-confidence",
        "$.confidence must be a finite number between 0 and 1",
      );
    } else {
      confidence = raw.confidence;
      for (const threshold of definition.thresholds) {
        if (threshold.metric !== "confidence") continue;
        if (!thresholdHolds(confidence, threshold.operator, threshold.value)) {
          collector.add(
            "threshold-violated",
            `$.confidence violates threshold ${threshold.id}`,
          );
        }
      }
    }
  }

  let justification: string | null = null;
  if (has("justification") && raw.justification !== null) {
    if (typeof raw.justification !== "string") {
      collector.add("invalid-justification", "$.justification must be a string");
    } else {
      const trimmed = raw.justification.trim();
      if (!trimmed) {
        collector.add(
          "invalid-justification",
          "$.justification must not be empty",
        );
      } else if (trimmed.length > DECISION_MODEL_MAX_JUSTIFICATION_LENGTH) {
        collector.add(
          "invalid-justification",
          `$.justification must be at most ${DECISION_MODEL_MAX_JUSTIFICATION_LENGTH} characters`,
        );
      } else {
        justification = trimmed;
      }
    }
  }

  if (collector.errors.length) {
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  const definitionId = (raw.definitionId as string).trim();
  const definitionVersion = raw.definitionVersion as number;
  const definitionHash = raw.definitionHash as string;
  return {
    ok: true,
    recommendation: {
      definitionId,
      definitionVersion,
      definitionHash,
      model: model as DecisionModelReference,
      recommendedAlternative: recommendedAlternative as string,
      alternativeLabel: alternativeLabel as string,
      confidence: confidence as number,
      justification: justification as string,
      advisoryOnly: true,
      authorizesEffect: false,
    },
  };
}

export const FIXTURE_DECISION_MODEL: DecisionModelReference = {
  id: "fixture-decision-model",
  version: "1.0.0",
};

export interface DecisionModelRequest {
  definition: DecisionModelDefinition;
  input: DecisionModelInput;
}

export interface DecisionModelAdapter {
  readonly model: DecisionModelReference;
  readonly cost?: DecisionModelCost | null;
  /** Optional cost in USD for one recommendation call, used by evaluations. */
  readonly costPerCallUsd?: number;
  recommend(request: DecisionModelRequest): Promise<unknown> | unknown;
}

export interface FixtureDecisionSelection {
  recommendedAlternative: string;
  confidence: number;
  justification: string;
}

export interface FixtureDecisionModelAdapterOptions {
  model?: DecisionModelReference;
  cost?: DecisionModelCost | null;
  costPerCallUsd?: number;
  select: (
    request: DecisionModelRequest,
  ) => FixtureDecisionSelection | Promise<FixtureDecisionSelection>;
}

export function createFixtureDecisionModelAdapter(
  options: FixtureDecisionModelAdapterOptions,
): DecisionModelAdapter {
  if (
    options.costPerCallUsd !== undefined &&
    (typeof options.costPerCallUsd !== "number" ||
      !Number.isFinite(options.costPerCallUsd) ||
      options.costPerCallUsd < 0)
  ) {
    throw new Error(
      "fixture decision model adapter costPerCallUsd must be a non-negative finite number",
    );
  }
  const model = options.model
    ? { ...options.model }
    : { ...FIXTURE_DECISION_MODEL };
  const cost = normalizeDecisionModelCost(options.cost);
  return {
    model,
    ...(cost ? { cost } : {}),
    ...(options.costPerCallUsd !== undefined
      ? { costPerCallUsd: options.costPerCallUsd }
      : {}),
    async recommend(request: DecisionModelRequest): Promise<unknown> {
      const selection = await options.select(request);
      return {
        definitionId: request.definition.id,
        definitionVersion: request.definition.version,
        definitionHash: request.definition.hash,
        model: { ...model },
        recommendedAlternative: selection.recommendedAlternative,
        confidence: selection.confidence,
        justification: selection.justification,
      };
    },
  };
}

export function prepareDecisionModelRequest(
  rawInput: unknown,
  definition: DecisionModelDefinition,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): DecisionModelRequest {
  const definitionValidation = validateDecisionModelDefinition(definition);
  if (!definitionValidation.ok) {
    throw new DecisionModelContractError(
      "invalid-definition",
      `decision model definition is invalid: ${definitionValidation.errors.join("; ")}`,
      definitionValidation.errors,
    );
  }
  const sanitized = sanitizeDecisionModelInput(rawInput, options);
  const inputValidation = validateDecisionModelInput(sanitized, options);
  if (!inputValidation.ok) {
    throw new DecisionModelContractError(
      inputValidation.reasons[0] ?? "invalid-input",
      `decision model input is invalid: ${inputValidation.errors.join("; ")}`,
      inputValidation.errors,
    );
  }
  return {
    definition: definitionValidation.definition,
    input: inputValidation.input,
  };
}

function evaluationFailure(
  failure: Omit<DecisionModelFailure, "outputReasons" | "reason"> & {
    reason: DecisionModelAdapterFailureReason;
    outputReasons?: DecisionModelOutputRejectionReason[];
  },
): DecisionModelEvaluation {
  const outputReasons = failure.outputReasons ?? [];
  return {
    ok: false,
    reasons: outputReasons.length ? outputReasons : [failure.reason],
    errors: [failure.message],
    failure: { ...failure, outputReasons },
  };
}

export async function evaluateDecisionModel(
  adapter: DecisionModelAdapter,
  input: {
    definition: DecisionModelDefinition;
    input: unknown;
  },
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): Promise<DecisionModelEvaluation> {
  const request = prepareDecisionModelRequest(
    input.input,
    input.definition,
    options,
  );
  let raw: unknown;
  try {
    raw = await adapter.recommend(request);
  } catch (error) {
    if (error instanceof DecisionModelAdapterError) {
      const message =
        redactSensitiveText(error.message, options.knownSecrets ?? []).trim() ||
        `decision model adapter failed (${error.reason})`;
      return evaluationFailure({
        reason: error.reason,
        retryable: error.retryable,
        status: error.status,
        message,
        outputReasons: error.outputReasons,
      });
    }
    return evaluationFailure({
      reason: "api-error",
      retryable: false,
      status: null,
      message: "decision model adapter failed",
    });
  }
  const validation = validateDecisionModelOutput(
    raw,
    request.definition,
    { knownSecrets: options.knownSecrets },
  );
  if (!validation.ok) {
    return evaluationFailure({
      reason: "invalid-response",
      retryable: false,
      status: null,
      message: "decision model output is invalid",
      outputReasons: validation.reasons,
    });
  }
  const recommendation = validation.recommendation;
  if (
    recommendation.model.id !== adapter.model?.id ||
    recommendation.model.version !== adapter.model?.version
  ) {
    return evaluationFailure({
      reason: "invalid-response",
      retryable: false,
      status: null,
      message: "decision model output does not match the adapter model identity",
      outputReasons: ["invalid-model"],
    });
  }
  return validation;
}
