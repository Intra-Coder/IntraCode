import { describe, expect, test } from "bun:test";
import {
  CLASSIFICATION_DIMENSIONS,
  classifyTicket,
  resolveClassificationRecommendation,
  type ClassificationLevel,
  type TicketClassification,
} from "../index";

const LEVELS: readonly ClassificationLevel[] = ["low", "medium", "high"];

const DIMENSION_LABELS: Record<string, string> = {
  complexity: "Complexidade",
  scope: "Escopo",
  risk: "Risco",
  ambiguity: "Ambiguidade",
  specialization: "Especialização",
  context: "Contexto",
  tools: "Ferramentas",
  resources: "Recursos",
  verifiability: "Verificabilidade",
  reversibility: "Reversibilidade",
};

const migrationTicket = {
  title: "Migração de permissão de autorização",
  body: "Ajustar contrato concorrente e validar banco",
  labels: ["segurança"],
};

describe("multidimensional deterministic classification", () => {
  test("returns the ten typed dimensions with Portuguese reasons stably", () => {
    const first = classifyTicket(migrationTicket);
    const second = classifyTicket(migrationTicket);

    expect(second).toEqual(first);
    expect(CLASSIFICATION_DIMENSIONS).toEqual([
      "complexity",
      "scope",
      "risk",
      "ambiguity",
      "specialization",
      "context",
      "tools",
      "resources",
      "verifiability",
      "reversibility",
    ]);
    expect(Object.keys(first.dimensions).sort()).toEqual(
      [...CLASSIFICATION_DIMENSIONS].sort(),
    );

    for (const dimension of CLASSIFICATION_DIMENSIONS) {
      const assessment = first.dimensions[dimension];
      expect(LEVELS).toContain(assessment.level);
      expect(assessment.reasons.length).toBeGreaterThan(0);
      const rendered = assessment.reasons.join(" ");
      expect(rendered).toContain(DIMENSION_LABELS[dimension]);
      expect(rendered).toMatch(/[áéíóúãõçâêô]/i);
      expect(rendered).not.toContain("=");
    }

    expect(first.recommendedEffort).toBe("high");
    expect(first.recommendation).toEqual({
      modelTier: "premium",
      effort: "high",
      source: "deterministic",
      reasons: first.recommendation.reasons,
    });
    expect(first.recommendation.reasons.length).toBeGreaterThan(0);
    expect(first.recommendation.reasons.join(" ")).toMatch(
      /determinístic|risco|complexidade/i,
    );
  });

  test("preserves the current legacy fields and consumers", () => {
    const low = classifyTicket({
      title: "Corrigir texto do README",
      body: "Ajuste simples de redação",
    });
    expect(low.complexity).toBe("low");
    expect(low.risk).toBe("low");
    expect(low.ambiguity).toBe("low");
    expect(low.resources).toEqual([]);
    expect(Array.isArray(low.reasons)).toBe(true);
    expect(low.recommendedModelTier).toBe("economy");
    expect(low.recommendedEffort).toBe("low");
    expect(low.dimensions.complexity.level).toBe(low.complexity);
    expect(low.dimensions.risk.level).toBe(low.risk);
    expect(low.dimensions.ambiguity.level).toBe(low.ambiguity);

    const risky = classifyTicket(migrationTicket);
    expect(risky.risk).toBe("high");
    expect(risky.complexity).toBe("high");
    expect(risky.ambiguity).toBe("low");
    expect(risky.resources).toContain("postgres");
    expect(risky.recommendedModelTier).toBe("premium");
    expect(risky.reasons.length).toBeGreaterThan(0);
    expect(risky.reasons.every((reason) => typeof reason === "string")).toBe(
      true,
    );
  });

  test("classifies each dimension independently with levels and reasons", () => {
    const cases: Array<{
      dimension: keyof TicketClassification["dimensions"];
      input: { title: string; body: string; labels?: string[] };
      expected: ClassificationLevel;
    }> = [
      {
        dimension: "complexity",
        input: {
          title: "Arquitetura e contrato concorrente",
          body: "Mudança estrutural",
        },
        expected: "high",
      },
      {
        dimension: "scope",
        input: {
          title: "Refatoração transversal em vários módulos",
          body: "Alterar todos os fluxos do sistema ponta a ponta",
        },
        expected: "high",
      },
      {
        dimension: "risk",
        input: {
          title: "Migração de permissão de autorização",
          body: "Revisar segurança fiscal",
        },
        expected: "high",
      },
      {
        dimension: "ambiguity",
        input: {
          title: "Investigar causa e revisar estratégia",
          body: "Entender por quê o problema intermitente ocorre",
        },
        expected: "high",
      },
      {
        dimension: "specialization",
        input: {
          title: "Migração de banco com segurança",
          body: "Ajustar autorização e criptografia",
        },
        expected: "high",
      },
      {
        dimension: "context",
        input: {
          title: "Ajuste com contexto extenso",
          body: "detalhe ".repeat(220),
        },
        expected: "high",
      },
      {
        dimension: "tools",
        input: {
          title: "Validar interface no navegador com Docker",
          body: "Executar testes e comandos de terminal",
        },
        expected: "high",
      },
      {
        dimension: "resources",
        input: {
          title: "Migração com banco, navegador e Docker",
          body: "Executar testes de integração com mídia",
        },
        expected: "high",
      },
      {
        dimension: "verifiability",
        input: {
          title: "Corrigir bug coberto por testes",
          body: "Critério de aceite com verificação automática e typecheck",
        },
        expected: "high",
      },
      {
        dimension: "reversibility",
        input: {
          title: "Documentação do README",
          body: "Ajustar texto e comentários do guia",
        },
        expected: "high",
      },
    ];

    for (const entry of cases) {
      const result = classifyTicket(entry.input);
      expect(result.dimensions[entry.dimension].level).toBe(entry.expected);
      expect(result.dimensions[entry.dimension].reasons.length).toBeGreaterThan(
        0,
      );
    }

    const irreversible = classifyTicket({
      title: "Deploy em produção com migração de dados",
      body: "Executar migração e publicar em produção",
    });
    expect(irreversible.dimensions.reversibility.level).toBe("low");

    const verifiabilityLow = classifyTicket({
      title: "Melhorar experiência visual",
      body: "Deixar a tela mais agradável",
    });
    expect(verifiabilityLow.dimensions.verifiability.level).toBe("low");
  });

  test("does not match bare ui substrings in build or guide as browser tools", () => {
    const result = classifyTicket({
      title: "Ajustar build do guide",
      body: "Executar build do projeto e revisar o guide",
    });
    expect(result.resources).not.toContain("browser");
    expect(result.dimensions.tools.reasons.join(" ")).not.toContain(
      "navegador",
    );
    expect(result.dimensions.resources.reasons.join(" ")).not.toContain(
      "navegador",
    );
  });

  test("recommends deterministic tier and effort from the dimensions", () => {
    const economy = classifyTicket({
      title: "Corrigir texto do README",
      body: "Ajuste simples de redação",
    });
    expect(economy.recommendedModelTier).toBe("economy");
    expect(economy.recommendedEffort).toBe("low");

    const standard = classifyTicket({
      title: "Ajustar contrato de API",
      body: "Mudança delimitada no módulo de cadastro",
    });
    expect(standard.recommendedModelTier).toBe("standard");
    expect(standard.recommendedEffort).toBe("medium");

    const premium = classifyTicket(migrationTicket);
    expect(premium.recommendedModelTier).toBe("premium");
    expect(premium.recommendedEffort).toBe("high");

    const irreversible = classifyTicket({
      title: "Publicar em produção",
      body: "Deploy com remoção de dados",
    });
    expect(irreversible.dimensions.reversibility.level).toBe("low");
    expect(irreversible.recommendedModelTier).toBe("premium");
    expect(irreversible.recommendedEffort).toBe("high");
  });
});

describe("deterministic precedence over decision-model recommendations", () => {
  test("keeps the deterministic recommendation when a model recommends another tier or effort", () => {
    const classification = classifyTicket(migrationTicket);
    const resolved = resolveClassificationRecommendation(classification, {
      modelId: "fixture-model",
      modelVersion: "v1",
      recommendedModelTier: "economy",
      recommendedEffort: "low",
    });

    expect(resolved.modelTier).toBe("premium");
    expect(resolved.effort).toBe("high");
    expect(resolved.source).toBe("deterministic");
    expect(resolved.overridden).toBe(true);
    expect(resolved.deterministic).toEqual({
      modelTier: "premium",
      effort: "high",
    });
    expect(resolved.modelRecommendation).toEqual({
      modelId: "fixture-model",
      modelVersion: "v1",
      recommendedModelTier: "economy",
      recommendedEffort: "low",
    });
    expect(resolved.reasons.some((reason) => /determinístic/i.test(reason))).toBe(
      true,
    );
  });

  test("does not let a model upgrade or alter deterministic dimensions", () => {
    const classification = classifyTicket({
      title: "Corrigir texto do README",
      body: "Ajuste simples de redação",
    });
    const snapshot = structuredClone(classification);
    const resolved = resolveClassificationRecommendation(classification, {
      recommendedModelTier: "premium",
      recommendedEffort: "high",
    });

    expect(resolved.modelTier).toBe("economy");
    expect(resolved.effort).toBe("low");
    expect(resolved.overridden).toBe(true);
    expect(classification).toEqual(snapshot);
  });

  test("reports no override when the model agrees or is absent", () => {
    const classification = classifyTicket(migrationTicket);
    const absent = resolveClassificationRecommendation(classification, null);
    expect(absent.overridden).toBe(false);
    expect(absent.modelRecommendation).toBeNull();
    expect(absent.modelTier).toBe("premium");
    expect(absent.effort).toBe("high");

    const agreeing = resolveClassificationRecommendation(classification, {
      recommendedModelTier: "premium",
      recommendedEffort: "high",
    });
    expect(agreeing.overridden).toBe(false);
    expect(agreeing.modelRecommendation).not.toBeNull();
  });
});
