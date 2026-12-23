import {
  DecisionModelAdapterError,
  type DecisionModelAdapter,
} from "@software-factory/core";
import {
  adapterCostMetadata,
  finalizeDecisionModelOutput,
  postDecisionModelJson,
  prepareAdapterRequest,
  resolveHttpAdapterOptions,
  type DecisionModelHttpAdapterOptions,
} from "./http";

const JEV_DEFAULT_BASE_URL = "https://api.jev.dev";

export function createJevDecisionModelAdapter(
  options: DecisionModelHttpAdapterOptions,
): DecisionModelAdapter {
  const resolved = resolveHttpAdapterOptions(options, JEV_DEFAULT_BASE_URL);
  const model = { id: resolved.model.id, version: resolved.model.version };
  return {
    model,
    ...adapterCostMetadata(resolved),
    async recommend(request) {
      const prepared = prepareAdapterRequest(request, resolved);
      const raw = await postDecisionModelJson({
        url: `${resolved.baseUrl}/v1/decisions`,
        headers: { Authorization: `Bearer ${resolved.apiKey}` },
        body: {
          model,
          definition: prepared.definition,
          input: prepared.input,
        },
        timeoutMs: resolved.timeoutMs,
        fetchImpl: resolved.fetchImpl,
      });
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new DecisionModelAdapterError({
          reason: "invalid-response",
          message: "Jev returned an invalid decision payload",
          retryable: false,
        });
      }
      const record = raw as Record<string, unknown>;
      const candidate =
        record.decision !== undefined ? record.decision : record;
      return finalizeDecisionModelOutput(
        candidate,
        prepared.definition,
        model,
        "Jev",
      );
    },
  };
}
