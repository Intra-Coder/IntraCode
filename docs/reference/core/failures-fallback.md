# Falhas e taxonomia de Fallback

## <a id="FAILURE_CATEGORIES"></a>FAILURE_CATEGORIES

```ts signature
export declare const FAILURE_CATEGORIES: readonly ["environment", "quota", "harness", "authorization", "functional"];
```

Lista fechada das cinco categorias de falha usadas pela classificação de Run: `environment`, `quota`, `harness`, `authorization` e `functional`.

**Learn:** [Falha de ambiente](../../learn/decisions.md#falha-de-ambiente)

## <a id="FAILURE_CAUSES"></a>FAILURE_CAUSES

```ts signature
export declare const FAILURE_CAUSES: readonly ["resource-pressure", "host-loss", "heartbeat-loss", "network", "runner-saturated", "shared-resource", "quota", "harness", "timeout", "context", "authorization", "policy", "verification", "functional"];
```

Lista fechada das causas de falha reconhecidas: ambiente (`resource-pressure`, `host-loss`, `heartbeat-loss`, `network`, `runner-saturated`, `shared-resource`), Cota, Harness (`harness`, `timeout`, `context`), autorização (`authorization`, `policy`) e funcionais (`verification`, `functional`).

**Learn:** [Falha de ambiente](../../learn/decisions.md#falha-de-ambiente)

## <a id="FailureCategory"></a>FailureCategory

```ts signature
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];
```

União literal dos valores de `FAILURE_CATEGORIES`.

**Learn:** [Falha de ambiente](../../learn/decisions.md#falha-de-ambiente)

## <a id="FailureCause"></a>FailureCause

```ts signature
export type FailureCause = (typeof FAILURE_CAUSES)[number];
```

União literal das causas de falha válidas em `FAILURE_CAUSES`.

**Learn:** [Falha funcional](../../learn/decisions.md#falha-funcional)

## <a id="FailureFallbackDimension"></a>FailureFallbackDimension

```ts signature
export type FailureFallbackDimension =
  | "runner"
  | "provider"
  | "model"
  | "harness"
  | "none";
```

Dimensão de Fallback sugerida para uma falha: `runner`, `provider`, `model`, `harness` ou `none`.

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="FailureEvidence"></a>FailureEvidence

```ts signature
export interface FailureEvidence {
  source: FailureEvidenceSource;
  type: string;
  value: string;
  at?: string;
}
```

Evidência determinística que sustenta a classificação de uma falha: fonte, tipo, valor e instante opcional.

**Learn:** [Falha de ambiente](../../learn/decisions.md#falha-de-ambiente)

## <a id="FailureFallback"></a>FailureFallback

```ts signature
export interface FailureFallback {
  dimension: FailureFallbackDimension;
  reason: string;
}
```

Fallback sugerido para a falha, com a dimensão a trocar e o motivo determinístico.

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="RunFailureClassification"></a>RunFailureClassification

```ts signature
export interface RunFailureClassification {
  category: FailureCategory;
  cause: FailureCause;
  functionalRegression: boolean;
  retryable: boolean;
  fallback: FailureFallback | null;
  fallbackTaxonomy: FallbackClassification;
  evidence: FailureEvidence[];
  classifiedAt: string;
}
```

Resultado da classificação de falha de um Run: categoria, causa, indicador de regressão funcional, se admite retry, Fallback sugerido, classificação na Taxonomia de Fallback, evidências e instante da classificação.

**Learn:** [Falha funcional](../../learn/decisions.md#falha-funcional)

## <a id="FailureEventFact"></a>FailureEventFact

```ts signature
export interface FailureEventFact {
  type: string;
  data?: Record<string, unknown> | null;
  createdAt?: string | null;
}
```

Fato de evento persistido do Run usado como entrada da classificação de falha.

**Learn:** [Falha de ambiente](../../learn/decisions.md#falha-de-ambiente)

## <a id="CapacityStageFact"></a>CapacityStageFact

```ts signature
export interface CapacityStageFact {
  stage: CapacityStage;
  at?: string | null;
  reasons?: readonly string[];
}
```

Fato de Estágio de capacidade usado para reconhecer pressão de recurso na classificação de falha.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="FailureVerificationFact"></a>FailureVerificationFact

```ts signature
export interface FailureVerificationFact {
  deliveryVerified?: boolean | null;
  artifactsVerified?: boolean | null;
  checksPassed?: boolean | null;
  checksFailed?: number;
}
```

Fatos de verificação determinística (entrega, artefatos e checks) usados para reconhecer falha funcional por verificação.

**Learn:** [Falha funcional](../../learn/decisions.md#falha-funcional)

## <a id="ClassifyRunFailureInput"></a>ClassifyRunFailureInput

```ts signature
export interface ClassifyRunFailureInput {
  status: RunStatus;
  reason?: unknown;
  result?: Record<string, unknown> | null;
  events?: readonly FailureEventFact[] | null;
  runnerStage?: CapacityStage | null;
  capacityStages?: readonly CapacityStageFact[] | null;
  heartbeatLost?: boolean;
  hostLost?: boolean;
  verification?: FailureVerificationFact | null;
  error?: unknown;
  now?: Date | string;
}
```

Entrada de `classifyRunFailure`: status do Run, motivo e resultado persistido, eventos, estágio de capacidade, sinais de perda de host ou heartbeat, fatos de verificação e instante de referência. O texto livre em `error` é aceito por compatibilidade e nunca usado como evidência.

**Learn:** [Falha de ambiente](../../learn/decisions.md#falha-de-ambiente)

## <a id="FailureMetrics"></a>FailureMetrics

```ts signature
export interface FailureMetrics {
  total: number;
  byCategory: Record<FailureCategory, number>;
  byCause: Record<string, number>;
  environmentFailures: number;
  functionalRegressions: number;
  retryable: number;
}
```

Agregado de classificações de falha: total, contagens por categoria e causa, total de falhas de ambiente, regressões funcionais e falhas retryáveis.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="classifyRunFailure"></a>classifyRunFailure

```ts signature
export declare function classifyRunFailure(input: ClassifyRunFailureInput): RunFailureClassification;
```

Classifica deterministicamente a falha de um Run usando apenas fatos estruturados. Considera estágios de capacidade em `pressure`, `critical`, `emergency` ou `recovery` em `capacityStages`, eventos de capacidade, recurso, host, modelo, autorização, contexto e verificação, além dos motivos de status e dos indicadores de perda de host e heartbeat. A precedência é autorização, política, causas de ambiente (`host-loss`, `heartbeat-loss`, `resource-pressure`, `runner-saturated`, `shared-resource`, `network`), Cota, Harness, contexto, timeout, verificação e, por padrão, funcional. Retorna a categoria, a causa, se há regressão funcional, se o retry é recomendado, o Fallback legado e a classificação na Taxonomia de Fallback. Texto livre não é usado como evidência; não lança erros.

**Learn:** [Falha de ambiente](../../learn/decisions.md#falha-de-ambiente)

## <a id="failureClassificationFromResult"></a>failureClassificationFromResult

```ts signature
export declare function failureClassificationFromResult(result: unknown): RunFailureClassification | null;
```

Lê `result.failure` de um resultado persistido e valida sua forma. Retorna `null` quando o resultado ou o campo `failure` está ausente ou inválido. Quando uma classificação antiga não traz `fallbackTaxonomy`, deriva a classificação da taxonomia a partir da causa; quando traz, valida com `fallbackClassificationFromValue`. Não lança erros.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="summarizeFailureMetrics"></a>summarizeFailureMetrics

```ts signature
export declare function summarizeFailureMetrics(entries: readonly Pick<RunFailureClassification, "category" | "cause" | "retryable">[]): FailureMetrics;
```

Soma classificações de falha em `FailureMetrics`. Ignora entradas com categoria desconhecida, inicializa todas as categorias em zero e conta total, categoria, causa e retryáveis. Não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="formatFailureMetrics"></a>formatFailureMetrics

```ts signature
export declare function formatFailureMetrics(metrics: FailureMetrics): string;
```

Formata métricas de falha em uma linha em português com total, contagens por categoria, regressões funcionais e retryáveis. Não lança erros.

**Learn:** [Métricas de entrega e confiabilidade](../../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade)

## <a id="formatFailureClassification"></a>formatFailureClassification

```ts signature
export declare function formatFailureClassification(failure: RunFailureClassification): string;
```

Formata uma classificação de falha em uma linha: categoria, causa, indicação de retry, dimensão de Fallback ou `sem fallback` e indicação de regressão funcional. Não lança erros.

**Learn:** [Falha funcional](../../learn/decisions.md#falha-funcional)

## <a id="FALLBACK_TAXONOMY_VERSION"></a>FALLBACK_TAXONOMY_VERSION

```ts signature
export declare const FALLBACK_TAXONOMY_VERSION: 1;
```

Versão pública da Taxonomia de Fallback. O valor atual é `1`.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FALLBACK_CAUSES"></a>FALLBACK_CAUSES

```ts signature
export declare const FALLBACK_CAUSES: readonly ["quota-exhausted", "model-unavailable", "temporary-limit", "api-failure", "runner-saturation", "harness-failure", "insufficient-context", "inadequate-result", "invalid-authorization"];
```

Lista fechada e ordenada das nove causas determinísticas da Taxonomia de Fallback.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackCause"></a>FallbackCause

```ts signature
export type FallbackCause = (typeof FALLBACK_CAUSES)[number];
```

União literal das nove causas de Fallback.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FALLBACK_DIMENSIONS"></a>FALLBACK_DIMENSIONS

```ts signature
export declare const FALLBACK_DIMENSIONS: readonly ["model", "provider", "effort", "runner", "harness"];
```

Dimensões que um Fallback pode trocar: `model`, `provider`, `effort`, `runner` e `harness`.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackDimension"></a>FallbackDimension

```ts signature
export type FallbackDimension = (typeof FALLBACK_DIMENSIONS)[number];
```

União literal das dimensões de Fallback.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FALLBACK_RESTRICTIONS"></a>FALLBACK_RESTRICTIONS

```ts signature
export declare const FALLBACK_RESTRICTIONS: readonly ["policy", "quality", "permissions", "privacy", "budget"];
```

Restrições que nenhum Fallback pode contornar: `policy`, `quality`, `permissions`, `privacy` e `budget`.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackRestriction"></a>FallbackRestriction

```ts signature
export type FallbackRestriction = (typeof FALLBACK_RESTRICTIONS)[number];
```

União literal das restrições de Fallback.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackCauseDefinition"></a>FallbackCauseDefinition

```ts signature
export interface FallbackCauseDefinition {
  cause: FallbackCause;
  description: string;
  dimensions: readonly FallbackDimension[];
  restrictions: readonly FallbackRestriction[];
  fallbackAllowed: boolean;
}
```

Definição de uma causa na Taxonomia de Fallback: descrição, dimensões que podem ser trocadas, restrições não contornáveis e indicador de se o Fallback é permitido.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackTaxonomy"></a>FallbackTaxonomy

```ts signature
export interface FallbackTaxonomy {
  version: number;
  causes: readonly FallbackCauseDefinition[];
}
```

Taxonomia de Fallback versionada com a lista de definições de causa.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FALLBACK_TAXONOMY"></a>FALLBACK_TAXONOMY

```ts signature
export declare const FALLBACK_TAXONOMY: FallbackTaxonomy;
```

Catálogo congelado e versionado da Taxonomia de Fallback com as nove causas, dimensões e restrições. `invalid-authorization` não permite Fallback e não declara dimensões; as demais causas declaram todas as restrições não contornáveis.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="isFallbackCause"></a>isFallbackCause

```ts signature
export declare function isFallbackCause(value: unknown): value is FallbackCause;
```

Guarda de tipo que reconhece uma causa válida da Taxonomia de Fallback.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="isFallbackDimension"></a>isFallbackDimension

```ts signature
export declare function isFallbackDimension(value: unknown): value is FallbackDimension;
```

Guarda de tipo que reconhece uma dimensão válida de Fallback.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="isFallbackRestriction"></a>isFallbackRestriction

```ts signature
export declare function isFallbackRestriction(value: unknown): value is FallbackRestriction;
```

Guarda de tipo que reconhece uma restrição válida de Fallback.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="getFallbackCauseDefinition"></a>getFallbackCauseDefinition

```ts signature
export declare function getFallbackCauseDefinition(cause: unknown): FallbackCauseDefinition | null;
```

Retorna a definição da causa na `FALLBACK_TAXONOMY`, ou `null` quando o valor não é uma causa válida.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="validateFallbackTaxonomy"></a>validateFallbackTaxonomy

```ts signature
export declare function validateFallbackTaxonomy(taxonomy?: unknown): string[];
```

Valida uma taxonomia candidata, usando `FALLBACK_TAXONOMY` por padrão. Verifica versão inteira positiva, causas conhecidas sem duplicatas, presença das nove causas, dimensões válidas, todas as restrições declaradas e `invalid-authorization` sem dimensões e com `fallbackAllowed: false`. Retorna a lista de erros, vazia quando a taxonomia é válida; não lança erros.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FALLBACK_EVIDENCE_SOURCES"></a>FALLBACK_EVIDENCE_SOURCES

```ts signature
export declare const FALLBACK_EVIDENCE_SOURCES: readonly ["harness", "environment", "model-event", "run-status", "context", "verification", "authorization-event", "capacity-stage", "run-event"];
```

Fontes permitidas de evidência na classificação de Fallback.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackEvidenceSource"></a>FallbackEvidenceSource

```ts signature
export type FallbackEvidenceSource = (typeof FALLBACK_EVIDENCE_SOURCES)[number];
```

União literal das fontes de evidência de Fallback.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FALLBACK_EVIDENCE_CODES"></a>FALLBACK_EVIDENCE_CODES

```ts signature
export declare const FALLBACK_EVIDENCE_CODES: readonly ["permission-denied", "authorization-refused", "quota-exhausted", "model-not-found", "rate-limit", "api-failure", "capacity-denied", "resource-pressure", "host-loss", "heartbeat-loss", "shared-resource-conflict", "timeout", "harness-error", "context-limit", "packaging-failed", "verification-failed", "result-inadequate"];
```

Códigos canônicos de evidência que a classificação de Fallback mapeia para as causas da taxonomia.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackEvidenceCode"></a>FallbackEvidenceCode

```ts signature
export type FallbackEvidenceCode = (typeof FALLBACK_EVIDENCE_CODES)[number];
```

União literal dos códigos canônicos de evidência de Fallback.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackEvidenceFact"></a>FallbackEvidenceFact

```ts signature
export interface FallbackEvidenceFact {
  source: string;
  code: string;
  status?: number | null;
  state?: string | null;
  at?: string | null;
}
```

Fato bruto de evidência aceito na classificação de Fallback. `source` e `code` são normalizados e apenas valores conhecidos são aceitos; `status` aceita inteiro HTTP entre 100 e 599; `state` aceita apenas estados seguros conhecidos; `at` exige prefixo ISO e até 64 caracteres. Fatos inválidos são descartados.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackEvidenceSummary"></a>FallbackEvidenceSummary

```ts signature
export interface FallbackEvidenceSummary {
  source: FallbackEvidenceSource;
  code: FallbackEvidenceCode;
  status?: number;
  state?: string;
  at?: string;
}
```

Evidência sanitizada e normalizada que integra uma classificação de Fallback: fonte, código, status HTTP, estado e instante, todos opcionais exceto fonte e código.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackClassification"></a>FallbackClassification

```ts signature
export interface FallbackClassification {
  taxonomyVersion: number;
  cause: FallbackCause;
  fallbackAllowed: boolean;
  allowedDimensions: FallbackDimension[];
  restrictions: FallbackRestriction[];
  evidence: FallbackEvidenceSummary[];
  evidenceSummary: string;
  classifiedAt: string;
}
```

Classificação determinística na Taxonomia de Fallback: versão, causa, se o Fallback é permitido, dimensões permitidas, restrições não contornáveis, evidências normalizadas, resumo e instante da classificação.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="HarnessErrorReport"></a>HarnessErrorReport

```ts signature
export interface HarnessErrorReport {
  code?: string | null;
  status?: number | null;
  statusCode?: number | null;
  state?: string | null;
  name?: string | null;
}
```

Relato estruturado de erro do Harness usado como fato de classificação de Fallback: código, status ou statusCode, estado e nome.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="HarnessFailureReport"></a>HarnessFailureReport

```ts signature
export interface HarnessFailureReport {
  exitCode?: number | null;
  timedOut?: boolean | null;
  signal?: string | null;
  finishReason?: string | null;
  errorEvents?: readonly HarnessErrorReport[] | null;
  stderr?: unknown;
  output?: unknown;
  error?: unknown;
}
```

Relato estruturado de falha do Harness: código de saída, timeout, sinal, motivo de término e eventos de erro. Os campos de texto livre `stderr`, `output` e `error` existem por compatibilidade e nunca são usados como evidência.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackEnvironmentFacts"></a>FallbackEnvironmentFacts

```ts signature
export interface FallbackEnvironmentFacts {
  stage?: string | null;
  capacityDenied?: boolean | null;
  runnerSaturated?: boolean | null;
  sharedResourceConflict?: boolean | null;
  hostLost?: boolean | null;
  heartbeatLost?: boolean | null;
}
```

Fatos de ambiente aceitos na classificação de Fallback: estágio de capacidade, capacidade negada, Runner saturado, conflito de recurso compartilhado, perda de host e perda de heartbeat.

**Learn:** [Falha de ambiente](../../learn/decisions.md#falha-de-ambiente)

## <a id="FallbackModelFailureFacts"></a>FallbackModelFailureFacts

```ts signature
export interface FallbackModelFailureFacts {
  model?: string | null;
  reason?: string | null;
  cause?: string | null;
  fallbackCause?: string | null;
  code?: string | null;
  status?: number | null;
  state?: string | null;
  evidence?: readonly unknown[] | null;
  evidenceSummary?: unknown;
  fallbackEvidence?: readonly unknown[] | null;
  error?: unknown;
  message?: unknown;
}
```

Fatos de falha de modelo ou provedor aceitos na classificação de Fallback: modelo, razão, causa, código, status, estado e evidências aninhadas. Os campos de texto livre `error` e `message` existem por compatibilidade e nunca são usados como evidência.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="FallbackVerificationFacts"></a>FallbackVerificationFacts

```ts signature
export interface FallbackVerificationFacts {
  deliveryVerified?: boolean | null;
  artifactsVerified?: boolean | null;
  checksPassed?: boolean | null;
  checksFailed?: number;
}
```

Fatos de verificação usados para classificar resultado inadequado: entrega e artefatos verificados, checks aprovados e contagem de checks falhos.

**Learn:** [Falha funcional](../../learn/decisions.md#falha-funcional)

## <a id="ClassifyFallbackCauseInput"></a>ClassifyFallbackCauseInput

```ts signature
export interface ClassifyFallbackCauseInput {
  evidence?: readonly FallbackEvidenceFact[] | null;
  harness?: HarnessFailureReport | null;
  environment?: FallbackEnvironmentFacts | null;
  modelFailure?: FallbackModelFailureFacts | null;
  contextReason?: string | null;
  verification?: FallbackVerificationFacts | null;
  authorizationRefused?: boolean;
  now?: Date | string;
  error?: unknown;
  agentText?: unknown;
  report?: unknown;
  result?: Record<string, unknown> | null;
}
```

Entrada de `classifyFallbackCause` com fatos estruturados de evidência, falha de Harness, ambiente, falha de modelo, contexto, verificação e recusa de autorização. Os campos `error`, `agentText`, `report` e `result` são aceitos por compatibilidade e não entram como evidência.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="classifyFallbackCause"></a>classifyFallbackCause

```ts signature
export declare function classifyFallbackCause(input: ClassifyFallbackCauseInput): FallbackClassification | null;
```

Classifica a causa de Fallback a partir de fatos estruturados, normalizando e descartando evidências inválidas. Seleciona a causa pela precedência fixa: `invalid-authorization`, `runner-saturation`, `api-failure`, `model-unavailable`, `quota-exhausted`, `temporary-limit`, `insufficient-context`, `harness-failure` e `inadequate-result`. Para a causa escolhida, retorna a versão da taxonomia, dimensões permitidas, restrições, evidências relevantes, resumo e instante; retorna `null` quando nenhuma evidência válida foi informada. Não lança erros.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="fallbackClassificationFromValue"></a>fallbackClassificationFromValue

```ts signature
export declare function fallbackClassificationFromValue(value: unknown): FallbackClassification | null;
```

Valida e reconstrói uma `FallbackClassification` persistida. Retorna `null` quando a versão da taxonomia difere da atual, a causa não é conhecida, ou dimensões, restrições, `fallbackAllowed`, evidências ou resumo não são coerentes com a taxonomia vigente. Não lança erros.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="fallbackClassificationForCause"></a>fallbackClassificationForCause

```ts signature
export declare function fallbackClassificationForCause(cause: FallbackCause, options?: {
  evidence?: readonly FallbackEvidenceFact[];
  now?: Date | string;
}): FallbackClassification;
```

Constrói uma classificação de Fallback para uma causa conhecida. Usa as evidências compatíveis fornecidas em `options.evidence`; sem evidências compatíveis, gera uma evidência padrão `run-status` com o código correspondente à causa. `options.now` define o instante da classificação e usa a data atual por padrão. Não lança erros.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="fallbackAuditFields"></a>fallbackAuditFields

```ts signature
export declare function fallbackAuditFields(classification: FallbackClassification): {
  fallbackCause: FallbackCause;
  taxonomyVersion: number;
  fallbackAllowed: boolean;
  allowedDimensions: FallbackDimension[];
  restrictions: FallbackRestriction[];
  evidenceSummary: string;
  fallbackEvidence: FallbackEvidenceSummary[];
};
```

Extrai os campos sanitizados de auditoria de uma classificação de Fallback: `fallbackCause`, versão da taxonomia, se o Fallback é permitido, dimensões, restrições, resumo das evidências e cópias das evidências. Não lança erros.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="formatFallbackTaxonomy"></a>formatFallbackTaxonomy

```ts signature
export declare function formatFallbackTaxonomy(taxonomy: FallbackTaxonomy): string;
```

Formata a taxonomia em texto multilinha com a versão e uma linha por causa, mostrando dimensões, restrições, se o Fallback é permitido e a descrição. Não lança erros.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="formatFallbackAudit"></a>formatFallbackAudit

```ts signature
export declare function formatFallbackAudit(classification: FallbackClassification): string;
```

Formata uma classificação de Fallback em uma linha de auditoria sanitizada com causa, versão da taxonomia, se o Fallback é permitido, dimensões, restrições e resumo de evidências. Não lança erros.

**Learn:** [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)
