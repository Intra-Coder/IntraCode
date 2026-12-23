# Observação e avaliação histórica de Modelo de decisão

## <a id="DECISION_ACTIVATION_MODE"></a>DECISION_ACTIVATION_MODE

```ts signature
export declare const DECISION_ACTIVATION_MODE: "active";
```

Valor do modo de decisão ativo em observações: `active`.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao), [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DECISION_OBSERVATION_MODE"></a>DECISION_OBSERVATION_MODE

```ts signature
export declare const DECISION_OBSERVATION_MODE: "observation";
```

Valor do Modo de observação em registros de observação: `observation`.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DECISION_OBSERVATION_MODES"></a>DECISION_OBSERVATION_MODES

```ts signature
export declare const DECISION_OBSERVATION_MODES: readonly ["observation", "active"];
```

Lista fechada dos modos de observação de Modelo de decisão: `observation` e `active`.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao), [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DECISION_OBSERVATION_STATUSES"></a>DECISION_OBSERVATION_STATUSES

```ts signature
export declare const DECISION_OBSERVATION_STATUSES: readonly ["pending", "recommended", "fallback"];
```

Lista fechada dos estados de um registro de observação: `pending`, `recommended` e `fallback`.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="buildDecisionObservationCleanup"></a>buildDecisionObservationCleanup

```ts signature
export declare function buildDecisionObservationCleanup(
  input: {
    status: RunStatus;
    result?: Record<string, unknown> | null;
    cleanupEvent?: unknown;
  },
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): RunContextCleanup;
```

Monta o resumo de Limpeza de uma observação a partir do status do Run, de `result` e de `cleanupEvent`, usando `deriveRunContextCleanup`. Redige e limita os motivos, recursos removidos, recursos preservados e referências de recuperação com `knownSecrets`. Retorna `RunContextCleanup`; não lança erros.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza), [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="buildDecisionObservationEffectiveChoice"></a>buildDecisionObservationEffectiveChoice

```ts signature
export declare function buildDecisionObservationEffectiveChoice(
  input: {
    run: {
      modelTier: ModelTier;
      classification?: TicketClassification | null;
      selection?: Record<string, unknown> | null;
    };
  },
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionObservationEffectiveChoice;
```

Monta a escolha efetiva de um Run para a observação: origem `decision-model` quando a classificação veio de Modelo de decisão e `deterministic` nos demais casos, tier do Run, esforço da classificação, motivos redigidos e resumo da seleção de Runner. Redige textos com `knownSecrets`; não lança erros.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="buildDecisionObservationInput"></a>buildDecisionObservationInput

```ts signature
export declare function buildDecisionObservationInput(
  input: {
    run: DecisionObservationRunFactsInput;
    project: {
      id: string;
      name: string;
      baseBranch: string;
      policy?: Record<string, unknown> | null;
    };
  },
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionModelInput;
```

Monta a entrada de Modelo de decisão para observar um Run a partir de seus fatos e dos fatos do projeto. Usa um trecho redigido e limitado do prompt como corpo do ticket, assume `refs/remotes/origin/<baseBranch>` quando `baseRef` falta e valida o resultado. Lança `DecisionModelContractError` quando a entrada resultante é inválida.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao), [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="buildDecisionObservationOutcome"></a>buildDecisionObservationOutcome

```ts signature
export declare function buildDecisionObservationOutcome(
  input: {
    status: RunStatus;
    result?: Record<string, unknown> | null;
    error?: string | null;
    finishedAt?: string | Date | null;
    effectiveModelTier?: ModelTier | null;
    effectiveEffort?: ModelEffort | null;
  },
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionObservationOutcome;
```

Monta o desfecho observado de um Run: status, sucesso quando o status é `succeeded`, instante de término em ISO, erro redigido e classificação de falha derivada de `result` (categoria, causa, regressão funcional e repetibilidade). Retorna `DecisionObservationOutcome`; não lança erros.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="buildDecisionObservationPolicy"></a>buildDecisionObservationPolicy

```ts signature
export declare function buildDecisionObservationPolicy(input: {
  definition: Pick<DecisionModelDefinition, "id" | "version" | "hash">;
  project: Pick<
    DecisionModelProjectFacts,
    "autonomy" | "allowedModels" | "maxAttempts"
  >;
  activation?: Pick<
    DecisionObservationActivationReference,
    "evaluationId" | "model" | "decidedBy" | "reason" | "activatedAt"
  > | null;
}): DecisionObservationPolicy;
```

Monta a política registrada em uma observação. Sem ativação, usa modo `observation`, `observationOnly: true` e `influencesSelection: false`; com ativação, usa modo `active`, `observationOnly: false`, `influencesSelection: true` e copia os dados da ativação. Em ambos os casos `authorizesEffect` é falso e os dados de definição e política do projeto são preservados. Não lança erros.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao), [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="evaluateDecisionObservationAgreement"></a>evaluateDecisionObservationAgreement

```ts signature
export declare function evaluateDecisionObservationAgreement(input: {
  alternatives: readonly Pick<DecisionModelAlternative, "id" | "label">[];
  recommendation: Pick<{ recommendedAlternative: string }, "recommendedAlternative"> | null;
  outcome:
    | Pick<
        DecisionObservationOutcome,
        "status" | "successful" | "effectiveModelTier" | "effectiveEffort"
      >
    | null;
  effectiveChoice: Pick<DecisionObservationEffectiveChoice, "modelTier" | "effort"> | null;
}): DecisionObservationAgreement | null;
```

Compara a alternativa recomendada com o desfecho real ou com a escolha efetiva de um Run. Retorna `null` quando não há desfecho; usa a primeira base que mapeia uma alternativa da definição (`outcome-status`, `outcome-tier` ou `effective-choice`) e devolve `comparable`, `agreed`, alternativa recomendada, alternativa real e motivo. Sem recomendação ou sem mapeamento retorna `comparable: false`; não lança erros.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="parseDecisionObservationConfig"></a>parseDecisionObservationConfig

```ts signature
export declare function parseDecisionObservationConfig(
  raw: unknown,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionObservationConfigValidation;
```

Valida a configuração de observação de uma Definição de Modelo de decisão, exigindo apenas `definitionId` válido e `definitionVersion` inteiro positivo. Rejeita chaves inesperadas, campos ausentes, identificadores inválidos e conteúdo sensível em `knownSecrets`. Retorna `{ ok: true, config }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="summarizeDecisionObservationMetrics"></a>summarizeDecisionObservationMetrics

```ts signature
export declare function summarizeDecisionObservationMetrics(
  records: readonly DecisionObservationRecord[],
): DecisionObservationMetrics;
```

Agrega registros de observação em métricas: totais por status, falhas por motivo, concordância comparável, concordante e discordante com taxa, latência (amostras, total, média e máximo), custo reportado e totais por moeda, e quebras por definição e por modelo. Arredonda taxas e custos a seis casas decimais; não lança erros.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationActivationReference"></a>DecisionObservationActivationReference

```ts signature
export interface DecisionObservationActivationReference {
  evaluationId: string;
  model: DecisionModelReference;
  decidedBy: string;
  reason: string | null;
  activatedAt: string;
}
```

Dados da Ativação de Modelo de decisão referenciados em uma observação: avaliação, modelo, decisor, motivo e instante da ativação.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao), [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationAgreement"></a>DecisionObservationAgreement

```ts signature
export interface DecisionObservationAgreement {
  comparable: boolean;
  agreed: boolean | null;
  basis:
    | "outcome-status"
    | "outcome-tier"
    | "effective-choice"
    | "no-recommendation"
    | "unmapped";
  recommendedAlternative: string | null;
  actualAlternative: string | null;
  reason: string;
}
```

Resultado da concordância entre uma Recomendação e o desfecho ou a escolha efetiva observada: se é comparável, se concordou, a base da comparação, as alternativas recomendada e real e o motivo.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationConfig"></a>DecisionObservationConfig

```ts signature
export interface DecisionObservationConfig {
  definitionId: string;
  definitionVersion: number;
}
```

Configuração de observação de uma Definição de Modelo de decisão, com `definitionId` e `definitionVersion`.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationConfigValidation"></a>DecisionObservationConfigValidation

```ts signature
export type DecisionObservationConfigValidation =
  | { ok: true; config: DecisionObservationConfig }
  | { ok: false; reasons: string[]; errors: string[] };
```

Resultado da validação da configuração de observação: `{ ok: true, config }` ou `{ ok: false, reasons, errors }`.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationCostMetrics"></a>DecisionObservationCostMetrics

```ts signature
export interface DecisionObservationCostMetrics {
  reported: number;
  totalByCurrency: Record<string, number>;
}
```

Métricas de custo das observações: quantidade de custos reportados e totais por moeda.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationEffectiveChoice"></a>DecisionObservationEffectiveChoice

```ts signature
export interface DecisionObservationEffectiveChoice {
  source: "deterministic" | "decision-model";
  modelTier: ModelTier;
  effort: ModelEffort | null;
  reasons: string[];
  selection: DecisionObservationSelectionSummary | null;
}
```

Escolha efetiva registrada na observação: origem determinística ou do Modelo de decisão, tier, esforço opcional, motivos e resumo da seleção de Runner.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationLatencyMetrics"></a>DecisionObservationLatencyMetrics

```ts signature
export interface DecisionObservationLatencyMetrics {
  samples: number;
  totalMs: number;
  averageMs: number | null;
  maxMs: number | null;
}
```

Métricas de latência das recomendações observadas: número de amostras, total em milissegundos, média e máximo.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationMetrics"></a>DecisionObservationMetrics

```ts signature
export interface DecisionObservationMetrics {
  total: number;
  pending: number;
  recommended: number;
  fallback: number;
  failures: {
    total: number;
    byReason: Record<string, number>;
  };
  agreement: {
    comparable: number;
    agreed: number;
    disagreed: number;
    rate: number | null;
  };
  latency: DecisionObservationLatencyMetrics;
  cost: DecisionObservationCostMetrics;
  byDefinition: Record<
    string,
    {
      definitionId: string;
      definitionVersion: number;
      total: number;
      recommended: number;
      fallback: number;
      comparable: number;
      agreed: number;
      agreementRate: number | null;
    }
  >;
  byModel: Record<
    string,
    {
      modelId: string;
      modelVersion: string;
      total: number;
      recommended: number;
      fallback: number;
      comparable: number;
      agreed: number;
      agreementRate: number | null;
    }
  >;
}
```

Resumo agregado de registros de observação, com totais por status, falhas por motivo, concordância, latência, custo e quebras por definição e por modelo.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationMode"></a>DecisionObservationMode

```ts signature
export type DecisionObservationMode =
  (typeof DECISION_OBSERVATION_MODES)[number];
```

Modo registrado em uma observação: `observation` para Modo de observação ou `active` para Ativação de Modelo de decisão.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao), [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DecisionObservationOutcome"></a>DecisionObservationOutcome

```ts signature
export interface DecisionObservationOutcome {
  status: RunStatus;
  successful: boolean;
  finishedAt: string | null;
  error: string | null;
  effectiveModelTier?: ModelTier | null;
  effectiveEffort?: ModelEffort | null;
  failure: {
    category: FailureCategory;
    cause: FailureCause;
    functionalRegression: boolean;
    retryable: boolean;
  } | null;
}
```

Desfecho observado de um Run: status, indicador de sucesso, término, erro, tier e esforço efetivos e classificação de falha opcional.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao), [Run](../../learn/overview.md#run)

## <a id="DecisionObservationPolicy"></a>DecisionObservationPolicy

```ts signature
export interface DecisionObservationPolicy {
  mode: DecisionObservationMode;
  observationOnly: boolean;
  authorizesEffect: false;
  influencesSelection: boolean;
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  autonomy: number | null;
  allowedModels: string[];
  maxAttempts: number | null;
  activation?: DecisionObservationActivationReference;
}
```

Política registrada em uma observação: modo, indicador de observação apenas, ausência de autorização de efeito, influência na seleção, identidade da definição, autonomia, modelos permitidos, tentativas máximas e ativação opcional.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao), [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DecisionObservationRecord"></a>DecisionObservationRecord

```ts signature
export interface DecisionObservationRecord {
  id: string;
  runId: string;
  projectId: string;
  status: DecisionObservationStatus;
  mode: DecisionObservationMode;
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  model: DecisionModelReference | null;
  input: DecisionModelInput;
  inputChecksum: string;
  policy: DecisionObservationPolicy;
  alternatives: DecisionModelAlternative[];
  recommendation: DecisionModelRecommendation | null;
  failure: DecisionModelFailure | null;
  effectiveChoice: DecisionObservationEffectiveChoice;
  outcome: DecisionObservationOutcome | null;
  cleanup: RunContextCleanup | null;
  agreement: DecisionObservationAgreement | null;
  latencyMs: number | null;
  cost: DecisionModelCost | null;
  createdAt: string;
  evaluatedAt: string | null;
  updatedAt: string;
}
```

Registro persistido de uma observação de Modelo de decisão sobre um Run. Guarda definição, modelo, entrada e checksum, política, alternativas, Recomendação ou falha, escolha efetiva, desfecho, Limpeza, concordância, latência, custo e timestamps.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationRunFactsInput"></a>DecisionObservationRunFactsInput

```ts signature
export interface DecisionObservationRunFactsInput {
  id: string;
  ticketRef: string;
  prompt: string;
  task: TaskKind;
  status: RunStatus;
  priority: number;
  modelTier: DecisionModelTier;
  requirements: RunRequirements;
  labels?: string[] | null;
  baseRef?: string | null;
  baseCommit?: string | null;
}
```

Fatos de um Run usados para montar a entrada de observação: identidade, ticket, prompt, Task, status, prioridade, tier, requisitos, rótulos e base opcionais.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao), [Run](../../learn/overview.md#run)

## <a id="DecisionObservationSelectionSummary"></a>DecisionObservationSelectionSummary

```ts signature
export interface DecisionObservationSelectionSummary {
  runnerId: string | null;
  runnerName: string | null;
  profile: string | null;
  fitRank: number | null;
  headroom: number | null;
}
```

Resumo da seleção de Runner registrado na escolha efetiva: Runner, nome, perfil, posição de adequação e folga.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionObservationStatus"></a>DecisionObservationStatus

```ts signature
export type DecisionObservationStatus =
  (typeof DECISION_OBSERVATION_STATUSES)[number];
```

Estado de um registro de observação: `pending`, `recommended` ou `fallback`.

**Learn:** [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="HISTORICAL_CASE_SET_MAX_CASES"></a>HISTORICAL_CASE_SET_MAX_CASES

```ts signature
export declare const HISTORICAL_CASE_SET_MAX_CASES: 500;
```

Número máximo de casos aceitos em um Conjunto de casos históricos: 500.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="HISTORICAL_CASE_SET_REJECTION_REASONS"></a>HISTORICAL_CASE_SET_REJECTION_REASONS

```ts signature
export declare const HISTORICAL_CASE_SET_REJECTION_REASONS: readonly ["invalid-case-set", "missing-field", "duplicate-id", "invalid-case", "forbidden-content", "hash-mismatch", "version-invalid"];
```

Lista fechada dos motivos de recusa de um Conjunto de casos históricos: `invalid-case-set`, `missing-field`, `duplicate-id`, `invalid-case`, `forbidden-content`, `hash-mismatch` e `version-invalid`.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="buildHistoricalCaseFromRun"></a>buildHistoricalCaseFromRun

```ts signature
export declare function buildHistoricalCaseFromRun(
  source: HistoricalRunSource,
  options?: {
    knownSecrets?: readonly (string | null | undefined)[];
    caseId?: string;
  },
): HistoricalCase;
```

Extrai um caso histórico de um Run terminal real e do projeto de origem. Deriva fatos sanitizados de ticket a partir do prompt redigido e limitado, fatos de base e projeto preferindo snapshots imutáveis e desfecho com status terminal, Task válida, tier efetivo e classificação de falha. Calcula `inputChecksum` e usa `caseId` informado ou o id do Run. Lança `DecisionModelContractError` com motivo `invalid-case` ou `missing-field` quando o Run ou os fatos não satisfazem o contrato.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="buildHistoricalCaseSet"></a>buildHistoricalCaseSet

```ts signature
export declare function buildHistoricalCaseSet(
  input: HistoricalCaseSetContent,
  version: number,
): HistoricalCaseSet;
```

Monta um Conjunto de casos históricos versionado a partir de `input` e `version`. Valida o conteúdo, exige versão inteira positiva e calcula o hash SHA-256 canônico com `historicalCaseSetHash`. Lança `Error` quando o conteúdo é inválido ou a versão não é um inteiro positivo.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="evaluateHistoricalCaseSet"></a>evaluateHistoricalCaseSet

```ts signature
export declare function evaluateHistoricalCaseSet(
  adapter: DecisionModelAdapter,
  options: {
    definition: DecisionModelDefinition;
    caseSet: HistoricalCaseSet;
    knownSecrets?: readonly (string | null | undefined)[];
    costPerCallUsd?: number | null;
    now?: () => number;
  },
): Promise<DecisionEvaluationResult>;
```

Executa uma Definição de Modelo de decisão sobre todos os casos de um Conjunto de casos históricos usando `adapter`, medindo latência por caso e custo por chamada definido pelo adaptador ou por `costPerCallUsd`. Resolve a alternativa de desfecho pelo status ou tier efetivo, calcula concordância quando há alternativa correspondente e redige falhas com `knownSecrets`. Retorna `DecisionEvaluationResult` com resultados por caso, resumo de concordância, latência e custo e marcadores advisory; lança `DecisionModelContractError` quando a definição, o conjunto ou o custo são inválidos.

**Learn:** [Avaliação histórica](../../learn/decisions.md#avaliacao-historica), [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="historicalCaseSetHash"></a>historicalCaseSetHash

```ts signature
export declare function historicalCaseSetHash(
  content: HistoricalCaseSetContent,
  version: number,
): string;
```

Calcula o hash SHA-256 em hexadecimal de um Conjunto de casos históricos canônico formado por `content` e `version`, incluindo casos, entradas e desfechos canônicos. Não lança erros.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="isHistoricalCaseStatusTerminal"></a>isHistoricalCaseStatusTerminal

```ts signature
export declare function isHistoricalCaseStatusTerminal(status: unknown): boolean;
```

Indica se `status` é um status de Run terminal reconhecido. Retorna `true` somente para string presente em `TERMINAL_RUN_STATUSES` e `RUN_STATUSES`; não lança erros.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="planHistoricalCaseSetVersion"></a>planHistoricalCaseSetVersion

```ts signature
export declare function planHistoricalCaseSetVersion(input: {
  content: HistoricalCaseSetContent;
  existing: readonly HistoricalCaseSet[];
  requestedVersion?: number | null;
}): HistoricalCaseSetVersionPlan;
```

Planeja a criação ou reutilização de uma versão de Conjunto de casos históricos a partir de `content`, dos conjuntos `existing` e de `requestedVersion` opcional. Retorna `{ ok: true, action: "created" | "existing", caseSet }` ou falha com `version-conflict` ou `invalid-version`. Lança `Error` quando o conteúdo é inválido, via construção do conjunto.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="validateHistoricalCaseSet"></a>validateHistoricalCaseSet

```ts signature
export declare function validateHistoricalCaseSet(
  raw: unknown,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): HistoricalCaseSetValidation;
```

Valida um Conjunto de casos históricos persistido, incluindo conteúdo, versão inteira positiva e hash SHA-256 correspondente. Rejeita chaves inesperadas e conteúdo sensível em `knownSecrets`. Retorna `{ ok: true, caseSet }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="validateHistoricalCaseSetContent"></a>validateHistoricalCaseSetContent

```ts signature
export declare function validateHistoricalCaseSetContent(
  raw: unknown,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): HistoricalCaseSetContentValidation;
```

Valida o conteúdo de um Conjunto de casos históricos: identificador, título e descrição opcionais, de 1 a 500 casos com `caseId` único, entradas de Modelo de decisão válidas com `runId` e checksum coerentes e desfechos terminais consistentes com a classificação de falha. Rejeita chaves inesperadas e conteúdo sensível em `knownSecrets`, ordena os casos por `caseId` e retorna `{ ok: true, content }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="DecisionEvaluationAgreementSummary"></a>DecisionEvaluationAgreementSummary

```ts signature
export interface DecisionEvaluationAgreementSummary {
  comparableCases: number;
  agreedCases: number;
  agreementRate: number | null;
}
```

Resumo de concordância de uma Avaliação histórica: casos comparáveis, casos concordantes e taxa de concordância.

**Learn:** [Avaliação histórica](../../learn/decisions.md#avaliacao-historica)

## <a id="DecisionEvaluationCostSummary"></a>DecisionEvaluationCostSummary

```ts signature
export interface DecisionEvaluationCostSummary {
  currency: "USD";
  measuredCases: number;
  totalUsd: number | null;
  averageUsd: number | null;
}
```

Resumo de custo de uma Avaliação histórica em USD: casos medidos, total e média, nulos quando nenhum custo foi medido.

**Learn:** [Avaliação histórica](../../learn/decisions.md#avaliacao-historica)

## <a id="DecisionEvaluationLatencySummary"></a>DecisionEvaluationLatencySummary

```ts signature
export interface DecisionEvaluationLatencySummary {
  totalMs: number;
  averageMs: number;
  maxMs: number;
}
```

Resumo de latência de uma Avaliação histórica: total, média e máximo em milissegundos.

**Learn:** [Avaliação histórica](../../learn/decisions.md#avaliacao-historica)

## <a id="DecisionEvaluationResult"></a>DecisionEvaluationResult

```ts signature
export interface DecisionEvaluationResult {
  definition: { id: string; version: number; hash: string };
  caseSet: { id: string; version: number; hash: string };
  model: DecisionModelReference;
  cases: HistoricalCaseEvaluationResult[];
  summary: DecisionEvaluationSummary;
  advisoryOnly: true;
  authorizesEffect: false;
}
```

Resultado de uma Avaliação histórica, com identidade da definição, do conjunto e do modelo, resultados por caso, resumo e marcadores `advisoryOnly` e `authorizesEffect`.

**Learn:** [Avaliação histórica](../../learn/decisions.md#avaliacao-historica)

## <a id="DecisionEvaluationSummary"></a>DecisionEvaluationSummary

```ts signature
export interface DecisionEvaluationSummary {
  totalCases: number;
  recommendedCases: number;
  failedCases: number;
  failuresByReason: Record<string, number>;
  agreement: DecisionEvaluationAgreementSummary;
  latency: DecisionEvaluationLatencySummary;
  cost: DecisionEvaluationCostSummary;
}
```

Resumo de uma Avaliação histórica: total de casos, recomendados, falhos, falhas por motivo, concordância, latência e custo.

**Learn:** [Avaliação histórica](../../learn/decisions.md#avaliacao-historica)

## <a id="HistoricalCase"></a>HistoricalCase

```ts signature
export interface HistoricalCase {
  caseId: string;
  runId: string;
  input: DecisionModelInput;
  inputChecksum: string;
  outcome: HistoricalCaseOutcome;
}
```

Caso histórico sanitizado extraído de um Run terminal real: `caseId`, `runId`, entrada de Modelo de decisão, checksum de entrada e desfecho real.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="HistoricalCaseEvaluationResult"></a>HistoricalCaseEvaluationResult

```ts signature
export interface HistoricalCaseEvaluationResult {
  caseId: string;
  runId: string;
  inputChecksum: string;
  outcome: HistoricalCaseOutcome;
  outcomeAlternative: string | null;
  status: "recommended" | "failed";
  recommendedAlternative: string | null;
  alternativeLabel: string | null;
  confidence: number | null;
  justification: string | null;
  agreed: boolean | null;
  failure: DecisionModelFailure | null;
  latencyMs: number;
  costUsd: number | null;
}
```

Resultado da Avaliação histórica de um caso: identidade e desfecho, alternativa de desfecho, status, Recomendação ou falha, concordância, latência e custo.

**Learn:** [Avaliação histórica](../../learn/decisions.md#avaliacao-historica)

## <a id="HistoricalCaseOutcome"></a>HistoricalCaseOutcome

```ts signature
export interface HistoricalCaseOutcome {
  status: RunStatus;
  success: boolean;
  effectiveModelTier: DecisionModelTier;
  task: TaskKind;
  failureCategory: FailureCategory | null;
  failureCause: FailureCause | null;
  functionalRegression: boolean | null;
}
```

Desfecho real registrado em um caso histórico: status terminal, sucesso, tier efetivo, Task, categoria e causa de falha e indicador de regressão funcional.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="HistoricalCaseSet"></a>HistoricalCaseSet

```ts signature
export interface HistoricalCaseSet extends HistoricalCaseSetContent {
  version: number;
  hash: string;
}
```

Conjunto de casos históricos persistido e imutável, com o conteúdo mais versão e hash SHA-256.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="HistoricalCaseSetContent"></a>HistoricalCaseSetContent

```ts signature
export interface HistoricalCaseSetContent {
  id: string;
  title: string;
  description: string | null;
  cases: HistoricalCase[];
}
```

Conteúdo de um Conjunto de casos históricos: identificador, título, descrição opcional e lista de casos.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="HistoricalCaseSetContentValidation"></a>HistoricalCaseSetContentValidation

```ts signature
export type HistoricalCaseSetContentValidation =
  | { ok: true; content: HistoricalCaseSetContent }
  | {
      ok: false;
      reasons: HistoricalCaseSetRejectionReason[];
      errors: string[];
    };
```

Resultado da validação do conteúdo de um Conjunto de casos históricos: `{ ok: true, content }` ou `{ ok: false, reasons, errors }`.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="HistoricalCaseSetRejectionReason"></a>HistoricalCaseSetRejectionReason

```ts signature
export type HistoricalCaseSetRejectionReason =
  (typeof HISTORICAL_CASE_SET_REJECTION_REASONS)[number];
```

Motivo de recusa de um Conjunto de casos históricos. É um dos valores de `HISTORICAL_CASE_SET_REJECTION_REASONS`.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="HistoricalCaseSetValidation"></a>HistoricalCaseSetValidation

```ts signature
export type HistoricalCaseSetValidation =
  | { ok: true; caseSet: HistoricalCaseSet }
  | {
      ok: false;
      reasons: HistoricalCaseSetRejectionReason[];
      errors: string[];
    };
```

Resultado da validação de um Conjunto de casos históricos completo: `{ ok: true, caseSet }` ou `{ ok: false, reasons, errors }`.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="HistoricalCaseSetVersionPlan"></a>HistoricalCaseSetVersionPlan

```ts signature
export type HistoricalCaseSetVersionPlan =
  | { ok: true; action: "created" | "existing"; caseSet: HistoricalCaseSet }
  | {
      ok: false;
      reason: "version-conflict" | "invalid-version";
      error: string;
    };
```

Plano de versão de um Conjunto de casos históricos produzido por `planHistoricalCaseSetVersion`: sucesso com ação `created` ou `existing` e o conjunto, ou falha com `version-conflict` ou `invalid-version`.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)

## <a id="HistoricalRunSource"></a>HistoricalRunSource

```ts signature
export interface HistoricalRunSource {
  run: {
    id: string;
    projectId?: string;
    task: string;
    ticketRef: string;
    prompt?: string | null;
    status: string;
    priority?: number;
    modelTier?: string;
    requirements?: unknown;
    result?: unknown;
    baseRef?: string | null;
    baseCommit?: string | null;
    baseSnapshot?: {
      ref?: unknown;
      commit?: unknown;
    } | null;
    projectSnapshot?: {
      name?: unknown;
      baseBranch?: unknown;
      policy?: unknown;
    } | null;
  };
  project?: {
    id?: unknown;
    name?: unknown;
    baseBranch?: unknown;
    policy?: unknown;
  } | null;
  labels?: unknown;
}
```

Fonte bruta de um caso histórico: Run com identidade, ticket, prompt, status, resultado, base e snapshots opcionais, projeto opcional e rótulos.

**Learn:** [Conjunto de casos históricos](../../learn/decisions.md#conjunto-de-casos-historicos)
