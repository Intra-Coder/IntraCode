# Persistência do Orchestrator

Tipos, erros e a classe de acesso ao PostgreSQL exportados pelo módulo `store` de `@software-factory/store`. Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="ApplyRetroProposalDecisionOutcome"></a>ApplyRetroProposalDecisionOutcome

```ts signature
export interface ApplyRetroProposalDecisionOutcome {
  proposal: RetroProposalRecord;
  operation: OperationRecord;
  triggerId: string | null;
  runId: string | null;
  trigger: TriggerRecord | null;
  run: RunRecord | null;
}
```

Resultado de applyRetroProposalDecision. Contém a proposta atualizada com status e decisão, a Operação estruturada registrada e, quando a decisão é aceita, o Trigger e o Run materializados; rejeição e arquivamento deixam triggerId, runId, trigger e run nulos.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="ArtifactRecord"></a>ArtifactRecord

```ts signature
export interface ArtifactRecord {
  id: string;
  runId: string;
  kind: string;
  path: string;
  checksum: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}
```

Registro persistido de um artefato de Run: identificador, Run, tipo, caminho, checksum opcional, metadados e instante de criação. O conteúdo textual fica armazenado à parte; RunContextArtifactRecord o expõe quando aplicável.

**Learn:** [Entrega persistida](../../learn/delivery.md#entrega-persistida)

## <a id="BlockedCommentPublicationRecord"></a>BlockedCommentPublicationRecord

```ts signature
export interface BlockedCommentPublicationRecord {
  runId: string;
  projectId: string;
  repository: string;
  issueNumber: number;
  status: string;
  commentId: string | null;
  error: string | null;
  updatedAt: string;
}
```

Estado da publicação do comentário de bloqueio de um Run em um Issue do GitHub: projeto, repositório, número do Issue, status, identificador do comentário e erro sanitizado.

**Learn:** [Resposta humana](../../learn/context-and-recovery.md#resposta-humana)

## <a id="CapacityReservationRecord"></a>CapacityReservationRecord

```ts signature
export type CapacityReservationRecord = CapacityReservation;
```

Alias do tipo CapacityReservation do core. Representa a Reserva de capacidade persistida de um Run em um Runner, com estado, TTL, versão e Fencing token.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="ClaimedRunOffer"></a>ClaimedRunOffer

```ts signature
export interface ClaimedRunOffer {
  run: RunRecord;
  offer: RunnerOffer;
}
```

Par formado pelo Run reivindicado e pela Oferta correspondente, retornado por claimNextRun.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="ConfirmOfferOutcome"></a>ConfirmOfferOutcome

```ts signature
export type ConfirmOfferOutcome =
  | {
      status: "confirmed";
      run: RunRecord;
      offer: RunnerOffer;
      capacityReservation: CapacityReservationRecord | null;
    }
  | {
      status: "already-confirmed";
      run: RunRecord;
      offer: RunnerOffer;
      capacityReservation: CapacityReservationRecord | null;
    }
  | {
      status:
        | "not-found"
        | "expired"
        | "released"
        | "runner-mismatch"
        | "run-mismatch"
        | "not-offered"
        | "inactive"
        | "capacity"
        | "shared-resource";
      error: string;
      reasons?: string[];
      reason?: FencingRejectionReason;
      currentFencingToken?: number;
      currentRunnerId?: string | null;
    };
```

Resultado de confirmOffer. Pode confirmar ou reconhecer confirmação já existente, devolvendo Run, Oferta e Reserva de capacidade opcional, ou recusar com status, erro e motivos opcionais.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="ConsumptionObservationRecord"></a>ConsumptionObservationRecord

```ts signature
export interface ConsumptionObservationRecord {
  runId: string;
  projectId: string;
  task: TaskKind;
  runnerId: string;
  diskMb: number;
  memoryMb: number;
  cpuCores: number;
  observedAt: string;
  measuredAt: string | null;
}
```

Observação persistida do consumo real de um Run (disco, memória e CPU) associada a projeto, Task e Runner, com instantes de observação e medição; alimenta a recalibração de estimativas.

**Learn:** [Estimativas e recalibração](../../learn/capacity.md#estimativas-e-recalibracao)

## <a id="CreateScheduledReviewInput"></a>CreateScheduledReviewInput

```ts signature
export interface CreateScheduledReviewInput {
  sourceRunId: string;
  prompt: string;
  requirements: RunRequirements;
  modelTier: "economy" | "standard" | "premium";
  priority?: number;
  sliceId?: string | null;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  sourceContextChecksum: string;
  sourceDeliveryChecksum: string;
}
```

Entrada de createScheduledReview: Run de origem, prompt, requisitos, faixa de modelo, prioridade opcional, recorte e vínculos de base, commit avaliado, diferencial, contexto e entrega de origem. Vínculo de commit inválido gera StoreError review-rejected.

**Learn:** [Revisão automatizada](../../learn/delivery.md#revisao-automatizada)

## <a id="CreateScheduledValidationInput"></a>CreateScheduledValidationInput

```ts signature
export interface CreateScheduledValidationInput {
  sourceRunId: string;
  reviewRunId: string | null;
  branchOwnerRunId?: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef: string | null;
  sourceBaseCommit: string | null;
  trigger?: string;
  prompt: string;
  requirements: {
    diskMb: number;
    memoryMb: number;
    cpuCores: number;
    sharedResources?: string[];
  };
  modelTier: "economy" | "standard" | "premium";
  priority?: number;
  sliceId?: string | null;
}
```

Entrada de createScheduledIntegrationValidation: Run de origem, Run de revisão opcional, dono da branch, base atual, commit avaliado, base de origem, gatilho, prompt, requisitos de capacidade, faixa de modelo, prioridade e recorte. Vínculo de commit inválido gera StoreError review-rejected.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="DecompositionPublicationRecord"></a>DecompositionPublicationRecord

```ts signature
export interface DecompositionPublicationRecord {
  runId: string;
  projectId: string;
  repository: string;
  issueNumber: number;
  mode: string;
  status: string;
  externalId: string | null;
  error: string | null;
  updatedAt: string;
}
```

Registro da publicação de uma decomposição: Run, projeto, repositório, Issue, modo, status, identificador externo e erro sanitizado da publicação em comentário ou sub-Issues.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao)

## <a id="FactoryStore"></a>FactoryStore

```ts signature
export declare const FactoryStore: typeof import("@software-factory/store").FactoryStore;
```

Classe de acesso ao PostgreSQL que implementa a autoridade persistente do Orchestrator. O construtor `new FactoryStore(connectionString)` cria um pool de conexões; `init()` cria e migra o esquema, `close()` encerra o pool e `ping()` verifica a conexão. Os métodos transacionais persistem projetos, Missões, Runners, Runs, Ofertas, Reservas de capacidade e de recursos compartilhados, contexto, artefatos, eventos, Triggers, Operações estruturadas, integração, Publicação de código, revisão, Rework, validação de integração, decisões, orçamento, cotas, uso, métricas, manutenção, Ratchet e Retro. Rejeições de domínio lançam StoreError com código de StoreErrorCode.

**Learn:** [Orchestrator](../../learn/overview.md#orchestrator)

## <a id="FencedEventOutcome"></a>FencedEventOutcome

```ts signature
export type FencedEventOutcome =
  | { ok: true }
  | {
      ok: false;
      status: 400 | 404 | 409;
      error: string;
      reason?: FencingRejectionReason;
      currentFencingToken?: number;
      currentRunnerId?: string | null;
    };
```

Resultado de addFencedEvent: sucesso ou recusa com status 400/409, motivo em FencingRejectionReason, Fencing token vigente e Runner atual. A recusa é registrada como fencing.rejected.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="FencedWriteAuthorization"></a>FencedWriteAuthorization

```ts signature
export type FencedWriteAuthorization =
  | { ok: true; run: RunRecord; fencingToken: number }
  | { ok: false; status: 404; error: string }
  | {
      ok: false;
      status: 400 | 409;
      error: string;
      reason: FencingRejectionReason;
      currentFencingToken: number;
      currentRunnerId: string | null;
    };
```

Resultado da verificação de autorização de escrita com Fencing token: sucesso com Run e token, Run não encontrado (404) ou recusa (400/409) com motivo, token vigente e Runner atual. A recusa é registrada como fencing.rejected.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="FencingOperation"></a>FencingOperation

```ts signature
export type FencingOperation =
  | "secret-use"
  | "status"
  | "artifact"
  | "event"
  | "permit"
  | "progress"
  | "confirm"
  | "usage";
```

Operações protegidas por Fencing token: status, artifact, event, permit, progress, confirm e usage.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="HumanResponseAcceptance"></a>HumanResponseAcceptance

```ts signature
export type HumanResponseAcceptance =
  HumanResponseAcceptedAcceptance | HumanResponseRejectedAcceptance;
```

Resultado de acceptHumanResponse: aceito ou deduplicado com `triggerId`, `runId` e `run` obrigatórios (os dois últimos podem ser `null`) e `operation` opcional, ou rejeitado com motivo, origem, linhagem do Trigger e `operation` opcional. A função retorna `null` quando o Run anterior não existe ou não está bloqueado.

**Learn:** [Resposta humana](../../learn/context-and-recovery.md#resposta-humana)

## <a id="HumanResponseTriggerInput"></a>HumanResponseTriggerInput

```ts signature
export interface HumanResponseTriggerInput {
  projectId: string;
  previousRunId: string;
  response: string;
  author: string;
  identity: string;
  stateDigest: string;
  repository: string | null;
  issueNumber: number | null;
  issueId: string | null;
  issueAuthor: string | null;
  runId?: string;
  classification?: TicketClassification;
  modelTier?: "economy" | "standard" | "premium";
  surface?: string | null;
  operation?: RecordOperationInput;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Entrada de acceptHumanResponse: projeto, Run anterior bloqueado, resposta e autor sanitizados com knownSecrets, identidade, stateDigest, dados do Issue, Run, classificação e faixa de modelo opcionais, superfície, Operação estruturada e segredos conhecidos. Run de Task ratchet é recusado com StoreError special-task-trigger-required.

**Learn:** [Resposta humana](../../learn/context-and-recovery.md#resposta-humana)

## <a id="ManifestReportApplyResult"></a>ManifestReportApplyResult

```ts signature
export interface ManifestReportApplyResult {
  runId: string;
  action: "ignore" | "noop" | "close" | "complete";
  reason: string;
  status?: string;
  changed: boolean;
}
```

Resultado da aplicação de um relatório de manifesto vindo do Runner: Run, ação (ignore, noop, close ou complete), motivo, status opcional e indicador de mudança.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="MissionRecord"></a>MissionRecord

```ts signature
export interface MissionRecord {
  id: string;
  projectId: string;
  name: string;
  scope: Record<string, unknown>;
  createdAt: string;
}
```

Registro persistido de uma Missão: identificador, projeto, nome, escopo e instante de criação.

**Learn:** [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="ProjectRecord"></a>ProjectRecord

```ts signature
export interface ProjectRecord {
  id: string;
  name: string;
  repoPath: string;
  gitRemote: string;
  baseBranch: string;
  policy: Record<string, unknown>;
  github: Record<string, unknown>;
  decisionObservation?: DecisionObservationConfig | null;
  // Snapshot of the explicitly activated, evaluated decision version.
  decisionActivation?: DecisionActivationConfig | null;
  retroConfig?: RetroTriggerConfig | null;
  baseSnapshot?: ProjectBaseSnapshot | null;
  createdAt: string;
}
```

Registro persistido de um projeto consumidor: identidade, repositório, remoto Git, branch base, política, configuração GitHub, configuração de Modo de observação, Ativação de Modelo de decisão, configuração de Retro, snapshot da Base do projeto e criação.

**Learn:** [IntraCode](../../learn/overview.md#factory)

## <a id="ReconciliationActiveRunState"></a>ReconciliationActiveRunState

```ts signature
export interface ReconciliationActiveRunState {
  runId: string;
  status: RunStatus;
  runnerId: string | null;
  fencingToken: number;
  runnerPresent: boolean;
  holder: RunHolder;
  state: "active" | "awaiting-reconciliation" | "orphaned";
  reasons: string[];
  manifest: RunnerManifestReportRecord | null;
}
```

Estado de um Run ativo durante a Recuperação: status, Runner, Fencing token, presença do Runner, detentor (RunHolder), estado active/awaiting-reconciliation/orphaned, motivos e último relatório de manifesto.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="ReconciliationRunnerState"></a>ReconciliationRunnerState

```ts signature
export interface ReconciliationRunnerState {
  id: string;
  name: string;
  profile: string;
  host: string;
  lastSeen: string | null;
  present: boolean;
  health: HeartbeatHealth;
  state: "absent" | "awaiting-reconciliation" | "available";
  reconciliationRequired: boolean;
  reconciledAt: string | null;
  manifestReportedAt: string | null;
  manifestCount: number;
  manifests: RunnerManifestReport[];
}
```

Estado de um Runner durante a Recuperação: perfil, host, última presença, saúde do heartbeat, estado absent/awaiting-reconciliation/available, flags de reconciliação e manifestos reportados.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="ReconciliationState"></a>ReconciliationState

```ts signature
export interface ReconciliationState {
  generatedAt: string;
  heartbeatTtlMs: number;
  lastCycle: (Record<string, unknown> & { at: string }) | null;
  runners: ReconciliationRunnerState[];
  activeRuns: ReconciliationActiveRunState[];
  orphanedRuns: Array<{
    runId: string;
    runnerId: string | null;
    reasons: string[];
  }>;
  pending: {
    offers: Record<string, number>;
    capacityReservations: Record<string, number>;
    sharedResources: Record<string, number>;
    manifests: { total: number; byPhase: Record<string, number> };
  };
}
```

Visão consolidada da Recuperação em um instante: TTL de heartbeat, último ciclo, estados de Runners e Runs ativos, Runs órfãos e pendências de Ofertas, Reservas de capacidade, recursos compartilhados e manifestos.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="ReconciliationSummary"></a>ReconciliationSummary

```ts signature
export interface ReconciliationSummary extends ReconcileSummary {
  expiredOffers: number;
  expiredSharedResources: number;
  expiredCapacity: number;
  releasedSharedResources: number;
  releasedCapacity: number;
  offerBlockedRuns: string[];
  reassignedRuns: string[];
  reassignmentBlockedRuns: string[];
  changed: boolean;
}
```

Resumo de um ciclo de reconcile: totais expirados ou liberados de Ofertas, Reservas de capacidade e recursos compartilhados, Runs bloqueados por Oferta ou reatribuição, Runs reatribuídos e indicador changed. Estende ReconcileSummary.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="RecordManifestReportsResult"></a>RecordManifestReportsResult

```ts signature
export interface RecordManifestReportsResult {
  runner: RunnerRecord;
  reportedAt: string;
  results: ManifestReportApplyResult[];
  changedRunIds: string[];
}
```

Resultado de recordManifestReports: Runner atualizado, instante do reporte, resultados por manifesto e identificadores de Runs alterados. Relatório inválido gera StoreError manifest-report-invalid.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="RequeueBlockedRunResult"></a>RequeueBlockedRunResult

```ts signature
export interface RequeueBlockedRunResult extends RunRecord {
  operation?: OperationRecord;
  deduplicated?: boolean;
}
```

Run criado por requeueBlockedRun (Retry ou Resposta humana) a partir de um Run bloqueado, com Operação estruturada opcional e indicador de deduplicação. Retorna null quando o Run não está bloqueado; violações de Missão e Task ratchet lançam StoreError.

**Learn:** [Retry](../../learn/context-and-recovery.md#retry)

## <a id="ReservationRecord"></a>ReservationRecord

```ts signature
export type ReservationRecord = SharedResourceReservation;
```

Alias do tipo SharedResourceReservation do core. Representa a Reserva de recurso compartilhado persistida, com chave opaca, Run proprietário, estado, TTL e Fencing token.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="ReviewPublicationRecord"></a>ReviewPublicationRecord

```ts signature
export interface ReviewPublicationRecord {
  reviewRunId: string;
  sourceRunId: string;
  projectId: string;
  repository: string;
  targetType: "pull-request" | "issue";
  targetNumber: number;
  prUrl: string | null;
  commitSha: string;
  verdict: string;
  status: string;
  commentId: string | null;
  error: string | null;
  updatedAt: string;
}
```

Estado da publicação de uma Revisão automatizada em PR ou Issue: Run de revisão e de origem, alvo, commit, veredito, status, comentário e erro sanitizado.

**Learn:** [Revisão automatizada](../../learn/delivery.md#revisao-automatizada)

## <a id="RunBaseSnapshot"></a>RunBaseSnapshot

```ts signature
export interface RunBaseSnapshot {
  ref: string;
  commit: string | null;
}
```

Snapshot da Base do projeto observada para um Run: ref e commit (ou null quando ausente).

**Learn:** [Base do projeto](../../learn/context-and-recovery.md#base-do-projeto)

## <a id="RunContextArtifactRecord"></a>RunContextArtifactRecord

```ts signature
export interface RunContextArtifactRecord extends ArtifactRecord {
  content: string | null;
}
```

Artefato persistido do Contexto do Run que inclui o conteúdo textual (ou null). Estende ArtifactRecord.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextLifecycle"></a>RunContextLifecycle

```ts signature
export interface RunContextLifecycle {
  packagedChecksum: string | null;
  finalizedChecksum: string | null;
  previousChecksum: string | null;
  finalized: boolean;
  packagedEvent?: boolean;
  finalizedEvent?: boolean;
  malformed?: boolean;
  packagedArtifactId?: string | null;
  packagedVersion?: number | null;
  packagedBytes?: number | null;
  finalizedArtifactId?: string | null;
  finalizedVersion?: number | null;
  finalizedBytes?: number | null;
}
```

Ciclo de vida persistido do Contexto do Run: checksums do Snapshot de execução empacotado, do Contexto finalizado e do anterior, indicador finalized, presença de eventos, sinal de malformação e metadados dos artefatos.

**Learn:** [Contexto finalizado](../../learn/context-and-recovery.md#contexto-finalizado)

## <a id="RunnerManifestReportRecord"></a>RunnerManifestReportRecord

```ts signature
export interface RunnerManifestReportRecord extends RunnerManifestReport {
  runnerId: string;
}
```

Relatório de manifesto de Runner persistido, incluindo runnerId além dos campos de RunnerManifestReport.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="RunnerRecord"></a>RunnerRecord

```ts signature
export interface RunnerRecord {
  id: string;
  name: string;
  kind: RunnerKind;
  profile: string;
  host: string;
  workspaceRoot: string;
  capabilities: RunnerCapabilities;
  measurementLimits: RunnerSignal[];
  margins: CapacityPolicy;
  metrics: RunnerSnapshot;
  lastSeen: string | null;
  reconciliationRequired: boolean;
  reconciledAt: string | null;
  manifestReports?: RunnerManifestReport[];
  manifestReportedAt?: string | null;
  stage: CapacityStage;
  stageUpdatedAt: string | null;
  recoveryVerifiedAt: string | null;
  stageReasons: string[];
  stageValues: CapacityStageValues | null;
}
```

Registro persistido de um Runner: identidade, tipo, perfil, host, raiz de trabalho, capacidades, limites de medição, margens, snapshot de métricas, última presença, estado de reconciliação, Estágio de capacidade, motivos e valores do estágio e verificação de recuperação.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="RunProjectSnapshot"></a>RunProjectSnapshot

```ts signature
export interface RunProjectSnapshot {
  name: string;
  baseBranch: string;
  policy: Record<string, unknown>;
}
```

Snapshot do projeto consumidor gravado no Run: nome, branch base e política vigente.

**Learn:** [Run](../../learn/overview.md#run)

## <a id="RunPublicationRecord"></a>RunPublicationRecord

```ts signature
export interface RunPublicationRecord {
  runId: string;
  projectId: string;
  repository: string | null;
  branch: string;
  branchOwnerRunId: string | null;
  baseBranch: string;
  baseSha: string;
  commitSha: string;
  status: string;
  remoteCommitSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  forcePush: boolean;
  reason: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}
```

Estado persistido da Publicação de código de um Run: branch e dono da branch, base, commit, status, commit remoto, PR, forcePush, motivo e erro.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="RunReconciliationState"></a>RunReconciliationState

```ts signature
export interface RunReconciliationState {
  runId: string;
  status: RunStatus;
  runnerId: string | null;
  fencingToken: number;
  runnerPresent: boolean;
  runner: {
    id: string;
    profile: string;
    present: boolean;
    health: HeartbeatHealth;
    reconciliationRequired: boolean;
    reconciledAt: string | null;
    manifestReportedAt: string | null;
  } | null;
  holder: RunHolder;
  state: "active" | "awaiting-reconciliation" | "orphaned" | "terminal";
  reasons: string[];
  manifestReports: RunnerManifestReportRecord[];
  lastReport: RunnerManifestReportRecord | null;
}
```

Estado detalhado de Recuperação de um Run: status, Runner e heartbeat, detentor, estado active/awaiting-reconciliation/orphaned/terminal, motivos, relatórios de manifesto e último relatório.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="RunRecord"></a>RunRecord

```ts signature
export interface RunRecord {
  id: string;
  projectId: string;
  task: TaskKind;
  ticketRef: string;
  prompt: string;
  status: RunStatus;
  priority: number;
  requirements: RunRequirements;
  modelTier: "economy" | "standard" | "premium";
  classification?: TicketClassification | null;
  assignedRunner: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  /** Absent in records that predate directed dispatch. */
  dispatch?: RunDispatch | null;
  selection: Record<string, unknown> | null;
  triggerId: string | null;
  issueNumber: number | null;
  issueId: string | null;
  issueRepository: string | null;
  issueAuthor: string | null;
  sliceId: string | null;
  missionId?: string | null;
  progressSeq: number;
  fencingToken: number;
  attempts?: string[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  previousRunId: string | null;
  lineageKind: RunLineageKind | null;
  visualCaptureContract?: VisualCaptureContract | null;
  reassignments?: RunReassignment[];
  projectSnapshot?: RunProjectSnapshot | null;
  baseSnapshot?: RunBaseSnapshot | null;
  origin?: TriggerOrigin | null;
  lineage?: TriggerLineage | null;
}
```

Registro persistido de um Run: Task, ticket, prompt, status, prioridade, requisitos, faixa de modelo, classificação, Runner atribuído, resultado, erro, seleção, vínculos de Trigger, Issue, recorte e Missão, progresso, Fencing token, linhagem, reatribuições, snapshots de projeto e base, origem e linhagem de Trigger.

**Learn:** [Run](../../learn/overview.md#run)

## <a id="RunReviewRecord"></a>RunReviewRecord

```ts signature
export interface RunReviewRecord {
  id: string;
  reviewRunId: string;
  sourceRunId: string;
  branchOwnerRunId?: string | null;
  projectId: string;
  status: RunReviewStatus;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  sourceContextChecksum: string;
  sourceDeliveryChecksum: string;
  reviewer: ReviewIdentity | null;
  verdict: ReviewVerdict | null;
  findings: ReviewFinding[];
  checks: ReviewCheck[];
  evidence: ReviewEvidence[];
  bindingChecksum: string | null;
  artifactChecksum: string | null;
  rejectionReasons: string[];
  failure: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}
```

Registro persistido de uma Revisão automatizada: Run de revisão e de origem, dono da branch, estado, vínculos de base, commit, diferencial e checksums, identidade do revisor, veredito, achados, verificações, evidências, checksums de vínculo e artefato, recusas e falha.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="RunReviewStatus"></a>RunReviewStatus

```ts signature
export type RunReviewStatus =
  | "scheduled"
  | "approved"
  | "findings"
  | "invalid"
  | "environment-failure"
  | "failed";
```

Estados de uma Revisão automatizada: scheduled, approved, findings, invalid, environment-failure ou failed.

**Learn:** [Revisão automatizada](../../learn/delivery.md#revisao-automatizada)

## <a id="RunReworkRecord"></a>RunReworkRecord

```ts signature
export interface RunReworkRecord {
  version: 1;
  id: string;
  reviewRunId: string;
  sourceRunId: string;
  reworkRunId: string | null;
  projectId: string;
  status: RunReworkStatus;
  attempt: number;
  maxAttempts: number;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  findings: ReviewFinding[];
  branchOwnerRunId: string;
  commitSha: string | null;
  createdAt: string;
  updatedAt: string;
}
```

Registro persistido de um ciclo de Rework: Run de revisão e de origem, Run de rework, estado, tentativa e limite, base e commit avaliado, achados, dono da branch e commit produzido.

**Learn:** [Rework](../../learn/delivery.md#rework)

## <a id="RunReworkStatus"></a>RunReworkStatus

```ts signature
export type RunReworkStatus = ReworkStatus;
```

Alias do tipo ReworkStatus do core; representa o estado do ciclo de Rework persistido em RunReworkRecord.

**Learn:** [Rework](../../learn/delivery.md#rework)

## <a id="RunValidationRecord"></a>RunValidationRecord

```ts signature
export interface RunValidationRecord {
  version: 1;
  id: string;
  validationRunId: string;
  sourceRunId: string;
  reviewRunId: string | null;
  branchOwnerRunId: string;
  projectId: string;
  status: RunValidationStatus;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef: string | null;
  sourceBaseCommit: string | null;
  trigger: string;
  conflictFiles: string[];
  composedTree: string | null;
  alreadyIntegrated: boolean;
  verdict: IntegrationValidationVerdict | null;
  evidence: IntegrationValidationEvidence[];
  bindingChecksum: string | null;
  artifactChecksum: string | null;
  rejectionReasons: string[];
  failure: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}
```

Registro persistido de uma Task Integration validation: Run de validação, origem e revisão, dono da branch, estado, base atual e de origem, commit avaliado, gatilho, conflitos, árvore composta, veredito, evidências, checksums, recusas e falha.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="RunValidationStatus"></a>RunValidationStatus

```ts signature
export type RunValidationStatus =
  | "scheduled"
  | "valid"
  | "conflict"
  | "invalid"
  | "environment-failure"
  | "failed";
```

Estados de uma Task Integration validation: scheduled, valid, conflict, invalid, environment-failure ou failed.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="SaveRunPublicationInput"></a>SaveRunPublicationInput

```ts signature
export interface SaveRunPublicationInput {
  runId: string;
  runnerId: string;
  repository: string | null;
  branch: string;
  branchOwnerRunId?: string | null;
  baseBranch: string;
  baseSha: string;
  commitSha: string;
  status: string;
  remoteCommitSha?: string | null;
  prNumber?: number | null;
  prUrl?: string | null;
  forcePush?: boolean;
  reason?: string | null;
  error?: string | null;
}
```

Entrada de saveRunPublication: Run, Runner, repositório, branch, dono da branch opcional, base, commit, status, commit remoto, PR, forcePush, motivo e erro. O método recusa Run inativo, Task não escrita, status inválido, branch divergente e conflitos com StoreError publication-rejected ou publication-conflict.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="ScheduledReviewResult"></a>ScheduledReviewResult

```ts signature
export interface ScheduledReviewResult {
  review: RunReviewRecord;
  run: RunRecord;
  created: boolean;
}
```

Resultado de createScheduledReview: registro da Revisão, Run agendado e indicador de criação (false quando reaproveita revisão existente).

**Learn:** [Revisão automatizada](../../learn/delivery.md#revisao-automatizada)

## <a id="ScheduledValidationResult"></a>ScheduledValidationResult

```ts signature
export interface ScheduledValidationResult {
  validation: RunValidationRecord;
  run: RunRecord;
  created: boolean;
}
```

Resultado de createScheduledIntegrationValidation: registro da validação, Run agendado e indicador de criação (false quando reaproveita validação existente).

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="SliceRecord"></a>SliceRecord

```ts signature
export interface SliceRecord {
  id: string;
  projectId: string;
  runId: string;
  repository: string | null;
  issueNumber: number | null;
  key: string;
  title: string;
  description: string;
  dependencies: string[];
  readinessCriteria: string[];
  paths: string[];
  githubIssueNumber: number | null;
  githubIssueId: string | null;
  githubLinkedAt: string | null;
  implementRunIds: string[];
  createdAt: string;
}
```

Recorte persistido de uma decomposição: projeto, Run, repositório, Issue, chave, título, descrição, dependências, critérios de prontidão, vínculo com sub-Issue do GitHub e Runs de implementação.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao)

## <a id="StoredReviewValidation"></a>StoredReviewValidation

```ts signature
export type StoredReviewValidation =
  | StoredReviewSuccess
  | StoredReviewFailure;
```

Resultado da validação do artefato de Revisão armazenado: sucesso com revisão, artefato, resumo, checksum e produtores, ou falha com motivos de recusa, erro, revisão, checksum e revisor.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="StoredValidationValidation"></a>StoredValidationValidation

```ts signature
export type StoredValidationValidation =
  StoredValidationSuccess | StoredValidationFailure;
```

Resultado da validação do artefato de Task Integration validation armazenado: sucesso com validação, artefato, resumo e checksum, ou falha com motivos de recusa, erro, validação e checksum.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="StoreError"></a>StoreError

```ts signature
export declare class StoreError extends Error {
  readonly code: StoreErrorCode;
  constructor(code: StoreErrorCode, message: string);
}
```

Erro de domínio lançado pelo FactoryStore e seus auxiliares, com código readonly em StoreErrorCode e mensagem. O nome é fixado em "StoreError".

**Learn:** [Orchestrator](../../learn/overview.md#orchestrator)

## <a id="StoreErrorCode"></a>StoreErrorCode

```ts signature
export type StoreErrorCode =
  | "lineage-conflict"
  | "previous-context-unavailable"
  | "context-conflict"
  | "context-missing"
  | "context-already-finalized"
  | "context-rejected"
  | "artifact-rejected"
  | "visual-evidence-rejected"
  | "invalid-capture-contract"
  | "approved-reference-rejected"
  | "visual-evidence-derivative-rejected"
  | "manifest-report-invalid"
  | "publication-rejected"
  | "publication-conflict"
  | "decision-definition-conflict"
  | "decision-definition-invalid"
  | "decision-definition-not-found"
  | "decision-observation-not-found"
  | "historical-case-set-conflict"
  | "historical-case-set-invalid"
  | "historical-case-set-not-found"
  | "decision-evaluation-invalid"
  | "metric-definition-conflict"
  | "metric-definition-invalid"
  | "metric-definition-not-found"
  | "metric-snapshot-not-found"
  | "integration-rejected"
  | "integration-conflict"
  | "environment-publication-rejected"
  | "environment-publication-conflict"
  | "operation-rejected"
  | "operation-resolution-conflict"
  | "review-rejected"
  | "run-not-found"
  | "project-not-found"
  | "mission-invalid"
  | "mission-exists"
  | "mission-not-found"
  | "mission-project-mismatch"
  | "budget-invalid"
  | "budget-scope-not-found"
  | "budget-below-reserved"
  | "maintenance-invalid"
  | "maintenance-project-not-found"
  | "ratchet-invalid"
  | "ratchet-project-not-found"
  | "ratchet-item-exists"
  | "ratchet-item-not-found"
  | "quota-invalid"
  | "quota-below-used"
  | "retro-proposal-not-found"
  | "retro-proposal-not-pending"
  | "retro-proposal-invalid"
  | "retro-proposal-decision-conflict"
  | "work-ref-invalid"
  | "work-dependency-cycle"
  | "work-dependency-not-found"
  | "price-exists"
  | "spec-not-found"
  | "spec-conflict"
  | "run-not-cancellable"
  | "run-not-queued"
  | "runner-not-found"
  | "rework-not-available"
  | "special-task-trigger-required"
  | "recursive-self-maintenance-trigger"
  | "qa-rejected";
```

União de códigos de erro de domínio do store, cobrindo contexto, artefatos, manifestos, publicação, decisões, métricas, integração, publicação em ambiente, operações, revisão, Run, projeto, Missão, orçamento, manutenção, Ratchet, cotas, Retro e restrições de Trigger.

**Learn:** [Orchestrator](../../learn/overview.md#orchestrator)

## <a id="StructuredTriggerAcceptance"></a>StructuredTriggerAcceptance

```ts signature
export interface StructuredTriggerAcceptance {
  status: "accepted" | "deduplicated";
  trigger: TriggerRecord;
  run: RunRecord | null;
  triggerId: string;
  runId: string | null;
  operation: OperationRecord;
}
```

Resultado de acceptStructuredTrigger: status accepted ou deduplicated, Trigger e Run resultantes (Run pode ser null), identificadores e Operação estruturada registrada.

**Learn:** [Trigger](../../learn/overview.md#trigger)

## <a id="StructuredTriggerInput"></a>StructuredTriggerInput

```ts signature
export interface StructuredTriggerInput {
  projectId: string;
  task: TaskKind;
  ticketRef: string;
  prompt: string;
  priority: number;
  requirements: RunRequirements;
  modelTier: "economy" | "standard" | "premium";
  author: string;
  identity: string;
  stateDigest: string;
  labelOrCommand?: string;
  id?: string;
  sliceId?: string | null;
  missionId?: string | null;
  dispatch?: RunDispatch | null;
  classification?: TicketClassification;
  labels?: string[];
  visualCaptureContract?: VisualCaptureContract | null;
  triggerId?: string | null;
  origin?: TriggerOrigin | null;
  lineage?: TriggerLineage | null;
  operation: RecordOperationInput;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Entrada de acceptStructuredTrigger: projeto, Task, ticket, prompt, prioridade, requisitos, faixa de modelo, autor, identidade, stateDigest, rótulo ou comando, identificadores opcionais, recorte, Missão, classificação, rótulos, Trigger de origem, origem e linhagem, Operação estruturada e segredos conhecidos. Task ratchet é recusada com StoreError special-task-trigger-required.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="TriggerRecord"></a>TriggerRecord

```ts signature
export interface TriggerRecord {
  id: string;
  projectId: string;
  repository: string | null;
  issueNumber: number | null;
  issueId: string | null;
  issueAuthor: string | null;
  eventType: GitHubEventType | "manual";
  labelOrCommand: string;
  task: TaskKind;
  author: string;
  identity: string;
  stateDigest: string;
  status: string;
  runId: string | null;
  createdAt: string;
  origin?: TriggerOrigin | null;
  lineage?: TriggerLineage | null;
}
```

Trigger persistido: projeto, repositório e Issue opcionais, tipo de evento (GitHub ou manual), rótulo ou comando, Task, autor, identidade, stateDigest, status, Run vinculado, criação, origem e linhagem.

**Learn:** [Trigger](../../learn/overview.md#trigger)

## <a id="RunnerSaturationTransferOutcome"></a>RunnerSaturationTransferOutcome

```ts signature
export type RunnerSaturationTransferOutcome =
  | {
      status: "transferred";
      run: RunRecord;
      decision: SelectionDecision;
      selection: Record<string, unknown>;
      offer: RunnerOffer;
      capacityReservation: CapacityReservationRecord;
      fromFencingToken: number;
      toFencingToken: number;
    }
  | { status: "blocked"; decision: SelectionDecision }
  | { status: "conflict"; decision: SelectionDecision; error: string }
  | { status: "inactive" };
```

Resultado de uma transferência transacional de Run por saturação de Runner: `transferred` com Run, decisão de seleção, payload de auditoria, nova Oferta, Reserva de capacidade e tokens de fencing anterior e novo; `blocked` com a decisão sem escolha; `conflict` com decisão e erro; ou `inactive` quando o Run não está ativo, o detentor ou token de fencing não coincide.

**Learn:** [Fallback por saturação do Runner](../../learn/decisions.md#fallback-por-saturacao-do-runner)

## <a id="RunDispatch"></a>RunDispatch

```ts signature
export interface RunDispatch {
  runnerId?: string;
  /** `provider/model#effort`, one of the models the project allows. */
  model?: string;
}
```

Runner e modelo que uma pessoa fixou para o Run. Campo ausente deixa a escolha com a IntraCode.

**Learn:** [Controle de Run](../../learn/delivery.md#controle-de-run)
