# Tipos do core

Tipos, constantes e validadores compartilhados exportados pelo módulo `types` de `@software-factory/core`. Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="ACTIVE_RUN_STATUSES"></a>ACTIVE_RUN_STATUSES

```ts signature
export declare const ACTIVE_RUN_STATUSES: readonly RunStatus[];
```

Lista imutável dos estados ativos de Run: queued, assigned e running. Usada para decidir se um Run ainda pode ser atribuído, executado ou reconciliado.

**Learn:** [Run](../../learn/overview.md#run)

## <a id="BlockedRunPlan"></a>BlockedRunPlan

```ts signature
export interface BlockedRunPlan {
  runId: string;
  runnerId: string | null;
  keys: string[];
  reason: LostReservationReason;
  error: string;
}
```

Plano para bloquear um Run que perdeu a Reserva de recurso compartilhado. Registra Run, Runner, chaves de recurso perdidas, motivo em LostReservationReason e mensagem de erro.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="CacheBudgetEvaluation"></a>CacheBudgetEvaluation

```ts signature
export interface CacheBudgetEvaluation {
  totalBytes: number;
  budgetBytes: number;
  excessBytes: number;
  overBudget: boolean;
  excessIds: string[];
  byProject: CacheBudgetProjectSummary[];
}
```

Resultado da avaliação do orçamento de cache: total em bytes, orçamento, excesso, indicador overBudget, ids excedentes e resumo por projeto em byProject.

**Learn:** [Orçamento de cache](../../learn/context-and-recovery.md#orcamento-de-cache)

## <a id="CacheBudgetProjectSummary"></a>CacheBudgetProjectSummary

```ts signature
export interface CacheBudgetProjectSummary {
  projectId: string | null;
  totalBytes: number;
  budgetBytes: number;
  excessBytes: number;
  overBudget: boolean;
  excessIds: string[];
}
```

Resumo do orçamento de cache de um projeto: identificador do projeto (ou null), total em bytes, orçamento, excesso, indicador overBudget e ids excedentes.

**Learn:** [Orçamento de cache](../../learn/context-and-recovery.md#orcamento-de-cache)

## <a id="CacheBudgetResource"></a>CacheBudgetResource

```ts signature
export interface CacheBudgetResource {
  id?: string;
  runId?: string | null;
  projectId?: string | null;
  approximateBytes?: number;
  createdAt?: string | null;
}
```

Dados mínimos de um recurso de cache usados na avaliação do orçamento: id, runId, projectId, approximateBytes e createdAt, todos opcionais.

**Learn:** [Orçamento de cache](../../learn/context-and-recovery.md#orcamento-de-cache)

## <a id="CAPACITY_AUTHORITY_LOST_FAILURE_MESSAGE"></a>CAPACITY_AUTHORITY_LOST_FAILURE_MESSAGE

```ts signature
export declare const CAPACITY_AUTHORITY_LOST_FAILURE_MESSAGE: "capacity reservation authority lost: inactive assignment, stale progress or expired reservation; workspace preserved";
```

Mensagem fixa de falha quando a autoridade da reserva de capacidade é perdida por atribuição inativa, progresso obsoleto ou reserva expirada; preserva o trabalho local.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="CAPACITY_AUTHORITY_LOST_MESSAGE"></a>CAPACITY_AUTHORITY_LOST_MESSAGE

```ts signature
export declare const CAPACITY_AUTHORITY_LOST_MESSAGE: "capacity reservation expired; run reconciled preserving work";
```

Mensagem fixa usada quando a reserva de capacidade expira e o Run é reconciliado preservando o trabalho.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="CAPACITY_LOST_RESERVATION_REASONS"></a>CAPACITY_LOST_RESERVATION_REASONS

```ts signature
export declare const CAPACITY_LOST_RESERVATION_REASONS: readonly ["capacity-reservation-expired", "capacity-reservation-missing"];
```

Tupla imutável com os motivos de perda de reserva de capacidade: capacity-reservation-expired e capacity-reservation-missing.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="CAPACITY_RESERVATION_STATES"></a>CAPACITY_RESERVATION_STATES

```ts signature
export declare const CAPACITY_RESERVATION_STATES: readonly ["pending", "active", "expired", "released", "all"];
```

Tupla imutável com os estados de reserva de capacidade, incluindo o filtro all: pending, active, expired, released e all.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="CAPACITY_STAGES"></a>CAPACITY_STAGES

```ts signature
export declare const CAPACITY_STAGES: readonly CapacityStage[];
```

Lista imutável dos seis estágios de capacidade, de normal a recovery.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="CapacityAdmissionOptions"></a>CapacityAdmissionOptions

```ts signature
export interface CapacityAdmissionOptions {
  pendingReservations?: CapacityRequest[];
  projectActiveRuns?: number;
  projectMaxConcurrentRuns?: number;
  previousStage?: CapacityStage;
  recoveryVerified?: boolean;
}
```

Opções da avaliação de admissão de capacidade: reservas pendentes ainda não refletidas nas medições do snapshot, Runs ativos e máximo concorrente do projeto, estágio anterior e verificação explícita de recuperação.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="CapacityAssessment"></a>CapacityAssessment

```ts signature
export interface CapacityAssessment {
  allowed: boolean;
  stage: CapacityStage;
  reasons: string[];
  freeDiskAfterMb: number;
  freeMemoryAfterMb: number;
  loadPerCpuAfter: number;
  unavailableSignals: RunnerSignal[];
  effectiveMaxConcurrentRuns: number;
  effectivePolicy: CapacityPolicy;
  stageReasons: string[];
  stageValues: CapacityStageValues;
}
```

Resultado da avaliação de capacidade de um Runner: indica se a admissão é permitida, o estágio, motivos, sobras projetadas de disco, memória e load por CPU, sinais indisponíveis, concorrência e política efetivas, motivos e valores do estágio.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="CapacityBlockedRunPlan"></a>CapacityBlockedRunPlan

```ts signature
export interface CapacityBlockedRunPlan {
  runId: string;
  runnerId: string | null;
  reservationId: string | null;
  reason: CapacityLostReservationReason;
  error: string;
}
```

Plano para bloquear um Run que perdeu a reserva de capacidade; identifica Run, Runner, reserva, motivo e mensagem de erro.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="CapacityEstimate"></a>CapacityEstimate

```ts signature
export interface CapacityEstimate {
  requested: CapacityRequest;
  estimated: CapacityRequest;
  factors: CapacityRequest;
  sampleCount: number;
  source: "request" | "history";
  history: ConsumptionSample[];
}
```

Estimativa de capacidade recalibrada: pedido original, capacidade estimada, fatores aplicados, número de amostras, origem (request ou history) e histórico de amostras usado.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="CapacityLostReservationReason"></a>CapacityLostReservationReason

```ts signature
export type CapacityLostReservationReason =
  (typeof CAPACITY_LOST_RESERVATION_REASONS)[number];
```

Motivo de perda de reserva de capacidade: capacity-reservation-expired ou capacity-reservation-missing.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="CapacityPolicy"></a>CapacityPolicy

```ts signature
export interface CapacityPolicy {
  minFreeDiskMb: number;
  minFreeMemoryMb: number;
  maxLoadPerCpu: number;
  maxConcurrentRuns: number;
  diskReserveMb: number;
  memoryReserveMb: number;
}
```

Política de capacidade de um Runner: margens mínimas de disco e memória, limite de load por CPU, máximo de Runs concorrentes e reservas de disco e memória.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="CapacityReconciliationPlan"></a>CapacityReconciliationPlan

```ts signature
export interface CapacityReconciliationPlan {
  expire: CapacityReservation[];
  releaseTerminal: CapacityReservation[];
  blockRuns: CapacityBlockedRunPlan[];
}
```

Plano de reconciliação de reservas de capacidade: reservas a expirar, reservas de Runs terminais a liberar e Runs a bloquear.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="CapacityRequest"></a>CapacityRequest

```ts signature
export interface CapacityRequest {
  diskMb: number;
  memoryMb: number;
  cpuCores: number;
}
```

Pedido de capacidade de um Run: disco em MiB, memória em MiB e núcleos de CPU.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="CapacityReservation"></a>CapacityReservation

```ts signature
export interface CapacityReservation {
  id: string;
  runId: string;
  runnerId: string;
  projectId: string;
  task: TaskKind;
  diskMb: number;
  memoryMb: number;
  cpuCores: number;
  state: CapacityReservationState;
  acquiredAt: string;
  expiresAt: string;
  version: number;
  ttlMs: number;
  expiredAt: string | null;
  releasedAt: string | null;
  fencingToken: number;
}
```

Reserva de capacidade persistida de um Run em um Runner, com recursos alocados, estado, instantes de aquisição, expiração e liberação, versão, TTL e Fencing token.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="CapacityReservationRenewalDecision"></a>CapacityReservationRenewalDecision

```ts signature
export interface CapacityReservationRenewalDecision {
  renewable: boolean;
  reason: "renewed" | "no-progress" | "expired" | "released" | "pending";
}
```

Decisão sobre renovação de reserva de capacidade: indica se é renovável e o motivo (renewed, no-progress, expired, released ou pending).

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="CapacityReservationState"></a>CapacityReservationState

```ts signature
export type CapacityReservationState =
  | "pending"
  | "active"
  | "expired"
  | "released";
```

Estado de uma reserva de capacidade: pending, active, expired ou released.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="CapacityReservationStateFilter"></a>CapacityReservationStateFilter

```ts signature
export type CapacityReservationStateFilter =
  (typeof CAPACITY_RESERVATION_STATES)[number];
```

Filtro de listagem de reservas de capacidade: qualquer estado de CapacityReservationState ou all.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="CapacityStage"></a>CapacityStage

```ts signature
export type CapacityStage =
  | "normal"
  | "attention"
  | "pressure"
  | "critical"
  | "emergency"
  | "recovery";
```

Estágio de capacidade de um Runner, usado para ajustar a concorrência e as margens efetivas e bloquear novas Tasks em emergency.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="CapacityStageAssessment"></a>CapacityStageAssessment

```ts signature
export interface CapacityStageAssessment extends EffectiveCapacity {
  baseStage: CapacityStage;
  previousStage: CapacityStage;
  transitioned: boolean;
  reasons: string[];
  values: CapacityStageValues;
  recoveryRequired: boolean;
  verificationAccepted: boolean;
}
```

Avaliação completa do estágio de capacidade: capacidade efetiva do estágio, estágio base e anterior, indicador de transição, motivos, valores medidos, exigência de recuperação e aceite da verificação.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="CapacityStageInput"></a>CapacityStageInput

```ts signature
export interface CapacityStageInput {
  snapshot: RunnerSnapshot;
  policy: CapacityPolicy;
  previousStage?: CapacityStage;
  recoveryVerified?: boolean;
}
```

Entrada para avaliação do estágio de capacidade: snapshot do Runner, política de capacidade, estágio anterior e verificação de recuperação.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="CapacityStageValues"></a>CapacityStageValues

```ts signature
export interface CapacityStageValues {
  freeDiskMb: number | null;
  availableMemoryMb: number | null;
  cpuCount: number | null;
  load1: number | null;
  loadPerCpu: number | null;
  cpuUsagePercent: number | null;
  memoryPressure: MemoryPressureLevel | null;
  activeRuns: number;
  minFreeDiskMb: number;
  diskReserveMb: number;
  minFreeMemoryMb: number;
  memoryReserveMb: number;
  maxLoadPerCpu: number;
  maxConcurrentRuns: number;
  dependencies: RunnerDependencyStatus[];
  unavailableSignals: RunnerSignal[];
}
```

Valores medidos e limites usados para classificar o estágio de capacidade: disco, memória, CPU, load, pressão de memória, Runs ativos, margens, dependências e sinais indisponíveis.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="CLASSIFICATION_DIMENSIONS"></a>CLASSIFICATION_DIMENSIONS

```ts signature
export declare const CLASSIFICATION_DIMENSIONS: readonly ["complexity", "scope", "risk", "ambiguity", "specialization", "context", "tools", "resources", "verifiability", "reversibility"];
```

Tupla imutável com as dez dimensões da classificação de ticket: complexity, scope, risk, ambiguity, specialization, context, tools, resources, verifiability e reversibility.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="CLASSIFICATION_LEVELS"></a>CLASSIFICATION_LEVELS

```ts signature
export declare const CLASSIFICATION_LEVELS: readonly ClassificationLevel[];
```

Lista imutável dos níveis de classificação: low, medium e high.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="ClassificationDimension"></a>ClassificationDimension

```ts signature
export type ClassificationDimension =
  (typeof CLASSIFICATION_DIMENSIONS)[number];
```

Dimensão da classificação de ticket, igual a uma das dez dimensões de CLASSIFICATION_DIMENSIONS.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="ClassificationLevel"></a>ClassificationLevel

```ts signature
export type ClassificationLevel = "low" | "medium" | "high";
```

Nível de classificação de uma dimensão de ticket: low, medium ou high.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="ClassificationModelRecommendation"></a>ClassificationModelRecommendation

```ts signature
export interface ClassificationModelRecommendation {
  modelId?: string;
  modelVersion?: string;
  recommendedModelTier?: ModelTier;
  recommendedEffort?: ModelEffort;
}
```

Recomendação opcional de um Modelo de decisão para a classificação, com identificador e versão do modelo e tier e esforço recomendados.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="ClassificationRecommendation"></a>ClassificationRecommendation

```ts signature
export interface ClassificationRecommendation {
  modelTier: ModelTier;
  effort: ModelEffort;
  source: ClassificationRecommendationSource;
  reasons: string[];
}
```

Recomendação de classificação de um ticket: tier de modelo, esforço, origem (determinística ou Modelo de decisão) e motivos.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="ClassificationRecommendationSource"></a>ClassificationRecommendationSource

```ts signature
export type ClassificationRecommendationSource =
  | "deterministic"
  | "decision-model";
```

Origem de uma recomendação de classificação: deterministic ou decision-model.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="CleanupCandidate"></a>CleanupCandidate

```ts signature
export interface CleanupCandidate {
  path: string;
  runId: string;
  owner: "factory" | "unknown";
  kind: ResourceKind;
  activeConsumers: number;
  identityMatches?: boolean;
  createdAt?: string;
}
```

Candidato a limpeza, com caminho, Run proprietário, dono comprovado ou desconhecido, tipo de recurso, número de consumidores ativos, correspondência de identidade de processo e instante de criação.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="CleanupDecision"></a>CleanupDecision

```ts signature
export interface CleanupDecision {
  allowed: boolean;
  reasons: string[];
}
```

Decisão de limpeza de um recurso: allowed indica se a remoção é permitida e reasons lista os motivos.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="CleanupEligibility"></a>CleanupEligibility

```ts signature
export interface CleanupEligibility {
  expired: boolean;
  cacheExcess: boolean;
  eligible: boolean;
  reasons: string[];
  expiry: ResourceExpiry;
}
```

Elegibilidade de um recurso para limpeza: indicadores de expiração e excesso de cache, se é elegível, motivos e dados de expiração.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="CleanupEvaluationOptions"></a>CleanupEvaluationOptions

```ts signature
export interface CleanupEvaluationOptions {
  trigger?: CleanupTrigger;
  policy?: CleanupPolicy;
  now?: Date | string;
  cacheExcess?: boolean;
  eligibility?: CleanupEligibility;
}
```

Opções da avaliação de limpeza: gatilho, política, instante de referência, indicador de excesso de cache e elegibilidade pré-calculada.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="CleanupPolicy"></a>CleanupPolicy

```ts signature
export interface CleanupPolicy {
  ttlSeconds: Record<ResourceKind, number>;
  cacheBudgetBytes: number;
  cacheBudgetBytesByProject?: Record<string, number>;
  diskPressureFreeMb?: number;
}
```

Política de limpeza: TTL por tipo de recurso, orçamento de cache em bytes global e por projeto e limiar de disco livre para pressão de disco.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="CleanupTrigger"></a>CleanupTrigger

```ts signature
export type CleanupTrigger = "run-end" | "periodic" | "disk-pressure";
```

Gatilho de limpeza: run-end, periodic ou disk-pressure.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="ConsumptionObservation"></a>ConsumptionObservation

```ts signature
export interface ConsumptionObservation {
  diskMb: number;
  memoryMb: number;
  cpuCores: number;
  measuredAt?: string;
}
```

Observação de consumo real de um Run: disco, memória, CPU e instante opcional da medição.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="ConsumptionSample"></a>ConsumptionSample

```ts signature
export interface ConsumptionSample {
  runId: string;
  projectId: string;
  task: TaskKind;
  requested: CapacityRequest;
  observed: CapacityRequest;
  observedAt: string;
}
```

Amostra histórica de consumo de um Run, com projeto, Task, capacidade solicitada, consumo observado e instante da observação.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="DeliveryProof"></a>DeliveryProof

```ts signature
export interface DeliveryProof {
  artifactPersisted: boolean;
  changesPresent: boolean;
  commitPersisted: boolean;
  bundlePersisted: boolean;
  verificationNote?: string;
}
```

Prova de entrega usada antes de limpar recursos: indica se artefato, commit e bundle foram persistidos, se há mudanças presentes e uma nota opcional de verificação.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="DependencyStatus"></a>DependencyStatus

```ts signature
export type DependencyStatus = "ok" | "degraded" | "unavailable";
```

Estado de uma dependência do Runner: ok, degraded ou unavailable.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="DimensionClassification"></a>DimensionClassification

```ts signature
export interface DimensionClassification {
  level: ClassificationLevel;
  reasons: string[];
}
```

Classificação de uma dimensão de ticket: nível atribuído e motivos.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="EffectiveCapacity"></a>EffectiveCapacity

```ts signature
export interface EffectiveCapacity {
  stage: CapacityStage;
  effectiveMaxConcurrentRuns: number;
  effectiveMargins: CapacityPolicy;
  blocked: boolean;
}
```

Capacidade efetiva resultante de um estágio: estágio, máximo de Runs concorrentes efetivo, margens efetivas e indicador de bloqueio.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="FENCING_REJECTION_REASONS"></a>FENCING_REJECTION_REASONS

```ts signature
export declare const FENCING_REJECTION_REASONS: readonly FencingRejectionReason[];
```

Lista imutável dos motivos de rejeição de Fencing token: missing-token, stale-token, invalid-token e holder-mismatch.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="FencingDecision"></a>FencingDecision

```ts signature
export type FencingDecision =
  | { accepted: true; fencingToken: number }
  | {
      accepted: false;
      reason: FencingRejectionReason;
      presentedToken: number | null;
    };
```

Resultado da validação de um Fencing token: aceito com o token vigente ou rejeitado com motivo e token apresentado.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="FencingRejectionReason"></a>FencingRejectionReason

```ts signature
export type FencingRejectionReason =
  | "missing-token"
  | "stale-token"
  | "invalid-token"
  | "holder-mismatch";
```

Motivo de rejeição de um Fencing token: missing-token, stale-token, invalid-token ou holder-mismatch.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="HeartbeatHealth"></a>HeartbeatHealth

```ts signature
export interface HeartbeatHealth {
  status: "healthy" | "stale";
  ageMs: number | null;
  ttlMs: number;
}
```

Saúde do heartbeat de um Runner: status healthy ou stale, idade do último heartbeat em milissegundos (ou null) e TTL aplicado.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="InventoryResource"></a>InventoryResource

```ts signature
export interface InventoryResource {
  kind: ResourceKind;
  owner: "factory" | "unknown";
  runId: string | null;
  path?: string;
  name?: string;
  approximateBytes: number;
  createdAt: string | null;
  reasons?: string[];
}
```

Recurso inventariado para limpeza: tipo, dono comprovado ou desconhecido, Run, caminho ou nome, tamanho aproximado, instante de criação e motivos.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="isActiveRunStatus"></a>isActiveRunStatus

```ts signature
export declare function isActiveRunStatus(status: RunStatus): boolean;
```

Indica se o estado de Run informado pertence a ACTIVE_RUN_STATUSES. Recebe status e retorna true para queued, assigned ou running; não lança erros.

**Learn:** [Run](../../learn/overview.md#run)

## <a id="isTerminalRunStatus"></a>isTerminalRunStatus

```ts signature
export declare function isTerminalRunStatus(status: RunStatus): boolean;
```

Indica se o estado de Run informado pertence a TERMINAL_RUN_STATUSES. Recebe status e retorna true para blocked, succeeded, failed, cancelled ou expired; não lança erros.

**Learn:** [Run](../../learn/overview.md#run)

## <a id="LOST_RESERVATION_REASONS"></a>LOST_RESERVATION_REASONS

```ts signature
export declare const LOST_RESERVATION_REASONS: readonly ["reservation-expired", "reservation-missing"];
```

Tupla imutável com os motivos de perda de reserva de recurso compartilhado: reservation-expired e reservation-missing.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="LostReservationReason"></a>LostReservationReason

```ts signature
export type LostReservationReason =
  | (typeof LOST_RESERVATION_REASONS)[number]
  | CapacityLostReservationReason;
```

Motivo de perda de reserva de recurso compartilhado ou de capacidade: combina reserva expirada ou ausente com reserva de capacidade expirada ou ausente.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="MANIFEST_PHASES"></a>MANIFEST_PHASES

```ts signature
export declare const MANIFEST_PHASES: readonly ManifestPhase[];
```

Lista imutável das fases do manifesto de execução do Runner: allocated, running, delivered, cleanup-deferred, cleaned e failed.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="ManifestOutcomeStatus"></a>ManifestOutcomeStatus

```ts signature
export type ManifestOutcomeStatus =
  | "succeeded"
  | "failed"
  | "cancelled"
  | "blocked";
```

Desfecho terminal registrado no manifesto do Runner: succeeded, failed, cancelled ou blocked.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="ManifestPhase"></a>ManifestPhase

```ts signature
export type ManifestPhase =
  | "allocated"
  | "running"
  | "delivered"
  | "cleanup-deferred"
  | "cleaned"
  | "failed";
```

Fase do manifesto de execução do Runner, de allocated até cleaned ou failed.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="ManifestReconciliationDecision"></a>ManifestReconciliationDecision

```ts signature
export type ManifestReconciliationDecision =
  | {
      action: "ignore";
      reason:
        | "run-not-active"
        | "runner-mismatch"
        | "stale-fencing-token";
    }
  | {
      action: "noop";
      reason:
        | "persisted-delivery-awaiting-runner";
    }
  | {
      action: "close";
      status: "failed" | "blocked";
      reason: Exclude<
        ManifestReconciliationReason,
        | "run-not-active"
        | "runner-mismatch"
        | "stale-fencing-token"
        | "verified-delivery"
        | "persisted-delivery-awaiting-runner"
      >;
      error: string;
      result: Record<string, unknown>;
    }
  | {
      action: "complete";
      status: "succeeded";
      reason: "verified-delivery";
      result: Record<string, unknown>;
    };
```

Decisão de reconciliação de um manifesto do Runner: ignore, noop, close (failed ou blocked com motivo e erro) ou complete (succeeded quando a entrega foi verificada).

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="ManifestReconciliationReason"></a>ManifestReconciliationReason

```ts signature
export type ManifestReconciliationReason =
  | "run-not-active"
  | "runner-mismatch"
  | "stale-fencing-token"
  | "interrupted-no-delivery"
  | "runtime-absent"
  | "delivery-not-persisted"
  | "unverified-success"
  | "local-failure"
  | "verified-delivery"
  | "persisted-delivery-awaiting-runner";
```

Motivo de reconciliação de manifesto do Runner, como Run inativo, Runner divergente, Fencing token obsoleto, runtime ausente, entrega não persistida ou falha local.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="MEMORY_PRESSURE_LEVELS"></a>MEMORY_PRESSURE_LEVELS

```ts signature
export declare const MEMORY_PRESSURE_LEVELS: readonly ["normal", "warning", "critical"];
```

Tupla imutável com os níveis de pressão de memória: normal, warning e critical.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="MemoryPressureLevel"></a>MemoryPressureLevel

```ts signature
export type MemoryPressureLevel = (typeof MEMORY_PRESSURE_LEVELS)[number];
```

Nível de pressão de memória medido em um Runner: normal, warning ou critical.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="ModelCandidate"></a>ModelCandidate

```ts signature
export interface ModelCandidate {
  harness: string;
  provider: string;
  model: string;
  effort: "low" | "medium" | "high";
}
```

Candidato de modelo em uma cadeia de seleção ou Fallback, com Harness, provedor, modelo e esforço.

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="ModelEffort"></a>ModelEffort

```ts signature
export type ModelEffort = "low" | "medium" | "high";
```

Esforço de modelo recomendado: low, medium ou high.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="ModelTier"></a>ModelTier

```ts signature
export type ModelTier = "economy" | "standard" | "premium";
```

Tier de modelo recomendado: economy, standard ou premium.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="OFFER_STATE_FILTERS"></a>OFFER_STATE_FILTERS

```ts signature
export declare const OFFER_STATE_FILTERS: readonly [...OfferState[], "all"];
```

Tupla imutável com os estados de Oferta aceitos em filtros, incluindo all: offered, confirmed, expired, released e all.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="OFFER_STATES"></a>OFFER_STATES

```ts signature
export declare const OFFER_STATES: readonly OfferState[];
```

Lista imutável dos estados de Oferta: offered, confirmed, expired e released.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="OfferConfirmationDecision"></a>OfferConfirmationDecision

```ts signature
export type OfferConfirmationDecision =
  | { allowed: true; alreadyConfirmed: boolean }
  | { allowed: false; reason: OfferConfirmationReason };
```

Decisão sobre a confirmação de uma Oferta: permitida, indicando se já estava confirmada, ou recusada com motivo.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="OfferConfirmationReason"></a>OfferConfirmationReason

```ts signature
export type OfferConfirmationReason =
  | "expired"
  | "released"
  | "runner-mismatch"
  | "run-mismatch"
  | "not-offered";
```

Motivo de recusa de confirmação de Oferta: expired, released, runner-mismatch, run-mismatch ou not-offered.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="OfferReconciliationPlan"></a>OfferReconciliationPlan

```ts signature
export interface OfferReconciliationPlan {
  runId: string;
  runnerId: string | null;
  offerId: string | null;
  offerState: OfferState | null;
  reason: OfferReconciliationReason;
  error: string;
}
```

Plano de reconciliação de uma Oferta de Run: identifica Run, Runner, Oferta, estado, motivo e mensagem de erro.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="OfferReconciliationReason"></a>OfferReconciliationReason

```ts signature
export type OfferReconciliationReason =
  | "offer-missing"
  | "offer-expired"
  | "offer-released"
  | "offer-unconfirmed"
  | "offer-holder-mismatch";
```

Motivo de reconciliação de Oferta: offer-missing, offer-expired, offer-released, offer-unconfirmed ou offer-holder-mismatch.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="OfferReconciliationRunSlice"></a>OfferReconciliationRunSlice

```ts signature
export interface OfferReconciliationRunSlice {
  id: string;
  status: RunStatus;
  assignedRunner: string | null;
  fencingToken: number;
}
```

Recorte do estado de um Run usado na reconciliação de Ofertas: id, estado, Runner atribuído e Fencing token.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="OfferState"></a>OfferState

```ts signature
export type OfferState = "offered" | "confirmed" | "expired" | "released";
```

Estado de uma Oferta: offered, confirmed, expired ou released.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="OfferStateFilter"></a>OfferStateFilter

```ts signature
export type OfferStateFilter = (typeof OFFER_STATE_FILTERS)[number];
```

Filtro de listagem de Ofertas: qualquer estado de OfferState ou all.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="OrphanReassignmentBlockReason"></a>OrphanReassignmentBlockReason

```ts signature
export type OrphanReassignmentBlockReason =
  | "unpersisted-work"
  | "context-unavailable"
  | "reassignment-limit"
  | "no-eligible-runner";
```

Motivo para bloquear a Reatribuição de um Run órfão: unpersisted-work, context-unavailable, reassignment-limit ou no-eligible-runner.

**Learn:** [Reatribuição](../../learn/capacity.md#reatribuicao)

## <a id="OrphanReassignmentDecision"></a>OrphanReassignmentDecision

```ts signature
export type OrphanReassignmentDecision =
  | {
      action: "skip";
      reason:
        | "policy-disabled"
        | "run-not-active"
        | "holder-not-lost"
        | "delivery-persisted";
    }
  | {
      action: "reassign";
      reason: OrphanReassignmentReason;
      contextChecksum: string;
      previousRunnerId: string | null;
      previousFencingToken: number;
    }
  | {
      action: "block";
      reason: OrphanReassignmentBlockReason;
      error: string;
      contextReason?: string;
    };
```

Decisão de Reatribuição de Run órfão: skip com motivo, reassign com checksum do contexto e tokens anteriores, ou block com erro e motivo do contexto.

**Learn:** [Reatribuição](../../learn/capacity.md#reatribuicao)

## <a id="OrphanReassignmentInput"></a>OrphanReassignmentInput

```ts signature
export interface OrphanReassignmentInput {
  run: {
    id: string;
    status: RunStatus;
    assignedRunner: string | null;
    fencingToken: number;
    reassignmentsCount?: number;
  };
  policy: Record<string, unknown>;
  holderLostReason: OrphanReassignmentReason | null;
  context: {
    available: boolean;
    checksum?: string | null;
    reason?: string | null;
  };
  manifestReport?: RunnerManifestReport | null;
  hasPersistedDelivery?: boolean;
}
```

Entrada para decidir a Reatribuição de um Run órfão: estado do Run, política do projeto, motivo da perda do detentor, disponibilidade do contexto, manifesto e entrega persistida.

**Learn:** [Reatribuição](../../learn/capacity.md#reatribuicao)

## <a id="OrphanReassignmentReason"></a>OrphanReassignmentReason

```ts signature
export type OrphanReassignmentReason =
  | "runner-missing"
  | "runner-absent"
  | "offer-missing"
  | "offer-expired"
  | "offer-released"
  | "offer-unconfirmed"
  | "offer-holder-mismatch"
  | "capacity-reservation-expired"
  | "capacity-reservation-missing"
  | "reservation-expired"
  | "reservation-missing";
```

Motivo de perda do detentor de um Run órfão: Runner ausente, Oferta ausente, expirada, liberada, não confirmada ou divergente, ou reserva expirada ou ausente.

**Learn:** [Reatribuição](../../learn/capacity.md#reatribuicao)

## <a id="OwnershipProof"></a>OwnershipProof

```ts signature
export type OwnershipProof =
  | {
      type: "run-path";
      runId: string;
      relativePath: string;
    }
  | {
      type: "process";
      identity: ProcessIdentity;
    }
  | {
      type: "database";
      runId: string;
      database: string;
      provenance: "postgres-marker" | "run-binding";
      marker: string;
    }
  | {
      type: "process-and-path";
      runId: string;
      identity: ProcessIdentity;
      relativePath: string;
    };
```

Prova de propriedade de um recurso pela IntraCode: caminho do Run, identidade de processo, marcador de banco ou processo e caminho combinados.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="OwnershipProofType"></a>OwnershipProofType

```ts signature
export type OwnershipProofType = OwnershipProof["type"];
```

Tipo de prova de propriedade: run-path, process, database ou process-and-path.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="PendingCacheBudgetSummary"></a>PendingCacheBudgetSummary

```ts signature
export interface PendingCacheBudgetSummary {
  totalBytes: number;
  budgetBytes: number;
  excessBytes: number;
  overBudget: boolean;
  excessCount: number;
}
```

Resumo do orçamento de cache pendente: total e orçamento em bytes, excesso, indicador overBudget e contagem de recursos excedentes.

**Learn:** [Orçamento de cache](../../learn/context-and-recovery.md#orcamento-de-cache)

## <a id="PendingResourceSummary"></a>PendingResourceSummary

```ts signature
export interface PendingResourceSummary {
  totalCount: number;
  ownedCount: number;
  unknownCount: number;
  approximateBytes: number;
  oldestAgeSeconds: number | null;
  byKind: ResourceKindSummary[];
  generatedAt: string;
  cacheBudget?: PendingCacheBudgetSummary;
}
```

Resumo de recursos pendentes de limpeza em um Runner: contagens, bytes aproximados, idade do mais antigo, detalhamento por tipo, instante de geração e orçamento de cache opcional.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="ProcessIdentity"></a>ProcessIdentity

```ts signature
export interface ProcessIdentity {
  pid: number;
  pgid: number;
  startedAt: string;
  command: string;
}
```

Identidade de processo usada em provas de propriedade: PID, grupo de processos, instante de início e comando.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="PROGRESS_KINDS"></a>PROGRESS_KINDS

```ts signature
export declare const PROGRESS_KINDS: readonly ["harness-output", "harness-step", "run-event"];
```

Tupla imutável com os tipos de progresso que renovam reservas: harness-output, harness-step e run-event.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="ProgressKind"></a>ProgressKind

```ts signature
export type ProgressKind = (typeof PROGRESS_KINDS)[number];
```

Tipo de progresso observado em um Run: harness-output, harness-step ou run-event.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="ReassignmentPolicy"></a>ReassignmentPolicy

```ts signature
export interface ReassignmentPolicy {
  enabled: boolean;
  maxReassignments: number | null;
}
```

Política de Reatribuição: indica se está habilitada e o máximo de Reatribuições permitidas; null quando o limite não é configurado.

**Learn:** [Reatribuição](../../learn/capacity.md#reatribuicao)

## <a id="ReconciliationRunSlice"></a>ReconciliationRunSlice

```ts signature
export interface ReconciliationRunSlice {
  id: string;
  status: RunStatus;
  assignedRunner?: string | null;
  sharedResources?: string[];
}
```

Recorte de um Run usado na reconciliação de reservas de recursos compartilhados: id, estado, Runner atribuído e chaves de recursos compartilhados.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="RESERVATION_STATES"></a>RESERVATION_STATES

```ts signature
export declare const RESERVATION_STATES: readonly ["active", "expired", "released", "all"];
```

Tupla imutável com os estados de reserva de recurso compartilhado, incluindo o filtro all: active, expired, released e all.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="ReservationRenewalDecision"></a>ReservationRenewalDecision

```ts signature
export interface ReservationRenewalDecision {
  renewable: boolean;
  reason: "renewed" | "no-progress" | "expired" | "released";
}
```

Decisão de renovação de reserva de recurso compartilhado: indica se é renovável e o motivo (renewed, no-progress, expired ou released).

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="ReservationStateFilter"></a>ReservationStateFilter

```ts signature
export type ReservationStateFilter = (typeof RESERVATION_STATES)[number];
```

Filtro de listagem de reservas de recurso compartilhado: active, expired, released ou all.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="ResolvedClassificationRecommendation"></a>ResolvedClassificationRecommendation

```ts signature
export interface ResolvedClassificationRecommendation {
  modelTier: ModelTier;
  effort: ModelEffort;
  source: "deterministic";
  overridden: boolean;
  deterministic: {
    modelTier: ModelTier;
    effort: ModelEffort;
  };
  modelRecommendation: ClassificationModelRecommendation | null;
  reasons: string[];
}
```

Recomendação de classificação resolvida: tier e esforço finais, origem determinística, indicador de sobrescrita, recomendação determinística original, recomendação de modelo de decisão e motivos. A recomendação determinística prevalece.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="RESOURCE_AUTHORITY_LOST_FAILURE_MESSAGE"></a>RESOURCE_AUTHORITY_LOST_FAILURE_MESSAGE

```ts signature
export declare const RESOURCE_AUTHORITY_LOST_FAILURE_MESSAGE: "shared resource authority lost: inactive assignment, stale progress or expired reservation; workspace preserved";
```

Mensagem fixa de falha quando a autoridade sobre recurso compartilhado é perdida por atribuição inativa, progresso obsoleto ou reserva expirada; preserva o trabalho local.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="RESOURCE_AUTHORITY_LOST_MESSAGE"></a>RESOURCE_AUTHORITY_LOST_MESSAGE

```ts signature
export declare const RESOURCE_AUTHORITY_LOST_MESSAGE: "shared resource reservation expired; run reconciled";
```

Mensagem fixa usada quando a reserva de recurso compartilhado expira e o Run é reconciliado.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="RESOURCE_KIND_METADATA"></a>RESOURCE_KIND_METADATA

```ts signature
export declare const RESOURCE_KIND_METADATA: Record<ResourceKind, ResourceKindMetadata>;
```

Mapa imutável de metadados por tipo de recurso: provas de propriedade aceitas, se é baseado em caminho ou processo, TTL padrão em segundos e variável de ambiente que configura o TTL.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="RESOURCE_KINDS"></a>RESOURCE_KINDS

```ts signature
export declare const RESOURCE_KINDS: readonly ResourceKind[];
```

Lista imutável dos tipos de recurso gerenciados: worktree, temp-dir, cache, database, process, browser e local-service.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="ResourceAcquisitionDecision"></a>ResourceAcquisitionDecision

```ts signature
export type ResourceAcquisitionDecision =
  | { allowed: true }
  | { allowed: false; conflicts: ResourceConflict[] };
```

Decisão de aquisição de recurso compartilhado: permitida ou negada com a lista de conflitos por chave, Run e expiração.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="ResourceConflict"></a>ResourceConflict

```ts signature
export interface ResourceConflict {
  resourceKey: string;
  runId: string;
  expiresAt: string;
}
```

Conflito de aquisição de recurso compartilhado: chave do recurso, Run detentor e instante de expiração.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="ResourceEntry"></a>ResourceEntry

```ts signature
export interface ResourceEntry {
  kind: ResourceKind;
  path?: string;
  name?: string;
  proof: OwnershipProof;
  createdAt: string;
  approximateBytes?: number;
}
```

Registro de um recurso criado pela IntraCode: tipo, caminho ou nome, prova de propriedade, instante de criação e tamanho aproximado.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="ResourceExpiry"></a>ResourceExpiry

```ts signature
export interface ResourceExpiry {
  kind: ResourceKind;
  ageSeconds: number | null;
  ttlSeconds: number;
  expired: boolean;
}
```

Resultado de expiração de um recurso: tipo, idade em segundos (ou null), TTL aplicado e indicador expired.

**Learn:** [Expiração](../../learn/context-and-recovery.md#expiracao)

## <a id="ResourceKind"></a>ResourceKind

```ts signature
export type ResourceKind =
  | "worktree"
  | "temp-dir"
  | "cache"
  | "database"
  | "process"
  | "browser"
  | "local-service";
```

Tipo de recurso que a IntraCode pode criar e limpar: worktree, temp-dir, cache, database, process, browser ou local-service.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="ResourceKindMetadata"></a>ResourceKindMetadata

```ts signature
export interface ResourceKindMetadata {
  kind: ResourceKind;
  proofTypes: readonly OwnershipProofType[];
  pathBacked: boolean;
  processBacked: boolean;
  defaultTtlSeconds: number;
  ttlEnv: string;
}
```

Metadados de um tipo de recurso: provas de propriedade aceitas, se é baseado em caminho ou processo, TTL padrão em segundos e variável de ambiente do TTL.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="ResourceKindSummary"></a>ResourceKindSummary

```ts signature
export interface ResourceKindSummary {
  kind: ResourceKind;
  count: number;
  ownedCount: number;
  unknownCount: number;
  approximateBytes: number;
  oldestAgeSeconds: number | null;
}
```

Resumo de recursos pendentes por tipo: contagem total, próprios e desconhecidos, bytes aproximados e idade mais antiga em segundos.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="ResourceReconciliationPlan"></a>ResourceReconciliationPlan

```ts signature
export interface ResourceReconciliationPlan {
  expire: SharedResourceReservation[];
  releaseTerminal: SharedResourceReservation[];
  blockRuns: BlockedRunPlan[];
}
```

Plano de reconciliação de reservas de recursos compartilhados: reservas a expirar, reservas de Runs terminais a liberar e Runs a bloquear.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="RUN_STATUSES"></a>RUN_STATUSES

```ts signature
export declare const RUN_STATUSES: readonly RunStatus[];
```

Lista imutável de todos os estados de Run: queued, assigned, running, blocked, succeeded, failed, cancelled e expired.

**Learn:** [Run](../../learn/overview.md#run)

## <a id="RunHolder"></a>RunHolder

```ts signature
export interface RunHolder {
  runId: string;
  runnerId: string | null;
  fencingToken: number;
  active: boolean;
  offerId: string | null;
  offerState: OfferState | null;
  leaseExpiresAt: string | null;
  capacityReservationId: string | null;
  capacityReservationState: CapacityReservationState | null;
  expiresAt: string | null;
}
```

Detentor atual de um Run: Run, Runner, Fencing token, atividade, Oferta e estado, expiração do lease, reserva de capacidade e estado, e expiração.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="RunHolderInput"></a>RunHolderInput

```ts signature
export interface RunHolderInput {
  runId: string;
  status: RunStatus;
  assignedRunner: string | null;
  fencingToken: number;
  offers: readonly RunnerOffer[];
  capacityReservations: readonly CapacityReservation[];
  now?: Date | string;
}
```

Entrada para resolver o detentor de um Run: Run, estado, Runner atribuído, Fencing token, Ofertas, reservas de capacidade e instante de referência.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="RUNNER_KINDS"></a>RUNNER_KINDS

```ts signature
export declare const RUNNER_KINDS: readonly RunnerKind[];
```

Lista imutável dos tipos de Runner: personal, dedicated e temporary.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="RUNNER_SIGNALS"></a>RUNNER_SIGNALS

```ts signature
export declare const RUNNER_SIGNALS: readonly RunnerSignal[];
```

Lista imutável dos sinais medidos de um Runner: cpu, load, memory, memoryPressure, swap, disk, diskTrend, network, power, temperature, dependencies e processes.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="RunnerCapabilities"></a>RunnerCapabilities

```ts signature
export interface RunnerCapabilities {
  tasks: TaskKind[];
  /** Where the Runner executes agents; absent on Runners older than this. */
  sandbox?: string;
}
```

Capacidades declaradas de um Runner: lista de Tasks que ele pode executar.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="RunnerDependencyStatus"></a>RunnerDependencyStatus

```ts signature
export interface RunnerDependencyStatus {
  name: string;
  status: DependencyStatus;
  detail?: string;
}
```

Estado de uma dependência do Runner: nome, estado (ok, degraded ou unavailable) e detalhe opcional.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="RunnerHeartbeat"></a>RunnerHeartbeat

```ts signature
export interface RunnerHeartbeat extends RunnerSnapshot {
  reconciled?: boolean;
  recoveryVerified?: boolean;
}
```

Heartbeat de Runner: snapshot de métricas acrescido de indicadores opcionais de reconciliação e de verificação de recuperação.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="RunnerKind"></a>RunnerKind

```ts signature
export type RunnerKind = "personal" | "dedicated" | "temporary";
```

Tipo de Runner: personal, dedicated ou temporary.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="RunnerManifestReport"></a>RunnerManifestReport

```ts signature
export interface RunnerManifestReport {
  runId: string;
  phase: ManifestPhase;
  synced: boolean;
  fencingToken: number | null;
  outcomeStatus: ManifestOutcomeStatus | null;
  runtimeAvailable: boolean;
  worktreePresent: boolean;
  deliveryPersisted: boolean;
  recoveryChecksum: string | null;
  updatedAt: string | null;
}
```

Relato de manifesto de execução de um Runner: Run, fase, sincronização, Fencing token, desfecho, runtime e worktree presentes, entrega persistida, checksum de recuperação e instante de atualização.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="RunnerOffer"></a>RunnerOffer

```ts signature
export interface RunnerOffer {
  id: string;
  runId: string;
  runnerId: string;
  projectId: string;
  task: TaskKind;
  state: OfferState;
  leaseMs: number;
  offeredAt: string;
  expiresAt: string;
  confirmedAt: string | null;
  expiredAt: string | null;
  releasedAt: string | null;
  fencingToken: number;
}
```

Oferta de atribuição de um Run a um Runner: Run, Runner, projeto, Task, estado, lease em milissegundos, instantes de oferta, expiração, confirmação e liberação e Fencing token.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="RunnerPowerStatus"></a>RunnerPowerStatus

```ts signature
export interface RunnerPowerStatus {
  source: "ac" | "battery" | "unknown";
  batteryPercent?: number;
  charging?: boolean;
}
```

Estado de energia de um Runner: fonte (ac, battery ou unknown), percentual de bateria e indicador de carga, opcionais.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="RunnerRegistration"></a>RunnerRegistration

```ts signature
export interface RunnerRegistration {
  id: string;
  name: string;
  kind: RunnerKind;
  profile: string;
  host: string;
  workspaceRoot: string;
  capabilities: RunnerCapabilities;
  measurementLimits: RunnerSignal[];
  margins: CapacityPolicy;
}
```

Registro de um Runner: identidade, nome, tipo, perfil, host, raiz do workspace, capacidades, limites de medição e margens de capacidade.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="RunnerSelectionCandidate"></a>RunnerSelectionCandidate

```ts signature
export interface RunnerSelectionCandidate {
  id: string;
  name: string;
  kind: RunnerKind;
  profile: string;
  host: string;
  workspaceRoot: string;
  capabilities: RunnerCapabilities;
  measurementLimits: RunnerSignal[];
  margins: CapacityPolicy;
  snapshot: RunnerSnapshot;
  lastSeen: string | null;
  requiresReconciliation?: boolean;
  stage?: CapacityStage;
  activeReservations?: CapacityReservation[];
}
```

Candidato à Seleção de Runner: dados de registro, snapshot atual, último contato, indicador de necessidade de reconciliação, estágio e reservas ativas.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="RunnerSelectionEvaluation"></a>RunnerSelectionEvaluation

```ts signature
export interface RunnerSelectionEvaluation {
  runnerId: string;
  runnerName: string;
  profile: string;
  kind: RunnerKind;
  eligible: boolean;
  selected: boolean;
  reasons: string[];
  fitRank: number | null;
  headroom: number | null;
  assessment: CapacityAssessment | null;
}
```

Avaliação de um candidato na Seleção de Runner: elegibilidade, indicação de selecionado, motivos, posição de adequação, folga e avaliação de capacidade.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="RunnerSelectionResult"></a>RunnerSelectionResult

```ts signature
export interface RunnerSelectionResult {
  selectedRunnerId: string | null;
  selectedRunnerName: string | null;
  selectedProfile: string | null;
  selectedFitRank: number | null;
  selectedHeadroom: number | null;
  evaluations: RunnerSelectionEvaluation[];
  reasons: string[];
  estimate: CapacityEstimate;
  capacityRejected: boolean;
}
```

Resultado da Seleção de Runner: Runner selecionado (ou null), nome e perfil, adequação, folga, avaliações de todos os candidatos, motivos, estimativa recalibrada e indicador de rejeição por capacidade.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="RunnerSelectionRun"></a>RunnerSelectionRun

```ts signature
export interface RunnerSelectionRun {
  projectId: string;
  task: TaskKind;
  requirements: RunRequirements;
}
```

Run candidato à Seleção de Runner: projeto, Task e requisitos de capacidade e recursos compartilhados.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="RunnerSignal"></a>RunnerSignal

```ts signature
export type RunnerSignal =
  | "cpu"
  | "load"
  | "memory"
  | "memoryPressure"
  | "swap"
  | "disk"
  | "diskTrend"
  | "network"
  | "power"
  | "temperature"
  | "dependencies"
  | "processes";
```

Sinal medido de um Runner, como cpu, load, memory, disk, network, power, temperature, dependencies ou processes.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="RunnerSnapshot"></a>RunnerSnapshot

```ts signature
export interface RunnerSnapshot {
  id: string;
  name: string;
  kind: RunnerKind;
  host: string;
  workspaceRoot: string;
  totalDiskMb?: number;
  freeDiskMb?: number;
  totalMemoryMb?: number;
  availableMemoryMb?: number;
  swapUsedMb?: number;
  swapTotalMb?: number;
  cpuCount?: number;
  load1?: number;
  load5?: number;
  load15?: number;
  activeRuns: number;
  measuredAt: string;
  stage?: CapacityStage;
  pending?: number;
  pendingResources?: PendingResourceSummary;
  cpuUsagePercent?: number;
  memoryPressure?: MemoryPressureLevel;
  diskTrendMbPerHour?: number;
  networkRxBytes?: number;
  networkTxBytes?: number;
  power?: RunnerPowerStatus;
  temperatureCelsius?: number;
  dependencies?: RunnerDependencyStatus[];
  activeProcesses?: number;
  unmeasuredSignals?: RunnerSignal[];
}
```

Snapshot de métricas e estado de um Runner: identidade, disco, memória, swap, CPU, load, Runs ativos, estágio, pendências, pressão de memória, rede, energia, temperatura, dependências, processos e sinais não medidos.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="RunReassignment"></a>RunReassignment

```ts signature
export interface RunReassignment {
  at: string;
  fromRunnerId: string | null;
  toRunnerId: string;
  fromFencingToken: number;
  toFencingToken: number;
  reason: string;
  contextChecksum: string;
  trigger: string | null;
}
```

Registro de uma Reatribuição de Run: instante, Runner de origem e destino, tokens de Fencing anteriores e novos, motivo, checksum do contexto e gatilho.

**Learn:** [Reatribuição](../../learn/capacity.md#reatribuicao)

## <a id="RunRequirements"></a>RunRequirements

```ts signature
export interface RunRequirements extends CapacityRequest {
  sharedResources?: string[];
}
```

Requisitos de um Run: CapacityRequest (disco, memória e CPU) acrescido das chaves opcionais de recursos compartilhados.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="RunStatus"></a>RunStatus

```ts signature
export type RunStatus =
  | "queued"
  | "assigned"
  | "running"
  | "blocked"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "expired";
```

Estado de um Run: queued, assigned, running, blocked, succeeded, failed, cancelled ou expired.

**Learn:** [Run](../../learn/overview.md#run)

## <a id="SharedResourceReservation"></a>SharedResourceReservation

```ts signature
export interface SharedResourceReservation {
  id: string;
  resourceKey: string;
  scope: SharedResourceScope;
  runId: string;
  runnerId: string;
  state: SharedResourceReservationState;
  acquiredAt: string;
  expiresAt: string;
  version: number;
  releasedAt: string | null;
  fencingToken: number;
  /**
   * Remaining validity in milliseconds, computed with the database clock when
   * the reservation was read or renewed (0 when no longer active). Runners
   * derive local deadlines from it instead of comparing `expiresAt` with
   * their own wall clock.
   */
  expiresInMs?: number;
}
```

Reserva de recurso compartilhado persistida: chave do recurso, escopo (host, project ou global), Run, Runner, estado, instantes de aquisição, expiração e liberação, versão e Fencing token.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="SharedResourceReservationState"></a>SharedResourceReservationState

```ts signature
export type SharedResourceReservationState =
  | "active"
  | "released"
  | "expired";
```

Estado de uma reserva de recurso compartilhado: active, released ou expired.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="SharedResourceScope"></a>SharedResourceScope

```ts signature
export type SharedResourceScope = "host" | "project" | "global";
```

Escopo de exclusividade de um recurso compartilhado: host, project ou global.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="TASK_KINDS"></a>TASK_KINDS

```ts signature
export declare const TASK_KINDS: readonly TaskKind[];
```

Lista imutável das Tasks suportadas: explore, decompose, implement, automated-review, rework, integration-validation, retro e ratchet.

**Learn:** [Task](../../learn/overview.md#task)

## <a id="TaskKind"></a>TaskKind

```ts signature
export type TaskKind =
  | "explore"
  | "decompose"
  | "implement"
  | "automated-review"
  | "rework"
  | "integration-validation"
  | "retro"
  | "ratchet"
  | "qa"
  | "dispatch";
```

Tipo de Task executada pela IntraCode, como implement, automated-review, rework, retro ou ratchet.

**Learn:** [Task](../../learn/overview.md#task)

## <a id="TERMINAL_RUN_STATUSES"></a>TERMINAL_RUN_STATUSES

```ts signature
export declare const TERMINAL_RUN_STATUSES: readonly RunStatus[];
```

Lista imutável dos estados terminais de Run: blocked, succeeded, failed, cancelled e expired.

**Learn:** [Run](../../learn/overview.md#run)

## <a id="TicketClassification"></a>TicketClassification

```ts signature
export interface TicketClassification {
  complexity: ClassificationLevel;
  risk: ClassificationLevel;
  ambiguity: ClassificationLevel;
  resources: string[];
  reasons: string[];
  recommendedModelTier: ModelTier;
  recommendedEffort: ModelEffort;
  recommendation: ClassificationRecommendation;
  dimensions: Record<ClassificationDimension, DimensionClassification>;
}
```

Classificação determinística de um ticket: níveis de complexidade, risco e ambiguidade, recursos, motivos, tier e esforço recomendados, recomendação e classificações por dimensão.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="ValidationResult"></a>ValidationResult

```ts signature
export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };
```

Resultado tipado de validação: sucesso com value ou falha com lista de erros. O parâmetro genérico T é o tipo do valor validado; usado pelas funções de validação de entrada do core.

**Learn:** [IntraCode](../../learn/overview.md#factory)
