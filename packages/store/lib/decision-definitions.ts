import { toIsoTimestamp } from "./timestamps";
import type { QueryResultRow } from "pg";
import {
  decisionDefinitionFromRecord,
  isPlainObject,
  type DecisionModelAlternative,
  type DecisionModelDefinition,
  type DecisionModelDefinitionContent,
  type DecisionModelThreshold,
} from "@software-factory/core";

export interface DecisionDefinitionRecord {
  definitionId: string;
  version: number;
  hash: string;
  title: string;
  description: string | null;
  question: string;
  alternatives: DecisionModelAlternative[];
  thresholds: DecisionModelThreshold[];
  usedAt: string | null;
  createdAt: string;
}

export interface CreateDecisionDefinitionInput {
  content: DecisionModelDefinitionContent;
  requestedVersion?: number | null;
}

export interface CreateDecisionDefinitionResult {
  definition: DecisionDefinitionRecord;
  created: boolean;
}

function normalizeAlternatives(value: unknown): DecisionModelAlternative[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (entry): entry is Record<string, unknown> =>
        isPlainObject(entry) &&
        typeof entry.id === "string" &&
        typeof entry.label === "string",
    )
    .map((entry) => ({
      id: entry.id as string,
      label: entry.label as string,
      description:
        typeof entry.description === "string" ? entry.description : null,
    }));
}

function normalizeThresholds(value: unknown): DecisionModelThreshold[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (entry): entry is Record<string, unknown> =>
        isPlainObject(entry) &&
        typeof entry.id === "string" &&
        typeof entry.metric === "string" &&
        typeof entry.operator === "string" &&
        typeof entry.value === "number",
    )
    .map((entry) => ({
      id: entry.id as string,
      metric: entry.metric as string,
      operator: entry.operator as DecisionModelThreshold["operator"],
      value: entry.value as number,
      description:
        typeof entry.description === "string" ? entry.description : null,
    }));
}

export function rowToDecisionDefinition(
  row: QueryResultRow,
): DecisionDefinitionRecord {
  return {
    definitionId: String(row.definition_id),
    version: Number(row.version),
    hash: String(row.hash),
    title: String(row.title),
    description:
      typeof row.description === "string" ? row.description : null,
    question: String(row.question),
    alternatives: normalizeAlternatives(row.alternatives),
    thresholds: normalizeThresholds(row.thresholds),
    usedAt: row.used_at ? toIsoTimestamp(row.used_at) : null,
    createdAt: toIsoTimestamp(row.created_at),
  };
}

export function decisionDefinitionRecordToModel(
  record: DecisionDefinitionRecord,
): DecisionModelDefinition {
  return decisionDefinitionFromRecord(record);
}
