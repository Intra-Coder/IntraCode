# Métricas versionadas

Definições, consultas e snapshots de métricas de entrega, fluxo e confiabilidade exportados por `@software-factory/store`. Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="CreateMetricDefinitionInput"></a>CreateMetricDefinitionInput

```ts signature
export interface CreateMetricDefinitionInput {
  content: AnyMetricDefinitionContent;
  requestedVersion?: number | null;
}
```

Entrada de createMetricDefinition: conteúdo da definição de métrica e versão solicitada opcional. Versão inválida gera StoreError metric-definition-invalid; conflito gera metric-definition-conflict.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="CreateMetricDefinitionResult"></a>CreateMetricDefinitionResult

```ts signature
export interface CreateMetricDefinitionResult {
  definition: MetricDefinitionRecord;
  created: boolean;
}
```

Resultado de createMetricDefinition: definição persistida e indicador created (false quando reutiliza uma versão idêntica existente).

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="DeliveryFlowMetricQueryOptions"></a>DeliveryFlowMetricQueryOptions

```ts signature
export interface DeliveryFlowMetricQueryOptions {
  definitionId?: MetricDefinitionId;
  definitionVersion?: number;
  runId?: string;
  projectId?: string;
  missionId?: string;
  now?: Date | string;
}
```

Filtros de getDeliveryFlowMetrics e das consultas de métricas: identificador e versão da definição de métrica, Run, projeto, Missão e instante de referência.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ListMetricDefinitionsOptions"></a>ListMetricDefinitionsOptions

```ts signature
export interface ListMetricDefinitionsOptions {
  definitionId?: string;
  latest?: boolean;
  limit?: number;
}
```

Filtros de listMetricDefinitions: definitionId, latest (última versão por definição) e limite.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ListMetricSnapshotsOptions"></a>ListMetricSnapshotsOptions

```ts signature
export interface ListMetricSnapshotsOptions {
  definitionId?: string;
  scopeKind?: DeliveryFlowScopeKind;
  scopeId?: string;
  runId?: string;
  projectId?: string;
  missionId?: string;
  definitionVersion?: number;
  limit?: number;
}
```

Filtros de listMetricSnapshots: definição, tipo e identificador de escopo, Run, projeto, Missão, versão da definição e limite.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="MetricDefinitionRecord"></a>MetricDefinitionRecord

```ts signature
export type MetricDefinitionRecord = AnyMetricDefinition & {
  usedAt: string | null;
  createdAt: string;
};
```

Definição de métrica persistida: definição do core (delivery-flow ou reliability) acrescida de usedAt e createdAt.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="MetricSnapshotQueryOptions"></a>MetricSnapshotQueryOptions

```ts signature
export type MetricSnapshotQueryOptions = DeliveryFlowMetricQueryOptions;
```

Alias de DeliveryFlowMetricQueryOptions.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="MetricSnapshotRecord"></a>MetricSnapshotRecord

```ts signature
export interface MetricSnapshotRecord {
  id: string;
  definition: { id: string; version: number; hash: string };
  scope: DeliveryFlowScope;
  generatedAt: string;
  inputChecksum: string;
  summary: AnyMetricValues;
  result: AnyMetricsResult;
  createdAt: string;
}
```

Snapshot persistido de métricas: identificador, definição (identificador, versão e hash), escopo DeliveryFlowScope, instante de geração, checksum da entrada, resumo, resultado completo e criação.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="ReliabilityMetricQueryOptions"></a>ReliabilityMetricQueryOptions

```ts signature
export type ReliabilityMetricQueryOptions = DeliveryFlowMetricQueryOptions;
```

Alias de DeliveryFlowMetricQueryOptions usado nas consultas de métricas de confiabilidade.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="CiExperiment"></a>CiExperiment

```ts signature
export interface CiExperiment {
  id: string;
  projectId: string;
  pipeline: string;
  metric: CiMetric;
  hypothesis: string;
  baseline: CiSample[];
  candidate: CiSample[] | null;
  /** The one change under test. */
  commit: string | null;
  verdict: CiExperimentVerdict | null;
  revertRunId: string | null;
  openedBy: string;
  openedAt: string;
  closedAt: string | null;
}
```

Experimento guardado, com a medição inicial, a final e o veredito.

**Learn:** [Experimento de CI](../../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="SkillUsage"></a>SkillUsage

```ts signature
export interface SkillUsage {
  projectId: string;
  id: string;
  version: string;
  checksum: string;
  runs: number;
  succeeded: number;
  accepted: number;
  lastUsedAt: string;
}
```

Runs, sucessos e aceites de uma versão de skill.

**Learn:** [Skill](../../learn/context-and-recovery.md#skill)
