# Provas, filas, Ratchet e Retro

Registros de Prova, Base do projeto, Regime de fila, Task Ratchet e Proposta Retro exportados por `@software-factory/store`. Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="ProjectBaseObservationInput"></a>ProjectBaseObservationInput

```ts signature
export interface ProjectBaseObservationInput {
  projectId: string;
  ref: string;
  commit: string;
  /**
   * Commit recorded before the remote was read. When another observer has
   * recorded a different one since, this observation is old and is dropped.
   */
  previousCommit?: string | null;
}
```

Entrada de observeProjectBase: projeto, ref e commit observados para atualizar a Base do projeto. Ref ou commit inválido lança Error; projeto ausente retorna null.

**Learn:** [Base do projeto](../../learn/context-and-recovery.md#base-do-projeto)

## <a id="ProjectBaseObservationResult"></a>ProjectBaseObservationResult

```ts signature
export interface ProjectBaseObservationResult {
  projectId: string;
  base: ProjectBaseSnapshot;
  previousBase: { ref: string; commit: string } | null;
  changed: boolean;
  invalidated: ProofRecord[];
  invalidatedVisualReviews?: RunVisualReviewRecord[];
}
```

Resultado de observeProjectBase: projeto, snapshot da base, base anterior opcional, indicador changed e Provas invalidadas.

**Learn:** [Base do projeto](../../learn/context-and-recovery.md#base-do-projeto)

## <a id="ProjectBaseSnapshot"></a>ProjectBaseSnapshot

```ts signature
export interface ProjectBaseSnapshot {
  ref: string;
  commit: string;
  observedAt: string;
}
```

Snapshot da Base do projeto: ref, commit e instante de observação.

**Learn:** [Base do projeto](../../learn/context-and-recovery.md#base-do-projeto)

## <a id="ProofEvidenceEntry"></a>ProofEvidenceEntry

```ts signature
export interface ProofEvidenceEntry {
  kind: string;
  checksum: string;
}
```

Entrada de evidência anexada a uma Prova: tipo (kind) e checksum.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofRecord"></a>ProofRecord

```ts signature
export interface ProofRecord {
  id: string;
  runId: string;
  projectId: string;
  kind: ProofKind;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  evidence: ProofEvidenceEntry[];
  validity: ProofValidityState;
  staleReason: ProofStaleReason | null;
  staleDetails: Record<string, unknown>;
  invalidatedAt: string | null;
  invalidatedByCommit: string | null;
  createdAt: string;
  updatedAt: string;
}
```

Prova persistida de entrega, verificação, revisão ou validação: Run, projeto, tipo, base e commit avaliado, evidências, validade current ou stale, motivo e detalhes de obsolescência, invalidação e timestamps.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ApplyImplementationPauseInput"></a>ApplyImplementationPauseInput

```ts signature
export interface ApplyImplementationPauseInput {
  projectId: string;
  kind: "pause-implementations" | "resume-implementations";
  mode: "paused" | "active";
  reason: string;
  operation: RecordOperationInput;
}
```

Entrada de applyImplementationPauseOperation: projeto, tipo pause-implementations ou resume-implementations, modo paused ou active, motivo e Operação estruturada.

**Learn:** [Pausa e retomada](../../learn/queues-and-maintenance.md#pausa-e-retomada)

## <a id="ApplyImplementationPauseOutcome"></a>ApplyImplementationPauseOutcome

```ts signature
export interface ApplyImplementationPauseOutcome {
  projectRow: QueryResultRow;
  queueState: ProjectQueueState;
  queueRegime: QueueRegimeRecord;
  operation: OperationRecord;
}
```

Resultado persistido da pausa ou retomada explícita: linha atualizada do projeto, estado da fila (ProjectQueueState), Regime de fila e Operação estruturada. Em FactoryStore, projeto inexistente lança StoreError project-not-found.

**Learn:** [Pausa e retomada](../../learn/queues-and-maintenance.md#pausa-e-retomada)

## <a id="QueueRecord"></a>QueueRecord

```ts signature
export interface QueueRecord {
  projectId: string;
  task: TaskKind;
  status: RunStatus;
  count: number;
  updatedAt: string;
}
```

Projeção persistida da fila por projeto, Task e status: contagem e instante de atualização.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="QueueRegimeRecord"></a>QueueRegimeRecord

```ts signature
export interface QueueRegimeRecord {
  projectId: string;
  regime: QueueRegime;
  implementationPaused: boolean;
  threshold: number;
  reviewQueueLength: number;
  reviewQueueByTask: Record<ReviewQueueTask, number>;
  pausedTasks: TaskKind[];
  source: "policy" | "threshold";
  reason: string;
  updatedAt: string;
}
```

Regime de fila persistido por projeto: regime open ou paused, indicador de implementação pausada, limiar, tamanho da fila de revisão, contagem por Task de revisão, Tasks pausadas, origem policy ou threshold, motivo e atualização.

**Learn:** [Regime de fila](../../learn/queues-and-maintenance.md#regime-de-fila)

## <a id="RatchetOverviewRecord"></a>RatchetOverviewRecord

```ts signature
export interface RatchetOverviewRecord {
  configs: RatchetConfigView[];
  debtItems: RatchetDebtItemView[];
  selections: RatchetSelectionView[];
  generatedAt: string;
}
```

Visão consolidada do Ratchet: configurações, Itens de dívida delimitados, seleções e instante de geração.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetRunSummary"></a>RatchetRunSummary

```ts signature
export interface RatchetRunSummary {
  id: string;
  status: string;
  task: string;
  ticketRef: string;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}
```

Resumo do Run vinculado a uma seleção do Ratchet: identificador, status, Task, ticket, erro e timestamps.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetSelectionRecord"></a>RatchetSelectionRecord

```ts signature
export interface RatchetSelectionRecord {
  id: string;
  projectId: string;
  runId: string | null;
  debtItemId: string | null;
  debtItemKey: string | null;
  title: string | null;
  status: RatchetSelectionStatus;
  reason: string | null;
  triggerSource: "clock" | "policy";
  triggerAt: string;
  scope: RatchetScope | null;
  evidence: string[];
  limits: { maxFiles?: number; maxChangedLines?: number };
  admission: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}
```

Seleção persistida de um Item de dívida delimitado: Run, item, status, motivo, origem clock ou policy, instante do disparo, escopo, evidências, limites de arquivos e linhas, admissão e timestamps.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="RatchetSelectionStatus"></a>RatchetSelectionStatus

```ts signature
export type RatchetSelectionStatus = "selected" | "blocked" | "skipped";
```

Estados de uma seleção do Ratchet: selected, blocked ou skipped.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetSelectionView"></a>RatchetSelectionView

```ts signature
export interface RatchetSelectionView extends RatchetSelectionRecord {
  run: RatchetRunSummary | null;
  publication: RunPublicationRecord | null;
}
```

Seleção do Ratchet acompanhada do resumo do Run e do registro de Publicação de código opcionais.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetTriggerResult"></a>RatchetTriggerResult

```ts signature
export interface RatchetTriggerResult {
  status: RatchetSelectionStatus | "skipped";
  reason: string | null;
  selection: RatchetSelectionView | null;
  run: RunRecord | null;
  decision: {
    allowed: boolean;
    reason: string;
    message: string | null;
    budget: unknown;
    capacity: unknown;
    task?: string;
    projectId?: string;
  } | null;
  artifact: {
    kind: string;
    path: string;
    checksum: string;
  } | null;
}
```

Resultado de triggerRatchet: status, motivo, seleção e Run opcionais, decisão de admissão de orçamento e capacidade e artefato checksumado da seleção.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="ApplyRetroProposalDecisionInput"></a>ApplyRetroProposalDecisionInput

```ts signature
export interface ApplyRetroProposalDecisionInput {
  proposalId: string;
  projectId: string;
  decision: RetroProposalDecisionRecord;
  work?: RetroProposalAcceptedWork | null;
  operation: RecordOperationInput;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Entrada de applyRetroProposalDecision: proposta, projeto, decisão humana, trabalho aceito opcional, Operação estruturada e segredos conhecidos. A proposta precisa estar pending; ausência, decisão repetida ou trabalho inválido geram StoreError retro-proposal-not-found, retro-proposal-not-pending, retro-proposal-invalid ou retro-proposal-decision-conflict.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="ListRetroProposalsOptions"></a>ListRetroProposalsOptions

```ts signature
export interface ListRetroProposalsOptions {
  projectId?: string;
  status?: RetroProposalStatus | string;
  limit?: number;
}
```

Filtros de listRetroProposals: projeto, status e limite (padrão 100, máximo 500).

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroProposalRecord"></a>RetroProposalRecord

```ts signature
export interface RetroProposalRecord extends RetroProposalDraft {
  id: string;
  status: RetroProposalStatus;
  createdAt: string;
  updatedAt: string;
  decidedAt?: string | null;
  decision?: RetroProposalDecisionRecord | null;
}
```

Proposta Retro persistida: campos do rascunho, identificador, status, criação, atualização e decisão opcional com instante de decisão.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="prepareReworkDecision"></a>prepareReworkDecision

```ts signature
type __PoolClient = Parameters<typeof import("@software-factory/store").prepareReworkDecision>[0];
type __StoredReviewSuccess = Parameters<typeof import("@software-factory/store").prepareReworkDecision>[2];
type __PreparedReworkDecision = Awaited<ReturnType<typeof import("@software-factory/store").prepareReworkDecision>>;
export declare function prepareReworkDecision(client: __PoolClient, reviewRunRow: {
  id: string;
  project_id: string;
}, validation: __StoredReviewSuccess): Promise<__PreparedReworkDecision>;
```

Prepara, dentro da transação, a decisão de Rework para uma revisão bem-sucedida: mescla achados visuais da Revisão visual anexada ao resultado da revisão, forçando veredito `findings` quando há achado visual. Retorna `{ action: "none" }` quando não há achados, `{ action: "schedule", request, attempt, maxAttempts, sourceRun, restoration }` quando cabe novo Rework dentro do limite da política, ou `{ action: "exhausted", ... }` com achados e identificadores quando o limite foi atingido. Consulta Run fonte, política e Rework anterior; erros de banco podem propagar.

**Learn:** [Rework visual](../../learn/visual-evidence.md#rework-visual), [Rework](../../learn/delivery.md#rework), [Limite de tentativas de Rework](../../learn/delivery.md#limite-de-tentativas-de-rework)

## <a id="SpecRecord"></a>SpecRecord

```ts signature
export interface SpecRecord {
  id: string;
  projectId: string;
  title: string;
  approvedVersion: number | null;
  /** The version in force: the approved one, or else the last answer. */
  currentVersion: number | null;
  approvedBy: string | null;
  issue: { repository: string; number: number } | null;
  missionId: string | null;
  createdAt: string;
  turns: SpecTurn[];
}
```

Uma Spec com as mensagens, a versão atual e a versão aprovada.

**Learn:** [Spec](../../learn/delivery.md#spec)

## <a id="SpecTurn"></a>SpecTurn

```ts signature
export interface SpecTurn {
  version: number;
  message: string;
  actor: string;
  runId: string | null;
  runStatus: RunStatus | null;
  reply: string | null;
  /** Null until the Run succeeds with a valid Spec. */
  document: SpecDocument | null;
  createdAt: string;
}
```

Uma mensagem de uma pessoa e a versão que o arquiteto devolveu.

**Learn:** [Spec](../../learn/delivery.md#spec)
