export const FALLBACK_TAXONOMY_VERSION = 1;

export const FALLBACK_CAUSES = [
  "quota-exhausted",
  "model-unavailable",
  "temporary-limit",
  "api-failure",
  "runner-saturation",
  "harness-failure",
  "insufficient-context",
  "inadequate-result",
  "invalid-authorization",
] as const;

export type FallbackCause = (typeof FALLBACK_CAUSES)[number];

export const FALLBACK_DIMENSIONS = [
  "model",
  "provider",
  "effort",
  "runner",
  "harness",
] as const;

export type FallbackDimension = (typeof FALLBACK_DIMENSIONS)[number];

export const FALLBACK_RESTRICTIONS = [
  "policy",
  "quality",
  "permissions",
  "privacy",
  "budget",
] as const;

export type FallbackRestriction = (typeof FALLBACK_RESTRICTIONS)[number];

export interface FallbackCauseDefinition {
  cause: FallbackCause;
  description: string;
  dimensions: readonly FallbackDimension[];
  restrictions: readonly FallbackRestriction[];
  fallbackAllowed: boolean;
}

export interface FallbackTaxonomy {
  version: number;
  causes: readonly FallbackCauseDefinition[];
}

const ALL_RESTRICTIONS: readonly FallbackRestriction[] = Object.freeze([
  ...FALLBACK_RESTRICTIONS,
]);

function definition(
  cause: FallbackCause,
  description: string,
  dimensions: readonly FallbackDimension[],
  fallbackAllowed = true,
): FallbackCauseDefinition {
  return Object.freeze({
    cause,
    description,
    dimensions: Object.freeze([...dimensions]),
    restrictions: ALL_RESTRICTIONS,
    fallbackAllowed,
  });
}

export const FALLBACK_TAXONOMY: FallbackTaxonomy = Object.freeze({
  version: FALLBACK_TAXONOMY_VERSION,
  causes: Object.freeze([
    definition(
      "quota-exhausted",
      "Cota do provedor, conta ou modelo esgotada na janela vigente.",
      ["provider", "model"],
    ),
    definition(
      "model-unavailable",
      "Modelo ausente do catálogo ou indisponível no provedor.",
      ["model"],
    ),
    definition(
      "temporary-limit",
      "Limite temporário ou taxa do provedor, sem esgotamento definitivo.",
      ["provider", "model"],
    ),
    definition(
      "api-failure",
      "Falha de API ou transporte do provedor.",
      ["provider"],
    ),
    definition(
      "runner-saturation",
      "Runner saturado, sem capacidade ou indisponível para a Task.",
      ["runner"],
    ),
    definition(
      "harness-failure",
      "Falha, crash ou timeout do Harness.",
      ["model", "harness"],
    ),
    definition(
      "insufficient-context",
      "Contexto insuficiente para o modelo ou empacotamento incompatível.",
      ["model", "harness"],
    ),
    definition(
      "inadequate-result",
      "Resultado produzido não atende verificações ou critérios de aceite.",
      ["effort", "model"],
    ),
    definition(
      "invalid-authorization",
      "Autorização inválida ou recusada; encerra sem Fallback.",
      [],
      false,
    ),
  ]),
});

export function isFallbackCause(value: unknown): value is FallbackCause {
  return (
    typeof value === "string" &&
    (FALLBACK_CAUSES as readonly string[]).includes(value)
  );
}

export function isFallbackDimension(
  value: unknown,
): value is FallbackDimension {
  return (
    typeof value === "string" &&
    (FALLBACK_DIMENSIONS as readonly string[]).includes(value)
  );
}

export function isFallbackRestriction(
  value: unknown,
): value is FallbackRestriction {
  return (
    typeof value === "string" &&
    (FALLBACK_RESTRICTIONS as readonly string[]).includes(value)
  );
}

export function getFallbackCauseDefinition(
  cause: unknown,
): FallbackCauseDefinition | null {
  if (!isFallbackCause(cause)) return null;
  return FALLBACK_TAXONOMY.causes.find((entry) => entry.cause === cause) ?? null;
}

export function validateFallbackTaxonomy(
  taxonomy: unknown = FALLBACK_TAXONOMY,
): string[] {
  const errors: string[] = [];
  if (typeof taxonomy !== "object" || taxonomy === null || Array.isArray(taxonomy)) {
    return ["taxonomy must be an object"];
  }
  const value = taxonomy as Record<string, unknown>;
  if (
    typeof value.version !== "number" ||
    !Number.isSafeInteger(value.version) ||
    value.version < 1
  ) {
    errors.push("taxonomy version must be a positive integer");
  }
  if (!Array.isArray(value.causes)) {
    errors.push("taxonomy causes must be a list");
    return errors;
  }
  const seen = new Set<string>();
  for (const entry of value.causes) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      errors.push("cause definition must be an object");
      continue;
    }
    const cause = (entry as Record<string, unknown>).cause;
    if (!isFallbackCause(cause)) {
      errors.push(`unknown cause: ${String(cause)}`);
      continue;
    }
    if (seen.has(cause)) {
      errors.push(`duplicate cause: ${cause}`);
      continue;
    }
    seen.add(cause);
    const record = entry as Record<string, unknown>;
    if (!Array.isArray(record.dimensions)) {
      errors.push(`${cause} dimensions must be a list`);
    } else if (!record.dimensions.every(isFallbackDimension)) {
      errors.push(`${cause} has an unknown dimension`);
    }
    if (!Array.isArray(record.restrictions)) {
      errors.push(`${cause} restrictions must be a list`);
    } else if (
      !record.restrictions.every(isFallbackRestriction) ||
      [...record.restrictions].sort().join(",") !==
        [...FALLBACK_RESTRICTIONS].sort().join(",")
    ) {
      errors.push(`${cause} must declare every non-bypassable restriction`);
    }
    if (typeof record.fallbackAllowed !== "boolean") {
      errors.push(`${cause} fallbackAllowed must be a boolean`);
    }
    if (cause === "invalid-authorization") {
      if (
        Array.isArray(record.dimensions) &&
        record.dimensions.length > 0
      ) {
        errors.push("invalid-authorization cannot allow Fallback dimensions");
      }
      if (record.fallbackAllowed !== false) {
        errors.push("invalid-authorization cannot allow Fallback");
      }
    }
  }
  for (const cause of FALLBACK_CAUSES) {
    if (!seen.has(cause)) errors.push(`missing cause: ${cause}`);
  }
  return errors;
}

export const FALLBACK_EVIDENCE_SOURCES = [
  "harness",
  "environment",
  "model-event",
  "run-status",
  "context",
  "verification",
  "authorization-event",
  "capacity-stage",
  "run-event",
] as const;

export type FallbackEvidenceSource =
  (typeof FALLBACK_EVIDENCE_SOURCES)[number];

export const FALLBACK_EVIDENCE_CODES = [
  "permission-denied",
  "authorization-refused",
  "quota-exhausted",
  "model-not-found",
  "rate-limit",
  "api-failure",
  "capacity-denied",
  "resource-pressure",
  "host-loss",
  "heartbeat-loss",
  "shared-resource-conflict",
  "timeout",
  "harness-error",
  "context-limit",
  "packaging-failed",
  "verification-failed",
  "result-inadequate",
] as const;

export type FallbackEvidenceCode = (typeof FALLBACK_EVIDENCE_CODES)[number];

const EVIDENCE_CAUSE: Record<FallbackEvidenceCode, FallbackCause> = {
  "permission-denied": "invalid-authorization",
  "authorization-refused": "invalid-authorization",
  "quota-exhausted": "quota-exhausted",
  "model-not-found": "model-unavailable",
  "rate-limit": "temporary-limit",
  "api-failure": "api-failure",
  "capacity-denied": "runner-saturation",
  "resource-pressure": "runner-saturation",
  "host-loss": "runner-saturation",
  "heartbeat-loss": "runner-saturation",
  "shared-resource-conflict": "runner-saturation",
  timeout: "harness-failure",
  "harness-error": "harness-failure",
  "context-limit": "insufficient-context",
  "packaging-failed": "insufficient-context",
  "verification-failed": "inadequate-result",
  "result-inadequate": "inadequate-result",
};

const CAUSE_PRECEDENCE: readonly FallbackCause[] = [
  "invalid-authorization",
  "runner-saturation",
  "api-failure",
  "model-unavailable",
  "quota-exhausted",
  "temporary-limit",
  "insufficient-context",
  "harness-failure",
  "inadequate-result",
];

const SAFE_EVIDENCE_STATES = new Set([
  "unauthorized",
  "forbidden",
  "permission-denied",
  "quota-exhausted",
  "model-not-found",
  "model-unavailable",
  "rate-limit",
  "temporary-limit",
  "api-failure",
  "unavailable",
  "overloaded",
  "timeout",
  "context-limit",
  "packaging-failed",
  "verification-failed",
  "inadequate-result",
  "capacity-denied",
  "resource-pressure",
  "host-loss",
  "heartbeat-loss",
  "shared-resource-conflict",
  "pressure",
  "critical",
  "emergency",
  "recovery",
  "missing",
  "corrupt",
  "invalid",
  "forbidden-content",
  "unsupported-version",
  "too-large",
  "divergent",
  "symlink",
  "unsafe-path",
  "write-failed",
  "shared-resource",
  "reservation-expired",
  "reservation-missing",
  "shared-resources-unconfirmed",
  "capacity",
  "heartbeat-stale",
  "offer-expired",
  "offer-missing",
  "offer-released",
  "offer-unconfirmed",
  "offer-holder-mismatch",
  "runtime-absent",
  "interrupted-no-delivery",
  "capacity-reservation-expired",
  "capacity-reservation-missing",
  "denied",
]);

export interface FallbackEvidenceFact {
  source: string;
  code: string;
  status?: number | null;
  state?: string | null;
  at?: string | null;
}

export interface FallbackEvidenceSummary {
  source: FallbackEvidenceSource;
  code: FallbackEvidenceCode;
  status?: number;
  state?: string;
  at?: string;
}

export interface FallbackClassification {
  taxonomyVersion: number;
  cause: FallbackCause;
  fallbackAllowed: boolean;
  allowedDimensions: FallbackDimension[];
  restrictions: FallbackRestriction[];
  evidence: FallbackEvidenceSummary[];
  evidenceSummary: string;
  classifiedAt: string;
}

export interface HarnessErrorReport {
  code?: string | null;
  status?: number | null;
  statusCode?: number | null;
  state?: string | null;
  name?: string | null;
}

export interface HarnessFailureReport {
  exitCode?: number | null;
  timedOut?: boolean | null;
  signal?: string | null;
  finishReason?: string | null;
  errorEvents?: readonly HarnessErrorReport[] | null;
  /** Free text accepted for compatibility but never used as evidence. */
  stderr?: unknown;
  output?: unknown;
  error?: unknown;
}

export interface FallbackEnvironmentFacts {
  stage?: string | null;
  capacityDenied?: boolean | null;
  runnerSaturated?: boolean | null;
  sharedResourceConflict?: boolean | null;
  hostLost?: boolean | null;
  heartbeatLost?: boolean | null;
}

export interface FallbackModelFailureFacts {
  model?: string | null;
  reason?: string | null;
  cause?: string | null;
  fallbackCause?: string | null;
  code?: string | null;
  status?: number | null;
  state?: string | null;
  evidence?: readonly unknown[] | null;
  evidenceSummary?: unknown;
  fallbackEvidence?: readonly unknown[] | null;
  /** Free text accepted for compatibility but never used as evidence. */
  error?: unknown;
  message?: unknown;
}

export interface FallbackVerificationFacts {
  deliveryVerified?: boolean | null;
  artifactsVerified?: boolean | null;
  checksPassed?: boolean | null;
  checksFailed?: number;
}

export interface ClassifyFallbackCauseInput {
  evidence?: readonly FallbackEvidenceFact[] | null;
  harness?: HarnessFailureReport | null;
  environment?: FallbackEnvironmentFacts | null;
  modelFailure?: FallbackModelFailureFacts | null;
  contextReason?: string | null;
  verification?: FallbackVerificationFacts | null;
  authorizationRefused?: boolean;
  now?: Date | string;
  /** Free text accepted for compatibility but never used as evidence. */
  error?: unknown;
  agentText?: unknown;
  report?: unknown;
  result?: Record<string, unknown> | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isoNow(input: Date | string | undefined): string {
  if (input instanceof Date) return input.toISOString();
  if (typeof input === "string" && input.length > 0) return input;
  return new Date().toISOString();
}

function normalizeToken(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function validStatus(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 100 &&
    value <= 599
    ? value
    : null;
}

function safeState(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (!SAFE_EVIDENCE_STATES.has(normalized)) return null;
  return normalized;
}

function safeAt(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || value.length > 64) return null;
  return value;
}

function isEvidenceSource(value: unknown): value is FallbackEvidenceSource {
  return (
    typeof value === "string" &&
    (FALLBACK_EVIDENCE_SOURCES as readonly string[]).includes(value)
  );
}

function isEvidenceCode(value: unknown): value is FallbackEvidenceCode {
  return (
    typeof value === "string" &&
    (FALLBACK_EVIDENCE_CODES as readonly string[]).includes(value)
  );
}

function normalizeFact(
  input: FallbackEvidenceFact,
  defaultSource: FallbackEvidenceSource = "run-event",
): FallbackEvidenceSummary | null {
  if (!isPlainObject(input)) return null;
  const source = isEvidenceSource(input.source)
    ? input.source
    : defaultSource;
  const normalizedCode = normalizeToken(input.code);
  const code = FALLBACK_EVIDENCE_CODES.find(
    (candidate) => normalizeToken(candidate) === normalizedCode,
  );
  if (!code) return null;
  const status = validStatus(input.status);
  const state = safeState(input.state);
  const at = safeAt(input.at);
  return {
    source,
    code,
    ...(status !== null ? { status } : {}),
    ...(state !== null ? { state } : {}),
    ...(at !== null ? { at } : {}),
  };
}

function addSummary(
  facts: FallbackEvidenceSummary[],
  entry: FallbackEvidenceSummary | null,
): void {
  if (!entry) return;
  if (
    facts.some(
      (existing) =>
        existing.source === entry.source &&
        existing.code === entry.code &&
        existing.status === entry.status &&
        existing.state === entry.state &&
        existing.at === entry.at,
    )
  )
    return;
  facts.push(entry);
}

function evidence(
  source: FallbackEvidenceSource,
  code: FallbackEvidenceCode,
  extras: { status?: number | null; state?: string | null; at?: string | null } = {},
): FallbackEvidenceSummary {
  const status = validStatus(extras.status);
  const state = safeState(extras.state);
  const at = safeAt(extras.at);
  return {
    source,
    code,
    ...(status !== null ? { status } : {}),
    ...(state !== null ? { state } : {}),
    ...(at !== null ? { at } : {}),
  };
}

function classifyHarnessCodeToken(token: string): FallbackEvidenceCode | null {
  const value = token;
  if (!value) return null;
  if (
    [
      "unauthorized",
      "forbidden",
      "permission_denied",
      "invalid_api_key",
      "authentication_failed",
      "authentication_error",
      "permission_error",
      "access_denied",
    ].includes(value)
  )
    return "permission-denied";
  if (
    [
      "insufficient_quota",
      "quota_exhausted",
      "quota_exceeded",
      "billing_hard_limit_reached",
      "billing_limit",
      "out_of_quota",
    ].includes(value)
  )
    return "quota-exhausted";
  if (
    [
      "model_not_found",
      "model_unavailable",
      "model_missing",
      "model_not_supported",
      "unknown_model",
      "model_error",
    ].includes(value)
  )
    return "model-not-found";
  if (
    [
      "rate_limit_exceeded",
      "rate_limited",
      "rate_limit_error",
      "too_many_requests",
      "temporary_limit",
      "overloaded",
      "overloaded_error",
      "service_overloaded",
    ].includes(value)
  )
    return "rate-limit";
  if (
    [
      "context_length_exceeded",
      "context_overflow",
      "context_limit",
      "insufficient_context",
      "too_many_tokens",
      "maximum_context_length",
      "token_limit_exceeded",
    ].includes(value)
  )
    return "context-limit";
  if (
    [
      "api_failure",
      "api_error",
      "provider_unavailable",
      "service_unavailable",
      "unavailable",
      "bad_gateway",
      "gateway_timeout",
      "internal_error",
      "server_error",
      "econnreset",
      "etimedout",
      "econnrefused",
      "eai_again",
      "network_error",
      "connection_error",
      "timeout",
    ].includes(value)
  )
    return "api-failure";
  return null;
}

function classifyHarnessStateToken(token: string): FallbackEvidenceCode | null {
  const value = token;
  if (!value) return null;
  if (["unauthorized", "forbidden", "permission_denied"].includes(value))
    return "permission-denied";
  if (["quota_exhausted", "quota_exhausted_error"].includes(value))
    return "quota-exhausted";
  if (["model_not_found", "model_unavailable"].includes(value))
    return "model-not-found";
  if (["rate_limit", "rate_limited", "temporary_limit", "overloaded"].includes(value))
    return "rate-limit";
  if (["context_limit", "insufficient_context", "context_length_exceeded"].includes(value))
    return "context-limit";
  if (["timeout", "timed_out"].includes(value)) return "timeout";
  if (["verification_failed", "inadequate_result"].includes(value))
    return "result-inadequate";
  if (["resource_pressure"].includes(value)) return "resource-pressure";
  if (["capacity_denied", "runner_saturated"].includes(value))
    return "capacity-denied";
  return null;
}

function factsFromHarnessError(
  error: HarnessErrorReport,
  source: FallbackEvidenceSource,
  at?: string | null,
): FallbackEvidenceSummary[] {
  const facts: FallbackEvidenceSummary[] = [];
  const status = validStatus(error.status ?? error.statusCode);
  const codeToken = normalizeToken(error.code);
  const stateToken = normalizeToken(error.state ?? error.name);
  let mapped =
    classifyHarnessCodeToken(codeToken) ??
    classifyHarnessStateToken(stateToken);
  if (!mapped && status !== null) {
    if (status === 401 || status === 403) mapped = "permission-denied";
    else if (status === 402) mapped = "quota-exhausted";
    else if (status === 404) mapped = "model-not-found";
    else if (status === 429) mapped = "rate-limit";
    else if (status === 408 || status >= 500) mapped = "api-failure";
    else if (status >= 400) mapped = "api-failure";
  }
  if (!mapped) mapped = "harness-error";
  const state = safeState(mapped === "harness-error" ? null : error.state ?? null);
  addSummary(
    facts,
    evidence(source, mapped, {
      status,
      state: state ?? (mapped === "harness-error" ? null : null),
      at,
    }),
  );
  return facts;
}

function factsFromModelFailure(
  input: FallbackModelFailureFacts,
  now: string,
): FallbackEvidenceSummary[] {
  const facts: FallbackEvidenceSummary[] = [];
  const nested = [
    ...(Array.isArray(input.evidence) ? input.evidence : []),
    ...(Array.isArray(input.evidenceSummary) ? input.evidenceSummary : []),
    ...(Array.isArray(input.fallbackEvidence) ? input.fallbackEvidence : []),
  ];
  for (const entry of nested) {
    if (!isPlainObject(entry)) continue;
    addSummary(
      facts,
      normalizeFact(entry as unknown as FallbackEvidenceFact, "model-event"),
    );
  }
  const explicitCause = input.cause ?? input.fallbackCause;
  if (isFallbackCause(explicitCause)) {
    // A claimed cause is trusted only when matching structured evidence
    // exists. Otherwise it is ignored (never synthesized) and classification
    // proceeds from the closed evidence/code/status/legacy-reason fields.
    const relevant = facts.filter(
      (fact) => EVIDENCE_CAUSE[fact.code] === explicitCause,
    );
    if (relevant.length > 0) {
      facts.length = 0;
      for (const fact of relevant) addSummary(facts, fact);
      return facts;
    }
  }
  if (typeof input.code === "string" && input.code.trim()) {
    for (const fact of factsFromHarnessError(
      {
        code: input.code,
        status: input.status,
        state: input.state,
      },
      "model-event",
      now,
    ))
      addSummary(facts, fact);
    return facts;
  }
  const status = validStatus(input.status);
  if (status !== null) {
    for (const fact of factsFromHarnessError(
      { status, state: input.state },
      "model-event",
      now,
    ))
      addSummary(facts, fact);
    return facts;
  }
  // Structured evidence (nested facts, code or status) takes precedence over
  // the coarse legacy reason token; only use the token when no structured
  // evidence exists.
  if (facts.length > 0) return facts;
  const reason = normalizeToken(input.reason);
  const reasonMap: Record<string, FallbackEvidenceCode> = {
    authorization: "authorization-refused",
    shared_resource_scope: "authorization-refused",
    quota: "quota-exhausted",
    unavailable: "api-failure",
    timeout: "timeout",
    harness: "harness-error",
    model_unavailable: "model-not-found",
    temporary_limit: "rate-limit",
    rate_limit: "rate-limit",
    api_failure: "api-failure",
    harness_failure: "harness-error",
    insufficient_context: "context-limit",
    context: "context-limit",
    inadequate_result: "result-inadequate",
    verification: "result-inadequate",
    runner_saturation: "capacity-denied",
    capacity: "capacity-denied",
  };
  const mapped = reasonMap[reason];
  if (mapped)
    addSummary(
      facts,
      evidence("model-event", mapped, {
        status: input.status,
        state: input.state,
        at: now,
      }),
    );
  return facts;
}

function factsFromHarness(
  input: HarnessFailureReport,
  now: string,
): FallbackEvidenceSummary[] {
  const facts: FallbackEvidenceSummary[] = [];
  if (input.timedOut === true)
    addSummary(facts, evidence("harness", "timeout", { at: now }));
  if (Array.isArray(input.errorEvents)) {
    for (const event of input.errorEvents) {
      if (!isPlainObject(event)) continue;
      for (const fact of factsFromHarnessError(event, "harness", now))
        addSummary(facts, fact);
    }
  }
  const finishReason = normalizeToken(input.finishReason);
  if (finishReason === "length")
    addSummary(facts, evidence("harness", "context-limit", { at: now }));
  const exitCode = input.exitCode;
  if (
    typeof exitCode === "number" &&
    Number.isFinite(exitCode) &&
    exitCode !== 0
  )
    addSummary(facts, evidence("harness", "harness-error", { at: now }));
  if (typeof input.signal === "string" && input.signal.trim().length > 0)
    addSummary(facts, evidence("harness", "harness-error", { at: now }));
  return facts;
}

function factsFromEnvironment(
  input: FallbackEnvironmentFacts,
  now: string,
): FallbackEvidenceSummary[] {
  const facts: FallbackEvidenceSummary[] = [];
  const stage = normalizeToken(input.stage);
  if (["pressure", "critical", "emergency", "recovery"].includes(stage))
    addSummary(
      facts,
      evidence("environment", "resource-pressure", {
        state: safeState(stage),
        at: now,
      }),
    );
  if (input.capacityDenied === true || input.runnerSaturated === true)
    addSummary(
      facts,
      evidence("environment", "capacity-denied", { at: now }),
    );
  if (input.sharedResourceConflict === true)
    addSummary(
      facts,
      evidence("environment", "shared-resource-conflict", { at: now }),
    );
  if (input.hostLost === true)
    addSummary(facts, evidence("environment", "host-loss", { at: now }));
  if (input.heartbeatLost === true)
    addSummary(
      facts,
      evidence("environment", "heartbeat-loss", { at: now }),
    );
  return facts;
}

function formatEvidenceSummary(
  cause: FallbackCause,
  evidenceEntries: readonly FallbackEvidenceSummary[],
): string {
  const details = evidenceEntries
    .map((entry) => {
      const extras = [
        entry.status !== undefined ? String(entry.status) : null,
        entry.state ?? null,
      ].filter(Boolean);
      return `${entry.source}:${entry.code}${
        extras.length ? `(${extras.join(",")})` : ""
      }`;
    })
    .join("+");
  return `${cause}: ${details}`;
}

export function classifyFallbackCause(
  input: ClassifyFallbackCauseInput,
): FallbackClassification | null {
  const now = isoNow(input.now);
  const facts: FallbackEvidenceSummary[] = [];

  for (const fact of input.evidence ?? []) {
    addSummary(facts, normalizeFact(fact));
  }
  if (input.modelFailure)
    for (const fact of factsFromModelFailure(input.modelFailure, now))
      addSummary(facts, fact);
  if (input.harness)
    for (const fact of factsFromHarness(input.harness, now))
      addSummary(facts, fact);
  if (input.environment)
    for (const fact of factsFromEnvironment(input.environment, now))
      addSummary(facts, fact);
  if (input.authorizationRefused === true)
    addSummary(
      facts,
      evidence("authorization-event", "authorization-refused", { at: now }),
    );
  if (typeof input.contextReason === "string" && input.contextReason.trim()) {
    const rawReason = input.contextReason.trim().toLowerCase();
    const reason = normalizeToken(input.contextReason);
    if (reason === "unauthorized")
      addSummary(
        facts,
        evidence("context", "authorization-refused", {
          state: "unauthorized",
          at: now,
        }),
      );
    else
      addSummary(
        facts,
        evidence("context", "packaging-failed", {
          state: safeState(rawReason) ?? safeState(reason),
          at: now,
        }),
      );
  }
  if (input.verification) {
    const failed =
      input.verification.deliveryVerified === false ||
      input.verification.artifactsVerified === false ||
      input.verification.checksPassed === false ||
      (typeof input.verification.checksFailed === "number" &&
        input.verification.checksFailed > 0);
    if (failed)
      addSummary(
        facts,
        evidence("verification", "verification-failed", { at: now }),
      );
  }
  if (facts.length === 0) return null;

  for (const cause of CAUSE_PRECEDENCE) {
    const relevant = facts.filter(
      (entry) => EVIDENCE_CAUSE[entry.code] === cause,
    );
    if (relevant.length === 0) continue;
    const definition = getFallbackCauseDefinition(cause)!;
    return {
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      cause,
      fallbackAllowed: definition.fallbackAllowed,
      allowedDimensions: [...definition.dimensions],
      restrictions: [...definition.restrictions],
      evidence: relevant,
      evidenceSummary: formatEvidenceSummary(cause, relevant),
      classifiedAt: now,
    };
  }
  return null;
}

export function fallbackClassificationFromValue(
  value: unknown,
): FallbackClassification | null {
  if (!isPlainObject(value)) return null;
  if (
    value.taxonomyVersion !== FALLBACK_TAXONOMY_VERSION ||
    !isFallbackCause(value.cause) ||
    typeof value.fallbackAllowed !== "boolean" ||
    typeof value.evidenceSummary !== "string" ||
    typeof value.classifiedAt !== "string" ||
    !Array.isArray(value.allowedDimensions) ||
    !Array.isArray(value.restrictions) ||
    !Array.isArray(value.evidence)
  )
    return null;
  const definition = getFallbackCauseDefinition(value.cause)!;
  if (!value.allowedDimensions.every(isFallbackDimension)) return null;
  if (!value.restrictions.every(isFallbackRestriction)) return null;
  if (
    value.fallbackAllowed !== definition.fallbackAllowed ||
    [...value.allowedDimensions].sort().join(",") !==
      [...definition.dimensions].sort().join(",") ||
    [...value.restrictions].sort().join(",") !==
      [...FALLBACK_RESTRICTIONS].sort().join(",")
  )
    return null;
  const evidenceEntries: FallbackEvidenceSummary[] = [];
  for (const entry of value.evidence) {
    if (!isPlainObject(entry)) return null;
    if (
      !isEvidenceSource(entry.source) ||
      !isEvidenceCode(entry.code)
    )
      return null;
    const status = validStatus(entry.status);
    if (entry.status !== undefined && status === null) return null;
    if (entry.state !== undefined && safeState(entry.state) === null)
      return null;
    if (entry.at !== undefined && safeAt(entry.at) === null) return null;
    evidenceEntries.push({
      source: entry.source,
      code: entry.code,
      ...(status !== null ? { status } : {}),
      ...(entry.state !== undefined ? { state: String(entry.state) } : {}),
      ...(entry.at !== undefined ? { at: String(entry.at) } : {}),
    });
  }
  return {
    taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
    cause: value.cause,
    fallbackAllowed: definition.fallbackAllowed,
    allowedDimensions: [...definition.dimensions],
    restrictions: [...definition.restrictions],
    evidence: evidenceEntries,
    evidenceSummary: value.evidenceSummary,
    classifiedAt: value.classifiedAt,
  };
}

export function fallbackClassificationForCause(
  cause: FallbackCause,
  options: {
    evidence?: readonly FallbackEvidenceFact[];
    now?: Date | string;
  } = {},
): FallbackClassification {
  const definition = getFallbackCauseDefinition(cause)!;
  const now = isoNow(options.now);
  const causeCode: Record<FallbackCause, FallbackEvidenceCode> = {
    "quota-exhausted": "quota-exhausted",
    "model-unavailable": "model-not-found",
    "temporary-limit": "rate-limit",
    "api-failure": "api-failure",
    "runner-saturation": "capacity-denied",
    "harness-failure": "harness-error",
    "insufficient-context": "context-limit",
    "inadequate-result": "result-inadequate",
    "invalid-authorization": "authorization-refused",
  };
  const facts: FallbackEvidenceSummary[] = [];
  for (const fact of options.evidence ?? [])
    addSummary(facts, normalizeFact(fact));
  const relevant = facts.filter(
    (entry) => EVIDENCE_CAUSE[entry.code] === cause,
  );
  const chosen =
    relevant.length > 0
      ? relevant
      : [evidence("run-status", causeCode[cause], { at: now })];
  return {
    taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
    cause,
    fallbackAllowed: definition.fallbackAllowed,
    allowedDimensions: [...definition.dimensions],
    restrictions: [...definition.restrictions],
    evidence: chosen,
    evidenceSummary: formatEvidenceSummary(cause, chosen),
    classifiedAt: now,
  };
}

export function fallbackAuditFields(classification: FallbackClassification): {
  fallbackCause: FallbackCause;
  taxonomyVersion: number;
  fallbackAllowed: boolean;
  allowedDimensions: FallbackDimension[];
  restrictions: FallbackRestriction[];
  evidenceSummary: string;
  fallbackEvidence: FallbackEvidenceSummary[];
} {
  return {
    fallbackCause: classification.cause,
    taxonomyVersion: classification.taxonomyVersion,
    fallbackAllowed: classification.fallbackAllowed,
    allowedDimensions: [...classification.allowedDimensions],
    restrictions: [...classification.restrictions],
    evidenceSummary: classification.evidenceSummary,
    fallbackEvidence: classification.evidence.map((entry) => ({ ...entry })),
  };
}

export function formatFallbackTaxonomy(taxonomy: FallbackTaxonomy): string {
  return [
    `Taxonomia de Fallback v${taxonomy.version}`,
    ...taxonomy.causes.map((entry) => {
      const dimensions = entry.dimensions.length
        ? entry.dimensions.join(",")
        : "nenhuma";
      return `- ${entry.cause}: dimensões=${dimensions} · restrições=${entry.restrictions.join(",")} · fallback=${entry.fallbackAllowed ? "sim" : "não"} — ${entry.description}`;
    }),
  ].join("\n");
}

export function formatFallbackAudit(
  classification: FallbackClassification,
): string {
  const dimensions = classification.allowedDimensions.length
    ? classification.allowedDimensions.join(",")
    : "nenhuma";
  return `fallback causa=${classification.cause} taxonomia=v${classification.taxonomyVersion} permitido=${classification.fallbackAllowed ? "sim" : "não"} dimensões=${dimensions} restrições=${classification.restrictions.join(",")} evidências=${classification.evidenceSummary}`;
}
