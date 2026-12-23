import {
  DecisionModelAdapterError,
  type DecisionModelAdapter,
} from "@software-factory/core";
import {
  adapterCostMetadata,
  finalizeDecisionModelOutput,
  parseDecisionModelJsonText,
  postDecisionModelJson,
  prepareAdapterRequest,
  resolveHttpAdapterOptions,
  type DecisionModelHttpAdapterOptions,
} from "./http";

const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";
const OPENAI_INSTRUCTIONS =
  "Responda à pergunta fechada da definição usando apenas a entrada sanitizada. Devolva somente JSON com recommendedAlternative, confidence e justification.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractOutputText(raw: unknown): unknown {
  if (!isRecord(raw)) return null;
  if (typeof raw.output_text === "string") return raw.output_text;
  if (!Array.isArray(raw.output)) return null;
  for (const item of raw.output) {
    if (!isRecord(item) || !Array.isArray(item.content)) continue;
    for (const content of item.content) {
      if (isRecord(content) && typeof content.text === "string") {
        return content.text;
      }
    }
  }
  return null;
}

export function createOpenAIDecisionsAdapter(
  options: DecisionModelHttpAdapterOptions,
): DecisionModelAdapter {
  const resolved = resolveHttpAdapterOptions(options, OPENAI_DEFAULT_BASE_URL);
  const model = { id: resolved.model.id, version: resolved.model.version };
  return {
    model,
    ...adapterCostMetadata(resolved),
    async recommend(request) {
      const prepared = prepareAdapterRequest(request, resolved);
      const raw = await postDecisionModelJson({
        url: `${resolved.baseUrl}/responses`,
        headers: { Authorization: `Bearer ${resolved.apiKey}` },
        body: {
          model: model.id,
          input: [
            { role: "system", content: OPENAI_INSTRUCTIONS },
            {
              role: "user",
              content: JSON.stringify({
                model,
                definition: prepared.definition,
                input: prepared.input,
              }),
            },
          ],
          text: { format: { type: "json_object" } },
          metadata: {
            decision_model_id: model.id,
            decision_model_version: model.version,
            definition_id: prepared.definition.id,
            definition_version: String(prepared.definition.version),
            definition_hash: prepared.definition.hash,
          },
        },
        timeoutMs: resolved.timeoutMs,
        fetchImpl: resolved.fetchImpl,
      });
      const text = extractOutputText(raw);
      if (text === null) {
        throw new DecisionModelAdapterError({
          reason: "invalid-response",
          message: "OpenAI Decisions returned no decision payload",
          retryable: false,
        });
      }
      const candidate = parseDecisionModelJsonText(text, "OpenAI Decisions");
      return finalizeDecisionModelOutput(
        candidate,
        prepared.definition,
        model,
        "OpenAI Decisions",
      );
    },
  };
}
