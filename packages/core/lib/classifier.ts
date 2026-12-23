import {
  CLASSIFICATION_DIMENSIONS,
  type ClassificationDimension,
  type ClassificationLevel,
  type ClassificationModelRecommendation,
  type DimensionClassification,
  type ModelEffort,
  type ModelTier,
  type ResolvedClassificationRecommendation,
  type TicketClassification,
} from "./types";

const HIGH_RISK = [
  "migração",
  "migration",
  "permissão",
  "permission",
  "autoriza",
  "finance",
  "tribut",
  "fiscal",
  "auth",
  "segurança",
  "security",
];

const HIGH_COMPLEXITY = [
  "arquitet",
  "contrato",
  "concorr",
  "intermit",
  "integr",
  "banco",
  "database",
  "transversal",
  "distribu",
];

const HIGH_AMBIGUITY = ["investig", "estabiliz", "por quê", "causa", "revis"];

const SCOPE_KEYWORDS = [
  "transversal",
  "ponta a ponta",
  "ponta-a-ponta",
  "múltiplos",
  "multiplos",
  "vários",
  "varios",
  "todos",
  "todo o sistema",
  "amplo",
  "ampla",
  "refator",
  "reestrutur",
  "reorganiz",
  "decompos",
  "migração",
  "migration",
  "arquitet",
  "sistema",
  "módulo",
  "modulo",
  "módulos",
  "modulos",
  "integral",
  "completo",
  "completa",
  "distribu",
  "multi",
];

const SPECIALIZATION_KEYWORDS = [
  "segurança",
  "security",
  "arquitet",
  "banco",
  "database",
  "postgres",
  "migração",
  "migration",
  "tribut",
  "fiscal",
  "finance",
  "auth",
  "autoriza",
  "permissão",
  "permission",
  "infra",
  "kubernet",
  "docker",
  "algorit",
  "rede",
  "network",
  "jurídic",
  "legal",
  "criptograf",
  "protocolo",
  "concorr",
  "cache",
];

const CONTEXT_KEYWORDS = [
  "prd",
  "adr",
  "especifica",
  "especificação",
  "documenta",
  "documentação",
  "histórico",
  "historico",
  "contexto",
  "referência",
  "referencia",
  "arquivo",
  "arquivos",
  "repositório",
  "repositorio",
  "conversa",
  "sessão",
  "sessao",
  "transcrição",
  "transcricao",
  "relatório",
  "relatorio",
];

const BROWSER_PATTERN = /intermit|navegador|browser|\bui\b|tela/i;

const TOOL_RULES: Array<{
  token: string;
  label: string;
  pattern: RegExp;
}> = [
  {
    token: "browser",
    label: "navegador",
    pattern: BROWSER_PATTERN,
  },
  {
    token: "postgres",
    label: "banco de dados",
    pattern: /banco|database|migração|migration|postgres/i,
  },
  {
    token: "test-runner",
    label: "executor de testes",
    pattern: /test|verific|spec/i,
  },
  {
    token: "docker",
    label: "Docker",
    pattern: /docker|cont[eê]iner|container/i,
  },
  {
    token: "git",
    label: "Git",
    pattern: /\bgit\b|commit|branch|pull request|\bpr\b/i,
  },
  {
    token: "cli",
    label: "terminal",
    pattern: /\bcli\b|terminal|linha de comando|shell/i,
  },
];

const RESOURCE_RULES: Array<{
  token: string;
  label: string;
  pattern: RegExp;
}> = [
  {
    token: "browser",
    label: "navegador",
    pattern: BROWSER_PATTERN,
  },
  {
    token: "postgres",
    label: "banco de dados",
    pattern: /banco|database|migração|migration|postgres/i,
  },
  {
    token: "test-runner",
    label: "executor de testes",
    pattern: /test|verific|spec/i,
  },
  {
    token: "build",
    label: "compilação",
    pattern: /build|compila|bundle/i,
  },
  {
    token: "container",
    label: "container",
    pattern: /docker|cont[eê]iner|container/i,
  },
  {
    token: "media",
    label: "mídia",
    pattern: /imagem|vídeo|video|áudio|audio/i,
  },
  {
    token: "migration",
    label: "migração",
    pattern: /migra|migration/i,
  },
];

const STRONG_VERIFIABILITY_RULES: Array<{ label: string; pattern: RegExp }> = [
  { label: "teste", pattern: /test/i },
  { label: "critério de aceite", pattern: /aceite|crit[ée]rio/i },
  { label: "verificação", pattern: /verifica|verificação/i },
  { label: "asserção", pattern: /assert|asser[cç][aã]o/i },
  { label: "typecheck", pattern: /typecheck/i },
  { label: "lint", pattern: /lint/i },
  { label: "checklist", pattern: /checklist/i },
];

const WEAK_VERIFIABILITY_RULES: Array<{ label: string; pattern: RegExp }> = [
  { label: "validação", pattern: /validar|valida[cç][aã]o/i },
  { label: "revisão", pattern: /revis|revisão/i },
  { label: "conferência", pattern: /conferir|confer[eê]ncia/i },
  { label: "comparação", pattern: /comparar|compara[cç][aã]o/i },
];

const IRREVERSIBLE_RULES: Array<{ label: string; pattern: RegExp }> = [
  { label: "migração", pattern: /migra|migration/i },
  { label: "produção", pattern: /produ[cç][aã]o|production/i },
  { label: "deploy", pattern: /deploy|publicar|publica[cç][aã]o/i },
  {
    label: "remoção de dados",
    pattern: /deletar|remo[cç][aã]o|excluir|destruir|destrutiv/i,
  },
  { label: "força no remoto", pattern: /force push|force-push/i },
  { label: "branch principal", pattern: /\bmain\b|\bmaster\b/i },
  { label: "dados financeiros", pattern: /finance|tribut|fiscal/i },
];

const REVERSIBLE_RULES: Array<{ label: string; pattern: RegExp }> = [
  { label: "documentação", pattern: /documenta|docs|readme/i },
  {
    label: "texto",
    pattern: /\btexto\b|coment[aá]rio|typo|tradu[cç][aã]o/i,
  },
];

const FEMININE_DIMENSIONS = new Set<ClassificationDimension>([
  "complexity",
  "ambiguity",
  "specialization",
  "verifiability",
  "reversibility",
]);

const DIMENSION_LABELS: Record<ClassificationDimension, string> = {
  complexity: "complexidade",
  scope: "escopo",
  risk: "risco",
  ambiguity: "ambiguidade",
  specialization: "especialização",
  context: "contexto",
  tools: "ferramentas",
  resources: "recursos",
  verifiability: "verificabilidade",
  reversibility: "reversibilidade",
};

function normalizeText(input: {
  title: string;
  body?: string;
  labels?: string[];
}): string {
  return [
    input.title,
    input.body ?? "",
    ...(input.labels ?? []),
  ]
    .join(" ")
    .toLocaleLowerCase("pt-BR");
}

function matchedKeywords(text: string, words: readonly string[]): string[] {
  return words.filter((word) => text.includes(word));
}

function levelFromScore(value: number): ClassificationLevel {
  if (value >= 2) return "high";
  if (value >= 1) return "medium";
  return "low";
}

function levelName(level: ClassificationLevel, dimension: ClassificationDimension): string {
  const labels: Record<ClassificationLevel, string> = FEMININE_DIMENSIONS.has(
    dimension,
  )
    ? { low: "baixa", medium: "média", high: "alta" }
    : { low: "baixo", medium: "médio", high: "alto" };
  return labels[level];
}

function matchedLabels(
  text: string,
  rules: ReadonlyArray<{ label: string; pattern: RegExp }>,
): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const rule of rules) {
    if (rule.pattern.test(text) && !seen.has(rule.label)) {
      seen.add(rule.label);
      labels.push(rule.label);
    }
  }
  return labels;
}

function assessment(
  level: ClassificationLevel,
  reason: string,
): DimensionClassification {
  return { level, reasons: [reason] };
}

function classifyAllDimensions(text: string): {
  dimensions: Record<ClassificationDimension, DimensionClassification>;
  resources: string[];
} {
  const complexityMatches = matchedKeywords(text, HIGH_COMPLEXITY);
  const complexityLevel = levelFromScore(complexityMatches.length);
  const complexity = assessment(
    complexityLevel,
    complexityLevel === "low"
      ? "Complexidade baixa: nenhum indicador de complexidade identificado (avaliação determinística)."
      : `Complexidade ${levelName(complexityLevel, "complexity")}: indicadores de complexidade encontrados (${complexityMatches.join(", ")}) (avaliação determinística).`,
  );

  const scopeMatches = matchedKeywords(text, SCOPE_KEYWORDS);
  const scopeLevel: ClassificationLevel =
    scopeMatches.includes("transversal") ||
    scopeMatches.includes("ponta a ponta") ||
    scopeMatches.includes("ponta-a-ponta") ||
    scopeMatches.length >= 2
      ? "high"
      : scopeMatches.length === 1
        ? "medium"
        : "low";
  const scope = assessment(
    scopeLevel,
    scopeLevel === "low"
      ? "Escopo baixo: alteração delimitada, sem indicadores de amplitude (avaliação determinística)."
      : `Escopo ${levelName(scopeLevel, "scope")}: amplitude indicada por ${scopeMatches.join(", ")} (avaliação determinística).`,
  );

  const riskMatches = matchedKeywords(text, HIGH_RISK);
  const riskLevel = levelFromScore(riskMatches.length);
  const risk = assessment(
    riskLevel,
    riskLevel === "low"
      ? "Risco baixo: nenhum termo sensível identificado (avaliação determinística)."
      : `Risco ${levelName(riskLevel, "risk")}: termos sensíveis identificados (${riskMatches.join(", ")}) (avaliação determinística).`,
  );

  const ambiguityMatches = matchedKeywords(text, HIGH_AMBIGUITY);
  const ambiguityLevel = levelFromScore(ambiguityMatches.length);
  const ambiguity = assessment(
    ambiguityLevel,
    ambiguityLevel === "low"
      ? "Ambiguidade baixa: pedido objetivo, sem sinais de investigação (avaliação determinística)."
      : `Ambiguidade ${levelName(ambiguityLevel, "ambiguity")}: sinais de investigação ou incerteza (${ambiguityMatches.join(", ")}) (avaliação determinística).`,
  );

  const specializationMatches = matchedKeywords(text, SPECIALIZATION_KEYWORDS);
  const specializationLevel = levelFromScore(specializationMatches.length);
  const specialization = assessment(
    specializationLevel,
    specializationLevel === "low"
      ? "Especialização baixa: não exige domínio técnico especializado evidente (avaliação determinística)."
      : `Especialização ${levelName(specializationLevel, "specialization")}: exige domínio técnico especializado (${specializationMatches.join(", ")}) (avaliação determinística).`,
  );

  const contextMatches = matchedKeywords(text, CONTEXT_KEYWORDS);
  const contextLength = text.trim().length;
  const contextLevel: ClassificationLevel =
    contextLength >= 1200 || contextMatches.length >= 3
      ? "high"
      : contextLength >= 400 || contextMatches.length >= 1
        ? "medium"
        : "low";
  const contextDetail = `${contextLength} caracteres de entrada${
    contextMatches.length
      ? ` e referências de contexto (${contextMatches.join(", ")})`
      : ""
  }`;
  const context = assessment(
    contextLevel,
    contextLevel === "low"
      ? `Contexto baixo: entrada curta e autocontida (${contextDetail}; avaliação determinística).`
      : `Contexto ${levelName(contextLevel, "context")}: ${contextDetail} (avaliação determinística).`,
  );

  const toolMatches = TOOL_RULES.filter((rule) =>
    rule.pattern.test(text),
  );
  const toolLabels = toolMatches.map((rule) => rule.label);
  const toolsLevel: ClassificationLevel =
    toolLabels.includes("navegador") ||
    toolLabels.includes("Docker") ||
    toolLabels.length >= 3
      ? "high"
      : toolLabels.length >= 1
        ? "medium"
        : "low";
  const tools = assessment(
    toolsLevel,
    toolsLevel === "low"
      ? "Ferramentas de nível baixo: fluxo padrão sem ferramenta especializada (avaliação determinística)."
      : `Ferramentas de nível ${levelName(toolsLevel, "tools")}: requer ${toolLabels.join(", ")} (avaliação determinística).`,
  );

  const resourceMatches = RESOURCE_RULES.filter((rule) =>
    rule.pattern.test(text),
  );
  const legacyResourceTokens = new Set(["browser", "postgres", "test-runner"]);
  const resources = resourceMatches
    .filter((rule) => legacyResourceTokens.has(rule.token))
    .map((rule) => rule.token);
  const resourceLabels = resourceMatches.map((rule) => rule.label);
  const resourceTokens = new Set(resourceMatches.map((rule) => rule.token));
  const resourcesLevel: ClassificationLevel =
    resourceLabels.length >= 3 ||
    (resourceTokens.has("migration") && resourceTokens.has("postgres"))
      ? "high"
      : resourceLabels.length >= 1
        ? "medium"
        : "low";
  const resourcesDimension = assessment(
    resourcesLevel,
    resourcesLevel === "low"
      ? "Recursos baixos: sem demanda relevante de capacidade ou serviços (avaliação determinística)."
      : `Recursos ${levelName(resourcesLevel, "resources")}: demanda ${resourceLabels.join(", ")} (avaliação determinística).`,
  );

  const strongVerifiability = matchedLabels(
    text,
    STRONG_VERIFIABILITY_RULES,
  );
  const weakVerifiability = matchedLabels(text, WEAK_VERIFIABILITY_RULES);
  const verifiabilityLevel: ClassificationLevel =
    strongVerifiability.length >= 2
      ? "high"
      : strongVerifiability.length >= 1 || weakVerifiability.length >= 1
        ? "medium"
        : "low";
  const verifiabilityTerms = [
    ...strongVerifiability,
    ...weakVerifiability.filter(
      (label) => !strongVerifiability.includes(label),
    ),
  ];
  const verifiability = assessment(
    verifiabilityLevel,
    verifiabilityLevel === "low"
      ? "Verificabilidade baixa: sem critérios de verificação explícitos (avaliação determinística)."
      : `Verificabilidade ${levelName(verifiabilityLevel, "verifiability")}: critérios de verificação (${verifiabilityTerms.join(", ")}) (avaliação determinística).`,
  );

  const irreversible = matchedLabels(text, IRREVERSIBLE_RULES);
  const reversible = matchedLabels(text, REVERSIBLE_RULES);
  const reversibilityLevel: ClassificationLevel =
    irreversible.length >= 1
      ? "low"
      : reversible.length >= 1
        ? "high"
        : "medium";
  const reversibility = assessment(
    reversibilityLevel,
    reversibilityLevel === "low"
      ? `Reversibilidade baixa: efeito difícil de desfazer (${irreversible.join(", ")}) (avaliação determinística).`
      : reversibilityLevel === "high"
        ? `Reversibilidade alta: mudança reversível (${reversible.join(", ")}) (avaliação determinística).`
        : "Reversibilidade média: alteração de código versionada e reversível por revisão (avaliação determinística).",
  );

  return {
    dimensions: {
      complexity,
      scope,
      risk,
      ambiguity,
      specialization,
      context,
      tools,
      resources: resourcesDimension,
      verifiability,
      reversibility,
    },
    resources,
  };
}

function recommend(dimensions: Record<
  ClassificationDimension,
  DimensionClassification
>): {
  tier: ModelTier;
  effort: ModelEffort;
  reason: string;
} {
  const highDetails: string[] = [];
  const mediumDetails: string[] = [];
  let verifiabilityLevel: ClassificationLevel = "low";
  for (const dimension of CLASSIFICATION_DIMENSIONS) {
    const level = dimensions[dimension].level;
    const label = DIMENSION_LABELS[dimension];
    if (dimension === "verifiability") {
      verifiabilityLevel = level;
      continue;
    }
    if (dimension === "reversibility") {
      if (level === "low") highDetails.push(`${label} baixa`);
      continue;
    }
    if (level === "high") highDetails.push(`${label} ${levelName(level, dimension)}`);
    else if (level === "medium")
      mediumDetails.push(`${label} ${levelName(level, dimension)}`);
  }
  if (
    verifiabilityLevel === "low" &&
    (highDetails.length > 0 || mediumDetails.length > 0)
  ) {
    if (highDetails.length > 0) highDetails.push("verificabilidade baixa");
    else mediumDetails.push("verificabilidade baixa");
  }
  const highDemand = highDetails.length > 0;
  const mediumDemand = highDemand || mediumDetails.length > 0;
  const tier: ModelTier = highDemand
    ? "premium"
    : mediumDemand
      ? "standard"
      : "economy";
  const effort: ModelEffort = highDemand
    ? "high"
    : mediumDemand
      ? "medium"
      : "low";
  const details = highDemand ? highDetails : mediumDetails;
  const reason = details.length
    ? `Classificação determinística: tier ${tier} e esforço ${effort} por ${details.join(", ")}.`
    : `Classificação determinística: tier ${tier} e esforço ${effort} sem dimensão de esforço adicional.`;
  return { tier, effort, reason };
}

export function classifyTicket(input: {
  title: string;
  body?: string;
  labels?: string[];
}): TicketClassification {
  const text = normalizeText(input);
  const { dimensions, resources } = classifyAllDimensions(text);

  const risk = dimensions.risk.level;
  const complexity = dimensions.complexity.level;
  const ambiguity = dimensions.ambiguity.level;
  const recommendation = recommend(dimensions);

  const reasons: string[] = [];
  if (risk !== "low") reasons.push(`risk=${risk}`);
  if (complexity !== "low") reasons.push(`complexity=${complexity}`);
  if (ambiguity !== "low") reasons.push(`ambiguity=${ambiguity}`);
  if (resources.length) reasons.push(`resources=${resources.join(",")}`);

  return {
    complexity,
    risk,
    ambiguity,
    resources,
    reasons,
    recommendedModelTier: recommendation.tier,
    recommendedEffort: recommendation.effort,
    recommendation: {
      modelTier: recommendation.tier,
      effort: recommendation.effort,
      source: "deterministic",
      reasons: [recommendation.reason],
    },
    dimensions,
  };
}

export function resolveClassificationRecommendation(
  classification: TicketClassification,
  modelRecommendation?: ClassificationModelRecommendation | null,
): ResolvedClassificationRecommendation {
  const deterministic = {
    modelTier: classification.recommendation.modelTier,
    effort: classification.recommendation.effort,
  };
  const normalized =
    modelRecommendation &&
    typeof modelRecommendation === "object" &&
    !Array.isArray(modelRecommendation)
      ? { ...modelRecommendation }
      : null;
  const overridden =
    normalized !== null &&
    ((normalized.recommendedModelTier !== undefined &&
      normalized.recommendedModelTier !== deterministic.modelTier) ||
      (normalized.recommendedEffort !== undefined &&
        normalized.recommendedEffort !== deterministic.effort));
  return {
    modelTier: deterministic.modelTier,
    effort: deterministic.effort,
    source: "deterministic",
    overridden,
    deterministic,
    modelRecommendation: normalized,
    reasons: overridden
      ? [
          "Regras determinísticas prevalecem sobre a recomendação do modelo de decisão; recomendação efetiva mantida.",
        ]
      : [
          "Recomendação determinística efetiva; nenhuma recomendação de modelo de decisão alterou o resultado.",
        ],
  };
}
