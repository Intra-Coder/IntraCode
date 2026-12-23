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

const GEMINI_DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractCandidateText(raw: unknown): unknown {
  if (!isRecord(raw) || !Array.isArray(raw.candidates)) return null;
  for (const candidate of raw.candidates) {
    if (!isRecord(candidate) || !isRecord(candidate.content)) continue;
    const parts = candidate.content.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (isRecord(part) && typeof part.text === "string") return part.text;
    }
  }
  return null;
}

export function createGeminiDecisionsAdapter(
  options: DecisionModelHttpAdapterOptions,
): DecisionModelAdapter {
  const resolved = resolveHttpAdapterOptions(options, GEMINI_DEFAULT_BASE_URL);
  const model = { id: resolved.model.id, version: resolved.model.version };
  return {
    model,
    ...adapterCostMetadata(resolved),
    async recommend(request) {
      const prepared = prepareAdapterRequest(request, resolved);
      const raw = await postDecisionModelJson({
        url: `${resolved.baseUrl}/models/${encodeURIComponent(model.id)}:generateContent`,
        headers: { "x-goog-api-key": resolved.apiKey },
        body: {
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: JSON.stringify({
                    model,
                    definition: prepared.definition,
                    input: prepared.input,
                  }),
                },
              ],
            },
          ],
          generationConfig: { responseMimeType: "application/json" },
        },
        timeoutMs: resolved.timeoutMs,
        fetchImpl: resolved.fetchImpl,
      });
      const text = extractCandidateText(raw);
      if (text === null) {
        throw new DecisionModelAdapterError({
          reason: "invalid-response",
          message: "Gemini Decisions returned no decision payload",
          retryable: false,
        });
      }
      const candidate = parseDecisionModelJsonText(text, "Gemini Decisions");
      return finalizeDecisionModelOutput(
        candidate,
        prepared.definition,
        model,
        "Gemini Decisions",
      );
    },
  };
}
