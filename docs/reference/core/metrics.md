# Métricas de entrega e confiabilidade

Exports públicos de `@software-factory/core` para definições, validação, versionamento e cálculo das métricas determinísticas de entrega e fluxo e de confiabilidade.

## <a id="DELIVERY_FLOW_ACCEPTANCE_STATES"></a>DELIVERY_FLOW_ACCEPTANCE_STATES

```ts signature
export declare const DELIVERY_FLOW_ACCEPTANCE_STATES: readonly ["run-closed", "delivery-persisted", "delivery-integrated", "delivery-accepted", "delivery-published"];
```

Estados de aceite acompanhados pelas métricas de entrega e fluxo, do Run encerrado até a Entrega publicada.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="DELIVERY_FLOW_DEFINITION_CONTENT_V1"></a>DELIVERY_FLOW_DEFINITION_CONTENT_V1

```ts signature
export declare const DELIVERY_FLOW_DEFINITION_CONTENT_V1: DeliveryFlowMetricDefinitionContent;
```

Conteúdo versionado da definição v1 das métricas de entrega e fluxo. Define as fórmulas de Entregas aceitas, tempo até integração, aprovação na primeira revisão, Runs por Entrega aceita e tempo em revisão e integração, com estados aceitos `delivery-accepted` e `delivery-published`, agregação por média e início do tempo de integração em `createdAt`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DELIVERY_FLOW_DEFINITION_ID"></a>DELIVERY_FLOW_DEFINITION_ID

```ts signature
export declare const DELIVERY_FLOW_DEFINITION_ID: "delivery-flow";
```

Identificador fixo da definição de métricas de entrega e fluxo.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DELIVERY_FLOW_DEFINITION_V1"></a>DELIVERY_FLOW_DEFINITION_V1

```ts signature
export declare const DELIVERY_FLOW_DEFINITION_V1: DeliveryFlowMetricDefinition;
```

Definição v1 validada e imutável das métricas de entrega e fluxo, com versão `1` e hash SHA-256 canônico.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DELIVERY_FLOW_DEFINITION_VERSION"></a>DELIVERY_FLOW_DEFINITION_VERSION

```ts signature
export declare const DELIVERY_FLOW_DEFINITION_VERSION: 1;
```

Versão da definição padrão das métricas de entrega e fluxo.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DELIVERY_FLOW_DURATION_AGGREGATES"></a>DELIVERY_FLOW_DURATION_AGGREGATES

```ts signature
export declare const DELIVERY_FLOW_DURATION_AGGREGATES: readonly ["mean", "median"];
```

Formas aceitas de agregação das métricas de duração: média (`"mean"`) e mediana (`"median"`).

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DELIVERY_FLOW_METRIC_KEYS"></a>DELIVERY_FLOW_METRIC_KEYS

```ts signature
export declare const DELIVERY_FLOW_METRIC_KEYS: readonly ["acceptedDeliveries", "timeToIntegration", "firstReviewApproval", "runsPerAcceptedDelivery", "timeInReviewAndIntegration"];
```

Chaves das métricas de entrega e fluxo: `acceptedDeliveries`, `timeToIntegration`, `firstReviewApproval`, `runsPerAcceptedDelivery` e `timeInReviewAndIntegration`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DELIVERY_FLOW_REVIEW_VERDICTS"></a>DELIVERY_FLOW_REVIEW_VERDICTS

```ts signature
export declare const DELIVERY_FLOW_REVIEW_VERDICTS: readonly ["approved", "findings"];
```

Vereditos de revisão considerados nas métricas: `"approved"` e `"findings"`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Revisão automatizada](../../learn/delivery.md#revisao-automatizada)

## <a id="DELIVERY_FLOW_TIME_TO_INTEGRATION_STARTS"></a>DELIVERY_FLOW_TIME_TO_INTEGRATION_STARTS

```ts signature
export declare const DELIVERY_FLOW_TIME_TO_INTEGRATION_STARTS: readonly ["createdAt", "finishedAt", "acceptedAt"];
```

Marcos aceitos como início do tempo até integração: criação, encerramento ou aceite do Run.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="buildDeliveryFlowMetricDefinition"></a>buildDeliveryFlowMetricDefinition

```ts signature
export declare function buildDeliveryFlowMetricDefinition(content: DeliveryFlowMetricDefinitionContent, version: number): DeliveryFlowMetricDefinition;
```

Valida `content`, confirma que `version` é inteiro positivo e retorna a definição de entrega e fluxo com versão e hash SHA-256 do conteúdo canônico. Lança `Error` quando o conteúdo é inválido ou a versão não é um inteiro seguro positivo.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="computeDeliveryFlowMetrics"></a>computeDeliveryFlowMetrics

```ts signature
export declare function computeDeliveryFlowMetrics(input: DeliveryFlowInput, options?: DeliveryFlowComputeOptions): DeliveryFlowMetricsResult;
```

Calcula as métricas de entrega e fluxo sobre `input.runs` e `input.reviews`: Entregas aceitas conforme `acceptedStates`, tempo até integração para Runs integrados, taxa de aprovação na primeira revisão, Runs por Entrega aceita e tempo em revisão e integração para Entregas aceitas ou integradas. Normaliza e deduplica Runs e revisões, exclui valores ausentes das médias e razões e devolve `null` quando o denominador é zero. Retorna definição aplicada, escopo, horário de geração, checksum da entrada e visões `summary`, `byRun`, `byProject` e `byMission`. Usa `DELIVERY_FLOW_DEFINITION_V1` por padrão e lança `Error` se uma definição informada for inválida.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="deliveryFlowInputChecksum"></a>deliveryFlowInputChecksum

```ts signature
export declare function deliveryFlowInputChecksum(input: DeliveryFlowInput): string;
```

Retorna o checksum SHA-256 em hexadecimal da entrada normalizada de Runs e revisões, com ordenação estável. É o mesmo checksum incluído em `DeliveryFlowMetricsResult`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="deliveryFlowMetricDefinitionHash"></a>deliveryFlowMetricDefinitionHash

```ts signature
export declare function deliveryFlowMetricDefinitionHash(content: DeliveryFlowMetricDefinitionContent, version: number): string;
```

Retorna o hash SHA-256 em hexadecimal do payload canônico da definição de entrega e fluxo, incluindo `version` e os campos de `content` em ordem fixa. Não valida o conteúdo e não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="parseDeliveryFlowMetricDefinitionRegistration"></a>parseDeliveryFlowMetricDefinitionRegistration

```ts signature
export declare function parseDeliveryFlowMetricDefinitionRegistration(raw: unknown): DeliveryFlowMetricDefinitionRegistration;
```

Interpreta um objeto de registro de definição com `version` opcional e valida o restante como conteúdo de entrega e fluxo. Em sucesso retorna `{ ok: true, content, requestedVersion }`; em falha retorna `{ ok: false, reasons, errors }`, incluindo `version-invalid` para versão inválida e `forbidden-content` para conteúdo sensível.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="planDeliveryFlowMetricDefinitionVersion"></a>planDeliveryFlowMetricDefinitionVersion

```ts signature
export declare function planDeliveryFlowMetricDefinitionVersion(input: {
  content: DeliveryFlowMetricDefinitionContent;
  existing: readonly DeliveryFlowMetricDefinition[];
  requestedVersion?: number | null;
}): DeliveryFlowDefinitionVersionPlan;
```

Planeja a versão de uma definição de entrega e fluxo perante as definições existentes. Com `requestedVersion`, reutiliza a versão existente de hash igual, recusa versão existente com hash diferente por imutabilidade e exige a próxima versão; sem `requestedVersion`, reutiliza a mais recente quando o hash coincide ou cria a seguinte. Retorna `action: "created"` ou `"existing"`, ou `ok: false` com `invalid-version` ou `version-conflict`. Pode lançar `Error` se o conteúdo for inválido.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="validateDeliveryFlowMetricDefinitionContent"></a>validateDeliveryFlowMetricDefinitionContent

```ts signature
export declare function validateDeliveryFlowMetricDefinitionContent(raw: unknown): DeliveryFlowMetricDefinitionValidation;
```

Valida o conteúdo bruto de uma definição de entrega e fluxo: identificador, título, descrição, fórmulas obrigatórias para as cinco métricas, parâmetros (`acceptedStates`, `timeToIntegrationStart`, `durationAggregate`, `durationRoundingDigits`, `ratioRoundingDigits`) e agregação fixa, rejeitando chaves desconhecidas e conteúdo sensível. Retorna `{ ok: true, content }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowAcceptanceState"></a>DeliveryFlowAcceptanceState

```ts signature
export type DeliveryFlowAcceptanceState =
  (typeof DELIVERY_FLOW_ACCEPTANCE_STATES)[number];
```

Estado de aceite acompanhado nas métricas de entrega e fluxo.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite), [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowComputeOptions"></a>DeliveryFlowComputeOptions

```ts signature
export interface DeliveryFlowComputeOptions {
  definition?: DeliveryFlowMetricDefinition;
  scope?: DeliveryFlowScope;
  now?: Date | string;
}
```

Opções de cálculo das métricas de entrega e fluxo: definição personalizada, escopo declarado no resultado e instante usado em `generatedAt` (padrão: agora).

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowDefinitionAggregation"></a>DeliveryFlowDefinitionAggregation

```ts signature
export interface DeliveryFlowDefinitionAggregation {
  scopes: ["run", "project", "mission"];
  unit: "run";
  missingValues: "excluded-from-duration-and-ratio-averages";
  zeroDenominator: "null";
  ordering: "timestamp-asc-then-id-asc";
}
```

Regras de agregação da definição de entrega e fluxo: agrega por Run, projeto e Missão, ordena por timestamp e identificador, exclui valores ausentes das médias e razões e devolve nulo com denominador zero.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowDefinitionParameters"></a>DeliveryFlowDefinitionParameters

```ts signature
export interface DeliveryFlowDefinitionParameters {
  acceptedStates: DeliveryFlowAcceptanceState[];
  timeToIntegrationStart: DeliveryFlowTimeToIntegrationStart;
  durationAggregate: DeliveryFlowDurationAggregate;
  durationRoundingDigits: number;
  ratioRoundingDigits: number;
}
```

Parâmetros da definição de entrega e fluxo: estados aceitos, início do tempo até integração, forma de agregação de duração e casas de arredondamento para duração e razão.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite), [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowDefinitionVersionPlan"></a>DeliveryFlowDefinitionVersionPlan

```ts signature
export type DeliveryFlowDefinitionVersionPlan =
  | {
      ok: true;
      action: "created" | "existing";
      definition: DeliveryFlowMetricDefinition;
    }
  | {
      ok: false;
      reason: "invalid-version" | "version-conflict";
      error: string;
    };
```

Resultado do planejamento de versão de uma definição de entrega e fluxo: definição criada ou existente, ou falha por versão inválida ou conflito de imutabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowDurationAggregate"></a>DeliveryFlowDurationAggregate

```ts signature
export type DeliveryFlowDurationAggregate =
  (typeof DELIVERY_FLOW_DURATION_AGGREGATES)[number];
```

Forma de agregação das métricas de duração: `"mean"` ou `"median"`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowInput"></a>DeliveryFlowInput

```ts signature
export interface DeliveryFlowInput {
  runs: readonly DeliveryFlowRunRecord[];
  reviews?: readonly DeliveryFlowReviewRecord[];
}
```

Entrada do cálculo de métricas de entrega e fluxo: Runs observados e revisões opcionais.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowMetricDefinition"></a>DeliveryFlowMetricDefinition

```ts signature
export interface DeliveryFlowMetricDefinition
  extends DeliveryFlowMetricDefinitionContent {
  version: number;
  hash: string;
}
```

Definição versionada e imutável das métricas de entrega e fluxo: conteúdo validado, versão e hash SHA-256.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowMetricDefinitionContent"></a>DeliveryFlowMetricDefinitionContent

```ts signature
export interface DeliveryFlowMetricDefinitionContent {
  id: string;
  title: string;
  description: string | null;
  formulas: Record<DeliveryFlowMetricKey, string>;
  parameters: DeliveryFlowDefinitionParameters;
  aggregation: DeliveryFlowDefinitionAggregation;
}
```

Conteúdo de uma definição de entrega e fluxo: identificador, título, descrição opcional, fórmulas por métrica, parâmetros e agregação.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowMetricDefinitionRegistration"></a>DeliveryFlowMetricDefinitionRegistration

```ts signature
export type DeliveryFlowMetricDefinitionRegistration =
  | {
      ok: true;
      content: DeliveryFlowMetricDefinitionContent;
      requestedVersion: number | null;
    }
  | { ok: false; reasons: string[]; errors: string[] };
```

Resultado do parse de um registro de definição de entrega e fluxo: conteúdo validado com versão solicitada, ou motivos e erros de validação.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowMetricDefinitionValidation"></a>DeliveryFlowMetricDefinitionValidation

```ts signature
export type DeliveryFlowMetricDefinitionValidation =
  | { ok: true; content: DeliveryFlowMetricDefinitionContent }
  | { ok: false; reasons: string[]; errors: string[] };
```

Resultado da validação de conteúdo de definição de entrega e fluxo: conteúdo normalizado ou motivos e erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowMetricKey"></a>DeliveryFlowMetricKey

```ts signature
export type DeliveryFlowMetricKey = (typeof DELIVERY_FLOW_METRIC_KEYS)[number];
```

Chave de uma métrica de entrega e fluxo.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowMetricsResult"></a>DeliveryFlowMetricsResult

```ts signature
export interface DeliveryFlowMetricsResult {
  definition: DeliveryFlowMetricDefinition;
  scope: DeliveryFlowScope;
  generatedAt: string;
  inputChecksum: string;
  summary: DeliveryFlowMetricValues;
  byRun: DeliveryFlowRunMetrics[];
  byProject: DeliveryFlowProjectMetrics[];
  byMission: DeliveryFlowMissionMetrics[];
}
```

Resultado do cálculo das métricas de entrega e fluxo: definição aplicada, escopo, horário de geração, checksum da entrada e valores agregados no total, por Run, por projeto e por Missão.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowMetricValues"></a>DeliveryFlowMetricValues

```ts signature
export interface DeliveryFlowMetricValues {
  acceptedDeliveries: number;
  runs: number;
  attempts: number;
  timeToIntegrationMs: number | null;
  timeToIntegrationSamples: number;
  firstReviewApprovalRate: number | null;
  firstReviewApproved: number;
  firstReviewReviewed: number;
  runsPerAcceptedDelivery: number | null;
  timeInReviewAndIntegrationMs: number | null;
  timeInReviewAndIntegrationSamples: number;
}
```

Valores das métricas de entrega e fluxo em um escopo: entregas aceitas, Runs, tentativas, tempo até integração, aprovação na primeira revisão, Runs por Entrega aceita e tempo em revisão e integração, com contagens de amostras e nulos quando não há denominador ou amostra.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowMissionMetrics"></a>DeliveryFlowMissionMetrics

```ts signature
export interface DeliveryFlowMissionMetrics extends DeliveryFlowMetricValues {
  missionId: string;
  projectId: string;
}
```

Valores das métricas de entrega e fluxo agregados para uma Missão de um projeto.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="DeliveryFlowProjectMetrics"></a>DeliveryFlowProjectMetrics

```ts signature
export interface DeliveryFlowProjectMetrics extends DeliveryFlowMetricValues {
  projectId: string;
}
```

Valores das métricas de entrega e fluxo agregados para um projeto.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowReviewRecord"></a>DeliveryFlowReviewRecord

```ts signature
export interface DeliveryFlowReviewRecord {
  reviewId?: string;
  reviewedRunId?: string;
  verdict: DeliveryFlowReviewVerdict;
  at: string;
}
```

Registro de revisão usado nas métricas de fluxo: identificador e Run revisado opcionais, veredito e timestamp.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Revisão automatizada](../../learn/delivery.md#revisao-automatizada)

## <a id="DeliveryFlowReviewVerdict"></a>DeliveryFlowReviewVerdict

```ts signature
export type DeliveryFlowReviewVerdict =
  (typeof DELIVERY_FLOW_REVIEW_VERDICTS)[number];
```

Veredito de revisão considerado nas métricas: `"approved"` ou `"findings"`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Revisão automatizada](../../learn/delivery.md#revisao-automatizada)

## <a id="DeliveryFlowRunMetrics"></a>DeliveryFlowRunMetrics

```ts signature
export interface DeliveryFlowRunMetrics extends DeliveryFlowMetricValues {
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

Valores das métricas de entrega e fluxo de um Run individual, com metadados de projeto, Missão, Task, ticket, status, criação, indicador de aceite e estado de aceite.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Run](../../learn/overview.md#run)

## <a id="DeliveryFlowRunRecord"></a>DeliveryFlowRunRecord

```ts signature
export interface DeliveryFlowRunRecord {
  runId: string;
  projectId: string;
  missionId?: string | null;
  task?: string | null;
  ticketRef?: string | null;
  status?: string | null;
  createdAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  attempts?: number;
  previousRunId?: string | null;
  acceptanceState?: DeliveryFlowAcceptanceState | string | null;
  acceptedAt?: string | null;
  integratedAt?: string | null;
  deliveryPersistedAt?: string | null;
  reviews?: readonly DeliveryFlowReviewRecord[];
}
```

Registro de Run usado nas métricas de entrega e fluxo: identificadores, metadados, contagem de tentativas, linhagem, estado de aceite, marcos de entrega, integração e revisões opcionais.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="DeliveryFlowScope"></a>DeliveryFlowScope

```ts signature
export interface DeliveryFlowScope {
  kind: DeliveryFlowScopeKind;
  id: string | null;
}
```

Escopo declarado no resultado das métricas de entrega e fluxo.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowScopeKind"></a>DeliveryFlowScopeKind

```ts signature
export type DeliveryFlowScopeKind = "global" | "run" | "project" | "mission";
```

Tipo de escopo das métricas de entrega e fluxo: global, Run, projeto ou Missão.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowTimeToIntegrationStart"></a>DeliveryFlowTimeToIntegrationStart

```ts signature
export type DeliveryFlowTimeToIntegrationStart =
  (typeof DELIVERY_FLOW_TIME_TO_INTEGRATION_STARTS)[number];
```

Marco usado como início do tempo até integração: `"createdAt"`, `"finishedAt"` ou `"acceptedAt"`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="METRIC_DEFINITION_IDS"></a>METRIC_DEFINITION_IDS

```ts signature
export declare const METRIC_DEFINITION_IDS: readonly ["delivery-flow", "reliability"];
```

Identificadores das definições de métricas suportadas: `"delivery-flow"` e `"reliability"`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="buildMetricDefinition"></a>buildMetricDefinition

```ts signature
export declare function buildMetricDefinition(content: AnyMetricDefinitionContent, version: number): AnyMetricDefinition;
```

Constrói uma definição de métricas validada conforme `content.id`, delegando à definição de entrega e fluxo ou de confiabilidade, com versão e hash. Lança `Error` para identificador desconhecido, conteúdo inválido ou versão que não seja inteiro seguro positivo.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="isMetricDefinitionId"></a>isMetricDefinitionId

```ts signature
export declare function isMetricDefinitionId(value: unknown): value is MetricDefinitionId;
```

Verifica se `value` é um identificador de definição de métricas suportado, estreitando o tipo para `MetricDefinitionId`. Não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="metricDefinitionHash"></a>metricDefinitionHash

```ts signature
export declare function metricDefinitionHash(content: AnyMetricDefinitionContent, version: number): string;
```

Calcula o hash SHA-256 canônico da definição conforme `content.id`, delegando à função de entrega e fluxo ou de confiabilidade. Lança `Error` para identificador desconhecido.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="parseMetricDefinitionRegistration"></a>parseMetricDefinitionRegistration

```ts signature
export declare function parseMetricDefinitionRegistration(raw: unknown): AnyMetricDefinitionRegistration;
```

Interpreta um registro bruto de definição de métricas, exige objeto com `id` conhecido e delega ao parser de entrega e fluxo ou de confiabilidade. Retorna `{ ok: true, content, requestedVersion }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="planMetricDefinitionVersion"></a>planMetricDefinitionVersion

```ts signature
export declare function planMetricDefinitionVersion(input: {
  content: AnyMetricDefinitionContent;
  existing: readonly AnyMetricDefinition[];
  requestedVersion?: number | null;
}): AnyMetricDefinitionVersionPlan;
```

Planeja a versão de uma definição de métricas, filtra `existing` pelo identificador de `input.content` e delega ao planejamento de entrega e fluxo ou de confiabilidade. Retorna criação, reutilização ou conflito de versão. Lança `Error` para identificador desconhecido e pode lançar erro de conteúdo inválido.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="validateMetricDefinitionContent"></a>validateMetricDefinitionContent

```ts signature
export declare function validateMetricDefinitionContent(raw: unknown): AnyMetricDefinitionValidation;
```

Valida um conteúdo bruto de definição de métricas, exige objeto com `id` conhecido e delega à validação de entrega e fluxo ou de confiabilidade. Retorna `{ ok: true, content }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="AnyMetricDefinition"></a>AnyMetricDefinition

```ts signature
export type AnyMetricDefinition =
  | DeliveryFlowMetricDefinition
  | ReliabilityMetricDefinition;
```

União das definições versionadas de métricas de entrega e fluxo e de confiabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="AnyMetricDefinitionContent"></a>AnyMetricDefinitionContent

```ts signature
export type AnyMetricDefinitionContent =
  | DeliveryFlowMetricDefinitionContent
  | ReliabilityMetricDefinitionContent;
```

União dos conteúdos de definição das métricas de entrega e fluxo e de confiabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="AnyMetricDefinitionRegistration"></a>AnyMetricDefinitionRegistration

```ts signature
export type AnyMetricDefinitionRegistration =
  | DeliveryFlowMetricDefinitionRegistration
  | ReliabilityMetricDefinitionRegistration;
```

União dos resultados de parse de registro das métricas de entrega e fluxo e de confiabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="AnyMetricDefinitionValidation"></a>AnyMetricDefinitionValidation

```ts signature
export type AnyMetricDefinitionValidation =
  | DeliveryFlowMetricDefinitionValidation
  | ReliabilityMetricDefinitionValidation;
```

União dos resultados de validação de conteúdo das métricas de entrega e fluxo e de confiabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="AnyMetricDefinitionVersionPlan"></a>AnyMetricDefinitionVersionPlan

```ts signature
export type AnyMetricDefinitionVersionPlan =
  | DeliveryFlowDefinitionVersionPlan
  | ReliabilityDefinitionVersionPlan;
```

União dos resultados de planejamento de versão das definições de métricas.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="AnyMetricsResult"></a>AnyMetricsResult

```ts signature
export type AnyMetricsResult = DeliveryFlowMetricsResult | ReliabilityMetricsResult;
```

União dos resultados de cálculo das métricas de entrega e fluxo e de confiabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="AnyMetricValues"></a>AnyMetricValues

```ts signature
export type AnyMetricValues = DeliveryFlowMetricValues | ReliabilityMetricValues;
```

União dos valores de métricas de entrega e fluxo e de confiabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="MetricDefinitionId"></a>MetricDefinitionId

```ts signature
export type MetricDefinitionId = (typeof METRIC_DEFINITION_IDS)[number];
```

Identificador de definição de métricas suportada: `"delivery-flow"` ou `"reliability"`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="RELIABILITY_DEFINITION_CONTENT_V1"></a>RELIABILITY_DEFINITION_CONTENT_V1

```ts signature
export declare const RELIABILITY_DEFINITION_CONTENT_V1: ReliabilityMetricDefinitionContent;
```

Conteúdo versionado da definição v1 das métricas de confiabilidade. Classifica falhas por categoria, usando `functional` como categoria funcional e `environment` como categoria de infraestrutura; Falha de ambiente nunca incrementa regressão funcional.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Falha de ambiente](../../learn/decisions.md#falha-de-ambiente)

## <a id="RELIABILITY_DEFINITION_ID"></a>RELIABILITY_DEFINITION_ID

```ts signature
export declare const RELIABILITY_DEFINITION_ID: "reliability";
```

Identificador fixo da definição de métricas de confiabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="RELIABILITY_DEFINITION_V1"></a>RELIABILITY_DEFINITION_V1

```ts signature
export declare const RELIABILITY_DEFINITION_V1: ReliabilityMetricDefinition;
```

Definição v1 validada e imutável das métricas de confiabilidade, com versão `1` e hash SHA-256 canônico.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="RELIABILITY_DEFINITION_VERSION"></a>RELIABILITY_DEFINITION_VERSION

```ts signature
export declare const RELIABILITY_DEFINITION_VERSION: 1;
```

Versão da definição padrão das métricas de confiabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="RELIABILITY_METRIC_KEYS"></a>RELIABILITY_METRIC_KEYS

```ts signature
export declare const RELIABILITY_METRIC_KEYS: readonly ["functionalRegressions", "infrastructureIncidents"];
```

Chaves das métricas de confiabilidade: `functionalRegressions` e `infrastructureIncidents`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="buildReliabilityMetricDefinition"></a>buildReliabilityMetricDefinition

```ts signature
export declare function buildReliabilityMetricDefinition(content: ReliabilityMetricDefinitionContent, version: number): ReliabilityMetricDefinition;
```

Valida `content`, confirma que `version` é inteiro positivo e retorna a definição de confiabilidade com versão e hash SHA-256 do conteúdo canônico. Lança `Error` quando o conteúdo é inválido ou a versão não é um inteiro seguro positivo.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="computeReliabilityMetrics"></a>computeReliabilityMetrics

```ts signature
export declare function computeReliabilityMetrics(input: ReliabilityInput, options?: ReliabilityComputeOptions): ReliabilityMetricsResult;
```

Calcula as métricas de confiabilidade sobre `input.runs`, classificando as falhas persistidas por categoria e causa. Conta regressões funcionais nas categorias funcionais da definição, incidentes de infraestrutura nas categorias de infraestrutura, demais falhas em `otherFailures`, totais por categoria e por causa. Normaliza e deduplica Runs, retorna definição aplicada, escopo, horário de geração, checksum da entrada e visões `summary`, `byRun`, `byProject` e `byMission`. Usa `RELIABILITY_DEFINITION_V1` por padrão e lança `Error` se uma definição informada for inválida.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Falha de ambiente](../../learn/decisions.md#falha-de-ambiente), [Falha funcional](../../learn/decisions.md#falha-funcional)

## <a id="parseReliabilityMetricDefinitionRegistration"></a>parseReliabilityMetricDefinitionRegistration

```ts signature
export declare function parseReliabilityMetricDefinitionRegistration(raw: unknown): ReliabilityMetricDefinitionRegistration;
```

Interpreta um objeto de registro de definição com `version` opcional e valida o restante como conteúdo de confiabilidade. Em sucesso retorna `{ ok: true, content, requestedVersion }`; em falha retorna `{ ok: false, reasons, errors }`, incluindo `version-invalid` para versão inválida e `forbidden-content` para conteúdo sensível.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="planReliabilityMetricDefinitionVersion"></a>planReliabilityMetricDefinitionVersion

```ts signature
export declare function planReliabilityMetricDefinitionVersion(input: {
  content: ReliabilityMetricDefinitionContent;
  existing: readonly ReliabilityMetricDefinition[];
  requestedVersion?: number | null;
}): ReliabilityDefinitionVersionPlan;
```

Planeja a versão de uma definição de confiabilidade perante as definições existentes. Com `requestedVersion`, reutiliza a versão existente de hash igual, recusa versão existente com hash diferente por imutabilidade e exige a próxima versão; sem `requestedVersion`, reutiliza a mais recente quando o hash coincide ou cria a seguinte. Retorna `action: "created"` ou `"existing"`, ou `ok: false` com `invalid-version` ou `version-conflict`. Pode lançar `Error` se o conteúdo for inválido.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="reliabilityInputChecksum"></a>reliabilityInputChecksum

```ts signature
export declare function reliabilityInputChecksum(input: ReliabilityInput): string;
```

Retorna o checksum SHA-256 em hexadecimal da entrada normalizada de Runs e falhas, com ordenação estável. É o mesmo checksum incluído em `ReliabilityMetricsResult`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="reliabilityMetricDefinitionHash"></a>reliabilityMetricDefinitionHash

```ts signature
export declare function reliabilityMetricDefinitionHash(content: ReliabilityMetricDefinitionContent, version: number): string;
```

Retorna o hash SHA-256 em hexadecimal do payload canônico da definição de confiabilidade, incluindo `version` e os campos de `content` em ordem fixa. Não valida o conteúdo e não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="validateReliabilityMetricDefinitionContent"></a>validateReliabilityMetricDefinitionContent

```ts signature
export declare function validateReliabilityMetricDefinitionContent(raw: unknown): ReliabilityMetricDefinitionValidation;
```

Valida o conteúdo bruto de uma definição de confiabilidade: identificador, título, descrição, fórmulas das duas métricas, listas de categorias funcionais e de infraestrutura não vazias, sem duplicatas e disjuntas, e agregação fixa, rejeitando chaves desconhecidas e conteúdo sensível. Retorna `{ ok: true, content }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityComputeOptions"></a>ReliabilityComputeOptions

```ts signature
export interface ReliabilityComputeOptions {
  definition?: ReliabilityMetricDefinition;
  scope?: ReliabilityScope;
  now?: Date | string;
}
```

Opções de cálculo das métricas de confiabilidade: definição personalizada, escopo declarado no resultado e instante usado em `generatedAt` (padrão: agora).

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityDefinitionAggregation"></a>ReliabilityDefinitionAggregation

```ts signature
export interface ReliabilityDefinitionAggregation {
  scopes: ["run", "project", "mission"];
  unit: "run";
  ordering: "timestamp-asc-then-id-asc";
}
```

Regras de agregação da definição de confiabilidade: agrega por Run, projeto e Missão, com unidade Run e ordenação por timestamp e identificador.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityDefinitionParameters"></a>ReliabilityDefinitionParameters

```ts signature
export interface ReliabilityDefinitionParameters {
  functionalCategories: FailureCategory[];
  infrastructureCategories: FailureCategory[];
}
```

Parâmetros da definição de confiabilidade: categorias de falha contabilizadas como regressões funcionais e categorias contabilizadas como incidentes de infraestrutura.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Falha de ambiente](../../learn/decisions.md#falha-de-ambiente)

## <a id="ReliabilityDefinitionVersionPlan"></a>ReliabilityDefinitionVersionPlan

```ts signature
export type ReliabilityDefinitionVersionPlan =
  | {
      ok: true;
      action: "created" | "existing";
      definition: ReliabilityMetricDefinition;
    }
  | {
      ok: false;
      reason: "invalid-version" | "version-conflict";
      error: string;
    };
```

Resultado do planejamento de versão de uma definição de confiabilidade: definição criada ou existente, ou falha por versão inválida ou conflito de imutabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityFailureRecord"></a>ReliabilityFailureRecord

```ts signature
export interface ReliabilityFailureRecord {
  category?: FailureCategory | string | null;
  cause?: string | null;
  functionalRegression?: boolean | null;
}
```

Registro de falha de um Run para as métricas de confiabilidade: categoria e causa opcionais; o campo `functionalRegression` é aceito no contrato de entrada e não altera a classificação por categoria.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Falha funcional](../../learn/decisions.md#falha-funcional)

## <a id="ReliabilityInput"></a>ReliabilityInput

```ts signature
export interface ReliabilityInput {
  runs: readonly ReliabilityRunRecord[];
}
```

Entrada do cálculo de métricas de confiabilidade: Runs observados com falha opcional.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityMetricDefinition"></a>ReliabilityMetricDefinition

```ts signature
export interface ReliabilityMetricDefinition
  extends ReliabilityMetricDefinitionContent {
  version: number;
  hash: string;
}
```

Definição versionada e imutável das métricas de confiabilidade: conteúdo validado, versão e hash SHA-256.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityMetricDefinitionContent"></a>ReliabilityMetricDefinitionContent

```ts signature
export interface ReliabilityMetricDefinitionContent {
  id: string;
  title: string;
  description: string | null;
  formulas: Record<ReliabilityMetricKey, string>;
  parameters: ReliabilityDefinitionParameters;
  aggregation: ReliabilityDefinitionAggregation;
}
```

Conteúdo de uma definição de confiabilidade: identificador, título, descrição opcional, fórmulas por métrica, parâmetros e agregação.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityMetricDefinitionRegistration"></a>ReliabilityMetricDefinitionRegistration

```ts signature
export type ReliabilityMetricDefinitionRegistration =
  | {
      ok: true;
      content: ReliabilityMetricDefinitionContent;
      requestedVersion: number | null;
    }
  | { ok: false; reasons: string[]; errors: string[] };
```

Resultado do parse de um registro de definição de confiabilidade: conteúdo validado com versão solicitada, ou motivos e erros de validação.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityMetricDefinitionValidation"></a>ReliabilityMetricDefinitionValidation

```ts signature
export type ReliabilityMetricDefinitionValidation =
  | { ok: true; content: ReliabilityMetricDefinitionContent }
  | { ok: false; reasons: string[]; errors: string[] };
```

Resultado da validação de conteúdo de definição de confiabilidade: conteúdo normalizado ou motivos e erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityMetricKey"></a>ReliabilityMetricKey

```ts signature
export type ReliabilityMetricKey = (typeof RELIABILITY_METRIC_KEYS)[number];
```

Chave de uma métrica de confiabilidade: `"functionalRegressions"` ou `"infrastructureIncidents"`.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityMetricValues"></a>ReliabilityMetricValues

```ts signature
export interface ReliabilityMetricValues {
  runs: number;
  failures: number;
  functionalRegressions: number;
  infrastructureIncidents: number;
  otherFailures: number;
  byCategory: Record<FailureCategory, number>;
  byCause: Record<string, number>;
}
```

Valores das métricas de confiabilidade em um escopo: Runs, falhas, regressões funcionais, incidentes de infraestrutura, demais falhas e contagens por categoria e por causa.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityMetricsResult"></a>ReliabilityMetricsResult

```ts signature
export interface ReliabilityMetricsResult {
  definition: ReliabilityMetricDefinition;
  scope: ReliabilityScope;
  generatedAt: string;
  inputChecksum: string;
  summary: ReliabilityMetricValues;
  byRun: ReliabilityRunMetrics[];
  byProject: ReliabilityProjectMetrics[];
  byMission: ReliabilityMissionMetrics[];
}
```

Resultado do cálculo das métricas de confiabilidade: definição aplicada, escopo, horário de geração, checksum da entrada e valores agregados no total, por Run, por projeto e por Missão.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityMissionMetrics"></a>ReliabilityMissionMetrics

```ts signature
export interface ReliabilityMissionMetrics extends ReliabilityMetricValues {
  missionId: string;
  projectId: string;
}
```

Valores das métricas de confiabilidade agregados para uma Missão de um projeto.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="ReliabilityProjectMetrics"></a>ReliabilityProjectMetrics

```ts signature
export interface ReliabilityProjectMetrics extends ReliabilityMetricValues {
  projectId: string;
}
```

Valores das métricas de confiabilidade agregados para um projeto.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityRunMetrics"></a>ReliabilityRunMetrics

```ts signature
export interface ReliabilityRunMetrics extends ReliabilityMetricValues {
  runId: string;
  projectId: string;
  missionId: string | null;
  task: string | null;
  ticketRef: string | null;
  status: string | null;
  createdAt: string;
  failureCategory: FailureCategory | null;
  failureCause: FailureCause | null;
}
```

Valores das métricas de confiabilidade de um Run individual, com metadados do Run e categoria e causa de falha normalizadas.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Run](../../learn/overview.md#run)

## <a id="ReliabilityRunRecord"></a>ReliabilityRunRecord

```ts signature
export interface ReliabilityRunRecord {
  runId: string;
  projectId: string;
  missionId?: string | null;
  task?: string | null;
  ticketRef?: string | null;
  status?: string | null;
  createdAt: string;
  failure?: ReliabilityFailureRecord | null;
}
```

Registro de Run usado nas métricas de confiabilidade: identificadores, metadados e falha opcional.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade), [Run](../../learn/overview.md#run)

## <a id="ReliabilityScope"></a>ReliabilityScope

```ts signature
export interface ReliabilityScope {
  kind: ReliabilityScopeKind;
  id: string | null;
}
```

Escopo declarado no resultado das métricas de confiabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityScopeKind"></a>ReliabilityScopeKind

```ts signature
export type ReliabilityScopeKind = "global" | "run" | "project" | "mission";
```

Tipo de escopo das métricas de confiabilidade: global, Run, projeto ou Missão.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)
