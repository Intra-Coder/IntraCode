import { toIsoTimestamp } from "./timestamps";
import type { QueryResultRow } from "pg";
import type {
  DecisionModelAlternative,
  DecisionModelCost,
  DecisionModelFailure,
  DecisionModelInput,
  DecisionModelRecommendation,
  DecisionModelReference,
  DecisionObservationAgreement,
  DecisionObservationConfig,
  DecisionObservationEffectiveChoice,
  DecisionObservationOutcome,
  DecisionObservationPolicy,
  DecisionObservationRecord,
  DecisionObservationStatus,
  RunContextCleanup,
} from "@software-factory/core";

export interface DecisionObservationListOptions {
  projectId?: string;
  runId?: string;
  definitionId?: string;
  modelId?: string;
  status?: DecisionObservationStatus | string;
  limit?: number;
}

export interface CreateDecisionObservationInput {
  runId: string;
  projectId: string;
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  model: DecisionModelReference | null;
  input: DecisionModelInput;
  inputChecksum: string;
  policy: DecisionObservationPolicy;
  alternatives: DecisionModelAlternative[];
  effectiveChoice: DecisionObservationEffectiveChoice;
}

export interface RecordDecisionObservationEvaluationInput {
  status: "recommended" | "fallback";
  model: DecisionModelReference | null;
  recommendation: DecisionModelRecommendation | null;
  failure: DecisionModelFailure | null;
  latencyMs: number | null;
  cost: DecisionModelCost | null;
}

export interface RecordDecisionObservationOutcomeInput {
  effectiveChoice: DecisionObservationEffectiveChoice;
  outcome: DecisionObservationOutcome;
  cleanup: RunContextCleanup;
  agreement: DecisionObservationAgreement | null;
}

export function rowToDecisionObservation(
  row: QueryResultRow,
): DecisionObservationRecord {
  const policy = row.policy;
  return {
    id: String(row.id),
    runId: String(row.run_id),
    projectId: String(row.project_id),
    status: String(row.status) as DecisionObservationStatus,
    mode:
      policy &&
      typeof policy === "object" &&
      (policy as { mode?: unknown }).mode === "active"
        ? ("active" as const)
        : ("observation" as const),
    definitionId: String(row.definition_id),
    definitionVersion: Number(row.definition_version),
    definitionHash: String(row.definition_hash),
    model: row.model ?? null,
    input: row.input,
    inputChecksum: String(row.input_checksum),
    policy,
    alternatives: Array.isArray(row.alternatives) ? row.alternatives : [],
    recommendation: row.recommendation ?? null,
    failure: row.failure ?? null,
    effectiveChoice: row.effective_choice,
    outcome: row.outcome ?? null,
    cleanup: row.cleanup ?? null,
    agreement: row.agreement ?? null,
    latencyMs:
      row.latency_ms === null || row.latency_ms === undefined
        ? null
        : Number(row.latency_ms),
    cost: row.cost ?? null,
    createdAt: toIsoTimestamp(row.created_at),
    evaluatedAt: row.evaluated_at ? toIsoTimestamp(row.evaluated_at) : null,
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

export type { DecisionObservationConfig };
