# Modelo de custo

Origem do valor de cada tentativa, catálogo de preços e relatório. A decisão está no [ADR 0086](../../adr/0086-modelo-de-custo.md).

## <a id="AttemptCost"></a>AttemptCost

```ts signature
export interface AttemptCost {
  basis: CostBasis;
  /** Money spent. Null when unknown, never zero by default. */
  expenseUsd: number | null;
  /** What the same tokens cost at API prices. Informative, never an expense. */
  equivalentApiUsd: number | null;
  /** What one more attempt like this would add to the bill. */
  marginalUsd: number | null;
  /** The catalogue line the figure depends on. */
  priceId: string | null;
}
```

Custo de uma tentativa, com a origem do valor.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="COST_BASES"></a>COST_BASES

```ts signature
export declare const COST_BASES: readonly ["actual", "estimated", "allocated", "unknown"];
```

Origens possíveis do valor de uma tentativa.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="COST_DIMENSIONS"></a>COST_DIMENSIONS

```ts signature
export declare const COST_DIMENSIONS: readonly ["project", "mission", "task", "model", "runner", "day"];
```

Agrupamentos aceitos no relatório de custo.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="CostAttempt"></a>CostAttempt

```ts signature
export interface CostAttempt {
  runId: string;
  attempt: number;
  provider: string;
  model: string;
  tokens: AttemptUsageTokens;
  /** What the Harness reported; null when it reported nothing. */
  reportedUsd: number | null;
  reportedAt: string;
}
```

Dados de uma tentativa usados para calcular o custo.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="CostBasis"></a>CostBasis

```ts signature
export type CostBasis = (typeof COST_BASES)[number];
```

Origem do valor: real, estimado, rateado ou desconhecido.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="CostDimension"></a>CostDimension

```ts signature
export type CostDimension = (typeof COST_DIMENSIONS)[number];
```

Agrupamento do relatório de custo.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="CostReport"></a>CostReport

```ts signature
export interface CostReport {
  by: CostDimension;
  filter: CostReportFilter;
  summary: CostSummary;
  groups: ({ key: string } & CostSummary)[];
  /** The most expensive attempts, for drill-down. */
  attempts: CostReportAttempt[];
}
```

Relatório de custo com total, grupos e tentativas mais caras.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="CostReportAttempt"></a>CostReportAttempt

```ts signature
export interface CostReportAttempt extends AttemptCost {
  runId: string;
  attempt: number;
  projectId: string;
  missionId: string | null;
  task: string;
  model: string;
  runnerId: string;
  outcome: string;
  durationMs: number;
  tokens: AttemptUsageTokens;
  reportedAt: string;
}
```

Tentativa listada no relatório de custo.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="CostReportFilter"></a>CostReportFilter

```ts signature
export interface CostReportFilter {
  projectId?: string;
  missionId?: string;
  task?: string;
  runnerId?: string;
  /** Model as `provider/model#effort`. */
  model?: string;
  /** Period of creation of the Runs, not of each attempt. */
  from?: string;
  to?: string;
}
```

Filtros do relatório; o período usa a criação do Run.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="CostSummary"></a>CostSummary

```ts signature
export interface CostSummary {
  runs: number;
  attempts: number;
  acceptedDeliveries: number;
  /** Known money spent, split by how it is known. */
  actualUsd: number;
  estimatedUsd: number;
  allocatedUsd: number;
  expenseUsd: number;
  equivalentApiUsd: number;
  marginalUsd: number;
  /** Attempts whose expense is unknown, so `expenseUsd` is a lower bound. */
  unknownAttempts: number;
  costPerAcceptedDeliveryUsd: number | null;
  tokens: AttemptUsageTokens;
}
```

Totais de despesa, valores informativos e tokens.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="PriceEntry"></a>PriceEntry

```ts signature
export type PriceEntry = {
  id: string;
  provider: string;
  source: string;
  effectiveFrom: string;
} & (
  | { kind: "rate"; model: string; rates: TokenRates }
  | { kind: "plan"; monthlyUsd: number }
);
```

Linha do catálogo de preços: preço de modelo ou assinatura.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="PriceEntryInput"></a>PriceEntryInput

```ts signature
export type PriceEntryInput = PriceEntry extends infer Entry
  ? Entry extends PriceEntry
    ? Omit<Entry, "id">
    : never
  : never;
```

Linha do catálogo ainda sem identificador.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="PriceEntryValidation"></a>PriceEntryValidation

```ts signature
export type PriceEntryValidation =
  { ok: true; value: PriceEntryInput } | { ok: false; error: string };
```

Resultado da validação de uma linha do catálogo.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="TokenRates"></a>TokenRates

```ts signature
export interface TokenRates {
  input: number;
  output: number;
  cachedInput: number;
  cacheWrite: number;
}
```

Preços em US$ por milhão de tokens.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="costAttempts"></a>costAttempts

```ts signature
export declare function costAttempts(
  attempts: readonly CostAttempt[],
  prices: readonly PriceEntry[],
  now: Date,
): AttemptCost[];
```

Calcula o custo de cada tentativa. Recebe todas as tentativas do período, porque a assinatura é dividida entre elas.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="priceTokens"></a>priceTokens

```ts signature
export declare const priceTokens: (tokens: AttemptUsageTokens, rates: TokenRates) => number;
```

Multiplica cada contador de tokens pelo seu preço, uma única vez.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="summarizeCosts"></a>summarizeCosts

```ts signature
export declare function summarizeCosts(
  runs: readonly { id: string; accepted: boolean }[],
  attempts: readonly { tokens: AttemptUsageTokens; cost: AttemptCost }[],
): CostSummary;
```

Soma tentativas e calcula o custo por Entrega aceita.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)

## <a id="validatePriceEntry"></a>validatePriceEntry

```ts signature
export declare function validatePriceEntry(raw: unknown): PriceEntryValidation;
```

Valida uma linha do catálogo antes de gravar.

**Learn:** [Origem do custo](../../learn/cost-and-metrics.md#origem-do-custo)
