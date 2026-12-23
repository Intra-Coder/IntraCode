# Experimentos de CI

Medição de pipelines e veredito sobre uma mudança. A decisão está no [ADR 0090](../../adr/0090-experimento-de-ci.md).

## <a id="CI_METRICS"></a>CI_METRICS

```ts signature
export declare const CI_METRICS: readonly ["wallSeconds", "runnerSeconds", "queueSeconds", "setupSeconds"];
```

Métricas que um experimento pode otimizar.

**Learn:** [Experimento de CI](../../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="CiMetric"></a>CiMetric

```ts signature
export type CiMetric = (typeof CI_METRICS)[number];
```

Uma das métricas de `CI_METRICS`.

**Learn:** [Experimento de CI](../../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="CiSample"></a>CiSample

```ts signature
export interface CiSample {
  id: string;
  commit: string;
  startedAt: string;
  conclusion: "success" | "failure" | "cancelled";
  /** From the start of the first check to the end of the last one. */
  wallSeconds: number;
  /** Sum of every check: what the machines were busy for. */
  runnerSeconds: number;
  queueSeconds: number | null;
  setupSeconds: number | null;
  cacheHit: boolean | null;
  /** Checks that ran, with how long each took. */
  checks: Record<string, number>;
  tests: number | null;
}
```

Medição de uma execução da pipeline. `null` é o que a fonte não informou.

**Learn:** [Experimento de CI](../../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="CiReport"></a>CiReport

```ts signature
export interface CiReport {
  samples: number;
  /** Median of the successful executions; a failed one ends early. */
  median: Record<CiMetric, number | null>;
  cancelledRate: number | null;
  failureRate: number | null;
  /** Commits that failed and passed without a change, of those that ran. */
  flakyRate: number | null;
  cacheHitRate: number | null;
  slowestChecks: { name: string; medianSeconds: number }[];
}
```

Resumo de um conjunto de execuções, com medianas das que tiveram sucesso.

**Learn:** [Experimento de CI](../../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="CI_MINIMUM_SAMPLES"></a>CI_MINIMUM_SAMPLES

```ts signature
export declare const CI_MINIMUM_SAMPLES: 5;
```

Execuções com sucesso exigidas de cada lado da comparação.

**Learn:** [Experimento de CI](../../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="summarizeCi"></a>summarizeCi

```ts signature
export declare function summarizeCi(samples: readonly CiSample[]): CiReport;
```

Resume execuções em tempos, falhas, instabilidade, cancelamentos e cache.

**Learn:** [Experimento de CI](../../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="ciSamplesProblem"></a>ciSamplesProblem

```ts signature
export declare function ciSamplesProblem(
  samples: readonly CiSample[],
  metric: CiMetric,
): string | null;
```

Diz por que as medições não bastam para decidir, ou `null`.

**Learn:** [Experimento de CI](../../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="CiExperimentVerdict"></a>CiExperimentVerdict

```ts signature
export interface CiExperimentVerdict {
  verdict: "accepted" | "rejected";
  /** Relative change of the metric; negative is faster. */
  change: number;
  reasons: string[];
  baseline: CiReport;
  candidate: CiReport;
}
```

Resultado da comparação, com os motivos de uma recusa.

**Learn:** [Experimento de CI](../../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="evaluateCiExperiment"></a>evaluateCiExperiment

```ts signature
export declare function evaluateCiExperiment(input: {
  metric: CiMetric;
  baseline: readonly CiSample[];
  candidate: readonly CiSample[];
}): CiExperimentVerdict;
```

Compara duas medições e aceita só a mudança mais rápida que mantém checks, testes e custo.

**Learn:** [Experimento de CI](../../learn/cost-and-metrics.md#experimento-de-ci)

## <a id="parseCiSamples"></a>parseCiSamples

```ts signature
export declare function parseCiSamples(
  raw: unknown,
): { ok: true; samples: CiSample[] } | { ok: false; error: string };
```

Valida medições que vieram de fora, como um arquivo.

**Learn:** [Experimento de CI](../../learn/cost-and-metrics.md#experimento-de-ci)
