import type { QueryResultRow } from "pg";
import {
  isFallbackCause,
  roundUsageUsd,
  type AttemptBudgetReconciliation,
  type AttemptUsageOutcome,
  type AttemptUsageReport,
  type AttemptUsageTokens,
  type FallbackCause,
  type ModelEffort,
  type TaskKind,
} from "@software-factory/core";
import type { BudgetReservationRecord } from "./budgets";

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

export interface RecordAttemptUsageInput {
  runId: string;
  runnerId: string;
  fencingToken: number;
  report: AttemptUsageReport;
}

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

function toIsoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapEffort(value: unknown): ModelEffort | null {
  return value === "low" || value === "medium" || value === "high"
    ? value
    : null;
}

export function mapAttemptUsageRow(
  row: QueryResultRow,
): AttemptUsageRecord {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    projectId: String(row.project_id),
    missionId:
      typeof row.mission_id === "string" && row.mission_id.length > 0
        ? row.mission_id
        : null,
    task: String(row.task) as TaskKind,
    attempt: Number(row.attempt),
    runnerId: String(row.runner_id),
    harness: String(row.harness),
    provider: String(row.provider),
    model: String(row.model),
    effort: mapEffort(row.effort),
    spec: String(row.spec),
    tokens: {
      input: Number(row.input_tokens ?? 0),
      output: Number(row.output_tokens ?? 0),
      reasoning: Number(row.reasoning_tokens ?? 0),
      cacheRead: Number(row.cache_read_tokens ?? 0),
      cacheWrite: Number(row.cache_write_tokens ?? 0),
      total: Number(row.total_tokens ?? 0),
    },
    costUsd:
      row.cost_usd === null || row.cost_usd === undefined
        ? null
        : roundUsageUsd(Number(row.cost_usd)),
    durationMs: Number(row.duration_ms ?? 0),
    outcome: String(row.outcome) as AttemptUsageOutcome,
    failureCause: isFallbackCause(row.failure_cause)
      ? row.failure_cause
      : null,
    reportedAt: toIsoTimestamp(row.reported_at),
    createdAt: toIsoTimestamp(row.created_at),
  };
}
