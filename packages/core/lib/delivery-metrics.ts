import { createHash } from "node:crypto";
import { compareCodePoints, isRecord } from "./decision-helpers";
import { containsSensitiveText } from "./redaction";

export const DELIVERY_FLOW_DEFINITION_ID = "delivery-flow";
export const DELIVERY_FLOW_DEFINITION_VERSION = 1;

export const DELIVERY_FLOW_METRIC_KEYS = [
  "acceptedDeliveries",
  "timeToIntegration",
  "firstReviewApproval",
  "runsPerAcceptedDelivery",
  "timeInReviewAndIntegration",
] as const;
export type DeliveryFlowMetricKey = (typeof DELIVERY_FLOW_METRIC_KEYS)[number];

export const DELIVERY_FLOW_ACCEPTANCE_STATES = [
  "run-closed",
  "delivery-persisted",
  "delivery-integrated",
  "delivery-accepted",
  "delivery-published",
] as const;
export type DeliveryFlowAcceptanceState =
  (typeof DELIVERY_FLOW_ACCEPTANCE_STATES)[number];

export const DELIVERY_FLOW_REVIEW_VERDICTS = ["approved", "findings"] as const;
export type DeliveryFlowReviewVerdict =
  (typeof DELIVERY_FLOW_REVIEW_VERDICTS)[number];

export const DELIVERY_FLOW_DURATION_AGGREGATES = ["mean", "median"] as const;
export type DeliveryFlowDurationAggregate =
  (typeof DELIVERY_FLOW_DURATION_AGGREGATES)[number];

export const DELIVERY_FLOW_TIME_TO_INTEGRATION_STARTS = [
  "createdAt",
  "finishedAt",
  "acceptedAt",
] as const;
export type DeliveryFlowTimeToIntegrationStart =
  (typeof DELIVERY_FLOW_TIME_TO_INTEGRATION_STARTS)[number];

export interface DeliveryFlowDefinitionParameters {
  acceptedStates: DeliveryFlowAcceptanceState[];
  timeToIntegrationStart: DeliveryFlowTimeToIntegrationStart;
  durationAggregate: DeliveryFlowDurationAggregate;
  durationRoundingDigits: number;
  ratioRoundingDigits: number;
}

export interface DeliveryFlowDefinitionAggregation {
  scopes: ["run", "project", "mission"];
  unit: "run";
  missingValues: "excluded-from-duration-and-ratio-averages";
  zeroDenominator: "null";
  ordering: "timestamp-asc-then-id-asc";
}

export interface DeliveryFlowMetricDefinitionContent {
  id: string;
  title: string;
  description: string | null;
  formulas: Record<DeliveryFlowMetricKey, string>;
  parameters: DeliveryFlowDefinitionParameters;
  aggregation: DeliveryFlowDefinitionAggregation;
}

export interface DeliveryFlowMetricDefinition
  extends DeliveryFlowMetricDefinitionContent {
  version: number;
  hash: string;
}

export type DeliveryFlowMetricDefinitionValidation =
  | { ok: true; content: DeliveryFlowMetricDefinitionContent }
  | { ok: false; reasons: string[]; errors: string[] };

export type DeliveryFlowMetricDefinitionRegistration =
  | {
      ok: true;
      content: DeliveryFlowMetricDefinitionContent;
      requestedVersion: number | null;
    }
  | { ok: false; reasons: string[]; errors: string[] };

export type DeliveryFlowDefinitionVersionPlan =
  | {
      ok: true;
      action: "created" | "existing";
      definition: DeliveryFlowMetricDefinition;
    }
  | {
      ok: false;
      reason: "invalid-version" | "version-conflict";
      error: string;
    };

export interface DeliveryFlowReviewRecord {
  reviewId?: string;
  reviewedRunId?: string;
  verdict: DeliveryFlowReviewVerdict;
  at: string;
}

export interface DeliveryFlowRunRecord {
  runId: string;
  projectId: string;
  missionId?: string | null;
  task?: string | null;
  ticketRef?: string | null;
  status?: string | null;
  createdAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  attempts?: number;
  previousRunId?: string | null;
  acceptanceState?: DeliveryFlowAcceptanceState | string | null;
  acceptedAt?: string | null;
  integratedAt?: string | null;
  deliveryPersistedAt?: string | null;
  reviews?: readonly DeliveryFlowReviewRecord[];
}

export interface DeliveryFlowInput {
  runs: readonly DeliveryFlowRunRecord[];
  reviews?: readonly DeliveryFlowReviewRecord[];
}

export interface DeliveryFlowMetricValues {
  acceptedDeliveries: number;
  runs: number;
  attempts: number;
  timeToIntegrationMs: number | null;
  timeToIntegrationSamples: number;
  firstReviewApprovalRate: number | null;
  firstReviewApproved: number;
  firstReviewReviewed: number;
  runsPerAcceptedDelivery: number | null;
  timeInReviewAndIntegrationMs: number | null;
  timeInReviewAndIntegrationSamples: number;
}

export interface DeliveryFlowRunMetrics extends DeliveryFlowMetricValues {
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

export interface DeliveryFlowProjectMetrics extends DeliveryFlowMetricValues {
  projectId: string;
}

export interface DeliveryFlowMissionMetrics extends DeliveryFlowMetricValues {
  missionId: string;
  projectId: string;
}

export type DeliveryFlowScopeKind = "global" | "run" | "project" | "mission";

export interface DeliveryFlowScope {
  kind: DeliveryFlowScopeKind;
  id: string | null;
}

export interface DeliveryFlowMetricsResult {
  definition: DeliveryFlowMetricDefinition;
  scope: DeliveryFlowScope;
  generatedAt: string;
  inputChecksum: string;
  summary: DeliveryFlowMetricValues;
  byRun: DeliveryFlowRunMetrics[];
  byProject: DeliveryFlowProjectMetrics[];
  byMission: DeliveryFlowMissionMetrics[];
}

export interface DeliveryFlowComputeOptions {
  definition?: DeliveryFlowMetricDefinition;
  scope?: DeliveryFlowScope;
  now?: Date | string;
}

export const DELIVERY_FLOW_DEFINITION_CONTENT_V1: DeliveryFlowMetricDefinitionContent =
  {
    id: DELIVERY_FLOW_DEFINITION_ID,
    title: "Métricas versionadas de entrega e fluxo",
    description:
      "Definições determinísticas das métricas de entrega e fluxo do PRD calculadas a partir do estado de aceite, das tentativas e das revisões persistidas.",
    formulas: {
      acceptedDeliveries:
        "contagem de Runs cujo acceptanceState pertence aos estados aceitos da definição",
      timeToIntegration:
        "média (ou mediana, conforme parâmetros) em ms entre o início configurado do Run e o primeiro integration.granted, apenas para Runs integrados",
      firstReviewApproval:
        "Runs cuja primeira revisão (menor timestamp, desempate por reviewId) tem veredito approved divididos pelos Runs com ao menos uma revisão",
      runsPerAcceptedDelivery:
        "total de Runs no escopo dividido pelo número de entregas aceitas; nulo quando não há entrega aceita",
      timeInReviewAndIntegration:
        "média (ou mediana, conforme parâmetros) em ms entre a entrega persistida (deliveryPersistedAt, finishedAt ou createdAt) e integration.granted (ou acceptance.granted quando ainda não integrada), apenas para entregas aceitas ou integradas",
    },
    parameters: {
      acceptedStates: ["delivery-accepted", "delivery-published"],
      timeToIntegrationStart: "createdAt",
      durationAggregate: "mean",
      durationRoundingDigits: 0,
      ratioRoundingDigits: 4,
    },
    aggregation: {
      scopes: ["run", "project", "mission"],
      unit: "run",
      missingValues: "excluded-from-duration-and-ratio-averages",
      zeroDenominator: "null",
      ordering: "timestamp-asc-then-id-asc",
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
  content: DeliveryFlowMetricDefinitionContent,
  version: number,
): string {
  return JSON.stringify({
    id: content.id,
    version,
    title: content.title,
    description: content.description,
    formulas: {
      acceptedDeliveries: content.formulas.acceptedDeliveries,
      timeToIntegration: content.formulas.timeToIntegration,
      firstReviewApproval: content.formulas.firstReviewApproval,
      runsPerAcceptedDelivery: content.formulas.runsPerAcceptedDelivery,
      timeInReviewAndIntegration: content.formulas.timeInReviewAndIntegration,
    },
    parameters: {
      acceptedStates: [...content.parameters.acceptedStates],
      timeToIntegrationStart: content.parameters.timeToIntegrationStart,
      durationAggregate: content.parameters.durationAggregate,
      durationRoundingDigits: content.parameters.durationRoundingDigits,
      ratioRoundingDigits: content.parameters.ratioRoundingDigits,
    },
    aggregation: {
      scopes: [...content.aggregation.scopes],
      unit: content.aggregation.unit,
      missingValues: content.aggregation.missingValues,
      zeroDenominator: content.aggregation.zeroDenominator,
      ordering: content.aggregation.ordering,
    },
  });
}

export function deliveryFlowMetricDefinitionHash(
  content: DeliveryFlowMetricDefinitionContent,
  version: number,
): string {
  return createHash("sha256")
    .update(canonicalDefinitionPayload(content, version), "utf8")
    .digest("hex");
}

function validationFailure(
  reasons: Set<string>,
  errors: string[],
): DeliveryFlowMetricDefinitionValidation {
  if (errors.length === 0) {
    return { ok: false, reasons: ["invalid-definition"], errors: ["invalid definition"] };
  }
  return {
    ok: false,
    reasons:
      reasons.size > 0 ? [...reasons] : ["invalid-definition"],
    errors,
  };
}

function validateContentInternal(raw: unknown): {
  content: DeliveryFlowMetricDefinitionContent | null;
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
    "formulas",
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
  if (id !== DELIVERY_FLOW_DEFINITION_ID) {
    fail(
      "invalid-definition",
      `$.id must be ${DELIVERY_FLOW_DEFINITION_ID}`,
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

  const formulas = {} as Record<DeliveryFlowMetricKey, string>;
  if (!isRecord(raw.formulas)) {
    fail("invalid-definition", "$.formulas must be an object");
  } else {
    const formulaKeys = Object.keys(raw.formulas);
    for (const key of formulaKeys) {
      if (!(DELIVERY_FLOW_METRIC_KEYS as readonly string[]).includes(key)) {
        fail("invalid-definition", `unexpected key at $.formulas.${key}`);
      }
    }
    for (const key of DELIVERY_FLOW_METRIC_KEYS) {
      const value = raw.formulas[key];
      if (
        typeof value !== "string" ||
        value.trim().length === 0 ||
        value.length > 500
      ) {
        fail(
          "invalid-definition",
          `$.formulas.${key} must be a non-empty string of at most 500 characters`,
        );
      } else {
        formulas[key] = value.trim();
      }
    }
  }

  let parameters: DeliveryFlowDefinitionParameters | null = null;
  if (!isRecord(raw.parameters)) {
    fail("invalid-definition", "$.parameters must be an object");
  } else {
    const allowedParamKeys = new Set([
      "acceptedStates",
      "timeToIntegrationStart",
      "durationAggregate",
      "durationRoundingDigits",
      "ratioRoundingDigits",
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
    const rawStart = raw.parameters.timeToIntegrationStart;
    const timeToIntegrationStart =
      typeof rawStart === "string" &&
      (DELIVERY_FLOW_TIME_TO_INTEGRATION_STARTS as readonly string[]).includes(
        rawStart,
      )
        ? (rawStart as DeliveryFlowTimeToIntegrationStart)
        : null;
    if (!timeToIntegrationStart) {
      fail(
        "invalid-definition",
        "$.parameters.timeToIntegrationStart must be one of createdAt, finishedAt, acceptedAt",
      );
    }
    const rawAggregate = raw.parameters.durationAggregate;
    const durationAggregate =
      typeof rawAggregate === "string" &&
      (DELIVERY_FLOW_DURATION_AGGREGATES as readonly string[]).includes(
        rawAggregate,
      )
        ? (rawAggregate as DeliveryFlowDurationAggregate)
        : null;
    if (!durationAggregate) {
      fail(
        "invalid-definition",
        "$.parameters.durationAggregate must be mean or median",
      );
    }
    const durationDigits = raw.parameters.durationRoundingDigits;
    if (
      typeof durationDigits !== "number" ||
      !Number.isSafeInteger(durationDigits) ||
      durationDigits < 0 ||
      durationDigits > 6
    ) {
      fail(
        "invalid-definition",
        "$.parameters.durationRoundingDigits must be an integer between 0 and 6",
      );
    }
    const ratioDigits = raw.parameters.ratioRoundingDigits;
    if (
      typeof ratioDigits !== "number" ||
      !Number.isSafeInteger(ratioDigits) ||
      ratioDigits < 0 ||
      ratioDigits > 6
    ) {
      fail(
        "invalid-definition",
        "$.parameters.ratioRoundingDigits must be an integer between 0 and 6",
      );
    }
    if (
      acceptedStates &&
      timeToIntegrationStart &&
      durationAggregate &&
      typeof durationDigits === "number" &&
      typeof ratioDigits === "number"
    ) {
      parameters = {
        acceptedStates,
        timeToIntegrationStart,
        durationAggregate,
        durationRoundingDigits: durationDigits,
        ratioRoundingDigits: ratioDigits,
      };
    }
  }

  let aggregation: DeliveryFlowDefinitionAggregation | null = null;
  if (!isRecord(raw.aggregation)) {
    fail("invalid-definition", "$.aggregation must be an object");
  } else {
    const allowedAggregationKeys = new Set([
      "scopes",
      "unit",
      "missingValues",
      "zeroDenominator",
      "ordering",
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
    if (
      raw.aggregation.missingValues !==
      "excluded-from-duration-and-ratio-averages"
    ) {
      fail(
        "invalid-definition",
        "$.aggregation.missingValues must be excluded-from-duration-and-ratio-averages",
      );
    }
    if (raw.aggregation.zeroDenominator !== "null") {
      fail(
        "invalid-definition",
        "$.aggregation.zeroDenominator must be null",
      );
    }
    if (raw.aggregation.ordering !== "timestamp-asc-then-id-asc") {
      fail(
        "invalid-definition",
        "$.aggregation.ordering must be timestamp-asc-then-id-asc",
      );
    }
    if (
      scopesValid &&
      raw.aggregation.unit === "run" &&
      raw.aggregation.missingValues ===
        "excluded-from-duration-and-ratio-averages" &&
      raw.aggregation.zeroDenominator === "null" &&
      raw.aggregation.ordering === "timestamp-asc-then-id-asc"
    ) {
      aggregation = {
        scopes: ["run", "project", "mission"],
        unit: "run",
        missingValues: "excluded-from-duration-and-ratio-averages",
        zeroDenominator: "null",
        ordering: "timestamp-asc-then-id-asc",
      };
    }
  }

  if (
    errors.length > 0 ||
    id !== DELIVERY_FLOW_DEFINITION_ID ||
    !title ||
    !parameters ||
    !aggregation ||
    Object.keys(formulas).length !== DELIVERY_FLOW_METRIC_KEYS.length
  ) {
    return { content: null, reasons, errors };
  }
  return {
    content: {
      id,
      title,
      description,
      formulas,
      parameters,
      aggregation,
    },
    reasons,
    errors,
  };
}

export function validateDeliveryFlowMetricDefinitionContent(
  raw: unknown,
): DeliveryFlowMetricDefinitionValidation {
  const result = validateContentInternal(raw);
  if (result.content) return { ok: true, content: result.content };
  return validationFailure(result.reasons, result.errors);
}

export function parseDeliveryFlowMetricDefinitionRegistration(
  raw: unknown,
): DeliveryFlowMetricDefinitionRegistration {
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
  const validated = validateDeliveryFlowMetricDefinitionContent(contentRaw);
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

export function buildDeliveryFlowMetricDefinition(
  content: DeliveryFlowMetricDefinitionContent,
  version: number,
): DeliveryFlowMetricDefinition {
  const validated = validateDeliveryFlowMetricDefinitionContent(content);
  if (!validated.ok) {
    throw new Error(
      `invalid delivery flow metric definition: ${validated.errors.join("; ")}`,
    );
  }
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error(
      "delivery flow metric definition version must be a positive integer",
    );
  }
  return {
    ...validated.content,
    version,
    hash: deliveryFlowMetricDefinitionHash(validated.content, version),
  };
}

export const DELIVERY_FLOW_DEFINITION_V1: DeliveryFlowMetricDefinition =
  buildDeliveryFlowMetricDefinition(
    DELIVERY_FLOW_DEFINITION_CONTENT_V1,
    DELIVERY_FLOW_DEFINITION_VERSION,
  );

export function planDeliveryFlowMetricDefinitionVersion(input: {
  content: DeliveryFlowMetricDefinitionContent;
  existing: readonly DeliveryFlowMetricDefinition[];
  requestedVersion?: number | null;
}): DeliveryFlowDefinitionVersionPlan {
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
        error: "delivery flow metric definition version must be a positive integer",
      };
    }
    const candidate = buildDeliveryFlowMetricDefinition(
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
        error: `delivery flow metric definition version ${requested} is immutable; register a new version`,
      };
    }
    const expected = latest ? latest.version + 1 : 1;
    if (requested !== expected) {
      return {
        ok: false,
        reason: "version-conflict",
        error: `delivery flow metric definition version must be the next version (${expected})`,
      };
    }
    return { ok: true, action: "created", definition: candidate };
  }
  if (!latest) {
    return {
      ok: true,
      action: "created",
      definition: buildDeliveryFlowMetricDefinition(input.content, 1),
    };
  }
  const sameAsLatest = buildDeliveryFlowMetricDefinition(
    input.content,
    latest.version,
  );
  if (sameAsLatest.hash === latest.hash) {
    return { ok: true, action: "existing", definition: latest };
  }
  return {
    ok: true,
    action: "created",
    definition: buildDeliveryFlowMetricDefinition(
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

function normalizeIso(value: unknown): string | null {
  const parsed = parseTimestamp(value);
  return parsed === null ? null : new Date(parsed).toISOString();
}

interface NormalizedReview {
  reviewId: string;
  reviewedRunId: string;
  verdict: DeliveryFlowReviewVerdict;
  atMs: number;
  at: string;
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
  finishedAtMs: number | null;
  finishedAt: string | null;
  acceptedAtMs: number | null;
  acceptedAt: string | null;
  integratedAtMs: number | null;
  integratedAt: string | null;
  deliveryPersistedAtMs: number | null;
  attempts: number;
  previousRunId: string | null;
  acceptanceState: DeliveryFlowAcceptanceState | null;
  reviews: NormalizedReview[];
}

function normalizeVerdict(value: unknown): DeliveryFlowReviewVerdict | null {
  return typeof value === "string" &&
    (DELIVERY_FLOW_REVIEW_VERDICTS as readonly string[]).includes(value)
    ? (value as DeliveryFlowReviewVerdict)
    : null;
}

function normalizeAcceptanceState(
  value: unknown,
): DeliveryFlowAcceptanceState | null {
  return typeof value === "string" &&
    (DELIVERY_FLOW_ACCEPTANCE_STATES as readonly string[]).includes(value)
    ? (value as DeliveryFlowAcceptanceState)
    : null;
}

function normalizeReview(
  raw: DeliveryFlowReviewRecord | unknown,
  fallbackReviewedRunId?: string,
): NormalizedReview | null {
  if (!isRecord(raw)) return null;
  const reviewedRunIdRaw =
    typeof raw.reviewedRunId === "string" && raw.reviewedRunId.trim()
      ? raw.reviewedRunId.trim()
      : fallbackReviewedRunId ?? "";
  const atMs = parseTimestamp(raw.at);
  const verdict = normalizeVerdict(raw.verdict);
  if (!reviewedRunIdRaw || atMs === null || !verdict) return null;
  const at = new Date(atMs).toISOString();
  const reviewId =
    typeof raw.reviewId === "string" && raw.reviewId.trim()
      ? raw.reviewId.trim()
      : `review:${reviewedRunIdRaw}:${at}:${verdict}`;
  return {
    reviewId,
    reviewedRunId: reviewedRunIdRaw,
    verdict,
    atMs,
    at,
  };
}

function normalizeInput(input: DeliveryFlowInput): {
  runs: NormalizedRun[];
  reviewsByRunId: Map<string, NormalizedReview[]>;
  reviewRecords: NormalizedReview[];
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
    const finishedAtMs = parseTimestamp(raw.finishedAt);
    const acceptedAtMs = parseTimestamp(raw.acceptedAt);
    const integratedAtMs = parseTimestamp(raw.integratedAt);
    const deliveryPersistedAtMs = parseTimestamp(raw.deliveryPersistedAt);
    const attempts =
      typeof raw.attempts === "number" &&
      Number.isFinite(raw.attempts) &&
      raw.attempts >= 0
        ? Math.floor(raw.attempts)
        : 0;
    const embedded = Array.isArray(raw.reviews)
      ? raw.reviews
          .map((entry) => normalizeReview(entry, runId))
          .filter((entry): entry is NormalizedReview => entry !== null)
      : [];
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
      finishedAtMs,
      finishedAt:
        finishedAtMs === null ? null : new Date(finishedAtMs).toISOString(),
      acceptedAtMs,
      acceptedAt:
        acceptedAtMs === null ? null : new Date(acceptedAtMs).toISOString(),
      integratedAtMs,
      integratedAt:
        integratedAtMs === null ? null : new Date(integratedAtMs).toISOString(),
      deliveryPersistedAtMs,
      attempts,
      previousRunId:
        typeof raw.previousRunId === "string" && raw.previousRunId.trim()
          ? raw.previousRunId.trim()
          : null,
      acceptanceState: normalizeAcceptanceState(raw.acceptanceState),
      reviews: embedded,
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
  const allReviews: NormalizedReview[] = [];
  for (const run of normalizedRuns) allReviews.push(...run.reviews);
  const rawReviews = Array.isArray(input.reviews) ? input.reviews : [];
  for (const raw of rawReviews) {
    const review = normalizeReview(raw);
    if (review) allReviews.push(review);
  }
  const reviewsByRunId = new Map<string, NormalizedReview[]>();
  const reviewRecords: NormalizedReview[] = [];
  for (const review of allReviews) {
    if (!runIds.has(review.reviewedRunId)) continue;
    reviewRecords.push(review);
    const list = reviewsByRunId.get(review.reviewedRunId) ?? [];
    list.push(review);
    reviewsByRunId.set(review.reviewedRunId, list);
  }
  for (const [runId, list] of reviewsByRunId) {
    const seen = new Set<string>();
    const deduped = list
      .sort(
        (left, right) =>
          left.atMs - right.atMs ||
          compareCodePoints(left.reviewId, right.reviewId) ||
          compareCodePoints(left.verdict, right.verdict),
      )
      .filter((review) => {
        if (seen.has(review.reviewId)) return false;
        seen.add(review.reviewId);
        return true;
      });
    reviewsByRunId.set(runId, deduped);
  }
  const sortedReviewRecords = [...reviewRecords].sort(
    (left, right) =>
      left.atMs - right.atMs ||
      compareCodePoints(left.reviewId, right.reviewId) ||
      compareCodePoints(left.reviewedRunId, right.reviewedRunId),
  );
  return {
    runs: normalizedRuns,
    reviewsByRunId,
    reviewRecords: sortedReviewRecords,
  };
}

function normalizedInputPayload(
  normalized: ReturnType<typeof normalizeInput>,
): unknown {
  return {
    runs: normalized.runs.map((run) => ({
      runId: run.runId,
      projectId: run.projectId,
      missionId: run.missionId,
      task: run.task,
      ticketRef: run.ticketRef,
      status: run.status,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
      acceptedAt: run.acceptedAt,
      integratedAt: run.integratedAt,
      attempts: run.attempts,
      previousRunId: run.previousRunId,
      acceptanceState: run.acceptanceState,
      reviews: (normalized.reviewsByRunId.get(run.runId) ?? []).map(
        (review) => ({
          reviewId: review.reviewId,
          reviewedRunId: review.reviewedRunId,
          verdict: review.verdict,
          at: review.at,
        }),
      ),
    })),
  };
}

export function deliveryFlowInputChecksum(input: DeliveryFlowInput): string {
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

function aggregateDuration(
  values: readonly number[],
  aggregate: DeliveryFlowDurationAggregate,
  digits: number,
): number | null {
  if (values.length === 0) return null;
  if (aggregate === "median") {
    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    const median =
      sorted.length % 2 === 1
        ? sorted[middle]!
        : (sorted[middle - 1]! + sorted[middle]!) / 2;
    return roundTo(median, digits);
  }
  const total = values.reduce((sum, value) => sum + value, 0);
  return roundTo(total / values.length, digits);
}

function computeValuesForRuns(
  runs: readonly NormalizedRun[],
  reviewsByRunId: Map<string, NormalizedReview[]>,
  parameters: DeliveryFlowDefinitionParameters,
): DeliveryFlowMetricValues {
  let acceptedDeliveries = 0;
  let attempts = 0;
  const timeToIntegrationValues: number[] = [];
  let firstReviewReviewed = 0;
  let firstReviewApproved = 0;
  const timeInReviewValues: number[] = [];
  const acceptedStates = new Set(parameters.acceptedStates);

  for (const run of runs) {
    attempts += run.attempts;
    const accepted =
      run.acceptanceState !== null && acceptedStates.has(run.acceptanceState);
    if (accepted) acceptedDeliveries += 1;
    if (run.integratedAtMs !== null) {
      const start =
        parameters.timeToIntegrationStart === "createdAt"
          ? run.createdAtMs
          : parameters.timeToIntegrationStart === "finishedAt"
            ? run.finishedAtMs
            : run.acceptedAtMs;
      if (start !== null && run.integratedAtMs >= start) {
        timeToIntegrationValues.push(run.integratedAtMs - start);
      }
    }
    const reviews = reviewsByRunId.get(run.runId) ?? [];
    if (reviews.length > 0) {
      firstReviewReviewed += 1;
      if (reviews[0]!.verdict === "approved") firstReviewApproved += 1;
    }
    if (accepted || run.integratedAtMs !== null) {
      const start =
        run.deliveryPersistedAtMs ?? run.finishedAtMs ?? run.createdAtMs;
      const end = run.integratedAtMs ?? run.acceptedAtMs;
      if (end !== null && end >= start) {
        timeInReviewValues.push(end - start);
      }
    }
  }

  const runsCount = runs.length;
  return {
    acceptedDeliveries,
    runs: runsCount,
    attempts,
    timeToIntegrationMs: aggregateDuration(
      timeToIntegrationValues,
      parameters.durationAggregate,
      parameters.durationRoundingDigits,
    ),
    timeToIntegrationSamples: timeToIntegrationValues.length,
    firstReviewApprovalRate:
      firstReviewReviewed > 0
        ? roundTo(
            firstReviewApproved / firstReviewReviewed,
            parameters.ratioRoundingDigits,
          )
        : null,
    firstReviewApproved,
    firstReviewReviewed,
    runsPerAcceptedDelivery:
      acceptedDeliveries > 0
        ? roundTo(
            runsCount / acceptedDeliveries,
            parameters.ratioRoundingDigits,
          )
        : null,
    timeInReviewAndIntegrationMs: aggregateDuration(
      timeInReviewValues,
      parameters.durationAggregate,
      parameters.durationRoundingDigits,
    ),
    timeInReviewAndIntegrationSamples: timeInReviewValues.length,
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
  definition: DeliveryFlowMetricDefinition | undefined,
): DeliveryFlowMetricDefinition {
  if (!definition) return DELIVERY_FLOW_DEFINITION_V1;
  const validated = validateDeliveryFlowMetricDefinitionContent({
    id: definition.id,
    title: definition.title,
    description: definition.description,
    formulas: definition.formulas,
    parameters: definition.parameters,
    aggregation: definition.aggregation,
  });
  if (!validated.ok) {
    throw new Error(
      `invalid delivery flow metric definition: ${validated.errors.join("; ")}`,
    );
  }
  return buildDeliveryFlowMetricDefinition(
    validated.content,
    definition.version,
  );
}

export function computeDeliveryFlowMetrics(
  input: DeliveryFlowInput,
  options: DeliveryFlowComputeOptions = {},
): DeliveryFlowMetricsResult {
  const definition = resolveDefinition(options.definition);
  const normalized = normalizeInput(input);
  const scope = options.scope ?? { kind: "global", id: null };
  const summary = computeValuesForRuns(
    normalized.runs,
    normalized.reviewsByRunId,
    definition.parameters,
  );
  const byRun: DeliveryFlowRunMetrics[] = normalized.runs.map((run) => {
    const values = computeValuesForRuns(
      [run],
      normalized.reviewsByRunId,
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
  });

  const projects = new Map<string, NormalizedRun[]>();
  for (const run of normalized.runs) {
    const list = projects.get(run.projectId) ?? [];
    list.push(run);
    projects.set(run.projectId, list);
  }
  const byProject: DeliveryFlowProjectMetrics[] = [...projects.entries()]
    .sort(([left], [right]) => compareCodePoints(left, right))
    .map(([projectId, runs]) => ({
      projectId,
      ...computeValuesForRuns(
        runs,
        normalized.reviewsByRunId,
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
  const byMission: DeliveryFlowMissionMetrics[] = [...missions.entries()]
    .sort(([left], [right]) => compareCodePoints(left, right))
    .map(([missionId, entry]) => ({
      missionId,
      projectId: entry.projectId,
      ...computeValuesForRuns(
        entry.runs,
        normalized.reviewsByRunId,
        definition.parameters,
      ),
    }));

  return {
    definition,
    scope,
    generatedAt: isoNow(options.now),
    inputChecksum: deliveryFlowInputChecksum(input),
    summary,
    byRun,
    byProject,
    byMission,
  };
}
