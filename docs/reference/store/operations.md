# Operações, integração e manutenção

Registros de Operação estruturada, integração, Entrega publicada e manutenção exportados por `@software-factory/store`. Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="AcceptedEnvironmentPublicationEvent"></a>AcceptedEnvironmentPublicationEvent

```ts signature
export interface AcceptedEnvironmentPublicationEvent {
  runId: string | null;
  type: string;
  data: Record<string, unknown>;
  idempotencyKey?: string;
}
```

Evento aceito atomicamente com o registro de Entrega publicada: Run opcional, tipo, dados e chave de idempotência opcional.

**Learn:** [Entrega publicada](../../learn/delivery.md#entrega-publicada)

## <a id="RecordRunEnvironmentPublicationInput"></a>RecordRunEnvironmentPublicationInput

```ts signature
export interface RecordRunEnvironmentPublicationInput {
  id?: string;
  runId: string;
  projectId: string;
  environment: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  operationId?: string | null;
  actor: OperationActor;
  proofIds?: string[];
  evidence?: ProofEvidenceEntry[];
  cleanup?: OperationCleanupAudit;
  createdAt?: string;
}
```

Entrada de acceptRunEnvironmentPublication: Run, projeto, ambiente, base, commit avaliado, Operação estruturada opcional, ator, provas, evidências, limpeza e criação. Conflito de ambiente ou commit gera StoreError environment-publication-conflict; Run ausente gera environment-publication-rejected.

**Learn:** [Entrega publicada](../../learn/delivery.md#entrega-publicada)

## <a id="RunEnvironmentPublicationRecord"></a>RunEnvironmentPublicationRecord

```ts signature
export interface RunEnvironmentPublicationRecord {
  version: 1;
  id: string;
  runId: string;
  projectId: string;
  environment: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  operationId: string | null;
  actor: OperationActor;
  status: "published";
  proofIds: string[];
  evidence: ProofEvidenceEntry[];
  cleanup: OperationCleanupAudit;
  createdAt: string;
}
```

Registro persistido de Entrega publicada: versão 1, Run, projeto, ambiente, base, commit avaliado, operação, ator, status published, provas, evidências, limpeza e criação.

**Learn:** [Entrega publicada](../../learn/delivery.md#entrega-publicada)

## <a id="CreateRunIntegrationIntentInput"></a>CreateRunIntegrationIntentInput

```ts signature
export interface CreateRunIntegrationIntentInput {
  operationId: string;
  runId: string;
  projectId: string;
  branch: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  actor: OperationActor;
}
```

Entrada de createRunIntegrationIntent: identificador da operação, Run, projeto, branch, base, commit avaliado e ator. Cria a intenção pendente antes da execução da integração.

**Learn:** [Entrega integrada](../../learn/delivery.md#entrega-integrada)

## <a id="FinishRunIntegrationIntentInput"></a>FinishRunIntegrationIntentInput

```ts signature
export interface FinishRunIntegrationIntentInput {
  status: "accepted" | "failed";
  error?: string | null;
  cleanup?: OperationCleanupAudit;
  workspacePath?: string | null;
}
```

Entrada para concluir uma intenção de integração: status accepted ou failed, erro opcional, limpeza e caminho da worktree temporária.

**Learn:** [Entrega integrada](../../learn/delivery.md#entrega-integrada)

## <a id="RunIntegrationIntentRecord"></a>RunIntegrationIntentRecord

```ts signature
export interface RunIntegrationIntentRecord {
  version: 1;
  operationId: string;
  runId: string;
  projectId: string;
  branch: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  status: RunIntegrationIntentStatus;
  workspacePath: string | null;
  workspaceOwned: boolean;
  cleanup: OperationCleanupAudit;
  actor: OperationActor;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}
```

Intenção de integração persistida: versão 1, operação, Run, projeto, branch, base, commit avaliado, status, workspace e posse da worktree, limpeza, ator, erro e timestamps.

**Learn:** [Entrega integrada](../../learn/delivery.md#entrega-integrada)

## <a id="RunIntegrationIntentStatus"></a>RunIntegrationIntentStatus

```ts signature
export type RunIntegrationIntentStatus =
  | "pending"
  | "accepted"
  | "failed";
```

Estados de uma intenção de integração: pending, accepted ou failed.

**Learn:** [Entrega integrada](../../learn/delivery.md#entrega-integrada)

## <a id="AcceptedIntegrationEvent"></a>AcceptedIntegrationEvent

```ts signature
export interface AcceptedIntegrationEvent {
  runId: string | null;
  type: string;
  data: Record<string, unknown>;
  idempotencyKey?: string;
}
```

Evento aceito atomicamente com o registro de Entrega integrada: Run opcional, tipo, dados e chave de idempotência opcional.

**Learn:** [Entrega integrada](../../learn/delivery.md#entrega-integrada)

## <a id="RecordRunIntegrationInput"></a>RecordRunIntegrationInput

```ts signature
export interface RecordRunIntegrationInput {
  id?: string;
  runId: string;
  projectId: string;
  branch: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  integratedCommit: string;
  alreadyIntegrated?: boolean;
  validationRunId?: string | null;
  operationId?: string | null;
  actor: OperationActor;
  cleanup?: OperationCleanupAudit;
  status?: "integrated";
  createdAt?: string;
}
```

Entrada de acceptRunIntegration: Run, projeto, branch, base, commit avaliado e integrado, indicador de já integrado, Run de validação, operação, ator, limpeza, status integrated e criação. Vínculo divergente gera StoreError integration-conflict; Run ausente gera integration-rejected.

**Learn:** [Entrega integrada](../../learn/delivery.md#entrega-integrada)

## <a id="RunIntegrationRecord"></a>RunIntegrationRecord

```ts signature
export interface RunIntegrationRecord {
  version: 1;
  id: string;
  runId: string;
  projectId: string;
  branch: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  integratedCommit: string;
  alreadyIntegrated: boolean;
  validationRunId: string | null;
  operationId: string | null;
  actor: OperationActor;
  status: "integrated";
  cleanup: OperationCleanupAudit;
  createdAt: string;
}
```

Registro persistido de Entrega integrada: versão 1, Run, projeto, branch, base, commit avaliado e integrado, indicador de já integrado, Run de validação, operação, ator, status integrated, limpeza e criação.

**Learn:** [Entrega integrada](../../learn/delivery.md#entrega-integrada)

## <a id="MaintenanceBlockedRunRecord"></a>MaintenanceBlockedRunRecord

```ts signature
export interface MaintenanceBlockedRunRecord extends MaintenanceBlockedRunView {
  result: Record<string, unknown> | null;
}
```

Run de manutenção bloqueado exibido na visão de manutenção: identificação do Run, projeto, Task, ticket, status, motivo, erro, resultado persistido e timestamps.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceCapacityRecord"></a>MaintenanceCapacityRecord

```ts signature
export interface MaintenanceCapacityRecord {
  projectId: string;
  maxConcurrentRuns: number;
  createdAt: string;
  updatedAt: string;
}
```

Limite persistido de Runs de manutenção ativos por projeto: projectId, maxConcurrentRuns e timestamps.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceOverviewRecord"></a>MaintenanceOverviewRecord

```ts signature
export interface MaintenanceOverviewRecord {
  limits: MaintenanceLimitState[];
  blockedRuns: MaintenanceBlockedRunRecord[];
  generatedAt: string;
}
```

Visão consolidada de manutenção: limites por projeto, Runs de manutenção bloqueados e instante de geração.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="OperationRecord"></a>OperationRecord

```ts signature
export interface OperationRecord extends OperationAudit {
  triggerId: string | null;
  runId: string | null;
}
```

Operação estruturada persistida: auditoria completa (ator, entrada, Decisão de política, políticas, alternativas, Recomendação opcional, escolha efetiva, resultado e limpeza) com Trigger e Run vinculados opcionais.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="RecordOperationInput"></a>RecordOperationInput

```ts signature
export interface RecordOperationInput extends Omit<OperationAudit, "createdAt"> {
  createdAt?: string;
  triggerId?: string | null;
  runId?: string | null;
}
```

Entrada para registrar uma Operação estruturada: auditoria sem createdAt obrigatório, com criação, Trigger e Run opcionais.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="RunnerSaturationTransferInput"></a>RunnerSaturationTransferInput

```ts signature
export interface RunnerSaturationTransferInput {
  runId: string;
  fromRunnerId: string;
  fencingToken: number;
  fallback: SelectionFallbackContext;
  selection: SelectExecutionInput;
  heartbeatTtlMs: number;
  offerTtlMs: number;
  trigger: string;
  /** Attempt count recorded in the atomic `selection.decided` audit event. */
  selectionAttempt?: number;
}
```

Entrada da transferência transacional de Run ativo por saturação: Run, Runner de origem, token de fencing esperado, contexto de fallback, seleção de execução, janelas de heartbeat e Oferta, gatilho da operação e número opcional da tentativa no evento `selection.decided`.

**Learn:** [Fallback por saturação do Runner](../../learn/decisions.md#fallback-por-saturacao-do-runner), [Fencing token](../../learn/capacity.md#fencing-token)
