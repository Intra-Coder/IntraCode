# Definições, observações e avaliações de decisão

Registros de Definição de Modelo de decisão, Modo de observação, Conjunto de casos históricos e Avaliação histórica exportados por `@software-factory/store`. Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="CreateDecisionDefinitionInput"></a>CreateDecisionDefinitionInput

```ts signature
export interface CreateDecisionDefinitionInput {
  content: DecisionModelDefinitionContent;
  requestedVersion?: number | null;
}
```

Entrada de createDecisionDefinition: conteúdo da Definição de Modelo de decisão e versão solicitada opcional. Versão inválida gera StoreError decision-definition-invalid; conflito de versão gera decision-definition-conflict.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="CreateDecisionDefinitionResult"></a>CreateDecisionDefinitionResult

```ts signature
export interface CreateDecisionDefinitionResult {
  definition: DecisionDefinitionRecord;
  created: boolean;
}
```

Resultado de createDecisionDefinition: definição persistida e indicador created (false quando reutiliza uma versão idêntica existente).

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionDefinitionRecord"></a>DecisionDefinitionRecord

```ts signature
export interface DecisionDefinitionRecord {
  definitionId: string;
  version: number;
  hash: string;
  title: string;
  description: string | null;
  question: string;
  alternatives: DecisionModelAlternative[];
  thresholds: DecisionModelThreshold[];
  usedAt: string | null;
  createdAt: string;
}
```

Definição de Modelo de decisão persistida e versionada: identificador, versão, hash, título, descrição, pergunta, alternativas, limiares, instante de primeiro uso e criação.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="CreateDecisionObservationInput"></a>CreateDecisionObservationInput

```ts signature
export interface CreateDecisionObservationInput {
  runId: string;
  projectId: string;
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  model: DecisionModelReference | null;
  input: DecisionModelInput;
  inputChecksum: string;
  policy: DecisionObservationPolicy;
  alternatives: DecisionModelAlternative[];
  effectiveChoice: DecisionObservationEffectiveChoice;
}
```

Entrada de createDecisionObservation para registrar um Run em Modo de observação: vínculo com definição, versão e hash, modelo, entrada, checksum, política, alternativas e escolha efetiva.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationListOptions"></a>DecisionObservationListOptions

```ts signature
export interface DecisionObservationListOptions {
  projectId?: string;
  runId?: string;
  definitionId?: string;
  modelId?: string;
  status?: DecisionObservationStatus | string;
  limit?: number;
}
```

Filtros opcionais de listDecisionObservations por projeto, Run, definição, modelo, status e limite.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="RecordDecisionObservationEvaluationInput"></a>RecordDecisionObservationEvaluationInput

```ts signature
export interface RecordDecisionObservationEvaluationInput {
  status: "recommended" | "fallback";
  model: DecisionModelReference | null;
  recommendation: DecisionModelRecommendation | null;
  failure: DecisionModelFailure | null;
  latencyMs: number | null;
  cost: DecisionModelCost | null;
}
```

Entrada de recordDecisionObservationEvaluation: status recommended ou fallback, modelo, Recomendação, falha, latência e custo. A avaliação só é gravada enquanto a observação está pending.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="RecordDecisionObservationOutcomeInput"></a>RecordDecisionObservationOutcomeInput

```ts signature
export interface RecordDecisionObservationOutcomeInput {
  effectiveChoice: DecisionObservationEffectiveChoice;
  outcome: DecisionObservationOutcome;
  cleanup: RunContextCleanup;
  agreement: DecisionObservationAgreement | null;
}
```

Entrada de recordDecisionObservationOutcome: escolha efetiva, desfecho do Run, limpeza do contexto e concordância entre Recomendação e escolha efetiva.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="CreateDecisionEvaluationInput"></a>CreateDecisionEvaluationInput

```ts signature
export interface CreateDecisionEvaluationInput {
  definition: { id: string; version: number; hash: string };
  caseSet: { id: string; version: number; hash: string };
  model: { id: string; version: string };
  cases: HistoricalCaseEvaluationResult[];
  summary: DecisionEvaluationSummary;
}
```

Entrada de createDecisionEvaluation: vínculos de definição, Conjunto de casos históricos e modelo, resultados por caso e resumo. A persistência marca advisoryOnly e authorizesEffect como false.

**Learn:** [Avaliação histórica](../../learn/decisions.md#avaliacao-historica)

## <a id="CreateHistoricalCaseSetInput"></a>CreateHistoricalCaseSetInput

```ts signature
export interface CreateHistoricalCaseSetInput {
  content: {
    id: string;
    title: string;
    description: string | null;
    cases: HistoricalCase[];
  };
  requestedVersion?: number | null;
}
```

Entrada de createHistoricalCaseSet: conteúdo do Conjunto de casos históricos (identificador, título, descrição e casos) e versão solicitada opcional. Versão inválida gera historical-case-set-invalid; conflito gera historical-case-set-conflict.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="CreateHistoricalCaseSetResult"></a>CreateHistoricalCaseSetResult

```ts signature
export interface CreateHistoricalCaseSetResult {
  caseSet: HistoricalCaseSetRecord;
  created: boolean;
}
```

Resultado de createHistoricalCaseSet: conjunto persistido e indicador created.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="DecisionEvaluationRecord"></a>DecisionEvaluationRecord

```ts signature
export interface DecisionEvaluationRecord {
  id: string;
  definition: { id: string; version: number; hash: string };
  caseSet: { id: string; version: number; hash: string };
  model: { id: string; version: string };
  cases: HistoricalCaseEvaluationResult[];
  summary: DecisionEvaluationSummary;
  advisoryOnly: true;
  authorizesEffect: false;
  createdAt: string;
}
```

Avaliação histórica persistida e imutável: identidade de definição, conjunto e modelo, resultados por caso, resumo, marcas advisoryOnly e authorizesEffect false, e criação. É a Avaliação registrada referenciada por uma Ativação de Modelo de decisão.

**Learn:** [Avaliação registrada](../../learn/decisions.md#avaliacao-registrada)

## <a id="HistoricalCaseSetRecord"></a>HistoricalCaseSetRecord

```ts signature
export interface HistoricalCaseSetRecord {
  setId: string;
  version: number;
  hash: string;
  title: string;
  description: string | null;
  cases: HistoricalCase[];
  createdAt: string;
}
```

Conjunto de casos históricos persistido e versionado: setId, versão, hash, título, descrição, casos e criação.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)
