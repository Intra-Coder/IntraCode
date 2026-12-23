# Admissão, filas e reconciliação

## <a id="DEFAULT_CAPACITY_RESERVATION_TTL_MS"></a>DEFAULT_CAPACITY_RESERVATION_TTL_MS

```ts signature
export declare const DEFAULT_CAPACITY_RESERVATION_TTL_MS: 60000;
```

TTL padrão em milissegundos de uma Reserva de capacidade: 60 segundos.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="MAX_CAPACITY_RESERVATION_TTL_MS"></a>MAX_CAPACITY_RESERVATION_TTL_MS

```ts signature
export declare const MAX_CAPACITY_RESERVATION_TTL_MS: 86400000;
```

TTL máximo permitido para uma Reserva de capacidade: 86.400.000 ms (24 horas).

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="MIN_CAPACITY_RESERVATION_TTL_MS"></a>MIN_CAPACITY_RESERVATION_TTL_MS

```ts signature
export declare const MIN_CAPACITY_RESERVATION_TTL_MS: 1000;
```

TTL mínimo permitido para uma Reserva de capacidade: 1.000 ms.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="capacityReservationLostError"></a>capacityReservationLostError

```ts signature
export declare function capacityReservationLostError(reason: CapacityLostReservationReason): string;
```

Retorna a mensagem determinística de perda de Reserva de capacidade. Usa `missing` para `capacity-reservation-missing` e `expired` para `capacity-reservation-expired`; a mensagem informa que o Run foi reconciliado preservando o trabalho.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="evaluateCapacityReservationRenewal"></a>evaluateCapacityReservationRenewal

```ts signature
export declare function evaluateCapacityReservationRenewal(reservation: Pick<CapacityReservation, "state" | "expiresAt">, options: { now?: Date | string; progressConfirmed: boolean }): CapacityReservationRenewalDecision;
```

Avalia a renovação de uma Reserva de capacidade. Retorna `released` para estado liberado, `pending` para reserva pendente, `expired` para reserva não ativa ou vencida, `no-progress` sem progresso confirmado e `renewed` com `renewable: true` quando ativa, não expirada e com progresso confirmado. `now` padrão é a data atual.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="isCapacityLostReservationReason"></a>isCapacityLostReservationReason

```ts signature
export declare function isCapacityLostReservationReason(value: unknown): value is CapacityLostReservationReason;
```

Guarda de tipo que reconhece os motivos `capacity-reservation-expired` e `capacity-reservation-missing`.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="isCapacityReservationActive"></a>isCapacityReservationActive

```ts signature
export declare function isCapacityReservationActive(reservation: Pick<CapacityReservation, "state" | "expiresAt">, now?: Date | string): boolean;
```

Indica se a Reserva de capacidade está no estado `active` e não expirou em `now`.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="isCapacityReservationExpired"></a>isCapacityReservationExpired

```ts signature
export declare function isCapacityReservationExpired(reservation: Pick<CapacityReservation, "expiresAt">, now?: Date | string): boolean;
```

Indica se a Reserva de capacidade expirou em `now`. Data inválida de expiração ou de `now` conta como expirada; a comparação é `expiresAt <= now`.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="planCapacityReconciliation"></a>planCapacityReconciliation

```ts signature
export declare function planCapacityReconciliation(input: { reservations: readonly CapacityReservation[]; runs: readonly ReconciliationRunSlice[]; now?: Date | string }): CapacityReconciliationPlan;
```

Planeja a reconciliação de Reservas de capacidade e Runs. Reservas ativas ou pendentes expiradas entram em `expire`; reservas de Runs terminais entram em `releaseTerminal`. Runs `assigned` ou `running` sem reserva autorizadora (ativa não expirada, ou pendente para `assigned`) entram em `blockRuns` com motivo `capacity-reservation-expired` quando há linha expirada e `capacity-reservation-missing` caso contrário. Retorna `CapacityReconciliationPlan`.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="resolveCapacityReservationTtlMs"></a>resolveCapacityReservationTtlMs

```ts signature
export declare function resolveCapacityReservationTtlMs(policy: Record<string, unknown>): number;
```

Lê o TTL de Reserva de capacidade da política do projeto. Retorna `capacityReservationTtlMs` quando é inteiro entre 1.000 e 86.400.000 ms; caso contrário, retorna 60 segundos.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="validateCapacityReservationTtlPolicy"></a>validateCapacityReservationTtlPolicy

```ts signature
export declare function validateCapacityReservationTtlPolicy(policy: Record<string, unknown>): string[];
```

Valida `capacityReservationTtlMs` na política do projeto. Exige inteiro entre 1.000 e 86.400.000 ms quando presente; retorna a lista de erros.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="ESTIMATE_HISTORY_WINDOW"></a>ESTIMATE_HISTORY_WINDOW

```ts signature
export declare const ESTIMATE_HISTORY_WINDOW: 5;
```

Janela padrão de amostras de consumo usadas para recalibrar uma estimativa de capacidade: 5.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="MIN_RECALIBRATED_REQUEST"></a>MIN_RECALIBRATED_REQUEST

```ts signature
export declare const MIN_RECALIBRATED_REQUEST: 0.001;
```

Valor mínimo permitido para uma dimensão da capacidade estimada após recalibração: 0.001.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="isCapacityRequest"></a>isCapacityRequest

```ts signature
export declare function isCapacityRequest(value: unknown): value is CapacityRequest;
```

Guarda de tipo que reconhece um objeto com `diskMb`, `memoryMb` e `cpuCores` finitos e estritamente positivos.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="parseConsumptionObservation"></a>parseConsumptionObservation

```ts signature
export declare function parseConsumptionObservation(raw: unknown): ValidationResult<ConsumptionObservation>;
```

Valida uma observação de consumo bruto. Exige `diskMb`, `memoryMb` e `cpuCores` finitos e não negativos; `measuredAt`, quando presente, deve ser um timestamp ISO válido e é normalizado para ISO. Retorna `ValidationResult<ConsumptionObservation>` com erros acumulados.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="recalibrateCapacityEstimate"></a>recalibrateCapacityEstimate

```ts signature
export declare function recalibrateCapacityEstimate(input: { projectId: string; task: TaskKind; requested: CapacityRequest; history?: readonly ConsumptionSample[]; windowSize?: number }): CapacityEstimate;
```

Recalibra o pedido de capacidade declarado de um Run usando o histórico de consumo de Runs anteriores do mesmo projeto e Task. Filtra amostras válidas, ordena da mais recente para a mais antiga e limita a janela (`windowSize`, padrão 5); para cada dimensão, usa a mediana da razão entre observado e solicitado. Retorna `CapacityEstimate` com pedido original, estimativa limitada a no mínimo `0.001` e arredondada a 3 casas, fatores, contagem de amostras e fonte `history`; sem histórico ou com pedido inválido, retorna o próprio pedido com fonte `request` e fatores 1.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="resolveAdmissionRequest"></a>resolveAdmissionRequest

```ts signature
export declare function resolveAdmissionRequest(requested: CapacityRequest, selection: unknown): CapacityRequest;
```

Resolve a demanda de capacidade usada na admissão. Usa `selection.estimate.estimated` quando é um CapacityRequest válido; caso contrário, mantém o pedido declarado em `requested`.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="DEFAULT_REVIEW_QUEUE_THRESHOLD"></a>DEFAULT_REVIEW_QUEUE_THRESHOLD

```ts signature
export declare const DEFAULT_REVIEW_QUEUE_THRESHOLD: 2;
```

Limiar padrão da fila ativa de revisão e integração: 2.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="IMPLEMENTATION_PAUSE_MODES"></a>IMPLEMENTATION_PAUSE_MODES

```ts signature
export declare const IMPLEMENTATION_PAUSE_MODES: readonly ["auto", "paused", "active"];
```

Modos válidos da pausa de implementação: `auto`, `paused` e `active`.

**Learn:** [Pausa e retomada](../../learn/queues-and-maintenance.md#pausa-e-retomada)

## <a id="IMPLEMENTATION_PAUSE_TASKS"></a>IMPLEMENTATION_PAUSE_TASKS

```ts signature
export declare const IMPLEMENTATION_PAUSE_TASKS: readonly ["implement", "ratchet"];
```

Tasks bloqueadas quando a implementação está pausada: `implement` e `ratchet`.

**Learn:** [Pausa e retomada](../../learn/queues-and-maintenance.md#pausa-e-retomada)

## <a id="QUEUE_REGIMES"></a>QUEUE_REGIMES

```ts signature
export declare const QUEUE_REGIMES: readonly ["open", "paused"];
```

Estados válidos do Regime de fila: `open` e `paused`.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="REVIEW_INTEGRATION_QUEUE_TASKS"></a>REVIEW_INTEGRATION_QUEUE_TASKS

```ts signature
export declare const REVIEW_INTEGRATION_QUEUE_TASKS: readonly ["automated-review", "rework", "integration-validation"];
```

Tasks que compõem a fila de revisão e integração: `automated-review`, `rework` e `integration-validation`.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="evaluateQueueRegime"></a>evaluateQueueRegime

```ts signature
export declare function evaluateQueueRegime(input: { policy: Record<string, unknown>; counts: readonly QueueCountEntry[] }): QueueRegimeDecision;
```

Calcula o Regime de fila de um projeto a partir da política e das contagens por Task e status. Soma as contagens positivas e inteiras das Tasks de revisão e integração em status ativos. Em modo `paused`, o regime é `paused` com origem `policy` e motivo explícito quando houver `implementationPauseReason`; em `active`, é `open` com origem `policy`; em `auto`, fica `paused` quando a fila excede o limiar. Retorna `QueueRegimeDecision` com Tasks pausadas, contagens por Task e motivo.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="isTaskBlockedByQueueRegime"></a>isTaskBlockedByQueueRegime

```ts signature
export declare function isTaskBlockedByQueueRegime(task: TaskKind, decision: QueueRegimeDecision): boolean;
```

Indica se a Task é bloqueada pelo Regime de fila. Retorna true apenas quando a implementação está pausada e a Task é `implement` ou `ratchet`.

**Learn:** [Pausa e retomada](../../learn/queues-and-maintenance.md#pausa-e-retomada)

## <a id="resolveImplementationPauseMode"></a>resolveImplementationPauseMode

```ts signature
export declare function resolveImplementationPauseMode(policy: Record<string, unknown>): ImplementationPauseMode;
```

Lê o modo de pausa de implementação da política. Retorna `implementationPauseMode` quando é `auto`, `paused` ou `active`; caso contrário, retorna `auto`.

**Learn:** [Pausa e retomada](../../learn/queues-and-maintenance.md#pausa-e-retomada)

## <a id="resolveReviewQueueThreshold"></a>resolveReviewQueueThreshold

```ts signature
export declare function resolveReviewQueueThreshold(policy: Record<string, unknown>): number;
```

Lê o limiar da fila de revisão e integração da política. Retorna `reviewQueueThreshold` quando é inteiro não negativo; caso contrário, retorna 2.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="validateQueuePriorityPolicy"></a>validateQueuePriorityPolicy

```ts signature
export declare function validateQueuePriorityPolicy(policy: Record<string, unknown>): string[];
```

Valida os campos de fila e pausa na política do projeto. Exige `reviewQueueThreshold` inteiro não negativo, `implementationPauseMode` entre os modos válidos e `implementationPauseReason`, quando presente e definido, texto não vazio; retorna a lista de erros.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="ImplementationPauseMode"></a>ImplementationPauseMode

```ts signature
export type ImplementationPauseMode =
  (typeof IMPLEMENTATION_PAUSE_MODES)[number];
```

Modo de pausa de implementação derivado de `IMPLEMENTATION_PAUSE_MODES`: `auto`, `paused` ou `active`.

**Learn:** [Pausa e retomada](../../learn/queues-and-maintenance.md#pausa-e-retomada)

## <a id="ImplementationPauseTask"></a>ImplementationPauseTask

```ts signature
export type ImplementationPauseTask =
  (typeof IMPLEMENTATION_PAUSE_TASKS)[number];
```

Task sujeita à pausa de implementação: `implement` ou `ratchet`.

**Learn:** [Pausa e retomada](../../learn/queues-and-maintenance.md#pausa-e-retomada)

## <a id="QueueCountEntry"></a>QueueCountEntry

```ts signature
export interface QueueCountEntry {
  task: TaskKind;
  status: RunStatus;
  count: number;
}
```

Contagem de Runs de uma Task em um status, usada para compor a fila de revisão e integração.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="QueueRegime"></a>QueueRegime

```ts signature
export type QueueRegime = (typeof QUEUE_REGIMES)[number];
```

Regime de fila do projeto: `open` ou `paused`.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="QueueRegimeDecision"></a>QueueRegimeDecision

```ts signature
export interface QueueRegimeDecision {
  regime: QueueRegime;
  implementationPaused: boolean;
  threshold: number;
  mode: ImplementationPauseMode;
  reviewQueueLength: number;
  reviewQueueByTask: Record<ReviewQueueTask, number>;
  pausedTasks: TaskKind[];
  source: "policy" | "threshold";
  reason: string;
}
```

Resultado determinístico da avaliação do Regime de fila. Contém o regime, se a implementação está pausada, limiar, modo, tamanho e contagem da fila por Task, Tasks pausadas, origem (`policy` ou `threshold`) e motivo.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="ReviewQueueTask"></a>ReviewQueueTask

```ts signature
export type ReviewQueueTask = (typeof REVIEW_INTEGRATION_QUEUE_TASKS)[number];
```

Task que compõe a fila de revisão e integração: `automated-review`, `rework` ou `integration-validation`.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="evaluateOrphanReassignment"></a>evaluateOrphanReassignment

```ts signature
export declare function evaluateOrphanReassignment(input: OrphanReassignmentInput): OrphanReassignmentDecision;
```

Decide o destino de um Run ativo cujo detentor foi perdido. Retorna `skip` quando o Run não está ativo, a política de Reatribuição está desabilitada, não há motivo de perda ou já existe entrega persistida. Retorna `block` quando o limite de Reatribuições foi atingido, o Contexto do Run está indisponível ou o manifesto do Runner mostra trabalho não persistido. Retorna `reassign` com motivo, checksum do contexto, Runner anterior e Fencing token anterior quando a Reatribuição é permitida.

**Learn:** [Reatribuição](../../learn/capacity.md#reatribuicao)

## <a id="manifestReportShowsUnpersistedWork"></a>manifestReportShowsUnpersistedWork

```ts signature
export declare function manifestReportShowsUnpersistedWork(report: RunnerManifestReport | null | undefined): boolean;
```

Indica se o manifesto reconciliado do Runner mostra trabalho local não persistido. Retorna true quando há `recoveryChecksum` ou `outcomeStatus`, worktree presente, fase fora de `allocated`/`running` ou `deliveryPersisted`; relatório ausente retorna false.

**Learn:** [Reatribuição](../../learn/capacity.md#reatribuicao)

## <a id="resolveReassignmentPolicy"></a>resolveReassignmentPolicy

```ts signature
export declare function resolveReassignmentPolicy(policy: Record<string, unknown>): ReassignmentPolicy;
```

Resolve a política de Reatribuição do projeto. Retorna `enabled: false` e `maxReassignments: null` quando a política está ausente ou inválida; caso contrário, usa o booleano `enabled` e o limite positivo inteiro opcional.

**Learn:** [Reatribuição](../../learn/capacity.md#reatribuicao)

## <a id="validateReassignmentPolicy"></a>validateReassignmentPolicy

```ts signature
export declare function validateReassignmentPolicy(policy: Record<string, unknown>): string[];
```

Valida a política de Reatribuição do projeto. Aceita a ausência de `reassignment`; quando presente, exige objeto e aceita apenas as chaves `enabled` (booleano) e `maxReassignments` (null ou inteiro positivo). Retorna a lista de erros.

**Learn:** [Reatribuição](../../learn/capacity.md#reatribuicao)

## <a id="isManifestPhase"></a>isManifestPhase

```ts signature
export declare function isManifestPhase(value: unknown): value is ManifestPhase;
```

Guarda de tipo que reconhece as fases de manifesto `allocated`, `running`, `delivered`, `cleanup-deferred`, `cleaned` e `failed`.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="normalizeManifestReports"></a>normalizeManifestReports

```ts signature
export declare function normalizeManifestReports(input: unknown): ValidationResult<RunnerManifestReport[]>;
```

Valida e normaliza relatórios de manifesto do Runner. Aceita até 500 entradas; valida `runId`, fase, `synced`, Fencing token, resultado local, booleanos de runtime, worktree e entrega, checksum de recuperação SHA-256 e `updatedAt`, descartando campos desconhecidos. Retorna `ValidationResult<RunnerManifestReport[]>` com erros prefixados por índice.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="planManifestReconciliation"></a>planManifestReconciliation

```ts signature
export declare function planManifestReconciliation(input: { run: { id: string; status: RunStatus; assignedRunner: string | null; fencingToken: number; hasPersistedDelivery?: boolean }; report: RunnerManifestReport & { runnerId: string } }): ManifestReconciliationDecision;
```

Planeja a transição determinística de um Run ativo a partir do manifesto do Runner atual. Ignora relatórios de Run inativo, de outro Runner ou com Fencing token divergente. Em fase `allocated` ou `running`, encerra como `failed` com `runtime-absent` se o runtime local está ausente, ou `interrupted-no-delivery` caso contrário. Resultados locais `failed`, `cancelled` ou `blocked`, e fase `failed`, encerram com `local-failure` ou `interrupted-no-delivery` conforme o caso. Sem entrega persistida, sucesso local ou fase `cleaned` encerra com `unverified-success`, e fase `cleanup-deferred` ou `delivered` encerra com `delivery-not-persisted` como `blocked` ou `failed`. Com entrega persistida, conclui `succeeded` apenas em resultado `succeeded` com fase `cleaned`, retorna `noop` enquanto aguarda o Runner ou encerra falha local. Retorna `ManifestReconciliationDecision`.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="planOfferReconciliation"></a>planOfferReconciliation

```ts signature
export declare function planOfferReconciliation(input: { runs: readonly OfferReconciliationRunSlice[]; offers: readonly RunnerOffer[]; now?: Date | string }): OfferReconciliationPlan[];
```

Planeja a reconciliação de Ofertas de Runs ativos na época de Fencing token atual. Seleciona a Oferta mais recente do Run no token vigente e sinaliza `offer-missing`, `offer-holder-mismatch`, `offer-expired`, `offer-released` ou `offer-unconfirmed`. Run `assigned` sem nenhuma Oferta no histórico não gera plano; Run `running`, ou Run com histórico de Ofertas, gera `offer-missing` quando falta Oferta no token vigente. Retorna `OfferReconciliationPlan[]` com Oferta, motivo e mensagem.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="SELECTION_COST_HISTORY_WINDOW"></a>SELECTION_COST_HISTORY_WINDOW

```ts signature
export declare const SELECTION_COST_HISTORY_WINDOW: 5;
```

Número máximo de observações de custo recentes usadas para estimar um candidato: 5.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="SELECTION_DECISION_VERSION"></a>SELECTION_DECISION_VERSION

```ts signature
export declare const SELECTION_DECISION_VERSION: 1;
```

Versão registrada em toda SelectionDecision gerada pela seleção determinística: 1.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SELECTION_EFFORTS"></a>SELECTION_EFFORTS

```ts signature
export declare const SELECTION_EFFORTS: readonly ["low", "medium", "high"];
```

Níveis de esforço aceitos na seleção: `low`, `medium` e `high`.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="SELECTION_PRIVACY_LEVELS"></a>SELECTION_PRIVACY_LEVELS

```ts signature
export declare const SELECTION_PRIVACY_LEVELS: readonly ["standard", "restricted", "local-only"];
```

Níveis de privacidade usados como restrição de política na seleção: `standard`, `restricted` e `local-only`.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SELECTION_QUALITIES"></a>SELECTION_QUALITIES

```ts signature
export declare const SELECTION_QUALITIES: readonly ["low", "medium", "high"];
```

Níveis de qualidade usados como restrição de política na seleção: `low`, `medium` e `high`.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="formatSelectionDecisionLines"></a>formatSelectionDecisionLines

```ts signature
export declare function formatSelectionDecisionLines(decision: SelectionDecision | null | undefined): string[];
```

Formata uma SelectionDecision em linhas de texto em português para exibição. Inclui escolha, estimativa e histórico de observações, alternativas, rejeitadas e resumo do Modelo de decisão; decisão ausente retorna uma linha informando que não há decisão registrada.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="selectExecution"></a>selectExecution

```ts signature
export declare function selectExecution(input: SelectExecutionInput): SelectionDecision;
```

Seleciona deterministicamente a execução de uma Task entre as alternativas permitidas pela política do projeto, catálogo de Harness, classificação, orçamento, cotas, custo observado e recomendações de Modelo de decisão. Filtra candidatos por política (autonomia, Harness, provedor, modelo, esforço, privacidade, permissões e qualidade), disponibilidade no catálogo, custo, orçamento, cota, prazo, tentativas já realizadas e limite `maxAttempts`; estima custo e duração por observações recentes ou catálogo. A recomendação de Modelo de decisão é advisory: só altera o esforço preferido quando permitida pela política e não há tier explícito; caso contrário registra `outside-policy` ou `deterministic-precedence`. Ordena alternativas por distância de esforço, custo, cadeia padrão, ordem da política, duração e qualidade, e retorna SelectionDecision com escolha, alternativas, rejeitadas, motivos, resumo e erros de política. Quando uma seleção de Runner é informada sem Runner selecionado, não retorna alternativas.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao), [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="validateSelectionDecisionPolicy"></a>validateSelectionDecisionPolicy

```ts signature
export declare function validateSelectionDecisionPolicy(policy: Record<string, unknown>): string[];
```

Valida a política usada na seleção determinística de execução. Verifica `allowedModels` no formato `provider/model#low|medium|high`, listas de provedores, modelos, harnesses e permissões, `privacy`, `minQuality`, `allowedEfforts`, `maxAttemptCostUsd` e `maxAttempts`; retorna a lista de erros.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="HarnessCatalogEntry"></a>HarnessCatalogEntry

```ts signature
export interface HarnessCatalogEntry {
  harness?: string;
  provider: string;
  model: string;
  efforts?: readonly ModelEffort[];
  quality?: SelectionQuality;
  privacy?: SelectionPrivacy;
  permissions?: readonly string[];
  requiredPermissions?: readonly string[];
  minAutonomy?: number;
  available?: boolean;
  account?: string;
  estimatedCostUsd?: number | null;
  estimatedDurationMs?: number | null;
}
```

Entrada de catálogo de Harness para seleção de execução. Descreve harness, provedor, modelo, esforços suportados, qualidade, privacidade, permissões, autonomia mínima, disponibilidade, conta e custos ou durações estimados.

**Learn:** [Harness](../../learn/overview.md#harness)

## <a id="SelectionAlternative"></a>SelectionAlternative

```ts signature
export interface SelectionAlternative extends SelectionChoice {
  selected: boolean;
  rank: number;
  effortDistance: number;
}
```

Alternativa elegível de execução na SelectionDecision. Estende SelectionChoice com `selected`, posição `rank` e `effortDistance` em relação ao esforço preferido.

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="SelectionBudgetFacts"></a>SelectionBudgetFacts

```ts signature
export interface SelectionBudgetFacts {
  exhausted?: boolean;
  remainingUsd?: number | null;
  maxAttemptCostUsd?: number | null;
}
```

Fatos de orçamento fornecidos à seleção de execução: se está esgotado, saldo restante em USD e teto de custo por tentativa.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="SelectionCatalogEntry"></a>SelectionCatalogEntry

```ts signature
export type SelectionCatalogEntry = string | HarnessCatalogEntry;
```

Entrada do catálogo de Harness: um identificador textual `provider/model` ou `provider/model#effort`, ou um HarnessCatalogEntry detalhado.

**Learn:** [Harness](../../learn/overview.md#harness)

## <a id="SelectionChoice"></a>SelectionChoice

```ts signature
export interface SelectionChoice {
  runnerId: string | null;
  runnerName: string | null;
  runnerProfile: string | null;
  harness: string;
  provider: string;
  model: string;
  account: string | null;
  effort: ModelEffort;
  spec: string;
  tier: ModelTier;
  estimate: SelectionEstimate;
  reasons: string[];
}
```

Escolha de execução retornada pela seleção determinística. Contém Runner, Harness, provedor, modelo, conta, esforço, `spec`, tier, estimativa e motivos.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SelectionCostObservation"></a>SelectionCostObservation

```ts signature
export interface SelectionCostObservation {
  id?: string;
  runId?: string;
  attempt?: number;
  missionId?: string | null;
  spec?: string;
  harness?: string;
  provider?: string;
  model?: string;
  effort?: ModelEffort;
  costUsd: number;
  durationMs?: number | null;
  observedAt?: string;
  outcome?: SelectionEstimateOutcome;
  failureCause?: FallbackCause | null;
  successful?: boolean;
}
```

Observação de custo e duração de uma tentativa anterior usada para recalibrar estimativas de seleção. Pode identificar Run, tentativa, Missão, `spec`, Harness, provedor, modelo, esforço, desfecho e causa de Fallback.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="SelectionDecision"></a>SelectionDecision

```ts signature
export interface SelectionDecision {
  version: number;
  deterministic: true;
  source: "deterministic" | "decision-model";
  evaluatedAt: string | null;
  choice: SelectionAlternative | null;
  alternatives: SelectionAlternative[];
  rejected: SelectionRejectedAlternative[];
  reasons: string[];
  modelDecision: SelectionDecisionModelSummary;
  fallback: SelectionFallbackSummary | null;
  telemetry: SelectionTelemetrySummary | null;
  summary: string;
  policyErrors: string[];
}
```

Resultado versionado e determinístico da seleção de execução. Contém origem (`deterministic` ou `decision-model`), escolha, alternativas, rejeitadas, motivos, resumo, resumo do Modelo de decisão e erros de política.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SelectionDecisionModelSummary"></a>SelectionDecisionModelSummary

```ts signature
export interface SelectionDecisionModelSummary {
  present: boolean;
  applied: boolean;
  source: "deterministic" | "decision-model";
  recommendation: SelectionModelRecommendation | null;
  recommendedTier: ModelTier | null;
  recommendedEffort: ModelEffort | null;
  failureReason: "outside-policy" | "deterministic-precedence" | null;
  reasons: string[];
}
```

Resumo do uso de um Modelo de decisão na seleção de execução. Indica presença, aplicação, origem, recomendação recebida, tier e esforço recomendados, motivo de não aplicação (`outside-policy` ou `deterministic-precedence`) e motivos.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="SelectionEstimate"></a>SelectionEstimate

```ts signature
export interface SelectionEstimate {
  costUsd: number | null;
  durationMs: number | null;
  source: "observed" | "catalog" | "unknown";
  sampleCount: number;
  history: SelectionEstimateHistoryEntry[];
}
```

Estimativa de custo e duração de um candidato de execução. Indica origem (`observed`, `catalog` ou `unknown`), contagem de amostras e histórico de tentativas observadas que recalibraram os valores.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="SelectionEstimateHistoryEntry"></a>SelectionEstimateHistoryEntry

```ts signature
export interface SelectionEstimateHistoryEntry {
  id: string | null;
  runId: string | null;
  attempt: number | null;
  missionId: string | null;
  spec: string | null;
  harness: string | null;
  provider: string | null;
  model: string | null;
  effort: ModelEffort | null;
  costUsd: number;
  durationMs: number | null;
  outcome: SelectionEstimateOutcome | null;
  failureCause: FallbackCause | null;
  observedAt: string | null;
}
```

Entrada normalizada do histórico de tentativas observadas usada por uma SelectionEstimate. Contém identificadores de Run, tentativa e Missão, `spec`, Harness, provedor, modelo, esforço, custo, duração, desfecho, causa de Fallback e horário da observação.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="SelectionEstimateOutcome"></a>SelectionEstimateOutcome

```ts signature
export type SelectionEstimateOutcome =
  | "succeeded"
  | "failed"
  | "blocked"
  | "cancelled";
```

Desfecho de uma tentativa observada na estimativa de seleção: `succeeded`, `failed`, `blocked` ou `cancelled`.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="SelectionModelRecommendation"></a>SelectionModelRecommendation

```ts signature
export interface SelectionModelRecommendation {
  alternativeId?: string | null;
  modelTier?: ModelTier | null;
  effort?: ModelEffort | null;
  definitionId?: string | null;
  definitionVersion?: number | null;
  evaluationId?: string | null;
}
```

Recomendação advisory de Modelo de decisão recebida pela seleção de execução. Pode trazer `alternativeId`, tier, esforço e referências de definição, versão e avaliação.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="SelectionPrivacy"></a>SelectionPrivacy

```ts signature
export type SelectionPrivacy = (typeof SELECTION_PRIVACY_LEVELS)[number];
```

Nível de privacidade derivado de `SELECTION_PRIVACY_LEVELS`: `standard`, `restricted` ou `local-only`.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SelectionQuality"></a>SelectionQuality

```ts signature
export type SelectionQuality = (typeof SELECTION_QUALITIES)[number];
```

Nível de qualidade derivado de `SELECTION_QUALITIES`: `low`, `medium` ou `high`.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SelectionQuotaEntry"></a>SelectionQuotaEntry

```ts signature
export interface SelectionQuotaEntry {
  provider: string;
  model?: string | null;
  account?: string | null;
  window?: string | null;
  exhausted?: boolean;
  remaining?: number | null;
}
```

Entrada de cota fornecida à seleção de execução, com provedor, modelo, conta e janela opcionais, se esgotada e saldo restante.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="SelectionQuotaFacts"></a>SelectionQuotaFacts

```ts signature
export interface SelectionQuotaFacts {
  entries?: readonly SelectionQuotaEntry[];
  exhaustedProviders?: readonly string[];
  exhaustedModels?: readonly string[];
}
```

Fatos de cota fornecidos à seleção de execução: entradas detalhadas, provedores esgotados e modelos esgotados.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="SelectionRejectedAlternative"></a>SelectionRejectedAlternative

```ts signature
export interface SelectionRejectedAlternative {
  source: SelectionRejectionSource;
  runnerId: string | null;
  harness: string | null;
  provider: string | null;
  model: string | null;
  effort: ModelEffort | null;
  spec: string | null;
  eligible: false;
  selected: false;
  reasons: string[];
  reason: string;
  estimate?: SelectionEstimate;
}
```

Alternativa rejeitada na seleção de execução. Registra origem da rejeição, identidade do candidato, motivos, motivo textual e, quando aplicável, a estimativa que justificou a rejeição.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SelectionRejectionSource"></a>SelectionRejectionSource

```ts signature
export type SelectionRejectionSource =
  | "catalog"
  | "policy"
  | "runner"
  | "cost"
  | "quota"
  | "attempt"
  | "fallback";
```

Origem de rejeição de uma alternativa na seleção de execução: `catalog`, `policy`, `runner`, `cost`, `quota` ou `attempt`.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SelectionRunnerCandidateEvaluation"></a>SelectionRunnerCandidateEvaluation

```ts signature
export interface SelectionRunnerCandidateEvaluation {
  runnerId: string;
  runnerName?: string | null;
  profile?: string | null;
  eligible: boolean;
  selected: boolean;
  reasons: readonly string[];
}
```

Avaliação resumida de um candidato de Runner usada pela seleção de execução: identificador, nome, perfil, elegibilidade, seleção e motivos.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SelectionRunnerDecision"></a>SelectionRunnerDecision

```ts signature
export interface SelectionRunnerDecision {
  selectedRunnerId: string | null;
  selectedRunnerName?: string | null;
  selectedProfile?: string | null;
  selectedFitRank?: number | null;
  selectedHeadroom?: number | null;
  evaluations?: readonly SelectionRunnerCandidateEvaluation[];
  reasons?: readonly string[];
}
```

Decisão de seleção de Runner fornecida à seleção de execução: Runner selecionado, nome, perfil, posição de preferência, folga, avaliações e motivos.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SelectExecutionInput"></a>SelectExecutionInput

```ts signature
export interface SelectExecutionInput {
  task: TaskKind;
  policy: Record<string, unknown>;
  catalog: readonly SelectionCatalogEntry[];
  classification?: TicketClassification | null;
  modelTier?: ModelTier | null;
  explicitModelTier?: boolean;
  attempted?: readonly string[];
  runnerSelection?: SelectionRunnerDecision | null;
  budget?: SelectionBudgetFacts | null;
  quota?: SelectionQuotaFacts | null;
  costObservations?: readonly SelectionCostObservation[];
  /** Past deliveries by the model that started them; first choice only. */
  deliveryEvidence?: readonly DeliveryEvidence[] | null;
  maxDurationMs?: number | null;
  modelRecommendation?: SelectionModelRecommendation | null;
  fallback?: SelectionFallbackContext | null;
  now?: Date | string;
}
```

Entrada da seleção determinística de execução. Recebe Task, política do projeto, catálogo de Harness, classificação opcional, tier ou esforço explícito, tentativas já realizadas, decisão de seleção de Runner, fatos de orçamento e cota, observações de custo, prazo máximo e recomendação advisory de Modelo de decisão.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SelectionFallbackContext"></a>SelectionFallbackContext

```ts signature
export interface SelectionFallbackContext {
  cause: FallbackCause;
  previous: SelectionFallbackPrevious;
}
```

Contexto opcional de fallback para `selectExecution`: a causa classificada (`FallbackCause`) e as dimensões da tentativa anterior em `previous`. Quando presente, restringe as trocas às dimensões permitidas pela causa e mantém as demais travadas.

**Learn:** [Fallback por causa](../../learn/decisions.md#fallback-por-causa), [Taxonomia de Fallback](../../learn/decisions.md#taxonomia-de-fallback)

## <a id="SelectionFallbackPrevious"></a>SelectionFallbackPrevious

```ts signature
export interface SelectionFallbackPrevious {
  runnerId?: string | null;
  harness?: string | null;
  provider?: string | null;
  model?: string | null;
  account?: string | null;
  effort?: ModelEffort | null;
  spec?: string | null;
}
```

Dimensões da tentativa anterior usadas para travar ou comparar a escolha em fallback: `runnerId`, `harness`, `provider`, `model`, `account`, `effort` e `spec`.

**Learn:** [Fallback por causa](../../learn/decisions.md#fallback-por-causa)

## <a id="SelectionFallbackSummary"></a>SelectionFallbackSummary

```ts signature
export interface SelectionFallbackSummary {
  taxonomyVersion: number;
  cause: FallbackCause;
  fallbackAllowed: boolean;
  allowedDimensions: FallbackDimension[];
  restrictions: FallbackRestriction[];
  previous: SelectionFallbackPrevious;
  changedDimensions: FallbackDimension[];
  outcome: "selected" | "blocked";
  blockedReason: string | null;
}
```

Resumo auditável do fallback na decisão: versão da taxonomia, causa, se o fallback é permitido, dimensões permitidas, restrições de política/qualidade/permissões/privacidade/orçamento, tentativa anterior, dimensões alteradas, resultado `selected` ou `blocked` e motivo de bloqueio.

**Learn:** [Fallback por causa](../../learn/decisions.md#fallback-por-causa)

## <a id="SelectRunnerFallbackExecutionInput"></a>SelectRunnerFallbackExecutionInput

```ts signature
export interface SelectRunnerFallbackExecutionInput {
  run: RunnerSelectionRun;
  candidates: readonly RunnerSelectionCandidate[];
  policy?: Record<string, unknown>;
  now?: Date;
  heartbeatTtlMs?: number;
  history?: readonly ConsumptionSample[];
  excludedRunnerId: string;
  selection: Omit<SelectExecutionInput, "policy" | "runnerSelection" | "fallback">;
  fallback: SelectionFallbackContext;
}
```

Entrada da seleção de Runner para fallback por saturação: Run, candidatos, política, instantes e histórico de consumo, Runner excluído, opções de seleção de execução e contexto de fallback. A seleção interna omite `policy`, `runnerSelection` e `fallback`, que são derivados ou aplicados pela função.

**Learn:** [Fallback por saturação do Runner](../../learn/decisions.md#fallback-por-saturacao-do-runner), [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="SelectRunnerFallbackExecutionResult"></a>SelectRunnerFallbackExecutionResult

```ts signature
export interface SelectRunnerFallbackExecutionResult {
  runnerSelection: SelectionRunnerDecision;
  result: RunnerSelectionResult;
  decision: SelectionDecision;
}
```

Resultado da seleção de Runner em fallback: decisão de seleção de Runner com avaliações, resultado da escolha de Runner e `SelectionDecision` final com alternativas de Runner acrescentadas.

**Learn:** [Fallback por saturação do Runner](../../learn/decisions.md#fallback-por-saturacao-do-runner)

## <a id="selectRunnerFallbackExecution"></a>selectRunnerFallbackExecution

```ts signature
export declare function selectRunnerFallbackExecution(input: SelectRunnerFallbackExecutionInput): SelectRunnerFallbackExecutionResult;
```

Seleciona deterministicamente outro Runner para fallback por saturação: exclui o Runner anterior, aplica aos demais os mesmos filtros de claim (heartbeat saudável, estágio de capacidade, Reservas, concorrência, histórico e política), chama `selectExecution` com as demais dimensões travadas e acrescenta os outros Runners elegíveis como alternativas. Não lança erros; devolve a decisão de Runner e a decisão de seleção (que pode não ter escolha).

<details>
<summary>Detalhe: selectRunnerFallbackExecution</summary>

Quando `runner-saturation` não encontra Runner elegível, `selection.choice` fica nulo e o chamador persiste o bloqueio pelo fluxo de fallback por causa, sem reservar tentativa nem iniciar processo.

</details>

**Learn:** [Fallback por saturação do Runner](../../learn/decisions.md#fallback-por-saturacao-do-runner)

## <a id="selectionDecisionEventData"></a>selectionDecisionEventData

```ts signature
export declare function selectionDecisionEventData(run: {
    id: string;
    projectId: string;
    task: string;
}, decision: SelectionDecision, attempt: number): Record<string, unknown>;
```

Monta o payload canônico de auditoria do evento `selection.decided` para Run, decisão e número da tentativa: origem, escolha resumida, até 32 alternativas e rejeitadas, motivos truncados, resumo do Modelo de decisão, fallback e resumo textual, sem segredos.

**Learn:** [Fallback por causa](../../learn/decisions.md#fallback-por-causa), [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="DeliveryEvidence"></a>DeliveryEvidence

```ts signature
export interface DeliveryEvidence {
  spec: string;
  /** Settled deliveries that started with this model. */
  deliveries: number;
  accepted: number;
  expenseUsd: number;
  /** Null when nothing was accepted. */
  costPerAcceptedUsd: number | null;
  /** Attempts without a known expense; any of them spoils the comparison. */
  unknownAttempts: number;
}
```

Custo e aceite dos trabalhos que começaram com um modelo.

**Learn:** [Escolha pelo histórico](../../learn/decisions.md#escolha-pelo-historico)

## <a id="DeliveryEvidenceAttempt"></a>DeliveryEvidenceAttempt

```ts signature
export interface DeliveryEvidenceAttempt {
  runId: string;
  attempt: number;
  /** Model as `provider/model#effort`. */
  spec: string;
  cost: Pick<AttemptCost, "expenseUsd">;
}
```

Tentativa usada para calcular o histórico de entregas.

**Learn:** [Escolha pelo histórico](../../learn/decisions.md#escolha-pelo-historico)

## <a id="DeliveryEvidenceRun"></a>DeliveryEvidenceRun

```ts signature
export interface DeliveryEvidenceRun {
  id: string;
  /** The Run that this one retries, reworks or continues. */
  previousRunId: string | null;
  task: string;
  status: string;
  accepted: boolean;
}
```

Run usado para seguir um trabalho até a última execução.

**Learn:** [Escolha pelo histórico](../../learn/decisions.md#escolha-pelo-historico)

## <a id="DELIVERY_EVIDENCE_DAYS"></a>DELIVERY_EVIDENCE_DAYS

```ts signature
export declare const DELIVERY_EVIDENCE_DAYS: 90;
```

Período do histórico, em dias.

**Learn:** [Escolha pelo histórico](../../learn/decisions.md#escolha-pelo-historico)

## <a id="DELIVERY_EVIDENCE_MINIMUM"></a>DELIVERY_EVIDENCE_MINIMUM

```ts signature
export declare const DELIVERY_EVIDENCE_MINIMUM: 5;
```

Trabalhos encerrados que cada modelo precisa ter para o histórico valer.

**Learn:** [Escolha pelo histórico](../../learn/decisions.md#escolha-pelo-historico)

## <a id="SelectionTelemetrySummary"></a>SelectionTelemetrySummary

```ts signature
export interface SelectionTelemetrySummary {
  applied: boolean;
  reason: "cost-per-accepted-delivery" | "single-option" | "insufficient-sample";
  minimumDeliveries: number;
  /** Only the models that competed for this choice. */
  evidence: DeliveryEvidence[];
}
```

Como o histórico participou da primeira escolha.

**Learn:** [Escolha pelo histórico](../../learn/decisions.md#escolha-pelo-historico)

## <a id="comparableEvidence"></a>comparableEvidence

```ts signature
export declare function comparableEvidence(
  specs: readonly string[],
  evidence: readonly DeliveryEvidence[],
): Map<string, DeliveryEvidence> | null;
```

Histórico de cada opção, ou `null` se faltar amostra em alguma.

**Learn:** [Escolha pelo histórico](../../learn/decisions.md#escolha-pelo-historico)

## <a id="summarizeDeliveryEvidence"></a>summarizeDeliveryEvidence

```ts signature
export declare function summarizeDeliveryEvidence(input: {
  task: string;
  runs: readonly DeliveryEvidenceRun[];
  attempts: readonly DeliveryEvidenceAttempt[];
}): DeliveryEvidence[];
```

Junta Runs e tentativas por trabalho e cobra tudo do modelo que começou.

**Learn:** [Escolha pelo histórico](../../learn/decisions.md#escolha-pelo-historico)
