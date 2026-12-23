// Public interface of @software-factory/decisions.
// Implementation lives in ./lib and is private to this package.

export {
  DECISION_MODEL_ADAPTER_PROVIDERS,
  DECISION_MODEL_DEFAULT_TIMEOUT_MS,
  DECISION_MODEL_MAX_TIMEOUT_MS,
  DECISION_MODEL_PROVIDERS,
  parseDecisionModelAdapterConfig,
  parseDecisionModelCostPerCallUsd,
  resolveDecisionModelAdapterConfig,
  type DecisionModelAdapterConfig,
  type DecisionModelAdapterConfigResolution,
  type DecisionModelAdapterConfigValidation,
  type DecisionModelAdapterProvider,
  type DecisionModelProvider,
} from "./lib/config";

export { createGeminiDecisionsAdapter } from "./lib/gemini";
export { createJevDecisionModelAdapter } from "./lib/jev";
export { createOpenAIDecisionsAdapter } from "./lib/openai";

export {
  createDecisionModelAdapterFromConfig,
  createDecisionModelAdapterFromEnv,
  resolveDecisionModelAdapter,
  type DecisionModelAdapterFactoryOptions,
  type DecisionModelAdapterResolution,
} from "./lib/factory";

export type { DecisionModelHttpAdapterOptions } from "./lib/http";
