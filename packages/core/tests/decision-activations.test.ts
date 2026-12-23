import { describe, expect, test } from "bun:test";
import {
  buildDecisionModelDefinition,
  buildDecisionObservationEffectiveChoice,
  buildDecisionObservationPolicy,
  classifyTicket,
  evaluateDecisionActivationRequest,
  parseDecisionActivationConfig,
  parseDecisionActivationRequest,
  resolveDecisionActivationSelection,
  type DecisionModelRecommendation,
  type DecisionObservationRecord,
} from "../index";

const definition = buildDecisionModelDefinition(
  {
    id: "effort-selection",
    title: "Escolha de esforço",
    question: "Qual esforço é adequado para este ticket?",
    alternatives: [
      { id: "low", label: "Baixo" },
      { id: "medium", label: "Médio" },
      { id: "high", label: "Alto" },
    ],
  },
  1,
);

const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";

const evaluation = {
  id: "evaluation-1",
  definition: {
    id: definition.id,
    version: definition.version,
    hash: definition.hash,
  },
  model: { id: "fixture-model", version: "1.0.0" },
};

const definitionRecord = {
  definitionId: definition.id,
  version: definition.version,
  hash: definition.hash,
};

describe("decision activation request and reference validation", () => {
  test("parses an explicit human activation request without secrets", () => {
    const parsed = parseDecisionActivationRequest({
      definitionId: "effort-selection",
      definitionVersion: 1,
      evaluationId: "evaluation-1",
      model: { id: "fixture-model", version: "1.0.0" },
      decidedBy: "operator-1",
      reason: "Avaliação histórica aprovada.",
    });
    expect(parsed).toEqual({
      ok: true,
      request: {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        model: { id: "fixture-model", version: "1.0.0" },
        decidedBy: "operator-1",
        reason: "Avaliação histórica aprovada.",
      },
    });

    const withoutModel = parseDecisionActivationRequest({
      definitionId: "effort-selection",
      definitionVersion: 1,
      evaluationId: "evaluation-1",
      decidedBy: "operator-1",
    });
    expect(withoutModel.ok).toBe(true);
    if (withoutModel.ok) expect(withoutModel.request.model).toBeNull();
  });

  test("rejects missing human decision, invalid references and secret-bearing requests", () => {
    for (const raw of [
      null,
      {},
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
      },
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: "   ",
      },
      {
        definitionId: "effort-selection",
        definitionVersion: 0,
        evaluationId: "evaluation-1",
        decidedBy: "operator-1",
      },
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: "operator-1",
        extra: true,
      },
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: `operator-${secret}`,
      },
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        model: { id: "bad id", version: "1.0.0" },
        decidedBy: "operator-1",
      },
    ]) {
      const parsed = parseDecisionActivationRequest(raw);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.reasons.length).toBeGreaterThan(0);
        expect(parsed.errors.length).toBeGreaterThan(0);
        expect(JSON.stringify(parsed.errors)).not.toContain(secret);
      }
    }
  });

  test("builds an auditable activation only from a matching recorded evaluation", () => {
    const request = parseDecisionActivationRequest({
      definitionId: "effort-selection",
      definitionVersion: 1,
      evaluationId: "evaluation-1",
      decidedBy: "operator-1",
      reason: "Avaliação registrada.",
    });
    expect(request.ok).toBe(true);
    if (!request.ok) return;
    const planned = evaluateDecisionActivationRequest({
      request: request.request,
      evaluation,
      definition: definitionRecord,
      now: new Date("2026-12-18T12:00:00.000Z"),
    });
    expect(planned).toEqual({
      ok: true,
      activation: {
        definitionId: "effort-selection",
        definitionVersion: 1,
        definitionHash: definition.hash,
        evaluationId: "evaluation-1",
        model: { id: "fixture-model", version: "1.0.0" },
        decidedBy: "operator-1",
        reason: "Avaliação registrada.",
        activatedAt: "2026-12-18T12:00:00.000Z",
      },
    });
  });

  test("refuses missing evaluation, other definition version and invalid references with reasons", () => {
    const baseRequest = {
      definitionId: "effort-selection",
      definitionVersion: 1,
      evaluationId: "evaluation-1",
      model: null,
      decidedBy: "operator-1",
      reason: null,
    };
    const missingEvaluation = evaluateDecisionActivationRequest({
      request: baseRequest,
      evaluation: null,
      definition: definitionRecord,
    });
    expect(missingEvaluation.ok).toBe(false);
    if (!missingEvaluation.ok)
      expect(missingEvaluation.reasons).toContain("evaluation-not-found");

    const otherVersion = evaluateDecisionActivationRequest({
      request: { ...baseRequest, definitionVersion: 2 },
      evaluation,
      definition: definitionRecord,
    });
    expect(otherVersion.ok).toBe(false);
    if (!otherVersion.ok)
      expect(otherVersion.reasons).toContain("version-mismatch");

    const otherDefinition = evaluateDecisionActivationRequest({
      request: { ...baseRequest, definitionId: "other-definition" },
      evaluation,
      definition: definitionRecord,
    });
    expect(otherDefinition.ok).toBe(false);
    if (!otherDefinition.ok)
      expect(otherDefinition.reasons).toContain("definition-mismatch");

    const missingDefinition = evaluateDecisionActivationRequest({
      request: baseRequest,
      evaluation,
      definition: null,
    });
    expect(missingDefinition.ok).toBe(false);
    if (!missingDefinition.ok)
      expect(missingDefinition.reasons).toContain("definition-not-found");

    const otherModel = evaluateDecisionActivationRequest({
      request: {
        ...baseRequest,
        model: { id: "fixture-model", version: "2.0.0" },
      },
      evaluation,
      definition: definitionRecord,
    });
    expect(otherModel.ok).toBe(false);
    if (!otherModel.ok) expect(otherModel.reasons).toContain("model-mismatch");

    const hashMismatch = evaluateDecisionActivationRequest({
      request: baseRequest,
      evaluation: {
        ...evaluation,
        definition: { ...evaluation.definition, hash: "a".repeat(64) },
      },
      definition: definitionRecord,
    });
    expect(hashMismatch.ok).toBe(false);
    if (!hashMismatch.ok) expect(hashMismatch.reasons).toContain("hash-mismatch");
  });

  test("parses persisted activation configs strictly", () => {
    const parsed = parseDecisionActivationConfig({
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: definition.hash,
      evaluationId: "evaluation-1",
      model: { id: "fixture-model", version: "1.0.0" },
      decidedBy: "operator-1",
      reason: null,
      activatedAt: "2026-12-18T12:00:00.000Z",
    });
    expect(parsed.ok).toBe(true);
    for (const raw of [
      null,
      {},
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        definitionHash: "not-a-hash",
        evaluationId: "evaluation-1",
        model: { id: "fixture-model", version: "1.0.0" },
        decidedBy: "operator-1",
        reason: null,
        activatedAt: "2026-12-18T12:00:00.000Z",
      },
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        definitionHash: definition.hash,
        evaluationId: "evaluation-1",
        model: { id: "fixture-model", version: "1.0.0" },
        decidedBy: `operator-${secret}`,
        reason: null,
        activatedAt: "2026-12-18T12:00:00.000Z",
      },
    ]) {
      expect(parseDecisionActivationConfig(raw).ok).toBe(false);
    }
  });
});

describe("decision activation policy application", () => {
  const recommendation = (
    alternative: string,
  ): DecisionModelRecommendation => ({
    definitionId: definition.id,
    definitionVersion: definition.version,
    definitionHash: definition.hash,
    model: { id: "fixture-model", version: "1.0.0" },
    recommendedAlternative: alternative,
    alternativeLabel:
      definition.alternatives.find((entry) => entry.id === alternative)
        ?.label ?? alternative,
    confidence: 0.9,
    justification: "Recomendação de fixture.",
    advisoryOnly: true,
    authorizesEffect: false,
  });
  const activation = {
    definitionId: definition.id,
    definitionVersion: definition.version,
    definitionHash: definition.hash,
    evaluationId: "evaluation-1",
    model: { id: "fixture-model", version: "1.0.0" },
    decidedBy: "operator-1",
    reason: null,
    activatedAt: "2026-12-18T12:00:00.000Z",
  };
  const simpleClassification = classifyTicket({
    title: "Corrigir texto do README",
    body: "Ajuste simples de redação",
  });

  test("applies a recommendation within project allowedModels and keeps deterministic dimensions", () => {
    const resolved = resolveDecisionActivationSelection({
      classification: simpleClassification,
      recommendation: recommendation("high"),
      definition,
      activation,
      policy: {
        autonomy: 0,
        allowedModels: [
          "opencode-go/deepseek-v4.1-flash#low",
          "opencode-go/deepseek-v4.1-flash#high",
        ],
      },
    });
    expect(resolved.applied).toBe(true);
    expect(resolved.source).toBe("decision-model");
    expect(resolved.modelTier).toBe("premium");
    expect(resolved.effort).toBe("high");
    expect(resolved.failure).toBeNull();
    expect(resolved.alternativeId).toBe("high");
    expect(resolved.classification.recommendedModelTier).toBe("premium");
    expect(resolved.classification.recommendedEffort).toBe("high");
    expect(resolved.classification.recommendation.source).toBe("decision-model");
    expect(resolved.classification.dimensions).toEqual(
      simpleClassification.dimensions,
    );
    expect(resolved.classification.recommendation.reasons.join(" ")).toContain(
      "Modelo de decisão ativo effort-selection v1",
    );
    expect(resolved.classification.recommendation.reasons.join(" ")).toContain(
      "determinístico: economy/low",
    );
  });

  test("falls back deterministically when the recommendation is outside policy, unmapped or explicitly overridden", () => {
    const restricted = resolveDecisionActivationSelection({
      classification: simpleClassification,
      recommendation: recommendation("high"),
      definition,
      activation,
      policy: {
        autonomy: 0,
        allowedModels: ["opencode-go/deepseek-v4.1-flash#low"],
      },
    });
    expect(restricted.applied).toBe(false);
    expect(restricted.source).toBe("deterministic");
    expect(restricted.modelTier).toBe("economy");
    expect(restricted.effort).toBe("low");
    expect(restricted.classification).toEqual(simpleClassification);
    expect(restricted.failure?.reason).toBe("outside-policy");

    const explicit = resolveDecisionActivationSelection({
      classification: simpleClassification,
      recommendation: recommendation("high"),
      definition,
      activation,
      explicitModelTier: true,
      policy: {
        autonomy: 0,
        allowedModels: ["opencode-go/deepseek-v4.1-flash#high"],
      },
    });
    expect(explicit.applied).toBe(false);
    expect(explicit.failure?.reason).toBe("deterministic-precedence");
    expect(explicit.modelTier).toBe("economy");

    const unmappedDefinition = buildDecisionModelDefinition(
      {
        id: "other-question",
        question: "Qual opção?",
        alternatives: [
          { id: "alpha", label: "Alfa" },
          { id: "beta", label: "Beta" },
        ],
      },
      1,
    );
    const unmapped = resolveDecisionActivationSelection({
      classification: simpleClassification,
      recommendation: {
        ...recommendation("alpha"),
        definitionId: "other-question",
        definitionHash: unmappedDefinition.hash,
      },
      definition: unmappedDefinition,
      activation: {
        ...activation,
        definitionId: "other-question",
        definitionHash: unmappedDefinition.hash,
      },
      policy: {
        autonomy: 0,
        allowedModels: ["opencode-go/deepseek-v4.1-flash#high"],
      },
    });
    expect(unmapped.applied).toBe(false);
    expect(unmapped.failure?.reason).toBe("outside-policy");
  });

  test("refuses activation/definition mismatch instead of applying a recommendation", () => {
    const resolved = resolveDecisionActivationSelection({
      classification: simpleClassification,
      recommendation: recommendation("high"),
      definition,
      activation: { ...activation, definitionHash: "b".repeat(64) },
      policy: {
        autonomy: 0,
        allowedModels: ["opencode-go/deepseek-v4.1-flash#high"],
      },
    });
    expect(resolved.applied).toBe(false);
    expect(resolved.failure?.reason).toBe("activation-mismatch");
  });

  test("active policy snapshot is advisory, influences selection and preserves policy facts", () => {
    const policy = buildDecisionObservationPolicy({
      definition,
      project: {
        autonomy: 0,
        allowedModels: ["opencode-go/deepseek-v4.1-flash#low"],
        maxAttempts: 2,
      },
      activation: {
        evaluationId: "evaluation-1",
        model: { id: "fixture-model", version: "1.0.0" },
        decidedBy: "operator-1",
        reason: "ok",
        activatedAt: "2026-12-18T12:00:00.000Z",
      },
    });
    expect(policy).toEqual({
      mode: "active",
      observationOnly: false,
      authorizesEffect: false,
      influencesSelection: true,
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: definition.hash,
      autonomy: 0,
      allowedModels: ["opencode-go/deepseek-v4.1-flash#low"],
      maxAttempts: 2,
      activation: {
        evaluationId: "evaluation-1",
        model: { id: "fixture-model", version: "1.0.0" },
        decidedBy: "operator-1",
        reason: "ok",
        activatedAt: "2026-12-18T12:00:00.000Z",
      },
    });

    const resolved = resolveDecisionActivationSelection({
      classification: simpleClassification,
      recommendation: recommendation("high"),
      definition,
      activation,
      policy: {
        autonomy: 0,
        allowedModels: ["opencode-go/deepseek-v4.1-flash#high"],
      },
    });
    const choice = buildDecisionObservationEffectiveChoice({
      run: {
        modelTier: resolved.modelTier,
        classification: resolved.classification,
        selection: null,
      },
    });
    expect(choice.source).toBe("decision-model");
    expect(choice.modelTier).toBe("premium");
    expect(choice.effort).toBe("high");

    const observation = {
      mode: "active",
      policy,
    } as Pick<DecisionObservationRecord, "mode" | "policy">;
    expect(observation.policy.authorizesEffect).toBe(false);
    expect(observation.policy.influencesSelection).toBe(true);
  });
});

describe("decision activation configured secrets and deterministic precedence", () => {
  test("rejects configured environment secrets in activation requests and configs", () => {
    const secret = "github_pat_11ACTIVATION_abcdefghijklmnopqrstuvwxyz";
    const request = parseDecisionActivationRequest(
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: `operator ${secret}`,
      },
      { knownSecrets: [secret] },
    );
    expect(request.ok).toBe(false);
    if (!request.ok) {
      expect(request.reasons).toContain("forbidden-content");
      expect(JSON.stringify(request)).not.toContain(secret);
    }
    const config = parseDecisionActivationConfig(
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        definitionHash: definition.hash,
        evaluationId: "evaluation-1",
        model: { id: "fixture-model", version: "1.0.0" },
        decidedBy: "operator-1",
        reason: `motivo ${secret}`,
        activatedAt: "2026-12-18T12:00:00.000Z",
      },
      { knownSecrets: [secret] },
    );
    expect(config.ok).toBe(false);
  });

  test("refuses downgrades of the deterministic high-risk classification and allows in-policy upgrades", () => {
    const recommendation = (alternative: string): DecisionModelRecommendation => ({
      definitionId: definition.id,
      definitionVersion: definition.version,
      definitionHash: definition.hash,
      model: { id: "fixture-model", version: "1.0.0" },
      recommendedAlternative: alternative,
      alternativeLabel:
        definition.alternatives.find((entry) => entry.id === alternative)
          ?.label ?? alternative,
      confidence: 0.9,
      justification: "Recomendação de fixture.",
      advisoryOnly: true,
      authorizesEffect: false,
    });
    const activation = {
      definitionId: definition.id,
      definitionVersion: definition.version,
      definitionHash: definition.hash,
      evaluationId: "evaluation-1",
      model: { id: "fixture-model", version: "1.0.0" },
      decidedBy: "operator-1",
      reason: null,
      activatedAt: "2026-12-18T12:00:00.000Z",
    };
    const highRisk = classifyTicket({
      title: "Migração de permissão de autorização",
      body: "Ajustar contrato concorrente e validar banco",
    });
    expect(highRisk.recommendation.modelTier).toBe("premium");
    expect(highRisk.recommendation.effort).toBe("high");
    const policy = {
      autonomy: 0,
      allowedModels: [
        "opencode-go/deepseek-v4.1-flash-fast#low",
        "opencode-go/deepseek-v4.1-flash#high",
      ],
    };
    const downgrade = resolveDecisionActivationSelection({
      classification: highRisk,
      recommendation: recommendation("low"),
      definition,
      activation,
      policy,
    });
    expect(downgrade.applied).toBe(false);
    expect(downgrade.failure?.reason).toBe("deterministic-precedence");
    expect(downgrade.modelTier).toBe("premium");
    expect(downgrade.effort).toBe("high");
    expect(downgrade.classification).toEqual(highRisk);

    const standard = classifyTicket({
      title: "Ajustar contrato de API",
      body: "Mudança delimitada no módulo de cadastro",
    });
    expect(standard.recommendation.modelTier).toBe("standard");
    const upgrade = resolveDecisionActivationSelection({
      classification: standard,
      recommendation: recommendation("high"),
      definition,
      activation,
      policy,
    });
    expect(upgrade.applied).toBe(true);
    expect(upgrade.modelTier).toBe("premium");
    expect(upgrade.effort).toBe("high");
    expect(upgrade.failure).toBeNull();
  });
});
