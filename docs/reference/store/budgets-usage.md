# Orçamento, cotas e uso

Registros de Orçamento, Cota, uso por tentativa e custo por Entrega aceita exportados por `@software-factory/store`. Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="AttemptReservationOutcome"></a>AttemptReservationOutcome

```ts signature
export type AttemptReservationOutcome =
  | {
      status: "reserved";
      attempt: number;
      amountUsd: number;
      reservationId: string | null;
      budgetReservation: BudgetReservationRecord | null;
      quotaUnits?: number;
      quotaReservationId?: string | null;
      quotaReservation?: QuotaReservationRecord | null;
    }
  | { status: "rejected"; reason: "inactive" }
  | {
      status: "rejected";
      reason: "budget";
      budget: AttemptBudgetDecision;
    }
  | {
      status: "rejected";
      reason: "quota";
      quota: AttemptQuotaDecision;
    };
```

Resultado de reserveAttempt: reservado com tentativa, valor em USD, identificador da reserva, BudgetReservationRecord e dados opcionais de Cota, ou rejeitado por Run inativo (inactive), Orçamento (budget) ou Cota (quota), carregando a decisão correspondente.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="BudgetDebitRecord"></a>BudgetDebitRecord

```ts signature
export interface BudgetDebitRecord {
  scope: BudgetScope;
  scopeId: string;
  amountUsd: number;
  remainingBeforeUsd: number;
  remainingAfterUsd: number;
}
```

Débito aplicado a um escopo de Orçamento em uma reserva atômica: escopo, scopeId, valor debitado e saldos restantes antes e depois.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="BudgetReconciliationStatus"></a>BudgetReconciliationStatus

```ts signature
export type BudgetReconciliationStatus =
  | "reserved"
  | "reconciled"
  | "capped"
  | "no-usage";
```

Status da reconciliação de uma reserva de Orçamento: reserved, reconciled, capped ou no-usage.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="BudgetRecord"></a>BudgetRecord

```ts signature
export interface BudgetRecord {
  scope: BudgetScope;
  scopeId: string;
  projectId: string;
  limitUsd: number;
  reservedUsd: number;
  remainingUsd: number;
  createdAt: string;
  updatedAt: string;
}
```

Orçamento persistido por escopo (run, project, mission ou maintenance): limite em USD, valor reservado, restante e timestamps.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="BudgetReservationRecord"></a>BudgetReservationRecord

```ts signature
export interface BudgetReservationRecord {
  id: string;
  runId: string;
  projectId: string;
  missionId: string | null;
  attempt: number;
  runnerId: string;
  spec: string;
  amountUsd: number;
  createdAt: string;
  scopes: BudgetDebitRecord[];
  actualCostUsd?: number | null;
  settledUsd?: number | null;
  cappedUsd?: number;
  reconciliationStatus?: BudgetReconciliationStatus;
  reconciledAt?: string | null;
  /** Recalibrated estimate and history that set the reserved amount. */
  estimate?: SelectionEstimate | null;
}
```

Reserva atômica de Orçamento de uma tentativa: Run, projeto, Missão, tentativa, Runner, spec, valor reservado, débitos por escopo e dados opcionais de custo real, conciliação, valor limitado e estimativa recalibrada.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="CostPerAcceptedDeliveryMetricQueryOptions"></a>CostPerAcceptedDeliveryMetricQueryOptions

```ts signature
export interface CostPerAcceptedDeliveryMetricQueryOptions {
  definitionVersion?: number;
  runId?: string;
  projectId?: string;
  missionId?: string;
  now?: Date | string;
}
```

Filtros de getCostPerAcceptedDeliveryMetrics: versão da definição de métrica, Run, projeto, Missão e instante de referência.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="QuotaDebitRecord"></a>QuotaDebitRecord

```ts signature
export interface QuotaDebitRecord {
  provider: string;
  account: string;
  model: string;
  window: QuotaWindow;
  units: number;
  usedBeforeUnits: number;
  usedAfterUnits: number;
  windowStartedAt: string;
  windowResetsAt: string;
}
```

Débito de Cota aplicado em uma reserva: provedor, conta, modelo, janela, unidades debitadas, uso antes e depois e limites da janela.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="QuotaRecord"></a>QuotaRecord

```ts signature
export interface QuotaRecord {
  provider: string;
  account: string;
  model: string;
  window: QuotaWindow;
  limitUnits: number;
  usedUnits: number;
  remainingUnits: number;
  windowStartedAt: string;
  windowResetsAt: string;
  createdAt: string;
  updatedAt: string;
}
```

Estado persistido de uma Cota compartilhada por provedor, conta, modelo e janela: limite, usado, restante e início e reset da janela.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="QuotaReservationRecord"></a>QuotaReservationRecord

```ts signature
export interface QuotaReservationRecord {
  id: string;
  runId: string;
  projectId: string;
  missionId: string | null;
  attempt: number;
  runnerId: string;
  spec: string;
  units: number;
  createdAt: string;
  debits: QuotaDebitRecord[];
}
```

Reserva atômica de Cota de uma tentativa: Run, projeto, Missão, tentativa, Runner, spec, unidades e débitos aplicados.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="AttemptUsageRecord"></a>AttemptUsageRecord

```ts signature
export interface AttemptUsageRecord {
  id: string;
  runId: string;
  projectId: string;
  missionId: string | null;
  task: TaskKind;
  attempt: number;
  runnerId: string;
  harness: string;
  provider: string;
  model: string;
  effort: ModelEffort | null;
  spec: string;
  tokens: AttemptUsageTokens;
  costUsd: number | null;
  durationMs: number;
  outcome: AttemptUsageOutcome;
  failureCause: FallbackCause | null;
  reportedAt: string;
  createdAt: string;
}
```

Registro de uso por tentativa persistido e sanitizado: Run, projeto, Missão, Task, tentativa, Runner, Harness, provedor, modelo, esforço, spec, tokens, custo em USD, duração, resultado, causa de falha, reporte e criação.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="ListAttemptUsageOptions"></a>ListAttemptUsageOptions

```ts signature
export interface ListAttemptUsageOptions {
  runId?: string;
  projectId?: string;
  missionId?: string;
  task?: string;
  spec?: string;
  limit?: number;
  /** Keep the newest `limit` rows while returning them chronologically. */
  latest?: boolean;
}
```

Filtros opcionais de listAttemptUsage: runId, projectId, missionId, task, spec e limite.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="RecordAttemptUsageInput"></a>RecordAttemptUsageInput

```ts signature
export interface RecordAttemptUsageInput {
  runId: string;
  runnerId: string;
  fencingToken: number;
  report: AttemptUsageReport;
}
```

Entrada de recordAttemptUsage: Run, Runner, Fencing token opcional e relatório de uso por tentativa.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="RecordAttemptUsageOutcome"></a>RecordAttemptUsageOutcome

```ts signature
export type RecordAttemptUsageOutcome =
  | {
      status: "recorded" | "duplicate";
      usage: AttemptUsageRecord;
      budgetReservation: BudgetReservationRecord | null;
      reconciliation: AttemptBudgetReconciliation | null;
    }
  | {
      status: "rejected";
      reason: "inactive" | "attempt-mismatch" | "spec-mismatch";
    };
```

Resultado de recordAttemptUsage: recorded ou duplicate com o registro, a reserva de Orçamento e a conciliação (ou null), ou rejected por inactive, attempt-mismatch ou spec-mismatch.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)
