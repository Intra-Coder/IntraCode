import { describe, expect, test } from "bun:test";
import {
  DECISION_MODEL_PROVIDERS,
  parseDecisionModelAdapterConfig,
  resolveDecisionModelAdapterConfig,
} from "../index";

const model = { id: "decisions-model", version: "2026-12-18.1" };

describe("decision model adapter configuration", () => {
  test("accepts each supported provider with model, credential, base URL and timeout", () => {
    for (const provider of DECISION_MODEL_PROVIDERS) {
      const parsed = parseDecisionModelAdapterConfig({
        provider,
        model,
        apiKey: "stub-secret-key",
        baseUrl: "http://127.0.0.1:26330/v1",
        timeoutMs: 1500,
      });
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.config).toEqual({
        provider,
        model,
        apiKey: "stub-secret-key",
        baseUrl: "http://127.0.0.1:26330/v1",
        timeoutMs: 1500,
      });
    }
  });

  test("rejects invalid configuration without echoing credentials", () => {
    const secret = "stub-secret-key-never-echo";
    const invalid: unknown[] = [
      null,
      { provider: "unknown", model, apiKey: secret },
      { provider: "jev", apiKey: secret },
      { provider: "jev", model: { id: "bad id", version: "1" }, apiKey: secret },
      { provider: "jev", model: { id: "model", version: "" }, apiKey: secret },
      { provider: "jev", model },
      { provider: "jev", model, apiKey: "   " },
      {
        provider: "jev",
        model,
        apiKey: secret,
        baseUrl: "ftp://localhost",
      },
      {
        provider: "jev",
        model,
        apiKey: secret,
        baseUrl: "http://user:password@localhost:1234",
      },
      {
        provider: "jev",
        model,
        apiKey: secret,
        timeoutMs: 0,
      },
      {
        provider: "jev",
        model,
        apiKey: secret,
        extra: true,
      },
    ];
    for (const raw of invalid) {
      const parsed = parseDecisionModelAdapterConfig(raw);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error).not.toContain(secret);
    }

    const fixture = parseDecisionModelAdapterConfig({
      provider: "fixture",
      model,
    });
    expect(fixture.ok).toBe(true);
  });

  test("resolves provider and credential only from configuration/environment", () => {
    const absent = resolveDecisionModelAdapterConfig({});
    expect(absent).toEqual({ ok: true, config: null });

    const resolved = resolveDecisionModelAdapterConfig({
      FACTORY_DECISION_MODEL_PROVIDER: "openai-decisions",
      FACTORY_DECISION_MODEL_ID: "decisions-model",
      FACTORY_DECISION_MODEL_VERSION: "2026-12-18.1",
      FACTORY_DECISION_MODEL_API_KEY: "stub-secret-key",
      FACTORY_DECISION_MODEL_BASE_URL: "http://127.0.0.1:26330/v1",
      FACTORY_DECISION_MODEL_TIMEOUT_MS: "1200",
    });
    expect(resolved).toEqual({
      ok: true,
      config: {
        provider: "openai-decisions",
        model,
        apiKey: "stub-secret-key",
        baseUrl: "http://127.0.0.1:26330/v1",
        timeoutMs: 1200,
      },
    });

    const providerSpecific = resolveDecisionModelAdapterConfig({
      FACTORY_DECISION_MODEL_PROVIDER: "gemini",
      FACTORY_DECISION_MODEL_ID: "decisions-model",
      FACTORY_DECISION_MODEL_VERSION: "2026-12-18.1",
      FACTORY_GEMINI_API_KEY: "stub-gemini-key",
    });
    expect(providerSpecific.ok).toBe(true);
    if (providerSpecific.ok && providerSpecific.config) {
      expect(providerSpecific.config.provider).toBe("gemini-decisions");
      expect(providerSpecific.config.apiKey).toBe("stub-gemini-key");
    }

    const invalid = resolveDecisionModelAdapterConfig({
      FACTORY_DECISION_MODEL_PROVIDER: "openai-decisions",
      FACTORY_DECISION_MODEL_ID: "decisions-model",
      FACTORY_DECISION_MODEL_VERSION: "2026-12-18.1",
      FACTORY_DECISION_MODEL_TIMEOUT_MS: "soon",
    });
    expect(invalid.ok).toBe(false);
  });
});
