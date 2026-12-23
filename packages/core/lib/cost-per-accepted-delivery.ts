import { createHash } from "node:crypto";
import {
  DELIVERY_FLOW_ACCEPTANCE_STATES,
  type DeliveryFlowAcceptanceState,
  type DeliveryFlowScope,
} from "./delivery-metrics";
import { compareCodePoints, isRecord } from "./decision-helpers";
import { containsSensitiveText } from "./redaction";

export const COST_PER_ACCEPTED_DELIVERY_DEFINITION_ID =
  "cost-per-accepted-delivery";
export const COST_PER_ACCEPTED_DELIVERY_DEFINITION_VERSION = 1;

export const COST_PER_ACCEPTED_DELIVERY_COST_BASES = [
  "recorded-attempt-usage",
] as const;
export type CostPerAcceptedDeliveryCostBasis =
  (typeof COST_PER_ACCEPTED_DELIVERY_COST_BASES)[number];

export const COST_PER_ACCEPTED_DELIVERY_COST_SCOPES = [
  "all-runs-in-scope",
] as const;
export type CostPerAcceptedDeliveryCostScope =
  (typeof COST_PER_ACCEPTED_DELIVERY_COST_SCOPES)[number];

export interface CostPerAcceptedDeliveryDefinitionParameters {
  acceptedStates: DeliveryFlowAcceptanceState[];
  costBasis: CostPerAcceptedDeliveryCostBasis;
  costScope: CostPerAcceptedDeliveryCostScope;
  missingCost: "zero";
  usdRoundingDigits: number;
}

export interface CostPerAcceptedDeliveryDefinitionAggregation {
  scopes: ["run", "project", "mission"];
  unit: "run";
  ordering: "timestamp-asc-then-id-asc";
  zeroDenominator: "null";
  runsWithoutAcceptedDelivery:
    "cost-included-in-numerator-excluded-from-denominator";
}

export interface CostPerAcceptedDeliveryMetricDefinitionContent {
  id: string;
  title: string;
  description: string | null;
  formula: string;
  parameters: CostPerAcceptedDeliveryDefinitionParameters;
  aggregation: CostPerAcceptedDeliveryDefinitionAggregation;
}

export interface CostPerAcceptedDeliveryMetricDefinition
  extends CostPerAcceptedDeliveryMetricDefinitionContent {
  version: number;
  hash: string;
}

export type CostPerAcceptedDeliveryMetricDefinitionValidation =
  | {
      ok: true;
      content: CostPerAcceptedDeliveryMetricDefinitionContent;
    }
  | { ok: false; reasons: string[]; errors: string[] };

export type CostPerAcceptedDeliveryMetricDefinitionRegistration =
  | {
      ok: true;
      content: CostPerAcceptedDeliveryMetricDefinitionContent;
      requestedVersion: number | null;
    }
  | { ok: false; reasons: string[]; errors: string[] };

export type CostPerAcceptedDeliveryDefinitionVersionPlan =
  | {
      ok: true;
      action: "created" | "existing";
      definition: CostPerAcceptedDeliveryMetricDefinition;
    }
  | {
      ok: false;
      reason: "invalid-version" | "version-conflict";
      error: string;
    };

export interface CostPerAcceptedDeliveryRunRecord {
  runId: string;
  projectId: string;
  missionId?: string | null;
  task?: string | null;
  ticketRef?: string | null;
  status?: string | null;
  createdAt: string;
  acceptanceState?: DeliveryFlowAcceptanceState | string | null;
}

export interface CostPerAcceptedDeliveryUsageRecord {
  runId: string;
  attempt: number;
  costUsd: number;
}

export interface CostPerAcceptedDeliveryInput {
  runs: readonly CostPerAcceptedDeliveryRunRecord[];
  usage?: readonly CostPerAcceptedDeliveryUsageRecord[];
}

export interface CostPerAcceptedDeliveryMetricValues {
  acceptedDeliveries: number;
  runs: number;
  runsWithoutAcceptedDelivery: number;
  attempts: number;
  totalCostUsd: number;
  costPerAcceptedDeliveryUsd: number | null;
}

export interface CostPerAcceptedDeliveryRunMetrics
  extends CostPerAcceptedDeliveryMetricValues {
  runId: string;
  projectId: string;
  missionId: string | null;
  task: string | null;
  ticketRef: string | null;
  status: string | null;
  createdAt: string;
  accepted: boolean;
  acceptanceState: DeliveryFlowAcceptanceState | null;
}

export interface CostPerAcceptedDeliveryProjectMetrics
  extends CostPerAcceptedDeliveryMetricValues {
  projectId: string;
}

export interface CostPerAcceptedDeliveryMissionMetrics
  extends CostPerAcceptedDeliveryMetricValues {
  missionId: string;
  projectId: string;
}

export interface CostPerAcceptedDeliveryMetricsResult {
  definition: CostPerAcceptedDeliveryMetricDefinition;
  scope: DeliveryFlowScope;
  generatedAt: string;
  inputChecksum: string;
  summary: CostPerAcceptedDeliveryMetricValues;
  byRun: CostPerAcceptedDeliveryRunMetrics[];
  byProject: CostPerAcceptedDeliveryProjectMetrics[];
  byMission: CostPerAcceptedDeliveryMissionMetrics[];
}

export interface CostPerAcceptedDeliveryComputeOptions {
  definition?: CostPerAcceptedDeliveryMetricDefinition;
  scope?: DeliveryFlowScope;
  now?: Date | string;
}

export const COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1: CostPerAcceptedDeliveryMetricDefinitionContent =
  {
    id: COST_PER_ACCEPTED_DELIVERY_DEFINITION_ID,
    title: "Custo por Entrega aceita",
    description:
      "Custo real registrado das tentativas e Runs dividido pelas entregas aceitas, com tratamento explícito de Runs sem entrega aceita, de entregas rejeitadas ou parciais e de múltiplas tentativas em Fallback.",
    formula:
      "soma do custo real registrado das tentativas de todos os Runs no escopo (incluindo tentativas em Fallback e Runs sem entrega aceita) dividida pelo número de Runs cujo acceptanceState pertence a acceptedStates; nulo quando não há entrega aceita",
    parameters: {
      acceptedStates: ["delivery-accepted", "delivery-published"],
      costBasis: "recorded-attempt-usage",
      costScope: "all-runs-in-scope",
      missingCost: "zero",
      usdRoundingDigits: 6,
    },
    aggregation: {
      scopes: ["run", "project", "mission"],
      unit: "run",
      ordering: "timestamp-asc-then-id-asc",
      zeroDenominator: "null",
      runsWithoutAcceptedDelivery:
        "cost-included-in-numerator-excluded-from-denominator",
    },
  };

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort(compareCodePoints);
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function canonicalDefinitionPayload(
  content: CostPerAcceptedDeliveryMetricDefinitionContent,
  version: number,
): string {
  return JSON.stringify({
    id: content.id,
    version,
    title: content.title,
    description: content.description,
    formula: content.formula,
    parameters: {
      acceptedStates: [...content.parameters.acceptedStates],
      costBasis: content.parameters.costBasis,
      costScope: content.parameters.costScope,
      missingCost: content.parameters.missingCost,
      usdRoundingDigits: content.parameters.usdRoundingDigits,
    },
    aggregation: {
      scopes: [...content.aggregation.scopes],
      unit: content.aggregation.unit,
      ordering: content.aggregation.ordering,
      zeroDenominator: content.aggregation.zeroDenominator,
      runsWithoutAcceptedDelivery:
        content.aggregation.runsWithoutAcceptedDelivery,
    },
  });
}

export function costPerAcceptedDeliveryDefinitionHash(
  content: CostPerAcceptedDeliveryMetricDefinitionContent,
  version: number,
): string {
  return createHash("sha256")
    .update(canonicalDefinitionPayload(content, version), "utf8")
    .digest("hex");
}

function validationFailure(
  reasons: Set<string>,
  errors: string[],
): CostPerAcceptedDeliveryMetricDefinitionValidation {
  if (errors.length === 0) {
    return {
      ok: false,
      reasons: ["invalid-definition"],
      errors: ["invalid definition"],
    };
  }
  return {
    ok: false,
    reasons: reasons.size > 0 ? [...reasons] : ["invalid-definition"],
    errors,
  };
}

function validateContentInternal(raw: unknown): {
  content: CostPerAcceptedDeliveryMetricDefinitionContent | null;
  reasons: Set<string>;
  errors: string[];
} {
  const reasons = new Set<string>();
  const errors: string[] = [];
  const fail = (reason: string, error: string): null => {
    reasons.add(reason);
    errors.push(error);
    return null;
  };
  if (!isRecord(raw)) {
    fail("invalid-definition", "$ must be an object");
    return { content: null, reasons, errors };
  }
  const allowedKeys = new Set([
    "id",
    "title",
    "description",
    "formula",
    "parameters",
    "aggregation",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      fail("invalid-definition", `unexpected key at $.${key}`);
    }
  }
  if (containsSensitiveText(JSON.stringify(raw))) {
    fail("forbidden-content", "definition must not contain sensitive content");
  }
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (id !== COST_PER_ACCEPTED_DELIVERY_DEFINITION_ID) {
    fail(
      "invalid-definition",
      `$.id must be ${COST_PER_ACCEPTED_DELIVERY_DEFINITION_ID}`,
    );
  }
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (!title || title.length > 200) {
    fail(
      "invalid-definition",
      "$.title must be a non-empty string of at most 200 characters",
    );
  }
  let description: string | null = null;
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== "string" || raw.description.length > 2000) {
      fail(
        "invalid-definition",
        "$.description must be a string of at most 2000 characters or null",
      );
    } else {
      description = raw.description;
    }
  }
  let formula = "";
  if (
    typeof raw.formula !== "string" ||
    raw.formula.trim().length === 0 ||
    raw.formula.length > 500
  ) {
    fail(
      "invalid-definition",
      "$.formula must be a non-empty string of at most 500 characters",
    );
  } else {
    formula = raw.formula.trim();
  }

  let parameters: CostPerAcceptedDeliveryDefinitionParameters | null = null;
  if (!isRecord(raw.parameters)) {
    fail("invalid-definition", "$.parameters must be an object");
  } else {
    const allowedParamKeys = new Set([
      "acceptedStates",
      "costBasis",
      "costScope",
      "missingCost",
      "usdRoundingDigits",
    ]);
    for (const key of Object.keys(raw.parameters)) {
      if (!allowedParamKeys.has(key)) {
        fail("invalid-definition", `unexpected key at $.parameters.${key}`);
      }
    }
    const rawStates = raw.parameters.acceptedStates;
    let acceptedStates: DeliveryFlowAcceptanceState[] | null = null;
    if (!Array.isArray(rawStates) || rawStates.length === 0) {
      fail(
        "invalid-definition",
        "$.parameters.acceptedStates must be a non-empty array",
      );
    } else {
      const states: DeliveryFlowAcceptanceState[] = [];
      for (const entry of rawStates) {
        if (
          typeof entry !== "string" ||
          !(DELIVERY_FLOW_ACCEPTANCE_STATES as readonly string[]).includes(
            entry,
          )
        ) {
          fail(
            "invalid-definition",
            "$.parameters.acceptedStates contains an unknown acceptance state",
          );
          states.length = 0;
          break;
        }
        if (states.includes(entry as DeliveryFlowAcceptanceState)) {
          fail(
            "invalid-definition",
            "$.parameters.acceptedStates must not contain duplicates",
          );
          states.length = 0;
          break;
        }
        states.push(entry as DeliveryFlowAcceptanceState);
      }
      if (states.length > 0) acceptedStates = states;
    }
    const costBasis =
      typeof raw.parameters.costBasis === "string" &&
      (COST_PER_ACCEPTED_DELIVERY_COST_BASES as readonly string[]).includes(
        raw.parameters.costBasis,
      )
        ? (raw.parameters.costBasis as CostPerAcceptedDeliveryCostBasis)
        : null;
    if (!costBasis) {
      fail(
        "invalid-definition",
        "$.parameters.costBasis must be recorded-attempt-usage",
      );
    }
    const costScope =
      typeof raw.parameters.costScope === "string" &&
      (COST_PER_ACCEPTED_DELIVERY_COST_SCOPES as readonly string[]).includes(
        raw.parameters.costScope,
      )
        ? (raw.parameters.costScope as CostPerAcceptedDeliveryCostScope)
        : null;
    if (!costScope) {
      fail(
        "invalid-definition",
        "$.parameters.costScope must be all-runs-in-scope",
      );
    }
    if (raw.parameters.missingCost !== "zero") {
      fail("invalid-definition", "$.parameters.missingCost must be zero");
    }
    const digits = raw.parameters.usdRoundingDigits;
    if (
      typeof digits !== "number" ||
      !Number.isSafeInteger(digits) ||
      digits < 0 ||
      digits > 6
    ) {
      fail(
        "invalid-definition",
        "$.parameters.usdRoundingDigits must be an integer between 0 and 6",
      );
    }
    if (
      acceptedStates &&
      costBasis &&
      costScope &&
      raw.parameters.missingCost === "zero" &&
      typeof digits === "number" &&
      Number.isSafeInteger(digits) &&
      digits >= 0 &&
      digits <= 6
    ) {
      parameters = {
        acceptedStates,
        costBasis,
        costScope,
        missingCost: "zero",
        usdRoundingDigits: digits,
      };
    }
  }

  let aggregation: CostPerAcceptedDeliveryDefinitionAggregation | null = null;
  if (!isRecord(raw.aggregation)) {
    fail("invalid-definition", "$.aggregation must be an object");
  } else {
    const allowedAggregationKeys = new Set([
      "scopes",
      "unit",
      "ordering",
      "zeroDenominator",
      "runsWithoutAcceptedDelivery",
    ]);
    for (const key of Object.keys(raw.aggregation)) {
      if (!allowedAggregationKeys.has(key)) {
        fail("invalid-definition", `unexpected key at $.aggregation.${key}`);
      }
    }
    const scopes = raw.aggregation.scopes;
    const scopesValid =
      Array.isArray(scopes) &&
      scopes.length === 3 &&
      scopes[0] === "run" &&
      scopes[1] === "project" &&
      scopes[2] === "mission";
    if (!scopesValid) {
      fail(
        "invalid-definition",
        "$.aggregation.scopes must be [run, project, mission]",
      );
    }
    if (raw.aggregation.unit !== "run") {
      fail("invalid-definition", "$.aggregation.unit must be run");
    }
    if (raw.aggregation.ordering !== "timestamp-asc-then-id-asc") {
      fail(
        "invalid-definition",
        "$.aggregation.ordering must be timestamp-asc-then-id-asc",
      );
    }
    if (raw.aggregation.zeroDenominator !== "null") {
      fail(
        "invalid-definition",
        "$.aggregation.zeroDenominator must be null",
      );
    }
    if (
      raw.aggregation.runsWithoutAcceptedDelivery !==
      "cost-included-in-numerator-excluded-from-denominator"
    ) {
      fail(
        "invalid-definition",
        "$.aggregation.runsWithoutAcceptedDelivery must be cost-included-in-numerator-excluded-from-denominator",
      );
    }
    if (
      scopesValid &&
      raw.aggregation.unit === "run" &&
      raw.aggregation.ordering === "timestamp-asc-then-id-asc" &&
      raw.aggregation.zeroDenominator === "null" &&
      raw.aggregation.runsWithoutAcceptedDelivery ===
        "cost-included-in-numerator-excluded-from-denominator"
    ) {
      aggregation = {
        scopes: ["run", "project", "mission"],
        unit: "run",
        ordering: "timestamp-asc-then-id-asc",
        zeroDenominator: "null",
        runsWithoutAcceptedDelivery:
          "cost-included-in-numerator-excluded-from-denominator",
      };
    }
  }

  if (
    errors.length > 0 ||
    id !== COST_PER_ACCEPTED_DELIVERY_DEFINITION_ID ||
    !title ||
    !formula ||
    !parameters ||
    !aggregation
  ) {
    return { content: null, reasons, errors };
  }
  return {
    content: {
      id,
      title,
      description,
      formula,
      parameters,
      aggregation,
    },
    reasons,
    errors,
  };
}

export function validateCostPerAcceptedDeliveryDefinitionContent(
  raw: unknown,
): CostPerAcceptedDeliveryMetricDefinitionValidation {
  const result = validateContentInternal(raw);
  if (result.content) return { ok: true, content: result.content };
  return validationFailure(result.reasons, result.errors);
}

export function parseCostPerAcceptedDeliveryDefinitionRegistration(
  raw: unknown,
): CostPerAcceptedDeliveryMetricDefinitionRegistration {
  if (!isRecord(raw)) {
    return {
      ok: false,
      reasons: ["invalid-definition"],
      errors: ["definition must be an object"],
    };
  }
  const { version, ...contentRaw } = raw;
  let requestedVersion: number | null = null;
  const errors: string[] = [];
  if (version !== undefined && version !== null) {
    if (
      typeof version !== "number" ||
      !Number.isSafeInteger(version) ||
      version < 1
    ) {
      errors.push("$.version must be a positive integer");
    } else {
      requestedVersion = version;
    }
  }
  const validated = validateCostPerAcceptedDeliveryDefinitionContent(contentRaw);
  if (errors.length > 0 || !validated.ok) {
    return {
      ok: false,
      reasons: [
        ...(validated.ok ? [] : validated.reasons),
        ...(errors.length > 0 ? ["version-invalid"] : []),
      ],
      errors: [...(validated.ok ? [] : validated.errors), ...errors],
    };
  }
  return { ok: true, content: validated.content, requestedVersion };
}

export function buildCostPerAcceptedDeliveryMetricDefinition(
  content: CostPerAcceptedDeliveryMetricDefinitionContent,
  version: number,
): CostPerAcceptedDeliveryMetricDefinition {
  const validated = validateCostPerAcceptedDeliveryDefinitionContent(content);
  if (!validated.ok) {
    throw new Error(
      `invalid cost per accepted delivery metric definition: ${validated.errors.join("; ")}`,
    );
  }
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error(
      "cost per accepted delivery metric definition version must be a positive integer",
    );
  }
  return {
    ...validated.content,
    version,
    hash: costPerAcceptedDeliveryDefinitionHash(validated.content, version),
  };
}

export const COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1: CostPerAcceptedDeliveryMetricDefinition =
  buildCostPerAcceptedDeliveryMetricDefinition(
    COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1,
    COST_PER_ACCEPTED_DELIVERY_DEFINITION_VERSION,
  );

export function planCostPerAcceptedDeliveryDefinitionVersion(input: {
  content: CostPerAcceptedDeliveryMetricDefinitionContent;
  existing: readonly CostPerAcceptedDeliveryMetricDefinition[];
  requestedVersion?: number | null;
}): CostPerAcceptedDeliveryDefinitionVersionPlan {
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
        error:
          "cost per accepted delivery metric definition version must be a positive integer",
      };
    }
    const candidate = buildCostPerAcceptedDeliveryMetricDefinition(
      input.content,
      requested,
    );
    const matching = existing.find((entry) => entry.version === requested);
    if (matching) {
      if (matching.hash === candidate.hash) {
        return { ok: true, action: "existing", definition: matching };
      }
      return {
        ok: false,
        reason: "version-conflict",
        error: `cost per accepted delivery metric definition version ${requested} is immutable; register a new version`,
      };
    }
    const expected = latest ? latest.version + 1 : 1;
    if (requested !== expected) {
      return {
        ok: false,
        reason: "version-conflict",
        error: `cost per accepted delivery metric definition version must be the next version (${expected})`,
      };
    }
    return { ok: true, action: "created", definition: candidate };
  }
  if (!latest) {
    return {
      ok: true,
      action: "created",
      definition: buildCostPerAcceptedDeliveryMetricDefinition(
        input.content,
        1,
      ),
    };
  }
  const sameAsLatest = buildCostPerAcceptedDeliveryMetricDefinition(
    input.content,
    latest.version,
  );
  if (sameAsLatest.hash === latest.hash) {
    return { ok: true, action: "existing", definition: latest };
  }
  return {
    ok: true,
    action: "created",
    definition: buildCostPerAcceptedDeliveryMetricDefinition(
      input.content,
      latest.version + 1,
    ),
  };
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

interface NormalizedRun {
  runId: string;
  projectId: string;
  missionId: string | null;
  task: string | null;
  ticketRef: string | null;
  status: string | null;
  createdAtMs: number;
  createdAt: string;
  acceptanceState: DeliveryFlowAcceptanceState | null;
}

interface NormalizedUsage {
  runId: string;
  attempt: number;
  costUsd: number;
}

function normalizeAcceptanceState(
  value: unknown,
): DeliveryFlowAcceptanceState | null {
  return typeof value === "string" &&
    (DELIVERY_FLOW_ACCEPTANCE_STATES as readonly string[]).includes(value)
    ? (value as DeliveryFlowAcceptanceState)
    : null;
}

function normalizeInput(input: CostPerAcceptedDeliveryInput): {
  runs: NormalizedRun[];
  usageByRunId: Map<string, NormalizedUsage[]>;
} {
  const rawRuns = Array.isArray(input.runs) ? input.runs : [];
  const normalizedRuns: NormalizedRun[] = [];
  for (const raw of rawRuns) {
    if (!isRecord(raw)) continue;
    const runId = typeof raw.runId === "string" ? raw.runId.trim() : "";
    const projectId =
      typeof raw.projectId === "string" ? raw.projectId.trim() : "";
    const createdAtMs = parseTimestamp(raw.createdAt);
    if (!runId || !projectId || createdAtMs === null) continue;
    const missionId =
      typeof raw.missionId === "string" && raw.missionId.trim()
        ? raw.missionId.trim()
        : null;
    normalizedRuns.push({
      runId,
      projectId,
      missionId,
      task:
        typeof raw.task === "string" && raw.task.length > 0 ? raw.task : null,
      ticketRef:
        typeof raw.ticketRef === "string" && raw.ticketRef.length > 0
          ? raw.ticketRef
          : null,
      status:
        typeof raw.status === "string" && raw.status.length > 0
          ? raw.status
          : null,
      createdAtMs,
      createdAt: new Date(createdAtMs).toISOString(),
      acceptanceState: normalizeAcceptanceState(raw.acceptanceState),
    });
  }
  normalizedRuns.sort(
    (left, right) =>
      left.createdAtMs - right.createdAtMs ||
      compareCodePoints(left.runId, right.runId) ||
      compareCodePoints(canonicalJson(left), canonicalJson(right)),
  );
  const seenRunIds = new Set<string>();
  const dedupedRuns = normalizedRuns.filter((run) => {
    if (seenRunIds.has(run.runId)) return false;
    seenRunIds.add(run.runId);
    return true;
  });
  normalizedRuns.length = 0;
  normalizedRuns.push(...dedupedRuns);
  const runIds = new Set(normalizedRuns.map((run) => run.runId));
  const rawUsage = Array.isArray(input.usage) ? input.usage : [];
  const normalizedUsage: NormalizedUsage[] = [];
  for (const raw of rawUsage) {
    if (!isRecord(raw)) continue;
    const runId = typeof raw.runId === "string" ? raw.runId.trim() : "";
    if (!runId || !runIds.has(runId)) continue;
    if (
      typeof raw.attempt !== "number" ||
      !Number.isSafeInteger(raw.attempt) ||
      raw.attempt < 1
    ) {
      continue;
    }
    if (
      typeof raw.costUsd !== "number" ||
      !Number.isFinite(raw.costUsd) ||
      raw.costUsd < 0
    ) {
      continue;
    }
    normalizedUsage.push({
      runId,
      attempt: raw.attempt,
      costUsd: roundTo(raw.costUsd, 6),
    });
  }
  normalizedUsage.sort(
    (left, right) =>
      compareCodePoints(left.runId, right.runId) ||
      left.attempt - right.attempt ||
      left.costUsd - right.costUsd,
  );
  const usageByRunId = new Map<string, NormalizedUsage[]>();
  const seenAttempts = new Set<string>();
  for (const record of normalizedUsage) {
    const key = `${record.runId}\u0000${record.attempt}`;
    if (seenAttempts.has(key)) continue;
    seenAttempts.add(key);
    const list = usageByRunId.get(record.runId) ?? [];
    list.push(record);
    usageByRunId.set(record.runId, list);
  }
  return { runs: normalizedRuns, usageByRunId };
}

function normalizedInputPayload(normalized: ReturnType<typeof normalizeInput>): unknown {
  return {
    runs: normalized.runs.map((run) => ({
      runId: run.runId,
      projectId: run.projectId,
      missionId: run.missionId,
      task: run.task,
      ticketRef: run.ticketRef,
      status: run.status,
      createdAt: run.createdAt,
      acceptanceState: run.acceptanceState,
      usage: (normalized.usageByRunId.get(run.runId) ?? [])
        .map((record) => ({
          attempt: record.attempt,
          costUsd: record.costUsd,
        }))
        .sort((left, right) => left.attempt - right.attempt),
    })),
  };
}

export function costPerAcceptedDeliveryInputChecksum(
  input: CostPerAcceptedDeliveryInput,
): string {
  const normalized = normalizeInput(input);
  return createHash("sha256")
    .update(canonicalJson(normalizedInputPayload(normalized)), "utf8")
    .digest("hex");
}

function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Number(value.toFixed(digits));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function computeValuesForRuns(
  runs: readonly NormalizedRun[],
  usageByRunId: Map<string, NormalizedUsage[]>,
  parameters: CostPerAcceptedDeliveryDefinitionParameters,
): CostPerAcceptedDeliveryMetricValues {
  const acceptedStates = new Set(parameters.acceptedStates);
  let acceptedDeliveries = 0;
  let attempts = 0;
  let totalCost = 0;
  for (const run of runs) {
    const accepted =
      run.acceptanceState !== null && acceptedStates.has(run.acceptanceState);
    if (accepted) acceptedDeliveries += 1;
    const usage = usageByRunId.get(run.runId) ?? [];
    attempts += usage.length;
    for (const record of usage) totalCost += record.costUsd;
  }
  const totalCostUsd = roundTo(totalCost, parameters.usdRoundingDigits);
  return {
    acceptedDeliveries,
    runs: runs.length,
    runsWithoutAcceptedDelivery: runs.length - acceptedDeliveries,
    attempts,
    totalCostUsd,
    costPerAcceptedDeliveryUsd:
      acceptedDeliveries > 0
        ? roundTo(
            totalCostUsd / acceptedDeliveries,
            parameters.usdRoundingDigits,
          )
        : null,
  };
}

function isoNow(input: Date | string | undefined): string {
  if (input instanceof Date) return input.toISOString();
  if (typeof input === "string") {
    const parsed = Date.parse(input);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date().toISOString();
}

function resolveDefinition(
  definition: CostPerAcceptedDeliveryMetricDefinition | undefined,
): CostPerAcceptedDeliveryMetricDefinition {
  if (!definition) return COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1;
  const validated = validateCostPerAcceptedDeliveryDefinitionContent({
    id: definition.id,
    title: definition.title,
    description: definition.description,
    formula: definition.formula,
    parameters: definition.parameters,
    aggregation: definition.aggregation,
  });
  if (!validated.ok) {
    throw new Error(
      `invalid cost per accepted delivery metric definition: ${validated.errors.join("; ")}`,
    );
  }
  return buildCostPerAcceptedDeliveryMetricDefinition(
    validated.content,
    definition.version,
  );
}

export function computeCostPerAcceptedDeliveryMetrics(
  input: CostPerAcceptedDeliveryInput,
  options: CostPerAcceptedDeliveryComputeOptions = {},
): CostPerAcceptedDeliveryMetricsResult {
  const definition = resolveDefinition(options.definition);
  const normalized = normalizeInput(input);
  const scope = options.scope ?? { kind: "global", id: null };
  const summary = computeValuesForRuns(
    normalized.runs,
    normalized.usageByRunId,
    definition.parameters,
  );
  const byRun: CostPerAcceptedDeliveryRunMetrics[] = normalized.runs.map(
    (run) => {
      const values = computeValuesForRuns(
        [run],
        normalized.usageByRunId,
        definition.parameters,
      );
      const accepted =
        run.acceptanceState !== null &&
        definition.parameters.acceptedStates.includes(run.acceptanceState);
      return {
        ...values,
        runId: run.runId,
        projectId: run.projectId,
        missionId: run.missionId,
        task: run.task,
        ticketRef: run.ticketRef,
        status: run.status,
        createdAt: run.createdAt,
        accepted,
        acceptanceState: run.acceptanceState,
      };
    },
  );

  const projects = new Map<string, NormalizedRun[]>();
  for (const run of normalized.runs) {
    const list = projects.get(run.projectId) ?? [];
    list.push(run);
    projects.set(run.projectId, list);
  }
  const byProject: CostPerAcceptedDeliveryProjectMetrics[] = [
    ...projects.entries(),
  ]
    .sort(([left], [right]) => compareCodePoints(left, right))
    .map(([projectId, runs]) => ({
      projectId,
      ...computeValuesForRuns(
        runs,
        normalized.usageByRunId,
        definition.parameters,
      ),
    }));

  const missions = new Map<
    string,
    { projectId: string; runs: NormalizedRun[] }
  >();
  for (const run of normalized.runs) {
    if (!run.missionId) continue;
    const entry = missions.get(run.missionId) ?? {
      projectId: run.projectId,
      runs: [],
    };
    entry.runs.push(run);
    missions.set(run.missionId, entry);
  }
  const byMission: CostPerAcceptedDeliveryMissionMetrics[] = [
    ...missions.entries(),
  ]
    .sort(([left], [right]) => compareCodePoints(left, right))
    .map(([missionId, entry]) => ({
      missionId,
      projectId: entry.projectId,
      ...computeValuesForRuns(
        entry.runs,
        normalized.usageByRunId,
        definition.parameters,
      ),
    }));

  return {
    definition,
    scope,
    generatedAt: isoNow(options.now),
    inputChecksum: costPerAcceptedDeliveryInputChecksum(input),
    summary,
    byRun,
    byProject,
    byMission,
  };
}
