import { describe, expect, test } from "bun:test";
import {
  classifyAttemptFailure,
  extractHarnessDiagnosticSignals,
  extractOpenCodeOutput,
  legacyFailureReason,
  renderDeliverable,
} from "./evidence";

describe("Runner fallback classification", () => {
  test("classifies environment stage saturation and verification failures without harness tokens", () => {
    const saturated = classifyAttemptFailure({
      harness: { exitCode: 1, errorEvents: [] },
      environment: { stage: "pressure" },
    });
    expect(saturated.cause).toBe("runner-saturation");
    expect(legacyFailureReason(saturated, false)).toBe("capacity");

    const verification = classifyAttemptFailure({
      harness: {},
      verification: { checksPassed: false },
    });
    expect(verification.cause).toBe("inadequate-result");
    expect(legacyFailureReason(verification, false)).toBe("verification");

    const timedOut = classifyAttemptFailure({
      harness: { exitCode: null, timedOut: true },
      environment: { stage: "normal" },
    });
    expect(timedOut.cause).toBe("harness-failure");
    expect(legacyFailureReason(timedOut, true)).toBe("timeout");
  });
});

describe("OpenCode evidence extraction", () => {
  test("extracts structured harness errors without agent text or messages", () => {
    const jsonl = [
      JSON.stringify({
        type: "error",
        error: {
          name: "APIError",
          code: "insufficient_quota",
          data: {
            message: "quota exhausted for secret key sk-123",
            statusCode: 429,
            code: "insufficient_quota",
          },
        },
      }),
      JSON.stringify({
        type: "text",
        part: { type: "text", text: "agent claims 403 unauthorized quota 429" },
      }),
    ].join("\n");
    const result = extractOpenCodeOutput(jsonl);
    expect(result.failed).toBe(true);
    expect(result.errors).toEqual([
      expect.objectContaining({
        code: "insufficient_quota",
        status: 429,
      }),
    ]);
    expect(JSON.stringify(result.errors)).not.toContain("sk-123");
    expect(JSON.stringify(result.errors)).not.toContain("agent claims");

    const textOnly = extractOpenCodeOutput(
      JSON.stringify({
        type: "text",
        part: { type: "text", text: "unauthorized; quota exhausted; 403" },
      }),
    );
    expect(textOnly.failed).toBe(false);
    expect(textOnly.errors).toEqual([]);
  });

  test("extracts deterministic status and code signals from harness diagnostics only", () => {
    const denied = extractHarnessDiagnosticSignals("403 forbidden");
    expect(denied).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 403 }),
        expect.objectContaining({ code: "forbidden" }),
      ]),
    );
    expect(JSON.stringify(denied)).not.toContain("forbidden}");
    expect(JSON.stringify(denied)).not.toContain("message");

    const quota = extractHarnessDiagnosticSignals(
      "provider error: insufficient_quota",
    );
    expect(quota).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "insufficient_quota" }),
      ]),
    );
    expect(JSON.stringify(quota)).not.toContain("provider error");

    const rateLimit = extractHarnessDiagnosticSignals("429 Too Many Requests");
    expect(rateLimit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 429 }),
        expect.objectContaining({ code: "rate_limit_exceeded" }),
      ]),
    );

    const context = extractHarnessDiagnosticSignals(
      "context_length_exceeded: prompt too long",
    );
    expect(context).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "context_length_exceeded" }),
      ]),
    );

    expect(extractHarnessDiagnosticSignals("plain noise")).toEqual([]);
    expect(
      extractHarnessDiagnosticSignals("HTTP 503 service unavailable"),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 503 }),
        expect.objectContaining({ code: "api_failure" }),
      ]),
    );
    expect(extractHarnessDiagnosticSignals('{"status": 429}')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 429 }),
      ]),
    );
    expect(
      extractHarnessDiagnosticSignals("request failed: status code 500"),
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: 500 })]),
    );
  });

  test("ignores incidental numbers, paths, timestamps and benign keywords in diagnostics", () => {
    expect(
      extractHarnessDiagnosticSignals(
        "finished in 500ms; wrote /var/log/500/429/403.log at 12:05:32",
      ),
    ).toEqual([]);
    expect(
      extractHarnessDiagnosticSignals(
        "forbidden fruit recipe; quota of 429 words; status=200 ok",
      ),
    ).toEqual([]);
    expect(
      extractHarnessDiagnosticSignals("line 500: the model path is /tmp/503/x"),
    ).toEqual([]);
  });

  test("extracts deliverable text and metadata without reasoning", () => {
    const jsonl = [
      JSON.stringify({
        type: "reasoning",
        sessionID: "ses_1",
        part: { type: "reasoning", text: "private chain of thought" },
      }),
      JSON.stringify({
        type: "text",
        sessionID: "ses_1",
        part: { type: "text", text: "Achado verificável." },
      }),
      JSON.stringify({
        type: "tool",
        sessionID: "ses_1",
        part: { type: "tool", tool: "read" },
      }),
      JSON.stringify({
        type: "step_finish",
        sessionID: "ses_1",
        part: {
          type: "step-finish",
          reason: "stop",
          cost: 0.01,
          tokens: { input: 100, output: 20 },
        },
      }),
    ].join("\n");

    const result = extractOpenCodeOutput(jsonl);
    expect(result.text).toBe("Achado verificável.");
    expect(result.sessionId).toBe("ses_1");
    expect(result.toolCalls).toEqual(["read"]);
    expect(result.cost).toBe(0.01);
    expect(result.tokens).toEqual({
      input: 100,
      output: 20,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 120,
    });
    expect(result.finishReason).toBe("stop");

    const multiStep = extractOpenCodeOutput(
      [
        JSON.stringify({
          type: "step_finish",
          part: {
            type: "step-finish",
            reason: "tool-calls",
            cost: 0.02,
            tokens: { input: 100, output: 20, cache: { read: 5 } },
          },
        }),
        JSON.stringify({
          type: "step_finish",
          part: {
            type: "step-finish",
            reason: "stop",
            cost: 0.03,
            tokens: { input: 50, output: 10, reasoning: 4 },
          },
        }),
      ].join("\n"),
    );
    expect(multiStep.cost).toBeCloseTo(0.05, 6);
    expect(multiStep.tokens).toEqual({
      input: 150,
      output: 30,
      reasoning: 4,
      cacheRead: 5,
      cacheWrite: 0,
      total: 189,
    });

    const deliverable = renderDeliverable({
      runId: "run-1",
      project: "Exemplo",
      task: "explore",
      ticketRef: "INC-01",
      model: "opencode-go/deepseek-v4.1-flash-fast",
      effort: "low",
      baseCommit: "abc123",
      sessionId: result.sessionId,
      text: result.text,
      toolCalls: result.toolCalls,
      cost: result.cost,
      tokens: result.tokens,
    });
    expect(deliverable).toContain("Achado verificável.");
    expect(deliverable).not.toContain("private chain of thought");
  });
});
