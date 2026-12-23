# Formatação e projeção

## <a id="CLASSIFICATION_DIMENSION_LABELS"></a>CLASSIFICATION_DIMENSION_LABELS

```ts signature
export declare const CLASSIFICATION_DIMENSION_LABELS: Record<"complexity" | "scope" | "risk" | "ambiguity" | "specialization" | "context" | "tools" | "resources" | "verifiability" | "reversibility", string>;
```

Rótulos em português das dimensões de classificação do Classificador: `complexity`, `scope`, `risk`, `ambiguity`, `specialization`, `context`, `tools`, `resources`, `verifiability` e `reversibility`.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="formatClassificationLines"></a>formatClassificationLines

```ts signature
export declare function formatClassificationLines(classification: TicketClassification | null | undefined): string[];
```

Formata uma classificação de ticket em linhas: fonte (determinística ou modelo de decisão ativo), tier, esforço, cada dimensão com nível e motivos, e a recomendação. Retorna um array de linhas, vazio quando `classification` é nulo ou indefinido; não lança erros.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="formatBytes"></a>formatBytes

```ts signature
export declare function formatBytes(bytes: number | undefined | null): string;
```

Formata um valor em bytes como `B`, `KiB` ou `MiB`, com uma casa decimal para KiB e MiB. Trata `null` e `undefined` como zero. Retorna a string formatada; não lança erros.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="formatAge"></a>formatAge

```ts signature
export declare function formatAge(seconds: number | null | undefined): string;
```

Formata uma idade em segundos como `s`, `m` ou `h`, arredondando para baixo. Retorna `—` para `null` ou `undefined`; não lança erros.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="formatPendingCounts"></a>formatPendingCounts

```ts signature
export declare function formatPendingCounts(summary: Pick<
    PendingResourceSummary,
    | "totalCount"
    | "ownedCount"
    | "unknownCount"
    | "approximateBytes"
    | "oldestAgeSeconds"
  >): string;
```

Formata os totais de um resumo de pendências: total, próprios, desconhecidos, bytes aproximados e idade mais antiga. Retorna uma linha de texto; não lança erros.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="formatKindSummaryLine"></a>formatKindSummaryLine

```ts signature
export declare function formatKindSummaryLine(kind: ResourceKindSummary): string;
```

Formata uma linha de resumo para um tipo de recurso pendente: contagem, próprios, desconhecidos, bytes aproximados e idade mais antiga. Retorna a linha de texto; não lança erros.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="formatCacheBudgetLine"></a>formatCacheBudgetLine

```ts signature
export declare function formatCacheBudgetLine(budget: Pick<
    PendingCacheBudgetSummary,
    "totalBytes" | "budgetBytes" | "excessBytes" | "excessCount" | "overBudget"
  >): string;
```

Formata uma linha de Orçamento de cache com total, orçamento e, quando excedido, bytes e contagem excedentes; caso contrário, indica que está dentro do orçamento. Retorna a linha de texto; não lança erros.

**Learn:** [Orçamento de cache](../../learn/context-and-recovery.md#orcamento-de-cache)

## <a id="formatPendingSummaryLines"></a>formatPendingSummaryLines

```ts signature
export declare function formatPendingSummaryLines(summary: PendingResourceSummary): string[];
```

Monta as linhas de texto do resumo de pendências: totais, linhas por tipo e, quando presente, a linha do Orçamento de cache. Ignora entradas de `byKind` que não sejam objetos. Retorna o array de linhas; não lança erros.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="formatDurationMs"></a>formatDurationMs

```ts signature
export declare function formatDurationMs(value: number | null | undefined): string;
```

Formata uma duração em milissegundos como `ms`, `s`, `m s` ou `h m`. Arredonda o valor em milissegundos com `Math.round`; em segundos, usa uma casa decimal (`toFixed(1)` seguido de `Number`); nos componentes de minutos e horas, arredonda para baixo. Retorna `—` para valores ausentes ou não finitos e a string formatada nos demais casos; não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="formatMetricRatio"></a>formatMetricRatio

```ts signature
export declare function formatMetricRatio(value: number | null | undefined): string;
```

Formata uma razão como percentual com até uma casa decimal. Retorna `—` para valores ausentes ou não finitos e o percentual formatado nos demais casos; não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="formatMetricNumber"></a>formatMetricNumber

```ts signature
export declare function formatMetricNumber(value: number | null | undefined): string;
```

Formata um número com até duas casas decimais, removendo zeros finais. Retorna `—` para valores ausentes ou não finitos e o número formatado nos demais casos; não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="formatDeliveryFlowMetricLine"></a>formatDeliveryFlowMetricLine

```ts signature
export declare function formatDeliveryFlowMetricLine(result: Pick<DeliveryFlowMetricsResult, "summary" | "definition">): string;
```

Formata uma linha resumida das Métricas de entrega e fluxo com id e versão da definição: entregas aceitas, tempo até integração, aprovação na primeira revisão, Runs por entrega aceita e tempo em revisão e integração. Retorna a linha de texto; não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="formatDeliveryFlowMetricsLines"></a>formatDeliveryFlowMetricsLines

```ts signature
export declare function formatDeliveryFlowMetricsLines(result: DeliveryFlowMetricsResult): string[];
```

Formata as Métricas de entrega e fluxo em várias linhas: cabeçalho com definição, hash e escopo, totais e detalhamento por projeto, Missão e Run. Retorna o array de linhas; não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="formatReliabilityMetricLine"></a>formatReliabilityMetricLine

```ts signature
export declare function formatReliabilityMetricLine(result: Pick<ReliabilityMetricsResult, "summary" | "definition">): string;
```

Formata uma linha resumida das Métricas de regressões e incidentes de infraestrutura com id e versão da definição: regressões funcionais, incidentes de infraestrutura e outras falhas. Retorna a linha de texto; não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="formatReliabilityMetricsLines"></a>formatReliabilityMetricsLines

```ts signature
export declare function formatReliabilityMetricsLines(result: ReliabilityMetricsResult): string[];
```

Formata as Métricas de regressões e incidentes de infraestrutura em várias linhas: cabeçalho, totais, categorias de falha e detalhamento por projeto, Missão e Run, incluindo categoria e causa da falha. Retorna o array de linhas; não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="formatCostPerAcceptedDeliveryMetricLine"></a>formatCostPerAcceptedDeliveryMetricLine

```ts signature
export declare function formatCostPerAcceptedDeliveryMetricLine(result: Pick<
    CostPerAcceptedDeliveryMetricsResult,
    "summary" | "definition"
  >): string;
```

Formata uma linha resumida do Custo por Entrega aceita com id e versão da definição: custo total, entregas aceitas, custo por entrega aceita e Runs sem entrega aceita. Valores ausentes ou não finitos aparecem como `$—`. Retorna a linha de texto; não lança erros.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="formatCostPerAcceptedDeliveryMetricsLines"></a>formatCostPerAcceptedDeliveryMetricsLines

```ts signature
export declare function formatCostPerAcceptedDeliveryMetricsLines(result: CostPerAcceptedDeliveryMetricsResult): string[];
```

Formata o Custo por Entrega aceita em várias linhas: cabeçalho com definição, hash e escopo; total registrado; custo por entrega aceita; e detalhamento por projeto, Missão e Run. Retorna o array de linhas; não lança erros.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="RunnerSignalDisplayInput"></a>RunnerSignalDisplayInput

```ts signature
export interface RunnerSignalDisplayInput {
  cpuUsagePercent?: unknown;
  memoryPressure?: unknown;
  swapUsedMb?: unknown;
  swapTotalMb?: unknown;
  diskTrendMbPerHour?: unknown;
  networkRxBytes?: unknown;
  networkTxBytes?: unknown;
  power?: unknown;
  temperatureCelsius?: unknown;
  dependencies?: unknown;
  activeProcesses?: unknown;
  [key: string]: unknown;
}
```

Entrada flexível para formatação de sinais ampliados do Runner. Os campos conhecidos são opcionais e desconhecidos; valores ausentes ou malformados são omitidos por `formatRunnerSignals`.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="formatRunnerSignals"></a>formatRunnerSignals

```ts signature
export declare function formatRunnerSignals(metrics: RunnerSignalDisplayInput): string;
```

Formata os sinais ampliados do Runner em uma linha compacta: uso de CPU, pressão de memória, swap, tendência de disco, rede, energia, temperatura, dependências e processos ativos. Valores ausentes ou malformados são omitidos em vez de fabricados. Retorna a linha de texto, ou `nenhum sinal ampliado reportado` quando nada é apresentado; não lança erros.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="RunContextProjectionRun"></a>RunContextProjectionRun

```ts signature
export interface RunContextProjectionRun {
  status: RunStatus;
  result: Record<string, unknown> | null;
}
```

Fatos mínimos de um Run usados para derivar as seções de entrega e Limpeza do Contexto do Run: status e resultado persistido.

**Learn:** [Contexto finalizado](../../learn/context-and-recovery.md#contexto-finalizado)

## <a id="deriveRunContextDelivery"></a>deriveRunContextDelivery

```ts signature
export declare function deriveRunContextDelivery(run: RunContextProjectionRun, verifiedArtifacts: readonly RunContextArtifact[]): RunContextDelivery;
```

Deriva a seção `delivery` do Contexto do Run a partir do status do Run, do resultado persistido (`result.delivery`) e dos artefatos verificados. Usa `delivery.state` quando é um estado válido; caso contrário, Run ativo vira `pending`, bloqueado vira `blocked`, falho, cancelado ou expirado vira `failed`, e Run bem-sucedido vira `persisted` se houver artefatos `report` e `run-summary`, ou `incomplete` caso contrário. Quando o estado é inferido como `persisted` por Run bem-sucedido sem prova, cria uma prova padrão de artefato persistido sem alterações. Retorna `RunContextDelivery` com o estado, a prova e `requiredArtifacts` preenchido com os artefatos obrigatórios padrão; não lança erros.

**Learn:** [Contexto finalizado](../../learn/context-and-recovery.md#contexto-finalizado)

## <a id="deriveRunContextCleanup"></a>deriveRunContextCleanup

```ts signature
export declare function deriveRunContextCleanup(run: RunContextProjectionRun): RunContextCleanup;
```

Deriva a seção `cleanup` do Contexto do Run a partir do resultado persistido (`result.cleanup`). Sem dados de Limpeza, retorna estado `pending` para Run ativo ou `unknown` para os demais. Com dados, define `cleaned` quando a worktree foi removida, `deferred` quando `allowed` é falso, `blocked` quando há motivos e `unknown` caso contrário, copiando motivos, listas de recursos e referências. Retorna `RunContextCleanup`; não lança erros.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)
