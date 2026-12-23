import { describe, expect, test } from "bun:test";
import {
  DECISION_MODEL_MAX_BODY_LENGTH,
  DecisionModelAdapterError,
  buildDecisionModelDefinition,
  createFixtureDecisionModelAdapter,
  decisionModelInputChecksum,
  evaluateDecisionModel,
  parseDecisionModelDefinitionRegistration,
  planDecisionDefinitionVersion,
  sanitizeDecisionModelInput,
  validateDecisionModelDefinition,
  validateDecisionModelDefinitionContent,
  validateDecisionModelInput,
  validateDecisionModelOutput,
  type DecisionModelAdapter,
  type DecisionModelDefinition,
  type DecisionModelOutputRejectionReason,
} from "../index";

const baseContent = {
  id: "effort-selection",
  title: "Escolha de esforço",
  description: "Define o esforço recomendado para um Run.",
  question: "Qual esforço é adequado para este ticket?",
  alternatives: [
    { id: "low", label: "Baixo", description: "Tarefa simples." },
    { id: "medium", label: "Médio" },
    { id: "high", label: "Alto" },
  ],
  thresholds: [
    {
      id: "min-confidence",
      metric: "confidence",
      operator: ">=",
      value: 0.6,
      description: "Confiança mínima para aceitar a recomendação.",
    },
  ],
};

function built(version = 1, overrides: Record<string, unknown> = {}) {
  return buildDecisionModelDefinition({ ...baseContent, ...overrides }, version);
}

describe("decision model definition contract", () => {
  test("canonicalizes a closed question, discrete alternatives, thresholds and hash", () => {
    const validated = validateDecisionModelDefinitionContent(baseContent);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.content).toEqual({
      id: "effort-selection",
      title: "Escolha de esforço",
      description: "Define o esforço recomendado para um Run.",
      question: "Qual esforço é adequado para este ticket?",
      alternatives: [
        { id: "low", label: "Baixo", description: "Tarefa simples." },
        { id: "medium", label: "Médio", description: null },
        { id: "high", label: "Alto", description: null },
      ],
      thresholds: [
        {
          id: "min-confidence",
          metric: "confidence",
          operator: ">=",
          value: 0.6,
          description: "Confiança mínima para aceitar a recomendação.",
        },
      ],
    });

    const definition = built(1);
    expect(definition.version).toBe(1);
    expect(definition.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(built(1).hash).toBe(definition.hash);
    expect(built(1, { question: "Outra pergunta fechada?" }).hash).not.toBe(
      definition.hash,
    );
    expect(built(2).hash).not.toBe(definition.hash);
    expect(
      built(1, {
        thresholds: [
          { id: "min-confidence", metric: "confidence", operator: ">=", value: 0.8 },
        ],
      }).hash,
    ).not.toBe(definition.hash);

    const validatedDefinition = validateDecisionModelDefinition(definition);
    expect(validatedDefinition.ok).toBe(true);
    if (validatedDefinition.ok) {
      expect(validatedDefinition.definition).toEqual(definition);
    }
    const tampered = validateDecisionModelDefinition({
      ...definition,
      hash: "0".repeat(64),
    });
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) {
      expect(tampered.reasons).toContain("hash-mismatch");
    }
  });

  test("rejects malformed, ambiguous, duplicate and secret-bearing definitions", () => {
    const cases: Array<Record<string, unknown>> = [
      { ...baseContent, id: "id com espaço" },
      { ...baseContent, question: "   " },
      { ...baseContent, alternatives: [{ id: "only", label: "Única" }] },
      {
        ...baseContent,
        alternatives: [
          { id: "dup", label: "A" },
          { id: "dup", label: "B" },
        ],
      },
      {
        ...baseContent,
        alternatives: [
          { id: "a", label: "Mesmo rótulo" },
          { id: "b", label: "Mesmo rótulo" },
        ],
      },
      {
        ...baseContent,
        alternatives: [
          { id: "a", label: "A" },
          { id: "b", label: "" },
        ],
      },
      {
        ...baseContent,
        thresholds: [
          { id: "min", metric: "confidence", operator: ">=", value: Number.NaN },
        ],
      },
      {
        ...baseContent,
        thresholds: [
          { id: "min", metric: "confidence", operator: "~", value: 0.5 },
        ],
      },
      {
        ...baseContent,
        thresholds: [
          { id: "dup", metric: "confidence", operator: ">=", value: 0.5 },
          { id: "dup", metric: "confidence", operator: "<=", value: 0.9 },
        ],
      },
      {
        ...baseContent,
        question: "Qual esforço? token=ghp_abcdefghijklmnopqrstuvwxyz123456",
      },
      {
        ...baseContent,
        thresholds: [
          {
            id: "min",
            metric: "confidence",
            operator: ">=",
            value: 0.5,
            description: "Bearer super-secret-token-value",
          },
        ],
      },
    ];
    for (const raw of cases) {
      const validated = validateDecisionModelDefinitionContent(raw);
      expect(validated.ok).toBe(false);
    }
  });

  test("rejects duplicate alternative labels with a dedicated reason", () => {
    const duplicateLabel = validateDecisionModelDefinitionContent({
      ...baseContent,
      alternatives: [
        { id: "a", label: "Mesmo rótulo" },
        { id: "b", label: "Mesmo rótulo" },
      ],
    });
    expect(duplicateLabel.ok).toBe(false);
    if (!duplicateLabel.ok) {
      expect(duplicateLabel.reasons).toContain("duplicate-label");
    }
  });

  test("parses registration payloads and optional requested versions", () => {
    const parsed = parseDecisionModelDefinitionRegistration(baseContent);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.requestedVersion).toBeNull();
    expect(parsed.content.id).toBe("effort-selection");

    const versioned = parseDecisionModelDefinitionRegistration({
      ...baseContent,
      version: 3,
    });
    expect(versioned.ok).toBe(true);
    if (versioned.ok) expect(versioned.requestedVersion).toBe(3);

    for (const badVersion of [0, -1, 1.5, "1"]) {
      expect(
        parseDecisionModelDefinitionRegistration({
          ...baseContent,
          version: badVersion,
        }).ok,
      ).toBe(false);
    }
    expect(
      parseDecisionModelDefinitionRegistration({
        ...baseContent,
        unexpected: true,
      }).ok,
    ).toBe(false);
  });
});

  test("rejects configured environment secrets even when they match no built-in pattern", () => {
    const envSecret = "github_pat_11ENVONLY_abcdefghijklmnopqrstuvwxyz";
    const leaked = parseDecisionModelDefinitionRegistration(
      {
        ...baseContent,
        description: `Definição com ${envSecret}`,
      },
      { knownSecrets: [envSecret] },
    );
    expect(leaked.ok).toBe(false);
    if (!leaked.ok) {
      expect(leaked.reasons).toContain("forbidden-content");
      expect(JSON.stringify(leaked)).not.toContain(envSecret);
    }
    const clean = parseDecisionModelDefinitionRegistration(
      {
        ...baseContent,
        description: "Definição limpa.",
      },
      { knownSecrets: [envSecret] },
    );
    expect(clean.ok).toBe(true);
  });

describe("decision definition versioning", () => {
  test("creates version 1, stays idempotent for identical content and creates a new version on change", () => {
    const content = validateDecisionModelDefinitionContent(baseContent);
    expect(content.ok).toBe(true);
    if (!content.ok) return;

    const first = planDecisionDefinitionVersion({
      content: content.content,
      existing: [],
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.action).toBe("created");
    expect(first.definition.version).toBe(1);

    const repeated = planDecisionDefinitionVersion({
      content: content.content,
      existing: [first.definition],
    });
    expect(repeated.ok).toBe(true);
    if (!repeated.ok) return;
    expect(repeated.action).toBe("existing");
    expect(repeated.definition).toEqual(first.definition);

    const changedContent = validateDecisionModelDefinitionContent({
      ...baseContent,
      question: "Qual esforço mínimo atende este ticket?",
    });
    expect(changedContent.ok).toBe(true);
    if (!changedContent.ok) return;
    const second = planDecisionDefinitionVersion({
      content: changedContent.content,
      existing: [first.definition],
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.action).toBe("created");
    expect(second.definition.version).toBe(2);
    expect(second.definition.hash).not.toBe(first.definition.hash);
  });

  test("never mutates a used version and rejects conflicting version requests", () => {
    const content = validateDecisionModelDefinitionContent(baseContent);
    const changed = validateDecisionModelDefinitionContent({
      ...baseContent,
      alternatives: [
        { id: "low", label: "Baixo" },
        { id: "high", label: "Alto" },
      ],
    });
    expect(content.ok).toBe(true);
    expect(changed.ok).toBe(true);
    if (!content.ok || !changed.ok) return;
    const v1 = built(1);
    const v2 = built(2, {
      alternatives: [
        { id: "low", label: "Baixo" },
        { id: "high", label: "Alto" },
      ],
    });

    const same = planDecisionDefinitionVersion({
      content: content.content,
      existing: [v1],
      requestedVersion: 1,
    });
    expect(same.ok).toBe(true);
    if (same.ok) {
      expect(same.action).toBe("existing");
      expect(same.definition).toEqual(v1);
    }

    const conflict = planDecisionDefinitionVersion({
      content: changed.content,
      existing: [v1],
      requestedVersion: 1,
    });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.reason).toBe("version-conflict");

    const explicitNext = planDecisionDefinitionVersion({
      content: changed.content,
      existing: [v1],
      requestedVersion: 2,
    });
    expect(explicitNext.ok).toBe(true);
    if (explicitNext.ok) {
      expect(explicitNext.action).toBe("created");
      expect(explicitNext.definition.hash).toBe(v2.hash);
    }

    const gap = planDecisionDefinitionVersion({
      content: content.content,
      existing: [v1, v2],
      requestedVersion: 4,
    });
    expect(gap.ok).toBe(false);
    if (!gap.ok) expect(gap.reason).toBe("version-conflict");

    const skipFirst = planDecisionDefinitionVersion({
      content: content.content,
      existing: [],
      requestedVersion: 3,
    });
    expect(skipFirst.ok).toBe(false);
    if (!skipFirst.ok) expect(skipFirst.reason).toBe("version-conflict");

    const explicitFirst = planDecisionDefinitionVersion({
      content: content.content,
      existing: [],
      requestedVersion: 1,
    });
    expect(explicitFirst.ok).toBe(true);
    if (explicitFirst.ok) {
      expect(explicitFirst.action).toBe("created");
      expect(explicitFirst.definition.version).toBe(1);
    }

    const invalid = planDecisionDefinitionVersion({
      content: content.content,
      existing: [v1],
      requestedVersion: 0,
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.reason).toBe("invalid-version");
  });
});

const rawInput = {
  ticket: {
    ref: "TICKET-60",
    title: "Contrato de Modelo de decisão",
    body: "Definir o contrato e as definições versionadas.",
    labels: ["0.3", "agent"],
    conversation: "mensagem completa da conversa que não pode vazar",
    messages: [{ role: "user", content: "conversa completa" }],
    token: "ghp_shouldNeverAppearInInput1234567890",
  },
  run: {
    id: "11111111-2222-4333-8444-555555555555",
    task: "implement",
    status: "queued",
    priority: 50,
    modelTier: "standard",
    requirements: { diskMb: 2048, memoryMb: 1024, cpuCores: 2 },
    baseRef: "refs/remotes/origin/dev",
    baseCommit: "a".repeat(40),
    prompt: "conversa completa do harness",
    transcript: "texto privado",
  },
  project: {
    id: "fixture",
    name: "Fixture",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: ["provider/model#standard"],
      maxAttempts: 2,
      apiKey: "sk-secret-value-should-never-leak-123",
    },
  },
  conversation: "conversa completa",
  credentials: { password: "super-secret-password" },
};

describe("decision model sanitized input", () => {
  test("keeps only allowlisted Ticket, Run and project facts and strips secrets and conversations", () => {
    const input = sanitizeDecisionModelInput(rawInput, {
      knownSecrets: ["mensagem completa da conversa"],
    });
    expect(input).toEqual({
      version: 1,
      kind: "decision-input",
      ticket: {
        ref: "TICKET-60",
        title: "Contrato de Modelo de decisão",
        body: "Definir o contrato e as definições versionadas.",
        labels: ["0.3", "agent"],
      },
      run: {
        id: "11111111-2222-4333-8444-555555555555",
        task: "implement",
        status: "queued",
        priority: 50,
        modelTier: "standard",
        requirements: { diskMb: 2048, memoryMb: 1024, cpuCores: 2 },
        baseRef: "refs/remotes/origin/dev",
        baseCommit: "a".repeat(40),
      },
      project: {
        id: "fixture",
        name: "Fixture",
        baseBranch: "dev",
        autonomy: 2,
        allowedModels: ["provider/model#standard"],
        maxAttempts: 2,
      },
    });
    const serialized = JSON.stringify(input);
    expect(serialized).not.toContain("ghp_");
    expect(serialized).not.toContain("sk-secret");
    expect(serialized).not.toContain("super-secret");
    expect(serialized).not.toContain("conversation");
    expect(serialized).not.toContain("transcript");
    expect(serialized).not.toContain("mensagem completa");
    expect(serialized).not.toContain("conversa completa");
    expect(serialized).not.toContain("texto privado");

    const validated = validateDecisionModelInput(input);
    expect(validated.ok).toBe(true);
    if (validated.ok) expect(validated.input).toEqual(input);

    const checksum = decisionModelInputChecksum(input);
    expect(checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(decisionModelInputChecksum(structuredClone(input))).toBe(checksum);
  });

  test("redacts secrets embedded in allowed text fields and rejects invalid or secret-bearing inputs", () => {
    const input = sanitizeDecisionModelInput({
      ...rawInput,
      ticket: {
        ...rawInput.ticket,
        title: "Corrigir login com token=ghp_abcdefghijklmnopqrstuvwxyz123456",
        body: `Bearer abcdefghijklmnopqrstuvwxyz.${"x".repeat(4000)}`,
      },
    });
    expect(JSON.stringify(input)).not.toContain("ghp_");
    expect(JSON.stringify(input)).not.toContain("Bearer abcdef");
    expect(input.ticket.body?.length).toBeLessThanOrEqual(
      DECISION_MODEL_MAX_BODY_LENGTH,
    );
    expect(validateDecisionModelInput(input).ok).toBe(true);

    const badInputs: unknown[] = [
      null,
      { ...input, conversation: "conversa completa" },
      { ...input, ticket: { ...input.ticket, token: "secret-token-value" } },
      { ...input, ticket: { ...input.ticket, title: "vazou sk-abcdefghijklmnopqrstuvwx" } },
      { ...input, ticket: { ...input.ticket, ref: "" } },
      { ...input, run: { ...input.run, task: "unknown" } },
      { ...input, run: { ...input.run, requirements: { diskMb: 1, memoryMb: 1 } } },
      { ...input, project: { ...input.project, maxAttempts: 0 } },
      { ...input, project: { ...input.project, policy: { secret: "x" } } },
    ];
    for (const candidate of badInputs) {
      const validated = validateDecisionModelInput(candidate);
      expect(validated.ok).toBe(false);
    }
    expect(() =>
      sanitizeDecisionModelInput({
        ...rawInput,
        run: { ...rawInput.run, task: "not-a-task" },
      }),
    ).toThrow();
  });
});

describe("decision model structured output validation", () => {
  const definition = built(1);
  const validOutput = {
    definitionId: "effort-selection",
    definitionVersion: 1,
    definitionHash: definition.hash,
    model: { id: "fixture-model", version: "2026-12-18.1" },
    recommendedAlternative: "medium",
    confidence: 0.82,
    justification: "Ticket de escopo médio com verificação determinística.",
  };

  test("accepts a structured output bound to the definition and model as advisory only", () => {
    const validated = validateDecisionModelOutput(validOutput, definition);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.recommendation).toEqual({
      ...validOutput,
      alternativeLabel: "Médio",
      advisoryOnly: true,
      authorizesEffect: false,
    });
    expect(validated.recommendation.authorizesEffect).toBe(false);
    expect(validated.recommendation.advisoryOnly).toBe(true);
  });

  test("rejects missing fields, unknown alternatives and definition identity divergence", () => {
    const missing = validateDecisionModelOutput(
      { ...validOutput, justification: undefined },
      definition,
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reasons).toContain("missing-field");

    const unknownAlternative = validateDecisionModelOutput(
      { ...validOutput, recommendedAlternative: "premium" },
      definition,
    );
    expect(unknownAlternative.ok).toBe(false);
    if (!unknownAlternative.ok)
      expect(unknownAlternative.reasons).toContain("unknown-alternative");

    const wrongDefinition = validateDecisionModelOutput(
      { ...validOutput, definitionId: "other" },
      definition,
    );
    expect(wrongDefinition.ok).toBe(false);
    if (!wrongDefinition.ok)
      expect(wrongDefinition.reasons).toContain("definition-mismatch");

    const wrongVersion = validateDecisionModelOutput(
      { ...validOutput, definitionVersion: 2 },
      definition,
    );
    expect(wrongVersion.ok).toBe(false);
    if (!wrongVersion.ok)
      expect(wrongVersion.reasons).toContain("version-mismatch");

    const wrongHash = validateDecisionModelOutput(
      { ...validOutput, definitionHash: "0".repeat(64) },
      definition,
    );
    expect(wrongHash.ok).toBe(false);
    if (!wrongHash.ok) expect(wrongHash.reasons).toContain("hash-mismatch");

    const badModel = validateDecisionModelOutput(
      { ...validOutput, model: { id: "fixture-model", version: "" } },
      definition,
    );
    expect(badModel.ok).toBe(false);
    if (!badModel.ok) expect(badModel.reasons).toContain("invalid-model");
  });

  test("rejects invalid, ambiguous, low-confidence and secret-bearing answers without echoing secrets", () => {
    const cases: Array<{
      raw: Record<string, unknown>;
      reason: DecisionModelOutputRejectionReason;
    }> = [
      { raw: { ...validOutput, confidence: 1.2 }, reason: "invalid-confidence" },
      { raw: { ...validOutput, confidence: -0.1 }, reason: "invalid-confidence" },
      { raw: { ...validOutput, confidence: "0.8" }, reason: "invalid-confidence" },
      { raw: { ...validOutput, confidence: 0.4 }, reason: "threshold-violated" },
      {
        raw: {
          ...validOutput,
          recommendedAlternative: ["low", "high"],
        },
        reason: "ambiguous",
      },
      {
        raw: { ...validOutput, justification: "" },
        reason: "invalid-justification",
      },
      {
        raw: { ...validOutput, justification: "x".repeat(281) },
        reason: "invalid-justification",
      },
      {
        raw: {
          ...validOutput,
          justification: "token=ghp_abcdefghijklmnopqrstuvwxyz123456",
        },
        reason: "forbidden-content",
      },
      {
        raw: { ...validOutput, reasoning: "cadeia de raciocínio privada" },
        reason: "forbidden-content",
      },
      {
        raw: { ...validOutput, unexpected: "field" },
        reason: "invalid-output",
      },
    ];
    for (const entry of cases) {
      const validated = validateDecisionModelOutput(entry.raw, definition);
      expect(validated.ok).toBe(false);
      if (validated.ok) continue;
      expect(validated.reasons).toContain(entry.reason);
      expect(JSON.stringify(validated)).not.toContain("ghp_");
      expect(JSON.stringify(validated)).not.toContain("cadeia de raciocínio");
    }
  });

  test("rejects configured environment secrets in output, input and justification", () => {
    const envSecret = "github_pat_11OUTPUTONLY_abcdefghijklmnopqrstuvwxyz";
    const output = {
      definitionId: definition.id,
      definitionVersion: definition.version,
      definitionHash: definition.hash,
      model: { id: "fixture-model", version: "1.0.0" },
      recommendedAlternative: "medium",
      confidence: 0.82,
      justification: `Justificativa com ${envSecret}`,
    };
    const validation = validateDecisionModelOutput(output, definition, {
      knownSecrets: [envSecret],
    });
    expect(validation.ok).toBe(false);
    if (!validation.ok) {
      expect(validation.reasons).toContain("forbidden-content");
      expect(JSON.stringify(validation)).not.toContain(envSecret);
    }
    const input = sanitizeDecisionModelInput(rawInput, {
      knownSecrets: [envSecret],
    });
    expect(
      validateDecisionModelInput(
        { ...input, ticket: { ...input.ticket, title: envSecret } },
        { knownSecrets: [envSecret] },
      ).ok,
    ).toBe(false);
  });
});

describe("fixture decision model adapter", () => {
  const definition = built(1);

  test("implements the contract, propagates definition/model versions and sanitizes input", async () => {
    let captured: any = null;
    const adapter = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "1.0.0" },
      select: (request) => {
        captured = request;
        return {
          recommendedAlternative: "medium",
          confidence: 0.82,
          justification: "Escolha determinística do adapter fixture.",
        };
      },
    });
    const result = await evaluateDecisionModel(adapter, {
      definition,
      input: rawInput,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.recommendation).toMatchObject({
      definitionId: definition.id,
      definitionVersion: definition.version,
      definitionHash: definition.hash,
      model: { id: "fixture-model", version: "1.0.0" },
      recommendedAlternative: "medium",
      alternativeLabel: "Médio",
      confidence: 0.82,
      justification: "Escolha determinística do adapter fixture.",
      advisoryOnly: true,
      authorizesEffect: false,
    });
    expect(captured.definition).toEqual(definition);
    expect(captured.input).toEqual(
      sanitizeDecisionModelInput(rawInput),
    );
    const capturedJson = JSON.stringify(captured);
    expect(capturedJson).not.toContain("ghp_");
    expect(capturedJson).not.toContain("sk-secret");
    expect(capturedJson).not.toContain("conversation");
    expect(capturedJson).not.toContain("conversa completa");
    expect(capturedJson).not.toContain("transcript");
    expect(result.recommendation.authorizesEffect).toBe(false);
  });

  test("rejects invalid fixture outputs and uses the default fixture model identity", async () => {
    const defaultAdapter = createFixtureDecisionModelAdapter({
      select: () => ({
        recommendedAlternative: "low",
        confidence: 0.9,
        justification: "Alternativa baixa.",
      }),
    });
    const defaultResult = await evaluateDecisionModel(defaultAdapter, {
      definition,
      input: rawInput,
    });
    expect(defaultResult.ok).toBe(true);
    if (defaultResult.ok) {
      expect(defaultResult.recommendation.model).toEqual({
        id: "fixture-decision-model",
        version: "1.0.0",
      });
    }

    const unknownAlternative = createFixtureDecisionModelAdapter({
      select: () => ({
        recommendedAlternative: "premium",
        confidence: 0.9,
        justification: "Fora da definição.",
      }),
    });
    const rejected = await evaluateDecisionModel(unknownAlternative, {
      definition,
      input: rawInput,
    });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.reasons).toContain("unknown-alternative");

    const lowConfidence = createFixtureDecisionModelAdapter({
      select: () => ({
        recommendedAlternative: "low",
        confidence: 0.2,
        justification: "Confiança abaixo do limiar.",
      }),
    });
    const belowThreshold = await evaluateDecisionModel(lowConfidence, {
      definition,
      input: rawInput,
    });
    expect(belowThreshold.ok).toBe(false);
    if (!belowThreshold.ok)
      expect(belowThreshold.reasons).toContain("threshold-violated");

    const divergentAdapter = {
      model: { id: "fixture-model", version: "1.0.0" },
      recommend: async () => ({
        definitionId: definition.id,
        definitionVersion: 2,
        definitionHash: definition.hash,
        model: { id: "fixture-model", version: "1.0.0" },
        recommendedAlternative: "low",
        confidence: 0.9,
        justification: "Versão divergente.",
      }),
    };
    const divergent = await evaluateDecisionModel(divergentAdapter, {
      definition,
      input: rawInput,
    });
    expect(divergent.ok).toBe(false);
    if (!divergent.ok) expect(divergent.reasons).toContain("version-mismatch");
  });
});

describe("decision model evaluation failures", () => {
  const definition = built(1);
  const validOutput = {
    definitionId: definition.id,
    definitionVersion: definition.version,
    definitionHash: definition.hash,
    model: { id: "stub-model", version: "1.0.0" },
    recommendedAlternative: "medium",
    confidence: 0.82,
    justification: "Resposta válida do stub.",
  };

  test("classifies timeout, unavailable and API errors as explicit failures without leaking secrets", async () => {
    const secret = "stub-secret-token-value";
    const cases: Array<{
      error: DecisionModelAdapterError;
      expected: {
        reason: "timeout" | "unavailable" | "api-error";
        retryable: boolean;
        status: number | null;
      };
    }> = [
      {
        error: new DecisionModelAdapterError({
          reason: "timeout",
          message: "decision model request timed out",
        }),
        expected: { reason: "timeout", retryable: true, status: null },
      },
      {
        error: new DecisionModelAdapterError({
          reason: "unavailable",
          message: "decision model provider is unavailable",
          status: 503,
        }),
        expected: { reason: "unavailable", retryable: true, status: 503 },
      },
      {
        error: new DecisionModelAdapterError({
          reason: "api-error",
          message: "decision model API error (401)",
          status: 401,
          retryable: false,
        }),
        expected: { reason: "api-error", retryable: false, status: 401 },
      },
    ];
    for (const entry of cases) {
      const adapter: DecisionModelAdapter = {
        model: { id: "stub-model", version: "1.0.0" },
        recommend: async () => {
          throw entry.error;
        },
      };
      const result = await evaluateDecisionModel(adapter, {
        definition,
        input: rawInput,
      });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.reasons).toContain(entry.expected.reason);
      expect(result.failure).toMatchObject(entry.expected);
      expect(JSON.stringify(result)).not.toContain(secret);
    }

    const unmapped = await evaluateDecisionModel(
      {
        model: { id: "stub-model", version: "1.0.0" },
        recommend: async () => {
          throw new Error(`Bearer ${secret}`);
        },
      },
      { definition, input: rawInput },
    );
    expect(unmapped.ok).toBe(false);
    if (!unmapped.ok) {
      expect(unmapped.failure.reason).toBe("api-error");
      expect(JSON.stringify(unmapped)).not.toContain(secret);
    }
  });

  test("classifies invalid structured output and model identity divergence as invalid-response", async () => {
    const unknownAlternative = await evaluateDecisionModel(
      {
        model: { id: "stub-model", version: "1.0.0" },
        recommend: async () => ({
          ...validOutput,
          recommendedAlternative: "premium",
        }),
      },
      { definition, input: rawInput },
    );
    expect(unknownAlternative.ok).toBe(false);
    if (!unknownAlternative.ok) {
      expect(unknownAlternative.reasons).toContain("unknown-alternative");
      expect(unknownAlternative.failure).toMatchObject({
        reason: "invalid-response",
        retryable: false,
        status: null,
      });
      expect(unknownAlternative.failure.outputReasons).toContain(
        "unknown-alternative",
      );
    }

    const wrongModel = await evaluateDecisionModel(
      {
        model: { id: "stub-model", version: "1.0.0" },
        recommend: async () => ({
          ...validOutput,
          model: { id: "other-model", version: "9.9.9" },
        }),
      },
      { definition, input: rawInput },
    );
    expect(wrongModel.ok).toBe(false);
    if (!wrongModel.ok) {
      expect(wrongModel.reasons).toContain("invalid-model");
      expect(wrongModel.failure.reason).toBe("invalid-response");
    }
  });
});
