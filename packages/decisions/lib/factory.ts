import {
  createFixtureDecisionModelAdapter,
  type DecisionModelAdapter,
  type DecisionModelCost,
  type DecisionModelRequest,
  type FixtureDecisionSelection,
} from "@software-factory/core";
import {
  parseDecisionModelAdapterConfig,
  parseDecisionModelCostPerCallUsd,
  resolveDecisionModelAdapterConfig,
  type DecisionModelAdapterConfig,
} from "./config";
import { createGeminiDecisionsAdapter } from "./gemini";
import { createJevDecisionModelAdapter } from "./jev";
import { createOpenAIDecisionsAdapter } from "./openai";

export interface DecisionModelAdapterFactoryOptions {
  fetch?: typeof fetch;
  knownSecrets?: readonly (string | null | undefined)[];
  cost?: DecisionModelCost | null;
  costPerCallUsd?: number;
  fixture?: {
    select: (
      request: DecisionModelRequest,
    ) => FixtureDecisionSelection | Promise<FixtureDecisionSelection>;
    cost?: DecisionModelCost | null;
    costPerCallUsd?: number;
  };
}

export type DecisionModelAdapterResolution =
  | {
      ok: true;
      config: DecisionModelAdapterConfig | null;
      adapter: DecisionModelAdapter | null;
    }
  | { ok: false; error: string };

export function createDecisionModelAdapterFromConfig(
  config: DecisionModelAdapterConfig,
  options: DecisionModelAdapterFactoryOptions = {},
): DecisionModelAdapter {
  const parsed = parseDecisionModelAdapterConfig(config);
  if (!parsed.ok) {
    throw new Error(
      `invalid decision model adapter config: ${parsed.error}`,
    );
  }
  const normalized = parsed.config;
  if (normalized.provider === "fixture") {
    if (!options.fixture?.select) {
      throw new Error(
        "fixture decision model adapter requires a select callback",
      );
    }
    const fixtureCost =
      options.fixture.cost !== undefined
        ? options.fixture.cost
        : options.cost;
    const fixtureCostPerCallUsd =
      options.fixture.costPerCallUsd ?? options.costPerCallUsd;
    return createFixtureDecisionModelAdapter({
      model: normalized.model,
      ...(fixtureCost !== undefined ? { cost: fixtureCost } : {}),
      ...(fixtureCostPerCallUsd !== undefined
        ? { costPerCallUsd: fixtureCostPerCallUsd }
        : {}),
      select: options.fixture.select,
    });
  }
  const httpOptions = {
    model: normalized.model,
    apiKey: normalized.apiKey,
    ...(normalized.baseUrl ? { baseUrl: normalized.baseUrl } : {}),
    timeoutMs: normalized.timeoutMs,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.knownSecrets ? { knownSecrets: options.knownSecrets } : {}),
    ...(options.cost !== undefined ? { cost: options.cost } : {}),
    ...(options.costPerCallUsd !== undefined
      ? { costPerCallUsd: options.costPerCallUsd }
      : {}),
  };
  switch (normalized.provider) {
    case "jev":
      return createJevDecisionModelAdapter(httpOptions);
    case "openai-decisions":
      return createOpenAIDecisionsAdapter(httpOptions);
    case "gemini-decisions":
      return createGeminiDecisionsAdapter(httpOptions);
  }
}

export function resolveDecisionModelAdapter(
  env: Record<string, string | undefined> = {},
  options: DecisionModelAdapterFactoryOptions = {},
): DecisionModelAdapterResolution {
  const resolved = resolveDecisionModelAdapterConfig(env);
  if (!resolved.ok) return resolved;
  if (!resolved.config) {
    return { ok: true, config: null, adapter: null };
  }
  let factoryOptions = options;
  if (options.costPerCallUsd === undefined) {
    const parsedCost = parseDecisionModelCostPerCallUsd(
      env.FACTORY_DECISION_MODEL_COST_PER_CALL_USD,
    );
    if (parsedCost.ok && parsedCost.value !== null) {
      factoryOptions = { ...options, costPerCallUsd: parsedCost.value };
    }
  }
  try {
    return {
      ok: true,
      config: resolved.config,
      adapter: createDecisionModelAdapterFromConfig(
        resolved.config,
        factoryOptions,
      ),
    };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "invalid decision model adapter configuration",
    };
  }
}

export function createDecisionModelAdapterFromEnv(
  env: Record<string, string | undefined> = {},
  options: DecisionModelAdapterFactoryOptions = {},
): DecisionModelAdapter | null {
  const resolution = resolveDecisionModelAdapter(env, options);
  if (!resolution.ok) throw new Error(resolution.error);
  return resolution.adapter;
}
