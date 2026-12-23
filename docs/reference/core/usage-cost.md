# Uso e custo por Entrega aceita

Exports públicos de `@software-factory/core` para Registro de uso por tentativa, Agregação de uso, reconciliação de Orçamento e Custo por Entrega aceita.

## <a id="COST_PER_ACCEPTED_DELIVERY_COST_BASES"></a>COST_PER_ACCEPTED_DELIVERY_COST_BASES

```ts signature
export declare const COST_PER_ACCEPTED_DELIVERY_COST_BASES: readonly ["recorded-attempt-usage"];
```

Bases de custo aceitas pela definição de Custo por Entrega aceita. Contém apenas `"recorded-attempt-usage"`.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="COST_PER_ACCEPTED_DELIVERY_COST_SCOPES"></a>COST_PER_ACCEPTED_DELIVERY_COST_SCOPES

```ts signature
export declare const COST_PER_ACCEPTED_DELIVERY_COST_SCOPES: readonly ["all-runs-in-scope"];
```

Escopos de custo aceitos pela definição de Custo por Entrega aceita. Contém apenas `"all-runs-in-scope"`.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1"></a>COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1

```ts signature
export declare const COST_PER_ACCEPTED_DELIVERY_DEFINITION_CONTENT_V1: CostPerAcceptedDeliveryMetricDefinitionContent;
```

Conteúdo versionado da definição v1 do Custo por Entrega aceita. Usa custo real registrado das tentativas de todos os Runs no escopo, inclui tentativas em Fallback e Runs sem Entrega aceita no numerador, conta apenas os estados `delivery-accepted` e `delivery-published` no denominador, arredonda USD em 6 casas e retorna nulo quando não há Entrega aceita.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="COST_PER_ACCEPTED_DELIVERY_DEFINITION_ID"></a>COST_PER_ACCEPTED_DELIVERY_DEFINITION_ID

```ts signature
export declare const COST_PER_ACCEPTED_DELIVERY_DEFINITION_ID: "cost-per-accepted-delivery";
```

Identificador fixo da definição de Custo por Entrega aceita.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1"></a>COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1

```ts signature
export declare const COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1: CostPerAcceptedDeliveryMetricDefinition;
```

Definição v1 validada e imutável do Custo por Entrega aceita, com versão `1` e hash SHA-256 canônico.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="COST_PER_ACCEPTED_DELIVERY_DEFINITION_VERSION"></a>COST_PER_ACCEPTED_DELIVERY_DEFINITION_VERSION

```ts signature
export declare const COST_PER_ACCEPTED_DELIVERY_DEFINITION_VERSION: 1;
```

Versão da definição padrão de Custo por Entrega aceita.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="buildCostPerAcceptedDeliveryMetricDefinition"></a>buildCostPerAcceptedDeliveryMetricDefinition

```ts signature
export declare function buildCostPerAcceptedDeliveryMetricDefinition(content: CostPerAcceptedDeliveryMetricDefinitionContent, version: number): CostPerAcceptedDeliveryMetricDefinition;
```

Valida `content`, confirma que `version` é inteiro positivo e retorna a definição com a versão e o hash SHA-256 do conteúdo canônico. Lança `Error` quando o conteúdo é inválido ou a versão não é um inteiro seguro positivo.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="computeCostPerAcceptedDeliveryMetrics"></a>computeCostPerAcceptedDeliveryMetrics

```ts signature
export declare function computeCostPerAcceptedDeliveryMetrics(input: CostPerAcceptedDeliveryInput, options?: CostPerAcceptedDeliveryComputeOptions): CostPerAcceptedDeliveryMetricsResult;
```

Calcula o Custo por Entrega aceita sobre `input.runs` e os registros de custo por tentativa de `input.usage`. Normaliza e deduplica Runs e tentativas, soma o custo de todas as tentativas dos Runs do escopo, incluindo tentativas em Fallback, e divide pelo número de Runs aceitos conforme `parameters.acceptedStates` da definição. Retorna a definição aplicada, o escopo, o horário de geração, o checksum canônico da entrada e as visões `summary`, `byRun`, `byProject` e `byMission`, ordenadas por identificadores estáveis; `costPerAcceptedDeliveryUsd` é `null` quando não há Entrega aceita. Usa `COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1` por padrão e lança `Error` se uma definição informada for inválida.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita), [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="costPerAcceptedDeliveryDefinitionHash"></a>costPerAcceptedDeliveryDefinitionHash

```ts signature
export declare function costPerAcceptedDeliveryDefinitionHash(content: CostPerAcceptedDeliveryMetricDefinitionContent, version: number): string;
```

Retorna o hash SHA-256 em hexadecimal do payload canônico da definição, incluindo `version` e os campos de `content` em ordem fixa. Não valida o conteúdo e não lança erros.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="costPerAcceptedDeliveryInputChecksum"></a>costPerAcceptedDeliveryInputChecksum

```ts signature
export declare function costPerAcceptedDeliveryInputChecksum(input: CostPerAcceptedDeliveryInput): string;
```

Retorna o checksum SHA-256 em hexadecimal da entrada normalizada: Runs ordenados e deduplicados e tentativas válidas associadas a cada Run. É o mesmo checksum incluído em `CostPerAcceptedDeliveryMetricsResult`.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita), [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="parseCostPerAcceptedDeliveryDefinitionRegistration"></a>parseCostPerAcceptedDeliveryDefinitionRegistration

```ts signature
export declare function parseCostPerAcceptedDeliveryDefinitionRegistration(raw: unknown): CostPerAcceptedDeliveryMetricDefinitionRegistration;
```

Interpreta um objeto de registro de definição com `version` opcional e valida o restante como conteúdo de Custo por Entrega aceita. Em sucesso retorna `{ ok: true, content, requestedVersion }`; em falha retorna `{ ok: false, reasons, errors }`, incluindo `version-invalid` quando `version` não é inteiro positivo e `forbidden-content` quando há conteúdo sensível.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="planCostPerAcceptedDeliveryDefinitionVersion"></a>planCostPerAcceptedDeliveryDefinitionVersion

```ts signature
export declare function planCostPerAcceptedDeliveryDefinitionVersion(input: {
  content: CostPerAcceptedDeliveryMetricDefinitionContent;
  existing: readonly CostPerAcceptedDeliveryMetricDefinition[];
  requestedVersion?: number | null;
}): CostPerAcceptedDeliveryDefinitionVersionPlan;
```

Planeja a versão de uma definição de Custo por Entrega aceita perante as definições existentes. Com `requestedVersion`, reutiliza a versão existente de hash igual, recusa versão existente com hash diferente por imutabilidade e exige a próxima versão; sem `requestedVersion`, reutiliza a mais recente quando o hash coincide ou cria a seguinte. Retorna `action: "created"` ou `"existing"`, ou `ok: false` com `invalid-version` ou `version-conflict`. Pode lançar `Error` se o conteúdo for inválido.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="validateCostPerAcceptedDeliveryDefinitionContent"></a>validateCostPerAcceptedDeliveryDefinitionContent

```ts signature
export declare function validateCostPerAcceptedDeliveryDefinitionContent(raw: unknown): CostPerAcceptedDeliveryMetricDefinitionValidation;
```

Valida o conteúdo bruto de uma definição de Custo por Entrega aceita: identificador, título, descrição, fórmula, parâmetros (`acceptedStates`, `costBasis`, `costScope`, `missingCost`, `usdRoundingDigits`) e agregação fixa, rejeitando chaves desconhecidas e conteúdo sensível. Retorna `{ ok: true, content }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="CostPerAcceptedDeliveryComputeOptions"></a>CostPerAcceptedDeliveryComputeOptions

```ts signature
export interface CostPerAcceptedDeliveryComputeOptions {
  definition?: CostPerAcceptedDeliveryMetricDefinition;
  scope?: DeliveryFlowScope;
  now?: Date | string;
}
```

Opções de cálculo do Custo por Entrega aceita: definição personalizada, escopo declarado no resultado e instante usado em `generatedAt` (padrão: agora).

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="CostPerAcceptedDeliveryCostBasis"></a>CostPerAcceptedDeliveryCostBasis

```ts signature
export type CostPerAcceptedDeliveryCostBasis =
  (typeof COST_PER_ACCEPTED_DELIVERY_COST_BASES)[number];
```

Base de custo da definição de Custo por Entrega aceita; única alternativa `"recorded-attempt-usage"`.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="CostPerAcceptedDeliveryCostScope"></a>CostPerAcceptedDeliveryCostScope

```ts signature
export type CostPerAcceptedDeliveryCostScope =
  (typeof COST_PER_ACCEPTED_DELIVERY_COST_SCOPES)[number];
```

Escopo de custo da definição de Custo por Entrega aceita; única alternativa `"all-runs-in-scope"`.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="CostPerAcceptedDeliveryDefinitionAggregation"></a>CostPerAcceptedDeliveryDefinitionAggregation

```ts signature
export interface CostPerAcceptedDeliveryDefinitionAggregation {
  scopes: ["run", "project", "mission"];
  unit: "run";
  ordering: "timestamp-asc-then-id-asc";
  zeroDenominator: "null";
  runsWithoutAcceptedDelivery:
    "cost-included-in-numerator-excluded-from-denominator";
}
```

Regras de agregação da definição de Custo por Entrega aceita: agrega por Run, projeto e Missão, ordena por timestamp e identificador, usa unidade Run, devolve nulo com denominador zero e inclui o custo de Runs sem Entrega aceita no numerador sem contá-los no denominador.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita), [Agregação de uso](../../learn/cost-and-metrics.md#agregacao-de-uso)

## <a id="CostPerAcceptedDeliveryDefinitionParameters"></a>CostPerAcceptedDeliveryDefinitionParameters

```ts signature
export interface CostPerAcceptedDeliveryDefinitionParameters {
  acceptedStates: DeliveryFlowAcceptanceState[];
  costBasis: CostPerAcceptedDeliveryCostBasis;
  costScope: CostPerAcceptedDeliveryCostScope;
  missingCost: "zero";
  usdRoundingDigits: number;
}
```

Parâmetros da definição de Custo por Entrega aceita: estados de aceite considerados, base e escopo de custo, custo ausente tratado como zero e casas decimais de arredondamento em USD.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita), [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="CostPerAcceptedDeliveryDefinitionVersionPlan"></a>CostPerAcceptedDeliveryDefinitionVersionPlan

```ts signature
export type CostPerAcceptedDeliveryDefinitionVersionPlan =
  | {
      ok: true;
      action: "created" | "existing";
      definition: CostPerAcceptedDeliveryMetricDefinition;
    }
  | {
      ok: false;
      reason: "invalid-version" | "version-conflict";
      error: string;
    };
```

Resultado do planejamento de versão de uma definição de Custo por Entrega aceita: definição criada ou existente, ou falha por versão inválida ou conflito de imutabilidade.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="CostPerAcceptedDeliveryInput"></a>CostPerAcceptedDeliveryInput

```ts signature
export interface CostPerAcceptedDeliveryInput {
  runs: readonly CostPerAcceptedDeliveryRunRecord[];
  usage?: readonly CostPerAcceptedDeliveryUsageRecord[];
}
```

Entrada do cálculo de Custo por Entrega aceita: Runs observados e registros opcionais de custo por tentativa.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita), [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="CostPerAcceptedDeliveryMetricDefinition"></a>CostPerAcceptedDeliveryMetricDefinition

```ts signature
export interface CostPerAcceptedDeliveryMetricDefinition
  extends CostPerAcceptedDeliveryMetricDefinitionContent {
  version: number;
  hash: string;
}
```

Definição versionada e imutável de Custo por Entrega aceita: conteúdo validado, versão e hash SHA-256.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="CostPerAcceptedDeliveryMetricDefinitionContent"></a>CostPerAcceptedDeliveryMetricDefinitionContent

```ts signature
export interface CostPerAcceptedDeliveryMetricDefinitionContent {
  id: string;
  title: string;
  description: string | null;
  formula: string;
  parameters: CostPerAcceptedDeliveryDefinitionParameters;
  aggregation: CostPerAcceptedDeliveryDefinitionAggregation;
}
```

Conteúdo de uma definição de Custo por Entrega aceita: identificador, título, descrição opcional, fórmula, parâmetros e regras de agregação.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="CostPerAcceptedDeliveryMetricDefinitionRegistration"></a>CostPerAcceptedDeliveryMetricDefinitionRegistration

```ts signature
export type CostPerAcceptedDeliveryMetricDefinitionRegistration =
  | {
      ok: true;
      content: CostPerAcceptedDeliveryMetricDefinitionContent;
      requestedVersion: number | null;
    }
  | { ok: false; reasons: string[]; errors: string[] };
```

Resultado do parse de um registro de definição de Custo por Entrega aceita: conteúdo validado com versão solicitada, ou motivos e erros de validação.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="CostPerAcceptedDeliveryMetricDefinitionValidation"></a>CostPerAcceptedDeliveryMetricDefinitionValidation

```ts signature
export type CostPerAcceptedDeliveryMetricDefinitionValidation =
  | {
      ok: true;
      content: CostPerAcceptedDeliveryMetricDefinitionContent;
    }
  | { ok: false; reasons: string[]; errors: string[] };
```

Resultado da validação de conteúdo de definição de Custo por Entrega aceita: conteúdo normalizado ou motivos e erros.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="CostPerAcceptedDeliveryMetricsResult"></a>CostPerAcceptedDeliveryMetricsResult

```ts signature
export interface CostPerAcceptedDeliveryMetricsResult {
  definition: CostPerAcceptedDeliveryMetricDefinition;
  scope: DeliveryFlowScope;
  generatedAt: string;
  inputChecksum: string;
  summary: CostPerAcceptedDeliveryMetricValues;
  byRun: CostPerAcceptedDeliveryRunMetrics[];
  byProject: CostPerAcceptedDeliveryProjectMetrics[];
  byMission: CostPerAcceptedDeliveryMissionMetrics[];
}
```

Resultado do cálculo de Custo por Entrega aceita: definição aplicada, escopo, horário de geração, checksum da entrada e valores agregados no total, por Run, por projeto e por Missão.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita), [Agregação de uso](../../learn/cost-and-metrics.md#agregacao-de-uso)

## <a id="CostPerAcceptedDeliveryMetricValues"></a>CostPerAcceptedDeliveryMetricValues

```ts signature
export interface CostPerAcceptedDeliveryMetricValues {
  acceptedDeliveries: number;
  runs: number;
  runsWithoutAcceptedDelivery: number;
  attempts: number;
  totalCostUsd: number;
  costPerAcceptedDeliveryUsd: number | null;
}
```

Valores de Custo por Entrega aceita em um escopo: entregas aceitas, Runs, Runs sem Entrega aceita, tentativas, custo total em USD e custo por Entrega aceita em USD, nulo sem Entrega aceita.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="CostPerAcceptedDeliveryMissionMetrics"></a>CostPerAcceptedDeliveryMissionMetrics

```ts signature
export interface CostPerAcceptedDeliveryMissionMetrics
  extends CostPerAcceptedDeliveryMetricValues {
  missionId: string;
  projectId: string;
}
```

Valores de Custo por Entrega aceita agregados para uma Missão de um projeto.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita), [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="CostPerAcceptedDeliveryProjectMetrics"></a>CostPerAcceptedDeliveryProjectMetrics

```ts signature
export interface CostPerAcceptedDeliveryProjectMetrics
  extends CostPerAcceptedDeliveryMetricValues {
  projectId: string;
}
```

Valores de Custo por Entrega aceita agregados para um projeto.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="CostPerAcceptedDeliveryRunMetrics"></a>CostPerAcceptedDeliveryRunMetrics

```ts signature
export interface CostPerAcceptedDeliveryRunMetrics
  extends CostPerAcceptedDeliveryMetricValues {
  runId: string;
  projectId: string;
  missionId: string | null;
  task: string | null;
  ticketRef: string | null;
  status: string | null;
  createdAt: string;
  accepted: boolean;
  acceptanceState: DeliveryFlowAcceptanceState | null;
}
```

Valores de Custo por Entrega aceita de um Run individual, com metadados de projeto, Missão, Task, ticket, status, criação, indicador de aceite e estado de aceite.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita), [Run](../../learn/overview.md#run)

## <a id="CostPerAcceptedDeliveryRunRecord"></a>CostPerAcceptedDeliveryRunRecord

```ts signature
export interface CostPerAcceptedDeliveryRunRecord {
  runId: string;
  projectId: string;
  missionId?: string | null;
  task?: string | null;
  ticketRef?: string | null;
  status?: string | null;
  createdAt: string;
  acceptanceState?: DeliveryFlowAcceptanceState | string | null;
}
```

Registro de Run usado no cálculo de Custo por Entrega aceita: identificador, projeto, Missão e metadados opcionais, timestamp de criação e estado de aceite opcional.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita), [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="CostPerAcceptedDeliveryUsageRecord"></a>CostPerAcceptedDeliveryUsageRecord

```ts signature
export interface CostPerAcceptedDeliveryUsageRecord {
  runId: string;
  attempt: number;
  costUsd: number;
}
```

Registro de custo de uma tentativa de Run usado no cálculo de Custo por Entrega aceita.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita), [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="ATTEMPT_USAGE_OUTCOMES"></a>ATTEMPT_USAGE_OUTCOMES

```ts signature
export declare const ATTEMPT_USAGE_OUTCOMES: readonly ["succeeded", "failed", "blocked", "cancelled"];
```

Resultados possíveis de uma tentativa no Registro de uso por tentativa.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="ATTEMPT_USAGE_TOKEN_FIELDS"></a>ATTEMPT_USAGE_TOKEN_FIELDS

```ts signature
export declare const ATTEMPT_USAGE_TOKEN_FIELDS: readonly ["input", "output", "reasoning", "cacheRead", "cacheWrite", "total"];
```

Campos canônicos de tokens de uma tentativa: `input`, `output`, `reasoning`, `cacheRead`, `cacheWrite` e `total`.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="ATTEMPT_USAGE_VERSION"></a>ATTEMPT_USAGE_VERSION

```ts signature
export declare const ATTEMPT_USAGE_VERSION: 1;
```

Versão do contrato de Registro de uso por tentativa e dos agregados de uso.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="USAGE_HISTORY_WINDOW"></a>USAGE_HISTORY_WINDOW

```ts signature
export declare const USAGE_HISTORY_WINDOW: 5;
```

Tamanho padrão da janela de histórico usada na recalibração de estimativas de uso.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="aggregateAttemptUsage"></a>aggregateAttemptUsage

```ts signature
export declare function aggregateAttemptUsage(records: readonly AttemptUsageSample[]): AttemptUsageAggregation;
```

Agrega amostras válidas de uso de forma determinística por Run, projeto e Missão, somando todas as tentativas de cada Run, inclusive tentativas que acionaram Fallback. Ordena grupos e tentativas por identificadores estáveis, independente da ordem de entrada, e descarta amostras inválidas. Retorna versão, resumo `overall`, `byRun`, `byProject` e `byMission`; não lança erros.

**Learn:** [Agregação de uso](../../learn/cost-and-metrics.md#agregacao-de-uso), [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="evaluateAttemptBudgetReconciliation"></a>evaluateAttemptBudgetReconciliation

```ts signature
export declare function evaluateAttemptBudgetReconciliation(input: AttemptBudgetReconciliationInput): AttemptBudgetReconciliation;
```

Avalia a liquidação de um Orçamento após uma tentativa: compara o custo real com o valor reservado e com o disponível em cada escopo, calcula valor liquidado, excedente limitado pelo disponível, delta e reserva restante. Retorna `reason` `"no-budget"` sem escopos, `"no-usage"` sem custo real informado, `"capped"` quando o custo excede o disponível ou `"reconciled"`; marca `harnessFailure` quando `outcome` é `"failed"` e arredonda valores em 6 casas. Não lança erros.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento), [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="normalizeHarnessTokens"></a>normalizeHarnessTokens

```ts signature
export declare function normalizeHarnessTokens(raw: unknown): AttemptUsageTokens;
```

Converte de forma tolerante um objeto de tokens reportado pelo Harness para o contrato canônico, aceitando aliases como `inputTokens`, `input_tokens` e `cache.read`. Descarta campos desconhecidos, trata valores inválidos ou não positivos como zero e calcula `total` pela soma dos cinco campos. Retorna tokens zerados para entrada não objeto; não lança erros.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa), [Harness](../../learn/overview.md#harness)

## <a id="parseAttemptUsageReport"></a>parseAttemptUsageReport

```ts signature
export declare function parseAttemptUsageReport(raw: unknown, knownSecrets?: readonly (string | null | undefined)[]): ValidationResult<AttemptUsageReport>;
```

Valida um relato estruturado de uso de tentativa: campos permitidos, versão `1`, `attempt` positivo, `spec` no formato `provider/model#effort`, Harness estruturado (padrão `"opencode"`), provedor, modelo e esforço coerentes com `spec`, tokens válidos, `costUsd` e `durationMs` finitos não negativos, resultado permitido, causa de Fallback conhecida opcional e `reportedAt` ISO opcional. Arredonda custo em 6 casas, duração em 3 casas e rejeita segredos ou raciocínio privado segundo `knownSecrets`. Retorna `{ ok: true, value }` ou `{ ok: false, errors }`; não lança erros.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa), [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="parseAttemptUsageTokens"></a>parseAttemptUsageTokens

```ts signature
export declare function parseAttemptUsageTokens(raw: unknown): ValidationResult<AttemptUsageTokens>;
```

Valida um objeto de tokens: aceita `undefined` ou `null` como tokens zerados, rejeita campos desconhecidos e exige inteiros seguros não negativos em cada campo presente. Preenche campos ausentes com zero e calcula `total` como a soma dos cinco campos quando omitido. Retorna `{ ok: true, value }` ou `{ ok: false, errors }`.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="parseUsageSpec"></a>parseUsageSpec

```ts signature
export declare function parseUsageSpec(spec: string): { spec: string; base: string; provider: string; model: string; effort: ModelEffort | null; } | null;
```

Interpreta uma especificação de uso no formato `provider/model#effort`, com esforço opcional entre `low`, `medium` e `high`. Retorna o texto normalizado, a base sem esforço, provedor, modelo e esforço, ou `null` quando o formato é inválido. Não lança erros.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="recalibrateUsageEstimate"></a>recalibrateUsageEstimate

```ts signature
export declare function recalibrateUsageEstimate(input: { projectId: string; task: TaskKind; spec: string; history?: readonly AttemptUsageSample[]; windowSize?: number; }): UsageEstimate;
```

Recalibra a estimativa de uso de um projeto, Task e especificação usando a mediana das amostras válidas mais recentes do histórico, até `windowSize` (padrão `5`). Calcula mediana de custo em USD, duração e tokens; sem amostras retorna `source: "none"` e métricas nulas. Inclui as amostras usadas em `history` e não lança erros.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao), [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="roundUsageUsd"></a>roundUsageUsd

```ts signature
export declare function roundUsageUsd(value: number): number;
```

Arredonda um valor em USD para 6 casas decimais. Não lança erros.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="summarizeAttemptUsage"></a>summarizeAttemptUsage

```ts signature
export declare function summarizeAttemptUsage(records: readonly AttemptUsageSample[]): AttemptUsageSummary;
```

Resume amostras de uso: conta tentativas por resultado, soma custo e duração válidos não negativos, soma tokens válidos e registra o primeiro e o último `reportedAt` válidos. Arredonda custo em 6 casas e duração em 3 casas. Não lança erros.

**Learn:** [Agregação de uso](../../learn/cost-and-metrics.md#agregacao-de-uso)

## <a id="zeroAttemptTokens"></a>zeroAttemptTokens

```ts signature
export declare function zeroAttemptTokens(): AttemptUsageTokens;
```

Retorna um objeto de tokens com todos os seis campos zerados. Não lança erros.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="AttemptBudgetReconciliation"></a>AttemptBudgetReconciliation

```ts signature
export interface AttemptBudgetReconciliation {
  reconciled: boolean;
  reason: "reconciled" | "capped" | "no-usage" | "no-budget";
  reservationAmountUsd: number;
  actualCostUsd: number | null;
  settledUsd: number;
  cappedUsd: number;
  deltaUsd: number;
  harnessFailure: boolean;
  scopes: AttemptBudgetReconciliationScope[];
}
```

Resultado da reconciliação de Orçamento de uma tentativa: indicador de liquidação, motivo, valor reservado, custo real, valor liquidado, excedente limitado, delta, indicador de falha do Harness e detalhes por escopo.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="AttemptBudgetReconciliationInput"></a>AttemptBudgetReconciliationInput

```ts signature
export interface AttemptBudgetReconciliationInput {
  reservationAmountUsd: number;
  actualCostUsd: number | null;
  outcome: AttemptUsageOutcome;
  failureCause?: FallbackCause | null;
  scopes: readonly BudgetReconciliationScopeInput[];
}
```

Entrada da reconciliação de Orçamento: valor reservado, custo real opcional, resultado da tentativa, causa de Fallback opcional e escopos de Orçamento envolvidos.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento), [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="AttemptBudgetReconciliationScope"></a>AttemptBudgetReconciliationScope

```ts signature
export interface AttemptBudgetReconciliationScope {
  scope: BudgetScope;
  scopeId: string;
  limitUsd: number;
  reservedBeforeUsd: number;
  reservedAfterUsd: number;
  remainingAfterUsd: number;
  settledUsd: number;
  cappedUsd: number;
}
```

Resultado da reconciliação de Orçamento em um escopo: limite, reserva antes e depois, restante após liquidação, valor liquidado e excedente limitado.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="AttemptUsageAggregation"></a>AttemptUsageAggregation

```ts signature
export interface AttemptUsageAggregation {
  version: number;
  overall: AttemptUsageSummary;
  byRun: AttemptUsageRunAggregate[];
  byProject: AttemptUsageProjectAggregate[];
  byMission: AttemptUsageMissionAggregate[];
}
```

Agregação versionada de uso com resumo geral e totais por Run, projeto e Missão.

**Learn:** [Agregação de uso](../../learn/cost-and-metrics.md#agregacao-de-uso)

## <a id="AttemptUsageMissionAggregate"></a>AttemptUsageMissionAggregate

```ts signature
export interface AttemptUsageMissionAggregate extends AttemptUsageSummary {
  missionId: string;
  projectId: string;
}
```

Resumo de uso agregado para uma Missão de um projeto.

**Learn:** [Agregação de uso](../../learn/cost-and-metrics.md#agregacao-de-uso), [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="AttemptUsageOutcome"></a>AttemptUsageOutcome

```ts signature
export type AttemptUsageOutcome = (typeof ATTEMPT_USAGE_OUTCOMES)[number];
```

Resultado de uma tentativa de uso: `"succeeded"`, `"failed"`, `"blocked"` ou `"cancelled"`.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="AttemptUsageProjectAggregate"></a>AttemptUsageProjectAggregate

```ts signature
export interface AttemptUsageProjectAggregate extends AttemptUsageSummary {
  projectId: string;
  runCount: number;
}
```

Resumo de uso agregado para um projeto, com contagem de Runs distintos.

**Learn:** [Agregação de uso](../../learn/cost-and-metrics.md#agregacao-de-uso)

## <a id="AttemptUsageReport"></a>AttemptUsageReport

```ts signature
export interface AttemptUsageReport {
  version: number;
  attempt: number;
  spec: string;
  harness: string;
  provider: string;
  model: string;
  effort: ModelEffort | null;
  tokens: AttemptUsageTokens;
  /** null means the Harness did not report a usable cost for this attempt. */
  costUsd: number | null;
  durationMs: number;
  outcome: AttemptUsageOutcome;
  failureCause: FallbackCause | null;
  reportedAt: string;
}
```

Relato estruturado e sanitizado de uma tentativa do Harness, com provedor, modelo, esforço, tokens, custo, duração, resultado, causa de Fallback e horário de relato.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="AttemptUsageRunAggregate"></a>AttemptUsageRunAggregate

```ts signature
export interface AttemptUsageRunAggregate extends AttemptUsageSummary {
  runId: string;
  projectId: string;
  missionId: string | null;
  task: TaskKind;
}
```

Resumo de uso agregado para um Run, com projeto, Missão opcional e Task.

**Learn:** [Agregação de uso](../../learn/cost-and-metrics.md#agregacao-de-uso), [Run](../../learn/overview.md#run)

## <a id="AttemptUsageSample"></a>AttemptUsageSample

```ts signature
export interface AttemptUsageSample {
  runId: string;
  attempt: number;
  projectId: string;
  missionId?: string | null;
  task: TaskKind;
  spec: string;
  harness: string;
  provider: string;
  model: string;
  effort: ModelEffort | null;
  tokens: AttemptUsageTokens;
  costUsd: number | null;
  durationMs: number;
  outcome: AttemptUsageOutcome;
  failureCause?: FallbackCause | null;
  reportedAt: string;
}
```

Amostra persistida de uso de uma tentativa, associada a Run, projeto, Missão opcional, Task e identidade de modelo, usada em agregação e recalibração.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa), [Agregação de uso](../../learn/cost-and-metrics.md#agregacao-de-uso)

## <a id="AttemptUsageSummary"></a>AttemptUsageSummary

```ts signature
export interface AttemptUsageSummary {
  attempts: number;
  succeeded: number;
  failed: number;
  blocked: number;
  cancelled: number;
  costUsd: number;
  durationMs: number;
  tokens: AttemptUsageTokens;
  firstReportedAt: string | null;
  lastReportedAt: string | null;
}
```

Resumo de tentativas: contagem por resultado, custo total em USD, duração total em ms, tokens somados e primeiro e último horários de relato.

**Learn:** [Agregação de uso](../../learn/cost-and-metrics.md#agregacao-de-uso)

## <a id="AttemptUsageTokenField"></a>AttemptUsageTokenField

```ts signature
export type AttemptUsageTokenField =
  (typeof ATTEMPT_USAGE_TOKEN_FIELDS)[number];
```

Nome de um campo canônico de tokens de uso: `"input"`, `"output"`, `"reasoning"`, `"cacheRead"`, `"cacheWrite"` ou `"total"`.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="AttemptUsageTokens"></a>AttemptUsageTokens

```ts signature
export interface AttemptUsageTokens {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}
```

Contagem canônica de tokens de uma tentativa de uso.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="BudgetReconciliationScopeInput"></a>BudgetReconciliationScopeInput

```ts signature
export interface BudgetReconciliationScopeInput {
  scope: BudgetScope;
  scopeId: string;
  limitUsd: number;
  reservedUsd: number;
}
```

Escopo de Orçamento informado à reconciliação de tentativa: tipo de escopo, identificador, limite em USD e valor reservado.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="UsageEstimate"></a>UsageEstimate

```ts signature
export interface UsageEstimate {
  version: number;
  projectId: string;
  task: TaskKind;
  spec: string;
  provider: string;
  model: string;
  effort: ModelEffort | null;
  windowSize: number;
  sampleCount: number;
  source: "history" | "none";
  costUsd: number | null;
  durationMs: number | null;
  tokens: AttemptUsageTokens | null;
  history: UsageEstimateHistoryEntry[];
}
```

Estimativa recalibrada de uso por projeto, Task e especificação: tamanho e origem da janela de histórico, mediana de custo, duração e tokens, e amostras usadas.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="UsageEstimateHistoryEntry"></a>UsageEstimateHistoryEntry

```ts signature
export interface UsageEstimateHistoryEntry {
  runId: string;
  attempt: number;
  missionId: string | null;
  task: TaskKind;
  spec: string;
  tokens: AttemptUsageTokens;
  costUsd: number | null;
  durationMs: number;
  outcome: AttemptUsageOutcome;
  failureCause: FallbackCause | null;
  reportedAt: string;
}
```

Entrada do histórico de uso usada em uma estimativa recalibrada.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)
