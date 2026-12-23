import {
  decisionDefinitionFromRecord,
  type DecisionModelAdapter,
  type DecisionModelDefinition,
  type DecisionModelReference,
  type DecisionModelRequest,
} from "@software-factory/core";
import {
  createDecisionModelAdapterFromConfig,
  resolveDecisionModelAdapterConfig,
} from "@software-factory/decisions";
import type { FactoryStore } from "@software-factory/store";
import {
  deterministicFixtureSelection,
  type OrchestratorContext,
} from "./orchestrator-context";

export function historicalDefinitionModel(
  record: Awaited<ReturnType<FactoryStore["getDecisionDefinition"]>>,
): DecisionModelDefinition {
  return decisionDefinitionFromRecord(record!);
}

export function resolveEvaluationAdapter(
  ctx: OrchestratorContext,
  requestedModel: DecisionModelReference | null,
):
  | { ok: true; adapter: DecisionModelAdapter }
  | { ok: false; status: number; error: string; reasons: string[] } {
  const { options, env, evaluationKnownSecrets } = ctx;
  const matches = (adapter: DecisionModelAdapter) =>
    !requestedModel ||
    (adapter.model.id === requestedModel.id &&
      adapter.model.version === requestedModel.version);
  if (options.decisionModelAdapter) {
    if (matches(options.decisionModelAdapter)) {
      return { ok: true, adapter: options.decisionModelAdapter };
    }
    return {
      ok: false,
      status: 400,
      error: "requested decision model adapter is not available",
      reasons: ["adapter-unavailable"],
    };
  }
  const configuredAdapters = options.decisionModelAdapters ?? [];
  if (configuredAdapters.length > 0) {
    const found = requestedModel
      ? configuredAdapters.find((adapter) => matches(adapter))
      : configuredAdapters[0];
    if (!found) {
      return {
        ok: false,
        status: 400,
        error: "requested decision model adapter is not available",
        reasons: ["adapter-unavailable"],
      };
    }
    return { ok: true, adapter: found };
  }
  const configResolution = resolveDecisionModelAdapterConfig(env);
  if (!configResolution.ok) {
    return {
      ok: false,
      status: 400,
      error: "decision model adapter configuration is invalid",
      reasons: ["invalid-adapter-config"],
    };
  }
  if (!configResolution.config) {
    return {
      ok: false,
      status: 400,
      error: "decision model adapter is not configured",
      reasons: ["adapter-unavailable"],
    };
  }
  if (
    requestedModel &&
    configResolution.config.provider !== "fixture" &&
    configResolution.config.provider !== "jev" &&
    requestedModel.version !== configResolution.config.model.version
  ) {
    return {
      ok: false,
      status: 400,
      error:
        "configured decision model provider cannot evaluate another model version",
      reasons: ["unsupported-model-version"],
    };
  }
  const config = requestedModel
    ? { ...configResolution.config, model: { ...requestedModel } }
    : configResolution.config;
  try {
    const select = (request: DecisionModelRequest) =>
      options.fixtureDecisionSelect
        ? options.fixtureDecisionSelect(request, config.model)
        : deterministicFixtureSelection(config.model, request);
    const adapter = createDecisionModelAdapterFromConfig(config, {
      fixture: { select },
      knownSecrets: evaluationKnownSecrets,
    });
    return { ok: true, adapter };
  } catch {
    return {
      ok: false,
      status: 400,
      error: "decision model adapter configuration is invalid",
      reasons: ["invalid-adapter-config"],
    };
  }
}
