import { createHash } from "node:crypto";
import {
  DECISION_IDENTIFIER_PATTERN,
  DECISION_MODEL_MAX_BODY_LENGTH,
  DECISION_MODEL_MAX_TITLE_LENGTH,
  DECISION_MODEL_TIERS,
  DecisionModelContractError,
  decisionModelInputChecksum,
  evaluateDecisionModel,
  sanitizeDecisionModelInput,
  validateDecisionModelDefinition,
  validateDecisionModelInput,
  type DecisionModelAdapter,
  type DecisionModelDefinition,
  type DecisionModelFailure,
  type DecisionModelInput,
  type DecisionModelReference,
  type DecisionModelTier,
} from "./decision-models";
import {
  FAILURE_CAUSES,
  FAILURE_CATEGORIES,
  failureClassificationFromResult,
  type FailureCategory,
  type FailureCause,
} from "./failures";
import { containsSensitiveText, redactSensitiveText } from "./redaction";
import { compareCodePoints, isRecord } from "./decision-helpers";
import {
  RUN_STATUSES,
  TASK_KINDS,
  TERMINAL_RUN_STATUSES,
  type RunStatus,
  type TaskKind,
} from "./types";

export const HISTORICAL_CASE_SET_MAX_CASES = 500;

export const HISTORICAL_CASE_SET_REJECTION_REASONS = [
  "invalid-case-set",
  "missing-field",
  "duplicate-id",
  "invalid-case",
  "forbidden-content",
  "hash-mismatch",
  "version-invalid",
] as const;
export type HistoricalCaseSetRejectionReason =
  (typeof HISTORICAL_CASE_SET_REJECTION_REASONS)[number];

export interface HistoricalCaseOutcome {
  status: RunStatus;
  success: boolean;
  effectiveModelTier: DecisionModelTier;
  task: TaskKind;
  failureCategory: FailureCategory | null;
  failureCause: FailureCause | null;
  functionalRegression: boolean | null;
}

export interface HistoricalCase {
  caseId: string;
  runId: string;
  input: DecisionModelInput;
  inputChecksum: string;
  outcome: HistoricalCaseOutcome;
}

export interface HistoricalCaseSetContent {
  id: string;
  title: string;
  description: string | null;
  cases: HistoricalCase[];
}

export interface HistoricalCaseSet extends HistoricalCaseSetContent {
  version: number;
  hash: string;
}

export type HistoricalCaseSetContentValidation =
  | { ok: true; content: HistoricalCaseSetContent }
  | {
      ok: false;
      reasons: HistoricalCaseSetRejectionReason[];
      errors: string[];
    };

export type HistoricalCaseSetValidation =
  | { ok: true; caseSet: HistoricalCaseSet }
  | {
      ok: false;
      reasons: HistoricalCaseSetRejectionReason[];
      errors: string[];
    };

export type HistoricalCaseSetVersionPlan =
  | { ok: true; action: "created" | "existing"; caseSet: HistoricalCaseSet }
  | {
      ok: false;
      reason: "version-conflict" | "invalid-version";
      error: string;
    };

export interface HistoricalRunSource {
  run: {
    id: string;
    projectId?: string;
    task: string;
    ticketRef: string;
    prompt?: string | null;
    status: string;
    priority?: number;
    modelTier?: string;
    requirements?: unknown;
    result?: unknown;
    baseRef?: string | null;
    baseCommit?: string | null;
    baseSnapshot?: {
      ref?: unknown;
      commit?: unknown;
    } | null;
    projectSnapshot?: {
      name?: unknown;
      baseBranch?: unknown;
      policy?: unknown;
    } | null;
  };
  project?: {
    id?: unknown;
    name?: unknown;
    baseBranch?: unknown;
    policy?: unknown;
  } | null;
  labels?: unknown;
}

export interface HistoricalCaseEvaluationResult {
  caseId: string;
  runId: string;
  inputChecksum: string;
  outcome: HistoricalCaseOutcome;
  outcomeAlternative: string | null;
  status: "recommended" | "failed";
  recommendedAlternative: string | null;
  alternativeLabel: string | null;
  confidence: number | null;
  justification: string | null;
  agreed: boolean | null;
  failure: DecisionModelFailure | null;
  latencyMs: number;
  costUsd: number | null;
}

export interface DecisionEvaluationAgreementSummary {
  comparableCases: number;
  agreedCases: number;
  agreementRate: number | null;
}

export interface DecisionEvaluationLatencySummary {
  totalMs: number;
  averageMs: number;
  maxMs: number;
}

export interface DecisionEvaluationCostSummary {
  currency: "USD";
  measuredCases: number;
  totalUsd: number | null;
  averageUsd: number | null;
}

export interface DecisionEvaluationSummary {
  totalCases: number;
  recommendedCases: number;
  failedCases: number;
  failuresByReason: Record<string, number>;
  agreement: DecisionEvaluationAgreementSummary;
  latency: DecisionEvaluationLatencySummary;
  cost: DecisionEvaluationCostSummary;
}

export interface DecisionEvaluationResult {
  definition: { id: string; version: number; hash: string };
  caseSet: { id: string; version: number; hash: string };
  model: DecisionModelReference;
  cases: HistoricalCaseEvaluationResult[];
  summary: DecisionEvaluationSummary;
  advisoryOnly: true;
  authorizesEffect: false;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function pickRequirements(value: unknown): unknown {
  if (!isRecord(value)) return value;
  return {
    diskMb: value.diskMb,
    memoryMb: value.memoryMb,
    cpuCores: value.cpuCores,
  };
}

function deriveTicketFacts(
  raw: {
    ticketRef: string;
    prompt?: unknown;
    labels?: unknown;
  },
  knownSecrets: readonly (string | null | undefined)[] = [],
): { title: string; body: string | null; labels: string[] } {
  const text =
    typeof raw.prompt === "string"
      ? redactSensitiveText(raw.prompt, knownSecrets)
          .replace(/\r\n/g, "\n")
          .trim()
      : "";
  let title = raw.ticketRef;
  let body: string | null = null;
  if (text) {
    const [firstLine, ...rest] = text.split("\n");
    const first = firstLine?.trim() ?? "";
    if (first) {
      // Derive bounded ticket facts; the full Run prompt is never copied.
      title = first.slice(0, DECISION_MODEL_MAX_TITLE_LENGTH);
      const remaining = rest.join("\n").trim();
      body = remaining
        ? remaining.slice(0, DECISION_MODEL_MAX_BODY_LENGTH)
        : null;
    }
  }
  const labels = Array.isArray(raw.labels)
    ? raw.labels.filter((entry): entry is string => typeof entry === "string")
    : [];
  return { title, body, labels };
}

function deriveBaseFacts(run: HistoricalRunSource["run"]): {
  ref: string | null;
  commit: string | null;
} {
  const result = isRecord(run.result) ? run.result : {};
  const snapshot = isRecord(run.baseSnapshot) ? run.baseSnapshot : null;
  const refValue =
    typeof snapshot?.ref === "string"
      ? snapshot.ref
      : run.baseRef !== undefined && run.baseRef !== null
        ? run.baseRef
        : typeof result.baseRef === "string"
          ? result.baseRef
          : null;
  const ref = isNonEmptyString(refValue) ? refValue.trim() : null;
  const candidateCommit =
    typeof snapshot?.commit === "string"
      ? snapshot.commit
      : run.baseCommit !== undefined && run.baseCommit !== null
        ? run.baseCommit
        : typeof result.baseCommit === "string"
          ? result.baseCommit
          : null;
  const commit =
    typeof candidateCommit === "string" &&
    /^[a-f0-9]{40}$/.test(candidateCommit)
      ? candidateCommit
      : null;
  return { ref, commit };
}

function deriveProjectFacts(
  source: HistoricalRunSource,
): {
  id: string;
  name: string;
  baseBranch: string;
  policy: Record<string, unknown>;
} {
  const run = source.run;
  const project = isRecord(source.project) ? source.project : null;
  const snapshot = isRecord(run.projectSnapshot) ? run.projectSnapshot : null;
  const projectId =
    typeof run.projectId === "string" && run.projectId.trim()
      ? run.projectId.trim()
      : typeof project?.id === "string" && project.id.trim()
        ? project.id.trim()
        : "";
  if (!projectId) {
    throw new DecisionModelContractError(
      "invalid-case",
      "historical case requires run.projectId",
    );
  }
  // Prefer the immutable project snapshot stored with the Run so rebuilding a
  // case after the live project changes keeps the same facts and hash.
  const name =
    typeof snapshot?.name === "string" && snapshot.name.trim()
      ? snapshot.name.trim()
      : typeof project?.name === "string" && project.name.trim()
        ? project.name.trim()
        : projectId;
  const baseBranch =
    typeof snapshot?.baseBranch === "string" && snapshot.baseBranch.trim()
      ? snapshot.baseBranch.trim()
      : typeof project?.baseBranch === "string" && project.baseBranch.trim()
        ? project.baseBranch.trim()
        : "main";
  const policy = isRecord(snapshot?.policy)
    ? snapshot.policy
    : isRecord(project?.policy)
      ? project.policy
      : {};
  return { id: projectId, name, baseBranch, policy };
}

function normalizeOutcome(
  run: HistoricalRunSource["run"],
): HistoricalCaseOutcome {
  if (typeof run.id !== "string" || !run.id.trim()) {
    throw new DecisionModelContractError(
      "missing-field",
      "historical case requires run.id",
    );
  }
  if (
    typeof run.status !== "string" ||
    !(TERMINAL_RUN_STATUSES as readonly string[]).includes(run.status)
  ) {
    throw new DecisionModelContractError(
      "invalid-case",
      "historical case requires a terminal run status",
    );
  }
  const status = run.status as RunStatus;
  if (
    typeof run.task !== "string" ||
    !(TASK_KINDS as readonly string[]).includes(run.task)
  ) {
    throw new DecisionModelContractError(
      "invalid-case",
      "historical case run.task is invalid",
    );
  }
  const task = run.task as TaskKind;
  const modelTier =
    run.modelTier === undefined
      ? "standard"
      : typeof run.modelTier === "string" &&
          (DECISION_MODEL_TIERS as readonly string[]).includes(run.modelTier)
        ? (run.modelTier as DecisionModelTier)
        : null;
  if (!modelTier) {
    throw new DecisionModelContractError(
      "invalid-case",
      "historical case run.modelTier is invalid",
    );
  }
  const failure = failureClassificationFromResult(run.result);
  return {
    status,
    success: status === "succeeded",
    effectiveModelTier: modelTier,
    task,
    failureCategory: failure?.category ?? null,
    failureCause: failure?.cause ?? null,
    functionalRegression: failure?.functionalRegression ?? null,
  };
}

export function buildHistoricalCaseFromRun(
  source: HistoricalRunSource,
  options: {
    knownSecrets?: readonly (string | null | undefined)[];
    caseId?: string;
  } = {},
): HistoricalCase {
  if (!isRecord(source) || !isRecord(source.run)) {
    throw new DecisionModelContractError(
      "invalid-case",
      "historical case source requires a run object",
    );
  }
  const run = source.run;
  if (typeof run.id !== "string" || !run.id.trim()) {
    throw new DecisionModelContractError(
      "missing-field",
      "historical case requires run.id",
    );
  }
  if (typeof run.ticketRef !== "string" || !run.ticketRef.trim()) {
    throw new DecisionModelContractError(
      "missing-field",
      "historical case requires run.ticketRef",
    );
  }
  const outcome = normalizeOutcome(run);
  const project = deriveProjectFacts(source);
  const base = deriveBaseFacts(run);
  const ticket = deriveTicketFacts(
    {
      ticketRef: run.ticketRef,
      prompt: run.prompt,
      labels: source.labels,
    },
    options.knownSecrets ?? [],
  );
  const rawInput = {
    version: 1,
    kind: "decision-input",
    ticket: {
      ref: run.ticketRef,
      title: ticket.title,
      body: ticket.body,
      labels: ticket.labels,
    },
    run: {
      id: run.id,
      task: run.task,
      status: run.status,
      priority: run.priority ?? 50,
      modelTier: run.modelTier ?? "standard",
      requirements: pickRequirements(run.requirements),
      baseRef: base.ref,
      baseCommit: base.commit,
    },
    project: {
      id: project.id,
      name: project.name,
      baseBranch: project.baseBranch,
      policy: project.policy,
    },
  };
  let input: DecisionModelInput;
  try {
    input = sanitizeDecisionModelInput(rawInput, {
      knownSecrets: options.knownSecrets ?? [],
    });
    const validation = validateDecisionModelInput(input);
    if (!validation.ok) {
      throw new DecisionModelContractError(
        validation.reasons[0] ?? "invalid-case",
        `historical case input is invalid: ${validation.errors.join("; ")}`,
        validation.errors,
      );
    }
  } catch (error) {
    if (error instanceof DecisionModelContractError) {
      if (error.reason === "invalid-case") throw error;
      throw new DecisionModelContractError(
        "invalid-case",
        `historical case input is invalid: ${error.message}`,
        error.errors,
      );
    }
    throw error;
  }
  const caseId = options.caseId ?? run.id.trim();
  if (!DECISION_IDENTIFIER_PATTERN.test(caseId)) {
    throw new DecisionModelContractError(
      "invalid-case",
      "historical case id is not a valid identifier",
    );
  }
  const inputChecksum = decisionModelInputChecksum(input);
  return {
    caseId,
    runId: run.id.trim(),
    input,
    inputChecksum,
    outcome,
  };
}

function canonicalInput(input: DecisionModelInput): DecisionModelInput {
  return {
    version: input.version,
    kind: input.kind,
    ticket: {
      ref: input.ticket.ref,
      title: input.ticket.title,
      body: input.ticket.body,
      labels: [...input.ticket.labels],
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
      baseRef: input.run.baseRef,
      baseCommit: input.run.baseCommit,
    },
    project: {
      id: input.project.id,
      name: input.project.name,
      baseBranch: input.project.baseBranch,
      autonomy: input.project.autonomy,
      allowedModels: [...input.project.allowedModels],
      maxAttempts: input.project.maxAttempts,
    },
  };
}

function canonicalOutcome(outcome: HistoricalCaseOutcome): HistoricalCaseOutcome {
  return {
    status: outcome.status,
    success: outcome.success,
    effectiveModelTier: outcome.effectiveModelTier,
    task: outcome.task,
    failureCategory: outcome.failureCategory,
    failureCause: outcome.failureCause,
    functionalRegression: outcome.functionalRegression,
  };
}

function canonicalCase(entry: HistoricalCase): HistoricalCase {
  return {
    caseId: entry.caseId,
    runId: entry.runId,
    input: canonicalInput(entry.input),
    inputChecksum: entry.inputChecksum,
    outcome: canonicalOutcome(entry.outcome),
  };
}

const CASE_CONTENT_KEYS = ["caseId", "runId", "input", "inputChecksum", "outcome"] as const;
const OUTCOME_KEYS = [
  "status",
  "success",
  "effectiveModelTier",
  "task",
  "failureCategory",
  "failureCause",
  "functionalRegression",
] as const;

class CaseSetCollector {
  reasons = new Set<HistoricalCaseSetRejectionReason>();
  errors: string[] = [];

  add(reason: HistoricalCaseSetRejectionReason, error: string): void {
    this.reasons.add(reason);
    this.errors.push(error);
  }
}

function validateOutcome(
  raw: unknown,
  path: string,
  collector: CaseSetCollector,
): HistoricalCaseOutcome | null {
  if (!isRecord(raw)) {
    collector.add("invalid-case", `${path} must be an object`);
    return null;
  }
  for (const key of Object.keys(raw)) {
    if (!(OUTCOME_KEYS as readonly string[]).includes(key)) {
      collector.add("invalid-case", `unexpected key at ${path}.${key}`);
    }
  }
  const status =
    typeof raw.status === "string" &&
    (TERMINAL_RUN_STATUSES as readonly string[]).includes(raw.status)
      ? (raw.status as RunStatus)
      : null;
  if (!status) {
    collector.add(
      "invalid-case",
      `${path}.status must be a terminal run status`,
    );
  }
  const success = raw.success;
  if (typeof success !== "boolean") {
    collector.add("invalid-case", `${path}.success must be a boolean`);
  } else if (status !== null && success !== (status === "succeeded")) {
    collector.add(
      "invalid-case",
      `${path}.success must match whether status is succeeded`,
    );
  }
  const effectiveModelTier =
    typeof raw.effectiveModelTier === "string" &&
    (DECISION_MODEL_TIERS as readonly string[]).includes(raw.effectiveModelTier)
      ? (raw.effectiveModelTier as DecisionModelTier)
      : null;
  if (!effectiveModelTier) {
    collector.add("invalid-case", `${path}.effectiveModelTier is invalid`);
  }
  const task =
    typeof raw.task === "string" &&
    (TASK_KINDS as readonly string[]).includes(raw.task)
      ? (raw.task as TaskKind)
      : null;
  if (!task) {
    collector.add("invalid-case", `${path}.task is invalid`);
  }
  const failureCategory =
    raw.failureCategory === null
      ? null
      : typeof raw.failureCategory === "string" &&
          (FAILURE_CATEGORIES as readonly string[]).includes(raw.failureCategory)
        ? (raw.failureCategory as FailureCategory)
        : undefined;
  if (failureCategory === undefined) {
    collector.add(
      "invalid-case",
      `${path}.failureCategory must be null or a valid failure category`,
    );
  }
  const failureCause =
    raw.failureCause === null
      ? null
      : typeof raw.failureCause === "string" &&
          (FAILURE_CAUSES as readonly string[]).includes(raw.failureCause)
        ? (raw.failureCause as FailureCause)
        : undefined;
  if (failureCause === undefined) {
    collector.add(
      "invalid-case",
      `${path}.failureCause must be null or a valid failure cause`,
    );
  }
  const functionalRegression =
    raw.functionalRegression === null
      ? null
      : typeof raw.functionalRegression === "boolean"
        ? raw.functionalRegression
        : undefined;
  if (functionalRegression === undefined) {
    collector.add(
      "invalid-case",
      `${path}.functionalRegression must be null or a boolean`,
    );
  }
  if (
    !status ||
    typeof success !== "boolean" ||
    !effectiveModelTier ||
    !task ||
    failureCategory === undefined ||
    failureCause === undefined ||
    functionalRegression === undefined
  ) {
    return null;
  }
  return {
    status,
    success,
    effectiveModelTier,
    task,
    failureCategory,
    failureCause,
    functionalRegression,
  };
}

function validateCase(
  raw: unknown,
  path: string,
  collector: CaseSetCollector,
): HistoricalCase | null {
  if (!isRecord(raw)) {
    collector.add("invalid-case", `${path} must be an object`);
    return null;
  }
  for (const key of Object.keys(raw)) {
    if (!(CASE_CONTENT_KEYS as readonly string[]).includes(key)) {
      collector.add("invalid-case", `unexpected key at ${path}.${key}`);
    }
  }
  const caseId =
    typeof raw.caseId === "string" &&
    DECISION_IDENTIFIER_PATTERN.test(raw.caseId)
      ? raw.caseId
      : null;
  if (!caseId) {
    collector.add("invalid-case", `${path}.caseId is invalid`);
  }
  const runId =
    typeof raw.runId === "string" && DECISION_IDENTIFIER_PATTERN.test(raw.runId)
      ? raw.runId
      : null;
  if (!runId) {
    collector.add("invalid-case", `${path}.runId is invalid`);
  }
  const inputValidation = validateDecisionModelInput(raw.input);
  if (!inputValidation.ok) {
    for (const error of inputValidation.errors) {
      collector.add("invalid-case", `${path}.input: ${error}`);
    }
  }
  if (inputValidation.ok && runId && inputValidation.input.run.id !== runId) {
    collector.add(
      "invalid-case",
      `${path}.runId must match input.run.id`,
    );
  }
  const expectedChecksum = inputValidation.ok
    ? decisionModelInputChecksum(inputValidation.input)
    : null;
  if (
    typeof raw.inputChecksum !== "string" ||
    !/^[a-f0-9]{64}$/.test(raw.inputChecksum)
  ) {
    collector.add("invalid-case", `${path}.inputChecksum is invalid`);
  } else if (
    expectedChecksum !== null &&
    raw.inputChecksum !== expectedChecksum
  ) {
    collector.add(
      "invalid-case",
      `${path}.inputChecksum does not match input facts`,
    );
  }
  const outcome = validateOutcome(raw.outcome, `${path}.outcome`, collector);
  if (
    !caseId ||
    !runId ||
    !inputValidation.ok ||
    typeof raw.inputChecksum !== "string" ||
    raw.inputChecksum !== expectedChecksum ||
    !outcome
  ) {
    return null;
  }
  return canonicalCase({
    caseId,
    runId,
    input: inputValidation.input,
    inputChecksum: raw.inputChecksum,
    outcome,
  });
}

function scanValuesForSecrets(
  value: unknown,
  path: string,
  collector: CaseSetCollector,
  knownSecrets: readonly (string | null | undefined)[],
): void {
  if (typeof value === "string") {
    if (containsSensitiveText(value, knownSecrets)) {
      collector.add(
        "forbidden-content",
        `sensitive content is not allowed at ${path}`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      scanValuesForSecrets(
        entry,
        `${path}[${index}]`,
        collector,
        knownSecrets,
      ),
    );
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    scanValuesForSecrets(child, `${path}.${key}`, collector, knownSecrets);
  }
}

export function validateHistoricalCaseSetContent(
  raw: unknown,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): HistoricalCaseSetContentValidation {
  const collector = new CaseSetCollector();
  if (!isRecord(raw)) {
    collector.add("invalid-case-set", "case set must be an object");
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  const allowedKeys = ["id", "title", "description", "cases"];
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.includes(key)) {
      collector.add("invalid-case-set", `unexpected key at $.${key}`);
    }
  }
  scanValuesForSecrets(raw, "$", collector, options.knownSecrets ?? []);
  const id =
    typeof raw.id === "string" && DECISION_IDENTIFIER_PATTERN.test(raw.id.trim())
      ? raw.id.trim()
      : null;
  if (!id) {
    collector.add("invalid-case-set", "$.id is not a valid identifier");
  }
  let title: string | null = null;
  if (raw.title === undefined || raw.title === null) {
    title = id;
  } else if (typeof raw.title !== "string" || !raw.title.trim()) {
    collector.add("missing-field", "$.title must be a non-empty string");
  } else if (raw.title.trim().length > 160) {
    collector.add(
      "invalid-case-set",
      "$.title must be at most 160 characters",
    );
  } else {
    title = raw.title.trim();
  }
  let description: string | null = null;
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== "string") {
      collector.add("invalid-case-set", "$.description must be a string");
    } else if (raw.description.trim().length > 500) {
      collector.add(
        "invalid-case-set",
        "$.description must be at most 500 characters",
      );
    } else {
      description = raw.description.trim() || null;
    }
  }
  const cases: HistoricalCase[] = [];
  if (!Array.isArray(raw.cases)) {
    collector.add(
      raw.cases === undefined ? "missing-field" : "invalid-case-set",
      "$.cases must be a non-empty array",
    );
  } else {
    if (raw.cases.length === 0) {
      collector.add(
        "invalid-case-set",
        "$.cases must contain at least one case",
      );
    }
    if (raw.cases.length > HISTORICAL_CASE_SET_MAX_CASES) {
      collector.add(
        "invalid-case-set",
        `$.cases must contain at most ${HISTORICAL_CASE_SET_MAX_CASES} cases`,
      );
    }
    const seen = new Set<string>();
    raw.cases.forEach((entry, index) => {
      const parsed = validateCase(entry, `$.cases[${index}]`, collector);
      if (!parsed) return;
      if (seen.has(parsed.caseId)) {
        collector.add(
          "duplicate-id",
          `duplicate case id at $.cases[${index}].caseId`,
        );
        return;
      }
      seen.add(parsed.caseId);
      cases.push(parsed);
    });
  }
  if (collector.errors.length || !id || !title || cases.length === 0) {
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  cases.sort((left, right) => compareCodePoints(left.caseId, right.caseId));
  return {
    ok: true,
    content: {
      id,
      title,
      description,
      cases,
    },
  };
}

function canonicalCaseSetPayload(
  content: HistoricalCaseSetContent,
  version: number,
): string {
  return JSON.stringify({
    id: content.id,
    version,
    title: content.title,
    description: content.description,
    cases: content.cases.map(canonicalCase),
  });
}

export function historicalCaseSetHash(
  content: HistoricalCaseSetContent,
  version: number,
): string {
  return createHash("sha256")
    .update(canonicalCaseSetPayload(content, version), "utf8")
    .digest("hex");
}

export function buildHistoricalCaseSet(
  input: HistoricalCaseSetContent,
  version: number,
): HistoricalCaseSet {
  const validated = validateHistoricalCaseSetContent(input);
  if (!validated.ok) {
    throw new Error(
      `invalid historical case set: ${validated.errors.join("; ")}`,
    );
  }
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error("historical case set version must be a positive integer");
  }
  return {
    ...validated.content,
    version,
    hash: historicalCaseSetHash(validated.content, version),
  };
}

export function validateHistoricalCaseSet(
  raw: unknown,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): HistoricalCaseSetValidation {
  const collector = new CaseSetCollector();
  if (!isRecord(raw)) {
    collector.add("invalid-case-set", "case set must be an object");
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  const allowedKeys = ["id", "title", "description", "cases", "version", "hash"];
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.includes(key)) {
      collector.add("invalid-case-set", `unexpected key at $.${key}`);
    }
  }
  const contentValidation = validateHistoricalCaseSetContent(
    {
      id: raw.id,
      title: raw.title,
      description: raw.description,
      cases: raw.cases,
    },
    options,
  );
  if (!contentValidation.ok) {
    for (const reason of contentValidation.reasons) {
      collector.reasons.add(reason);
    }
    collector.errors.push(...contentValidation.errors);
  }
  const version = raw.version;
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  ) {
    collector.add("version-invalid", "$.version must be a positive integer");
  }
  const hash = raw.hash;
  if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) {
    collector.add("hash-mismatch", "$.hash must be a sha256 hex digest");
  }
  if (
    contentValidation.ok &&
    typeof version === "number" &&
    Number.isSafeInteger(version) &&
    version >= 1 &&
    typeof hash === "string"
  ) {
    if (historicalCaseSetHash(contentValidation.content, version) !== hash) {
      collector.add(
        "hash-mismatch",
        "$.hash does not match the case set content and version",
      );
    }
  }
  if (collector.errors.length || !contentValidation.ok) {
    return {
      ok: false,
      reasons: [...collector.reasons],
      errors: collector.errors,
    };
  }
  return {
    ok: true,
    caseSet: {
      ...contentValidation.content,
      version: version as number,
      hash: hash as string,
    },
  };
}

export function planHistoricalCaseSetVersion(input: {
  content: HistoricalCaseSetContent;
  existing: readonly HistoricalCaseSet[];
  requestedVersion?: number | null;
}): HistoricalCaseSetVersionPlan {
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
        error: "historical case set version must be a positive integer",
      };
    }
    const candidate = buildHistoricalCaseSet(input.content, requested);
    const matching = existing.find((entry) => entry.version === requested);
    if (matching) {
      if (matching.hash === candidate.hash) {
        return { ok: true, action: "existing", caseSet: matching };
      }
      return {
        ok: false,
        reason: "version-conflict",
        error: `historical case set version ${requested} is immutable; register a new version`,
      };
    }
    const expected = latest ? latest.version + 1 : 1;
    if (requested !== expected) {
      return {
        ok: false,
        reason: "version-conflict",
        error: `historical case set version must be the next version (${expected})`,
      };
    }
    return { ok: true, action: "created", caseSet: candidate };
  }
  if (!latest) {
    return {
      ok: true,
      action: "created",
      caseSet: buildHistoricalCaseSet(input.content, 1),
    };
  }
  const sameAsLatest = buildHistoricalCaseSet(input.content, latest.version);
  if (sameAsLatest.hash === latest.hash) {
    return { ok: true, action: "existing", caseSet: latest };
  }
  return {
    ok: true,
    action: "created",
    caseSet: buildHistoricalCaseSet(input.content, latest.version + 1),
  };
}

function resolveOutcomeAlternative(
  outcome: HistoricalCaseOutcome,
  definition: DecisionModelDefinition,
): string | null {
  const alternativeIds = new Set(
    definition.alternatives.map((alternative) => alternative.id),
  );
  for (const candidate of [outcome.status, outcome.effectiveModelTier]) {
    if (alternativeIds.has(candidate)) return candidate;
  }
  return null;
}

function validateCostValue(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0
  ) {
    throw new DecisionModelContractError(
      "invalid-evaluation",
      "cost per call must be a non-negative finite number",
    );
  }
  return value;
}

export async function evaluateHistoricalCaseSet(
  adapter: DecisionModelAdapter,
  options: {
    definition: DecisionModelDefinition;
    caseSet: HistoricalCaseSet;
    knownSecrets?: readonly (string | null | undefined)[];
    costPerCallUsd?: number | null;
    now?: () => number;
  },
): Promise<DecisionEvaluationResult> {
  const definitionValidation = validateDecisionModelDefinition(
    options.definition,
  );
  if (!definitionValidation.ok) {
    throw new DecisionModelContractError(
      "invalid-definition",
      `decision model definition is invalid: ${definitionValidation.errors.join("; ")}`,
      definitionValidation.errors,
    );
  }
  const caseSetValidation = validateHistoricalCaseSet(options.caseSet, {
    knownSecrets: options.knownSecrets,
  });
  if (!caseSetValidation.ok) {
    throw new DecisionModelContractError(
      "invalid-case-set",
      `historical case set is invalid: ${caseSetValidation.errors.join("; ")}`,
      caseSetValidation.errors,
    );
  }
  const definition = definitionValidation.definition;
  const caseSet = caseSetValidation.caseSet;
  const adapterCost = validateCostValue(adapter.costPerCallUsd);
  const configuredCost = validateCostValue(options.costPerCallUsd);
  const costPerCall = adapterCost ?? configuredCost;
  const now = options.now ?? (() => performance.now());
  const knownSecrets = options.knownSecrets ?? [];

  const cases: HistoricalCaseEvaluationResult[] = [];
  for (const historicalCase of caseSet.cases) {
    const outcomeAlternative = resolveOutcomeAlternative(
      historicalCase.outcome,
      definition,
    );
    const startedAt = now();
    const evaluation = await evaluateDecisionModel(
      adapter,
      { definition, input: historicalCase.input },
      { knownSecrets },
    );
    const finishedAt = now();
    const latencyMs = Math.max(0, finishedAt - startedAt);
    if (evaluation.ok) {
      const recommendation = evaluation.recommendation;
      const agreed =
        outcomeAlternative === null
          ? null
          : recommendation.recommendedAlternative === outcomeAlternative;
      cases.push({
        caseId: historicalCase.caseId,
        runId: historicalCase.runId,
        inputChecksum: historicalCase.inputChecksum,
        outcome: historicalCase.outcome,
        outcomeAlternative,
        status: "recommended",
        recommendedAlternative: recommendation.recommendedAlternative,
        alternativeLabel: recommendation.alternativeLabel,
        confidence: recommendation.confidence,
        justification: recommendation.justification,
        agreed,
        failure: null,
        latencyMs,
        costUsd: costPerCall,
      });
    } else {
      cases.push({
        caseId: historicalCase.caseId,
        runId: historicalCase.runId,
        inputChecksum: historicalCase.inputChecksum,
        outcome: historicalCase.outcome,
        outcomeAlternative,
        status: "failed",
        recommendedAlternative: null,
        alternativeLabel: null,
        confidence: null,
        justification: null,
        agreed: null,
        failure: {
          ...evaluation.failure,
          message: redactSensitiveText(evaluation.failure.message, knownSecrets),
        },
        latencyMs,
        costUsd: costPerCall,
      });
    }
  }

  const failuresByReason: Record<string, number> = {};
  let recommendedCases = 0;
  let failedCases = 0;
  let comparableCases = 0;
  let agreedCases = 0;
  let totalMs = 0;
  let maxMs = 0;
  let measuredCostCases = 0;
  let totalCostUsd = 0;
  for (const entry of cases) {
    totalMs += entry.latencyMs;
    maxMs = Math.max(maxMs, entry.latencyMs);
    if (entry.costUsd !== null) {
      measuredCostCases += 1;
      totalCostUsd += entry.costUsd;
    }
    if (entry.status === "recommended") {
      recommendedCases += 1;
    } else {
      failedCases += 1;
      const reason = entry.failure?.reason ?? "invalid-response";
      failuresByReason[reason] = (failuresByReason[reason] ?? 0) + 1;
    }
    if (entry.agreed !== null) {
      comparableCases += 1;
      if (entry.agreed) agreedCases += 1;
    }
  }
  const totalCases = cases.length;
  return {
    definition: {
      id: definition.id,
      version: definition.version,
      hash: definition.hash,
    },
    caseSet: {
      id: caseSet.id,
      version: caseSet.version,
      hash: caseSet.hash,
    },
    model: { ...adapter.model },
    cases,
    summary: {
      totalCases,
      recommendedCases,
      failedCases,
      failuresByReason,
      agreement: {
        comparableCases,
        agreedCases,
        agreementRate:
          comparableCases > 0 ? agreedCases / comparableCases : null,
      },
      latency: {
        totalMs,
        averageMs: totalCases > 0 ? totalMs / totalCases : 0,
        maxMs,
      },
      cost: {
        currency: "USD",
        measuredCases: measuredCostCases,
        totalUsd: measuredCostCases > 0 ? totalCostUsd : null,
        averageUsd:
          measuredCostCases > 0 ? totalCostUsd / measuredCostCases : null,
      },
    },
    advisoryOnly: true,
    authorizesEffect: false,
  };
}

export function isHistoricalCaseStatusTerminal(status: unknown): boolean {
  return (
    typeof status === "string" &&
    (TERMINAL_RUN_STATUSES as readonly string[]).includes(status) &&
    (RUN_STATUSES as readonly string[]).includes(status)
  );
}
