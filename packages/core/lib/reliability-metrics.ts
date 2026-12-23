import { createHash } from "node:crypto";
import { compareCodePoints, isRecord } from "./decision-helpers";
import {
  FAILURE_CATEGORIES,
  FAILURE_CAUSES,
  type FailureCategory,
  type FailureCause,
} from "./failures";
import { containsSensitiveText } from "./redaction";

export const RELIABILITY_DEFINITION_ID = "reliability";
export const RELIABILITY_DEFINITION_VERSION = 1;

export const RELIABILITY_METRIC_KEYS = [
  "functionalRegressions",
  "infrastructureIncidents",
] as const;
export type ReliabilityMetricKey = (typeof RELIABILITY_METRIC_KEYS)[number];

export interface ReliabilityDefinitionParameters {
  functionalCategories: FailureCategory[];
  infrastructureCategories: FailureCategory[];
}

export interface ReliabilityDefinitionAggregation {
  scopes: ["run", "project", "mission"];
  unit: "run";
  ordering: "timestamp-asc-then-id-asc";
}

export interface ReliabilityMetricDefinitionContent {
  id: string;
  title: string;
  description: string | null;
  formulas: Record<ReliabilityMetricKey, string>;
  parameters: ReliabilityDefinitionParameters;
  aggregation: ReliabilityDefinitionAggregation;
}

export interface ReliabilityMetricDefinition
  extends ReliabilityMetricDefinitionContent {
  version: number;
  hash: string;
}

export type ReliabilityMetricDefinitionValidation =
  | { ok: true; content: ReliabilityMetricDefinitionContent }
  | { ok: false; reasons: string[]; errors: string[] };

export type ReliabilityMetricDefinitionRegistration =
  | {
      ok: true;
      content: ReliabilityMetricDefinitionContent;
      requestedVersion: number | null;
    }
  | { ok: false; reasons: string[]; errors: string[] };

export type ReliabilityDefinitionVersionPlan =
  | {
      ok: true;
      action: "created" | "existing";
      definition: ReliabilityMetricDefinition;
    }
  | {
      ok: false;
      reason: "invalid-version" | "version-conflict";
      error: string;
    };

export interface ReliabilityFailureRecord {
  category?: FailureCategory | string | null;
  cause?: string | null;
  functionalRegression?: boolean | null;
}

export interface ReliabilityRunRecord {
  runId: string;
  projectId: string;
  missionId?: string | null;
  task?: string | null;
  ticketRef?: string | null;
  status?: string | null;
  createdAt: string;
  failure?: ReliabilityFailureRecord | null;
}

export interface ReliabilityInput {
  runs: readonly ReliabilityRunRecord[];
}

export interface ReliabilityMetricValues {
  runs: number;
  failures: number;
  functionalRegressions: number;
  infrastructureIncidents: number;
  otherFailures: number;
  byCategory: Record<FailureCategory, number>;
  byCause: Record<string, number>;
}

export interface ReliabilityRunMetrics extends ReliabilityMetricValues {
  runId: string;
  projectId: string;
  missionId: string | null;
  task: string | null;
  ticketRef: string | null;
  status: string | null;
  createdAt: string;
  failureCategory: FailureCategory | null;
  failureCause: FailureCause | null;
}

export interface ReliabilityProjectMetrics extends ReliabilityMetricValues {
  projectId: string;
}

export interface ReliabilityMissionMetrics extends ReliabilityMetricValues {
  missionId: string;
  projectId: string;
}

export type ReliabilityScopeKind = "global" | "run" | "project" | "mission";

export interface ReliabilityScope {
  kind: ReliabilityScopeKind;
  id: string | null;
}

export interface ReliabilityMetricsResult {
  definition: ReliabilityMetricDefinition;
  scope: ReliabilityScope;
  generatedAt: string;
  inputChecksum: string;
  summary: ReliabilityMetricValues;
  byRun: ReliabilityRunMetrics[];
  byProject: ReliabilityProjectMetrics[];
  byMission: ReliabilityMissionMetrics[];
}

export interface ReliabilityComputeOptions {
  definition?: ReliabilityMetricDefinition;
  scope?: ReliabilityScope;
  now?: Date | string;
}

export const RELIABILITY_DEFINITION_CONTENT_V1: ReliabilityMetricDefinitionContent =
  {
    id: RELIABILITY_DEFINITION_ID,
    title: "Métricas versionadas de regressões e incidentes de infraestrutura",
    description:
      "Definições determinísticas de regressões funcionais e incidentes de infraestrutura calculadas a partir da classificação de falha ambiente versus funcional persistida por Run.",
    formulas: {
      functionalRegressions:
        "contagem de Runs com classificação de falha cuja categoria pertence às categorias funcionais da definição",
      infrastructureIncidents:
        "contagem de Runs com classificação de falha cuja categoria pertence às categorias de infraestrutura da definição; falha de ambiente nunca incrementa regressão funcional",
    },
    parameters: {
      functionalCategories: ["functional"],
      infrastructureCategories: ["environment"],
    },
    aggregation: {
      scopes: ["run", "project", "mission"],
      unit: "run",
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
  content: ReliabilityMetricDefinitionContent,
  version: number,
): string {
  return JSON.stringify({
    id: content.id,
    version,
    title: content.title,
    description: content.description,
    formulas: {
      functionalRegressions: content.formulas.functionalRegressions,
      infrastructureIncidents: content.formulas.infrastructureIncidents,
    },
    parameters: {
      functionalCategories: [...content.parameters.functionalCategories],
      infrastructureCategories: [...content.parameters.infrastructureCategories],
    },
    aggregation: {
      scopes: [...content.aggregation.scopes],
      unit: content.aggregation.unit,
      ordering: content.aggregation.ordering,
    },
  });
}

export function reliabilityMetricDefinitionHash(
  content: ReliabilityMetricDefinitionContent,
  version: number,
): string {
  return createHash("sha256")
    .update(canonicalDefinitionPayload(content, version), "utf8")
    .digest("hex");
}

function validationFailure(
  reasons: Set<string>,
  errors: string[],
): ReliabilityMetricDefinitionValidation {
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

function validateCategoryList(
  raw: unknown,
  field: string,
  fail: (reason: string, error: string) => null,
): FailureCategory[] | null {
  if (!Array.isArray(raw) || raw.length === 0) {
    fail(
      "invalid-definition",
      `$.parameters.${field} must be a non-empty array`,
    );
    return null;
  }
  const categories: FailureCategory[] = [];
  for (const entry of raw) {
    if (
      typeof entry !== "string" ||
      !(FAILURE_CATEGORIES as readonly string[]).includes(entry)
    ) {
      fail(
        "invalid-definition",
        `$.parameters.${field} contains an unknown failure category`,
      );
      return null;
    }
    if (categories.includes(entry as FailureCategory)) {
      fail(
        "invalid-definition",
        `$.parameters.${field} must not contain duplicates`,
      );
      return null;
    }
    categories.push(entry as FailureCategory);
  }
  return categories;
}

function validateContentInternal(raw: unknown): {
  content: ReliabilityMetricDefinitionContent | null;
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
  if (id !== RELIABILITY_DEFINITION_ID) {
    fail(
      "invalid-definition",
      `$.id must be ${RELIABILITY_DEFINITION_ID}`,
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

  const formulas = {} as Record<ReliabilityMetricKey, string>;
  if (!isRecord(raw.formulas)) {
    fail("invalid-definition", "$.formulas must be an object");
  } else {
    for (const key of Object.keys(raw.formulas)) {
      if (!(RELIABILITY_METRIC_KEYS as readonly string[]).includes(key)) {
        fail("invalid-definition", `unexpected key at $.formulas.${key}`);
      }
    }
    for (const key of RELIABILITY_METRIC_KEYS) {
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

  let parameters: ReliabilityDefinitionParameters | null = null;
  if (!isRecord(raw.parameters)) {
    fail("invalid-definition", "$.parameters must be an object");
  } else {
    const allowedParamKeys = new Set([
      "functionalCategories",
      "infrastructureCategories",
    ]);
    for (const key of Object.keys(raw.parameters)) {
      if (!allowedParamKeys.has(key)) {
        fail("invalid-definition", `unexpected key at $.parameters.${key}`);
      }
    }
    const functionalCategories = validateCategoryList(
      raw.parameters.functionalCategories,
      "functionalCategories",
      fail,
    );
    const infrastructureCategories = validateCategoryList(
      raw.parameters.infrastructureCategories,
      "infrastructureCategories",
      fail,
    );
    if (functionalCategories && infrastructureCategories) {
      const overlap = functionalCategories.filter((category) =>
        infrastructureCategories.includes(category),
      );
      if (overlap.length > 0) {
        fail(
          "invalid-definition",
          "$.parameters.functionalCategories and $.parameters.infrastructureCategories must be disjoint",
        );
      } else {
        parameters = { functionalCategories, infrastructureCategories };
      }
    }
  }

  let aggregation: ReliabilityDefinitionAggregation | null = null;
  if (!isRecord(raw.aggregation)) {
    fail("invalid-definition", "$.aggregation must be an object");
  } else {
    const allowedAggregationKeys = new Set(["scopes", "unit", "ordering"]);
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
    if (
      scopesValid &&
      raw.aggregation.unit === "run" &&
      raw.aggregation.ordering === "timestamp-asc-then-id-asc"
    ) {
      aggregation = {
        scopes: ["run", "project", "mission"],
        unit: "run",
        ordering: "timestamp-asc-then-id-asc",
      };
    }
  }

  if (
    errors.length > 0 ||
    id !== RELIABILITY_DEFINITION_ID ||
    !title ||
    !parameters ||
    !aggregation ||
    Object.keys(formulas).length !== RELIABILITY_METRIC_KEYS.length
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

export function validateReliabilityMetricDefinitionContent(
  raw: unknown,
): ReliabilityMetricDefinitionValidation {
  const result = validateContentInternal(raw);
  if (result.content) return { ok: true, content: result.content };
  return validationFailure(result.reasons, result.errors);
}

export function parseReliabilityMetricDefinitionRegistration(
  raw: unknown,
): ReliabilityMetricDefinitionRegistration {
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
  const validated = validateReliabilityMetricDefinitionContent(contentRaw);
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

export function buildReliabilityMetricDefinition(
  content: ReliabilityMetricDefinitionContent,
  version: number,
): ReliabilityMetricDefinition {
  const validated = validateReliabilityMetricDefinitionContent(content);
  if (!validated.ok) {
    throw new Error(
      `invalid reliability metric definition: ${validated.errors.join("; ")}`,
    );
  }
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error(
      "reliability metric definition version must be a positive integer",
    );
  }
  return {
    ...validated.content,
    version,
    hash: reliabilityMetricDefinitionHash(validated.content, version),
  };
}

export const RELIABILITY_DEFINITION_V1: ReliabilityMetricDefinition =
  buildReliabilityMetricDefinition(
    RELIABILITY_DEFINITION_CONTENT_V1,
    RELIABILITY_DEFINITION_VERSION,
  );

export function planReliabilityMetricDefinitionVersion(input: {
  content: ReliabilityMetricDefinitionContent;
  existing: readonly ReliabilityMetricDefinition[];
  requestedVersion?: number | null;
}): ReliabilityDefinitionVersionPlan {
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
          "reliability metric definition version must be a positive integer",
      };
    }
    const candidate = buildReliabilityMetricDefinition(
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
        error: `reliability metric definition version ${requested} is immutable; register a new version`,
      };
    }
    const expected = latest ? latest.version + 1 : 1;
    if (requested !== expected) {
      return {
        ok: false,
        reason: "version-conflict",
        error: `reliability metric definition version must be the next version (${expected})`,
      };
    }
    return { ok: true, action: "created", definition: candidate };
  }
  if (!latest) {
    return {
      ok: true,
      action: "created",
      definition: buildReliabilityMetricDefinition(input.content, 1),
    };
  }
  const sameAsLatest = buildReliabilityMetricDefinition(
    input.content,
    latest.version,
  );
  if (sameAsLatest.hash === latest.hash) {
    return { ok: true, action: "existing", definition: latest };
  }
  return {
    ok: true,
    action: "created",
    definition: buildReliabilityMetricDefinition(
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

function normalizeFailure(
  raw: unknown,
): { category: FailureCategory; cause: FailureCause | null } | null {
  if (!isRecord(raw)) return null;
  const category = raw.category;
  if (
    typeof category !== "string" ||
    !(FAILURE_CATEGORIES as readonly string[]).includes(category)
  ) {
    return null;
  }
  const rawCause = typeof raw.cause === "string" ? raw.cause.trim() : "";
  const cause =
    rawCause && (FAILURE_CAUSES as readonly string[]).includes(rawCause)
      ? (rawCause as FailureCause)
      : null;
  return { category: category as FailureCategory, cause };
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
  failure: { category: FailureCategory; cause: FailureCause | null } | null;
}

function normalizeInput(input: ReliabilityInput): NormalizedRun[] {
  const rawRuns = Array.isArray(input.runs) ? input.runs : [];
  const normalized: NormalizedRun[] = [];
  for (const raw of rawRuns) {
    if (!isRecord(raw)) continue;
    const runId = typeof raw.runId === "string" ? raw.runId.trim() : "";
    const projectId =
      typeof raw.projectId === "string" ? raw.projectId.trim() : "";
    const createdAtMs = parseTimestamp(raw.createdAt);
    if (!runId || !projectId || createdAtMs === null) continue;
    normalized.push({
      runId,
      projectId,
      missionId:
        typeof raw.missionId === "string" && raw.missionId.trim()
          ? raw.missionId.trim()
          : null,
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
      failure: normalizeFailure(raw.failure),
    });
  }
  normalized.sort(
    (left, right) =>
      left.createdAtMs - right.createdAtMs ||
      compareCodePoints(left.runId, right.runId) ||
      compareCodePoints(
        canonicalJson(left.failure),
        canonicalJson(right.failure),
      ),
  );
  const seen = new Set<string>();
  return normalized.filter((run) => {
    if (seen.has(run.runId)) return false;
    seen.add(run.runId);
    return true;
  });
}

function normalizedInputPayload(runs: readonly NormalizedRun[]): unknown {
  return {
    runs: runs.map((run) => ({
      runId: run.runId,
      projectId: run.projectId,
      missionId: run.missionId,
      task: run.task,
      ticketRef: run.ticketRef,
      status: run.status,
      createdAt: run.createdAt,
      failure: run.failure
        ? { category: run.failure.category, cause: run.failure.cause }
        : null,
    })),
  };
}

export function reliabilityInputChecksum(input: ReliabilityInput): string {
  const normalized = normalizeInput(input);
  return createHash("sha256")
    .update(canonicalJson(normalizedInputPayload(normalized)), "utf8")
    .digest("hex");
}

function emptyCategoryCounts(): Record<FailureCategory, number> {
  const counts = {} as Record<FailureCategory, number>;
  for (const category of FAILURE_CATEGORIES) counts[category] = 0;
  return counts;
}

function sortedCauseCounts(
  counts: Map<string, number>,
): Record<string, number> {
  return Object.fromEntries(
    [...counts.entries()].sort(([left], [right]) =>
      compareCodePoints(left, right),
    ),
  );
}

function computeValuesForRuns(
  runs: readonly NormalizedRun[],
  parameters: ReliabilityDefinitionParameters,
): ReliabilityMetricValues {
  const functionalCategories = new Set(parameters.functionalCategories);
  const infrastructureCategories = new Set(
    parameters.infrastructureCategories,
  );
  const byCategory = emptyCategoryCounts();
  const causeCounts = new Map<string, number>();
  let failures = 0;
  let functionalRegressions = 0;
  let infrastructureIncidents = 0;

  for (const run of runs) {
    if (!run.failure) continue;
    failures += 1;
    byCategory[run.failure.category] += 1;
    if (run.failure.cause) {
      causeCounts.set(
        run.failure.cause,
        (causeCounts.get(run.failure.cause) ?? 0) + 1,
      );
    }
    if (functionalCategories.has(run.failure.category)) {
      functionalRegressions += 1;
    } else if (infrastructureCategories.has(run.failure.category)) {
      infrastructureIncidents += 1;
    }
  }
  return {
    runs: runs.length,
    failures,
    functionalRegressions,
    infrastructureIncidents,
    otherFailures: failures - functionalRegressions - infrastructureIncidents,
    byCategory,
    byCause: sortedCauseCounts(causeCounts),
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
  definition: ReliabilityMetricDefinition | undefined,
): ReliabilityMetricDefinition {
  if (!definition) return RELIABILITY_DEFINITION_V1;
  const validated = validateReliabilityMetricDefinitionContent({
    id: definition.id,
    title: definition.title,
    description: definition.description,
    formulas: definition.formulas,
    parameters: definition.parameters,
    aggregation: definition.aggregation,
  });
  if (!validated.ok) {
    throw new Error(
      `invalid reliability metric definition: ${validated.errors.join("; ")}`,
    );
  }
  return buildReliabilityMetricDefinition(
    validated.content,
    definition.version,
  );
}

export function computeReliabilityMetrics(
  input: ReliabilityInput,
  options: ReliabilityComputeOptions = {},
): ReliabilityMetricsResult {
  const definition = resolveDefinition(options.definition);
  const runs = normalizeInput(input);
  const scope = options.scope ?? { kind: "global", id: null };
  const summary = computeValuesForRuns(runs, definition.parameters);
  const byRun: ReliabilityRunMetrics[] = runs.map((run) => {
    const values = computeValuesForRuns([run], definition.parameters);
    return {
      ...values,
      runId: run.runId,
      projectId: run.projectId,
      missionId: run.missionId,
      task: run.task,
      ticketRef: run.ticketRef,
      status: run.status,
      createdAt: run.createdAt,
      failureCategory: run.failure?.category ?? null,
      failureCause: run.failure?.cause ?? null,
    };
  });

  const projects = new Map<string, NormalizedRun[]>();
  for (const run of runs) {
    const list = projects.get(run.projectId) ?? [];
    list.push(run);
    projects.set(run.projectId, list);
  }
  const byProject: ReliabilityProjectMetrics[] = [...projects.entries()]
    .sort(([left], [right]) => compareCodePoints(left, right))
    .map(([projectId, projectRuns]) => ({
      projectId,
      ...computeValuesForRuns(projectRuns, definition.parameters),
    }));

  const missions = new Map<
    string,
    { projectId: string; runs: NormalizedRun[] }
  >();
  for (const run of runs) {
    if (!run.missionId) continue;
    const entry = missions.get(run.missionId) ?? {
      projectId: run.projectId,
      runs: [],
    };
    entry.runs.push(run);
    missions.set(run.missionId, entry);
  }
  const byMission: ReliabilityMissionMetrics[] = [...missions.entries()]
    .sort(([left], [right]) => compareCodePoints(left, right))
    .map(([missionId, entry]) => ({
      missionId,
      projectId: entry.projectId,
      ...computeValuesForRuns(entry.runs, definition.parameters),
    }));

  return {
    definition,
    scope,
    generatedAt: isoNow(options.now),
    inputChecksum: reliabilityInputChecksum(input),
    summary,
    byRun,
    byProject,
    byMission,
  };
}
