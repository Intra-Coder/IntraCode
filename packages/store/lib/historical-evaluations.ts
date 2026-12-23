import { toIsoTimestamp } from "./timestamps";
import type { QueryResultRow } from "pg";
import type {
  DecisionEvaluationSummary,
  HistoricalCase,
  HistoricalCaseEvaluationResult,
  HistoricalCaseSet,
} from "@software-factory/core";

export interface HistoricalCaseSetRecord {
  setId: string;
  version: number;
  hash: string;
  title: string;
  description: string | null;
  cases: HistoricalCase[];
  createdAt: string;
}

export interface DecisionEvaluationRecord {
  id: string;
  definition: { id: string; version: number; hash: string };
  caseSet: { id: string; version: number; hash: string };
  model: { id: string; version: string };
  cases: HistoricalCaseEvaluationResult[];
  summary: DecisionEvaluationSummary;
  advisoryOnly: true;
  authorizesEffect: false;
  createdAt: string;
}

export interface CreateHistoricalCaseSetInput {
  content: {
    id: string;
    title: string;
    description: string | null;
    cases: HistoricalCase[];
  };
  requestedVersion?: number | null;
}

export interface CreateHistoricalCaseSetResult {
  caseSet: HistoricalCaseSetRecord;
  created: boolean;
}

export interface CreateDecisionEvaluationInput {
  definition: { id: string; version: number; hash: string };
  caseSet: { id: string; version: number; hash: string };
  model: { id: string; version: string };
  cases: HistoricalCaseEvaluationResult[];
  summary: DecisionEvaluationSummary;
}

export interface ListHistoricalCaseSetsOptions {
  setId?: string;
  latest?: boolean;
  limit?: number;
}

export interface ListDecisionEvaluationsOptions {
  caseSetId?: string;
  caseSetVersion?: number;
  definitionId?: string;
  definitionVersion?: number;
  modelId?: string;
  modelVersion?: string;
  limit?: number;
}

export function rowToHistoricalCaseSet(
  row: QueryResultRow,
): HistoricalCaseSetRecord {
  return {
    setId: String(row.set_id),
    version: Number(row.version),
    hash: String(row.hash),
    title: String(row.title),
    description:
      typeof row.description === "string" ? row.description : null,
    cases: Array.isArray(row.cases) ? (row.cases as HistoricalCase[]) : [],
    createdAt: toIsoTimestamp(row.created_at),
  };
}

export function historicalCaseSetRecordToModel(
  record: HistoricalCaseSetRecord,
): HistoricalCaseSet {
  return {
    id: record.setId,
    version: record.version,
    hash: record.hash,
    title: record.title,
    description: record.description,
    cases: record.cases,
  };
}

export function rowToDecisionEvaluation(
  row: QueryResultRow,
): DecisionEvaluationRecord {
  return {
    id: String(row.id),
    definition: {
      id: String(row.definition_id),
      version: Number(row.definition_version),
      hash: String(row.definition_hash),
    },
    caseSet: {
      id: String(row.case_set_id),
      version: Number(row.case_set_version),
      hash: String(row.case_set_hash),
    },
    model: {
      id: String(row.model_id),
      version: String(row.model_version),
    },
    cases: Array.isArray(row.cases)
      ? (row.cases as HistoricalCaseEvaluationResult[])
      : [],
    summary: row.summary as DecisionEvaluationSummary,
    advisoryOnly: true,
    authorizesEffect: false,
    createdAt: toIsoTimestamp(row.created_at),
  };
}


