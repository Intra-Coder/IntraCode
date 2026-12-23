import type { QueryResultRow } from "pg";
import {
  budgetRemainingUsd,
  roundBudgetUsd,
  type AttemptBudgetDecision,
  type AttemptQuotaDecision,
  type BudgetScope,
  type BudgetSnapshot,
  type SelectionEstimate,
} from "@software-factory/core";
import type { QuotaReservationRecord } from "./quotas";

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

export interface BudgetDebitRecord {
  scope: BudgetScope;
  scopeId: string;
  amountUsd: number;
  remainingBeforeUsd: number;
  remainingAfterUsd: number;
}

export type BudgetReconciliationStatus =
  | "reserved"
  | "reconciled"
  | "capped"
  | "no-usage";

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

function toIsoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function mapBudgetRow(row: QueryResultRow): BudgetRecord {
  const limitUsd = roundBudgetUsd(Number(row.limit_usd));
  const reservedUsd = roundBudgetUsd(Number(row.reserved_usd));
  return {
    scope: row.scope as BudgetScope,
    scopeId: String(row.scope_id),
    projectId: String(row.project_id),
    limitUsd,
    reservedUsd,
    remainingUsd: budgetRemainingUsd({ limitUsd, reservedUsd }),
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

export function budgetSnapshotFromRecord(
  record: Pick<BudgetRecord, "scope" | "scopeId" | "limitUsd" | "reservedUsd">,
): BudgetSnapshot {
  return {
    scope: record.scope,
    scopeId: record.scopeId,
    limitUsd: record.limitUsd,
    reservedUsd: record.reservedUsd,
    remainingUsd: budgetRemainingUsd(record),
  };
}

export function mapBudgetDebitRow(row: QueryResultRow): BudgetDebitRecord {
  return {
    scope: row.scope as BudgetScope,
    scopeId: String(row.scope_id),
    amountUsd: roundBudgetUsd(Number(row.amount_usd)),
    remainingBeforeUsd: roundBudgetUsd(Number(row.remaining_before_usd)),
    remainingAfterUsd: roundBudgetUsd(Number(row.remaining_after_usd)),
  };
}

function mapReservationEstimate(value: unknown): SelectionEstimate | null {
  if (typeof value === "string") {
    try {
      return mapReservationEstimate(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as SelectionEstimate;
  }
  return null;
}

export function mapBudgetReservationRow(
  row: QueryResultRow,
  scopes: BudgetDebitRecord[],
): BudgetReservationRecord {
  const actualCostUsd =
    row.actual_cost_usd !== null && row.actual_cost_usd !== undefined
      ? roundBudgetUsd(Number(row.actual_cost_usd))
      : null;
  const settledUsd =
    row.settled_usd !== null && row.settled_usd !== undefined
      ? roundBudgetUsd(Number(row.settled_usd))
      : null;
  const status =
    row.reconciliation_status === "reconciled" ||
    row.reconciliation_status === "capped" ||
    row.reconciliation_status === "no-usage"
      ? row.reconciliation_status
      : "reserved";
  return {
    id: String(row.id),
    runId: String(row.run_id),
    projectId: String(row.project_id),
    missionId: typeof row.mission_id === "string" ? row.mission_id : null,
    attempt: Number(row.attempt),
    runnerId: String(row.runner_id),
    spec: String(row.spec),
    amountUsd: roundBudgetUsd(Number(row.amount_usd)),
    createdAt: toIsoTimestamp(row.created_at),
    scopes,
    actualCostUsd,
    settledUsd,
    cappedUsd:
      row.capped_usd !== null && row.capped_usd !== undefined
        ? roundBudgetUsd(Number(row.capped_usd))
        : 0,
    reconciliationStatus: status,
    reconciledAt: row.reconciled_at
      ? toIsoTimestamp(row.reconciled_at)
      : null,
    estimate: mapReservationEstimate(row.estimate),
  };
}
