import {
  DECISION_IDENTIFIER_PATTERN,
  type DecisionModelReference,
} from "@software-factory/core";

export const DECISION_MODEL_PROVIDERS = [
  "jev",
  "openai-decisions",
  "gemini-decisions",
] as const;
export type DecisionModelProvider = (typeof DECISION_MODEL_PROVIDERS)[number];

export const DECISION_MODEL_ADAPTER_PROVIDERS = [
  ...DECISION_MODEL_PROVIDERS,
  "fixture",
] as const;
export type DecisionModelAdapterProvider =
  (typeof DECISION_MODEL_ADAPTER_PROVIDERS)[number];

export const DECISION_MODEL_DEFAULT_TIMEOUT_MS = 30_000;
export const DECISION_MODEL_MAX_TIMEOUT_MS = 600_000;

const PROVIDER_ALIASES: Record<string, DecisionModelAdapterProvider> = {
  jev: "jev",
  openai: "openai-decisions",
  openai_decisions: "openai-decisions",
  "openai-decisions": "openai-decisions",
  gemini: "gemini-decisions",
  gemini_decisions: "gemini-decisions",
  "gemini-decisions": "gemini-decisions",
  fixture: "fixture",
};

const PROVIDER_ENV: Record<
  DecisionModelProvider,
  { apiKey: readonly string[]; baseUrl: readonly string[] }
> = {
  jev: {
    apiKey: ["FACTORY_JEV_API_KEY", "FACTORY_JEV_DECISION_MODEL_API_KEY"],
    baseUrl: ["FACTORY_JEV_BASE_URL", "FACTORY_JEV_API_URL"],
  },
  "openai-decisions": {
    apiKey: [
      "FACTORY_OPENAI_DECISIONS_API_KEY",
      "FACTORY_OPENAI_API_KEY",
    ],
    baseUrl: [
      "FACTORY_OPENAI_DECISIONS_BASE_URL",
      "FACTORY_OPENAI_BASE_URL",
      "FACTORY_OPENAI_API_URL",
    ],
  },
  "gemini-decisions": {
    apiKey: [
      "FACTORY_GEMINI_DECISIONS_API_KEY",
      "FACTORY_GEMINI_API_KEY",
    ],
    baseUrl: [
      "FACTORY_GEMINI_DECISIONS_BASE_URL",
      "FACTORY_GEMINI_BASE_URL",
      "FACTORY_GEMINI_API_URL",
    ],
  },
};

const CONFIG_KEYS = new Set([
  "provider",
  "model",
  "apiKey",
  "baseUrl",
  "timeoutMs",
]);

export type DecisionModelAdapterConfig =
  | {
      provider: DecisionModelProvider;
      model: DecisionModelReference;
      apiKey: string;
      baseUrl?: string;
      timeoutMs: number;
    }
  | {
      provider: "fixture";
      model: DecisionModelReference;
      apiKey?: string;
      baseUrl?: string;
      timeoutMs: number;
    };

export type DecisionModelAdapterConfigValidation =
  | { ok: true; config: DecisionModelAdapterConfig }
  | { ok: false; error: string };

export type DecisionModelAdapterConfigResolution =
  | { ok: true; config: DecisionModelAdapterConfig | null }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeProvider(value: unknown): DecisionModelAdapterProvider | null {
  if (typeof value !== "string") return null;
  return PROVIDER_ALIASES[value.trim().toLowerCase()] ?? null;
}

function validateModel(value: unknown): DecisionModelReference | string {
  if (!isRecord(value)) return "decision model config model must be an object";
  for (const key of Object.keys(value)) {
    if (key !== "id" && key !== "version") {
      return `unexpected key at $.model.${key}`;
    }
  }
  if (
    typeof value.id !== "string" ||
    !DECISION_IDENTIFIER_PATTERN.test(value.id)
  ) {
    return "$.model.id must be a valid identifier";
  }
  if (
    typeof value.version !== "string" ||
    !DECISION_IDENTIFIER_PATTERN.test(value.version)
  ) {
    return "$.model.version must be a valid identifier";
  }
  return { id: value.id, version: value.version };
}

function validateBaseUrl(
  value: unknown,
): { ok: true; baseUrl: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) {
    return { ok: true, baseUrl: null };
  }
  if (typeof value !== "string" || !value.trim()) {
    return { ok: false, error: "$.baseUrl must be a non-empty URL" };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: "$.baseUrl must be a valid URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "$.baseUrl must use http or https" };
  }
  if (url.username || url.password) {
    return { ok: false, error: "$.baseUrl must not contain credentials" };
  }
  return { ok: true, baseUrl: value.replace(/\/+$/, "") };
}

function validateTimeout(value: unknown): number | string {
  if (value === undefined || value === null) {
    return DECISION_MODEL_DEFAULT_TIMEOUT_MS;
  }
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value <= 0 ||
    value > DECISION_MODEL_MAX_TIMEOUT_MS
  ) {
    return `$.timeoutMs must be an integer between 1 and ${DECISION_MODEL_MAX_TIMEOUT_MS}`;
  }
  return value;
}

export function parseDecisionModelAdapterConfig(
  raw: unknown,
): DecisionModelAdapterConfigValidation {
  if (!isRecord(raw)) {
    return { ok: false, error: "decision model adapter config must be an object" };
  }
  for (const key of Object.keys(raw)) {
    if (!CONFIG_KEYS.has(key)) {
      return { ok: false, error: `unexpected key at $.${key}` };
    }
  }
  const provider = normalizeProvider(raw.provider);
  if (!provider) {
    return { ok: false, error: "decision model provider is invalid" };
  }
  const model = validateModel(raw.model);
  if (typeof model === "string") return { ok: false, error: model };

  const baseUrlValidation = validateBaseUrl(raw.baseUrl);
  if (!baseUrlValidation.ok) return baseUrlValidation;
  const baseUrl = baseUrlValidation.baseUrl;

  const timeoutMs = validateTimeout(raw.timeoutMs);
  if (typeof timeoutMs === "string") return { ok: false, error: timeoutMs };

  if (provider === "fixture") {
    return {
      ok: true,
      config: {
        provider,
        model,
        ...(typeof raw.apiKey === "string" && raw.apiKey.trim()
          ? { apiKey: raw.apiKey }
          : {}),
        ...(baseUrl ? { baseUrl } : {}),
        timeoutMs,
      },
    };
  }

  if (typeof raw.apiKey !== "string" || !raw.apiKey.trim()) {
    return { ok: false, error: "$.apiKey is required" };
  }
  return {
    ok: true,
    config: {
      provider,
      model,
      apiKey: raw.apiKey,
      ...(baseUrl ? { baseUrl } : {}),
      timeoutMs,
    },
  };
}

function envValue(
  env: Record<string, string | undefined>,
  names: readonly string[],
): string | undefined {
  for (const name of names) {
    const value = env[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

export function resolveDecisionModelAdapterConfig(
  env: Record<string, string | undefined> = {},
): DecisionModelAdapterConfigResolution {
  const rawProvider = env.FACTORY_DECISION_MODEL_PROVIDER;
  if (rawProvider === undefined || !rawProvider.trim()) {
    return { ok: true, config: null };
  }
  const provider = normalizeProvider(rawProvider);
  if (!provider) {
    return { ok: false, error: "decision model provider is invalid" };
  }
  const raw: Record<string, unknown> = {
    provider,
    model: {
      id: env.FACTORY_DECISION_MODEL_ID,
      version: env.FACTORY_DECISION_MODEL_VERSION,
    },
  };
  if (provider !== "fixture") {
    const providerEnv = PROVIDER_ENV[provider];
    const apiKey = envValue(env, [
      "FACTORY_DECISION_MODEL_API_KEY",
      ...providerEnv.apiKey,
    ]);
    if (apiKey) raw.apiKey = apiKey;
    const baseUrl = envValue(env, [
      "FACTORY_DECISION_MODEL_BASE_URL",
      ...providerEnv.baseUrl,
    ]);
    if (baseUrl) raw.baseUrl = baseUrl;
  }
  const rawTimeout = env.FACTORY_DECISION_MODEL_TIMEOUT_MS;
  if (rawTimeout !== undefined && rawTimeout.trim()) {
    const trimmed = rawTimeout.trim();
    if (!/^\d+$/.test(trimmed)) {
      return {
        ok: false,
        error: "$.timeoutMs must be an integer between 1 and 600000",
      };
    }
    raw.timeoutMs = Number(trimmed);
  }
  return parseDecisionModelAdapterConfig(raw);
}

export function parseDecisionModelCostPerCallUsd(
  raw: string | undefined,
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === undefined || !raw.trim()) return { ok: true, value: null };
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return {
      ok: false,
      error:
        "FACTORY_DECISION_MODEL_COST_PER_CALL_USD must be a non-negative number",
    };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) {
    return {
      ok: false,
      error:
        "FACTORY_DECISION_MODEL_COST_PER_CALL_USD must be a non-negative number",
    };
  }
  return { ok: true, value };
}
