import type { QueryResultRow } from "pg";
import {
  QUOTA_ATTEMPT_UNITS,
  quotaWindowBounds,
  type QuotaSnapshot,
  type QuotaWindow,
} from "@software-factory/core";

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

function toIsoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function mapQuotaRow(
  row: QueryResultRow,
  now: Date | string = new Date(),
): QuotaRecord {
  const window = String(row.quota_window) as QuotaWindow;
  const bounds = quotaWindowBounds(window, now);
  const storedStartedAt = toIsoTimestamp(row.window_started_at);
  const resetApplied = storedStartedAt !== bounds.startedAt;
  const limitUnits = Math.max(0, Math.floor(Number(row.limit_units) || 0));
  const rawUsed = Math.max(0, Math.floor(Number(row.used_units) || 0));
  const usedUnits = resetApplied ? 0 : rawUsed;
  return {
    provider: String(row.provider),
    account: String(row.account),
    model: String(row.model),
    window,
    limitUnits,
    usedUnits,
    remainingUnits: Math.max(0, limitUnits - usedUnits),
    windowStartedAt: resetApplied ? bounds.startedAt : storedStartedAt,
    windowResetsAt: bounds.resetsAt,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

export function quotaSnapshotFromRecord(
  record: Pick<
    QuotaRecord,
    | "provider"
    | "account"
    | "model"
    | "window"
    | "limitUnits"
    | "usedUnits"
    | "windowStartedAt"
    | "windowResetsAt"
  >,
): QuotaSnapshot {
  return {
    provider: record.provider,
    account: record.account,
    model: record.model,
    window: record.window,
    limitUnits: record.limitUnits,
    usedUnits: record.usedUnits,
    windowStartedAt: record.windowStartedAt,
    windowResetsAt: record.windowResetsAt,
  };
}

export function mapQuotaDebitRow(row: QueryResultRow): QuotaDebitRecord {
  return {
    provider: String(row.provider),
    account: String(row.account),
    model: String(row.model),
    window: String(row.quota_window) as QuotaWindow,
    units: Number(row.units) || 0,
    usedBeforeUnits: Number(row.used_before_units) || 0,
    usedAfterUnits: Number(row.used_after_units) || 0,
    windowStartedAt: toIsoTimestamp(row.window_started_at),
    windowResetsAt: toIsoTimestamp(row.window_resets_at),
  };
}

export function mapQuotaReservationRow(
  row: QueryResultRow,
  debits: QuotaDebitRecord[],
): QuotaReservationRecord {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    projectId: String(row.project_id),
    missionId: typeof row.mission_id === "string" ? row.mission_id : null,
    attempt: Number(row.attempt) || 0,
    runnerId: String(row.runner_id),
    spec: String(row.spec),
    units:
      Number(row.units) ||
      (debits.length > 0 ? debits[0]!.units : QUOTA_ATTEMPT_UNITS),
    createdAt: toIsoTimestamp(row.created_at),
    debits,
  };
}
