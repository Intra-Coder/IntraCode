import crypto from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  isPlainObject,
  type OperationActor,
  type OperationCleanupAudit,
} from "@software-factory/core";
import type { ProofEvidenceEntry } from "./proofs";

type Executor = Pool | PoolClient;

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

export interface AcceptedEnvironmentPublicationEvent {
  runId: string | null;
  type: string;
  data: Record<string, unknown>;
  idempotencyKey?: string;
}

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function parseActor(value: unknown): OperationActor {
  if (isPlainObject(value) && typeof value.id === "string") {
    return {
      id: value.id,
      surface:
        typeof value.surface === "string"
          ? (value.surface as OperationActor["surface"])
          : "api",
    };
  }
  return { id: "human", surface: "api" };
}

function parseCleanup(value: unknown): OperationCleanupAudit {
  if (isPlainObject(value)) {
    return {
      required: value.required === true,
      status:
        value.status === "completed" ||
        value.status === "pending" ||
        value.status === "failed"
          ? value.status
          : "not-required",
      actions: Array.isArray(value.actions)
        ? value.actions.filter(
            (entry): entry is string => typeof entry === "string",
          )
        : [],
    };
  }
  return { required: false, status: "not-required", actions: [] };
}

function parseProofIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function parseEvidence(value: unknown): ProofEvidenceEntry[] {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is ProofEvidenceEntry =>
          isPlainObject(entry) &&
          typeof entry.kind === "string" &&
          typeof entry.checksum === "string",
      )
    : [];
}

export function rowToRunEnvironmentPublication(
  row: QueryResultRow,
): RunEnvironmentPublicationRecord {
  return {
    version: 1,
    id: String(row.id),
    runId: String(row.run_id),
    projectId: String(row.project_id),
    environment: String(row.environment),
    baseRef: String(row.base_ref ?? ""),
    baseCommit: String(row.base_commit),
    evaluatedCommit: String(row.evaluated_commit),
    operationId:
      typeof row.operation_id === "string" ? row.operation_id : null,
    actor: parseActor(row.actor),
    status: "published",
    proofIds: parseProofIds(row.proof_ids),
    evidence: parseEvidence(row.evidence),
    cleanup: parseCleanup(row.cleanup),
    createdAt: toIso(row.created_at),
  };
}

export async function insertRunEnvironmentPublication(
  executor: Executor,
  input: RecordRunEnvironmentPublicationInput,
): Promise<RunEnvironmentPublicationRecord> {
  const id = input.id ?? crypto.randomUUID();
  const cleanup = input.cleanup ?? {
    required: false,
    status: "not-required",
    actions: [],
  };
  const result = await executor.query(
    `INSERT INTO run_environment_publications
      (id, run_id, project_id, environment, base_ref, base_commit,
       evaluated_commit, operation_id, actor, status, proof_ids, evidence,
       cleanup, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, 'published',
             $10::jsonb, $11::jsonb, $12::jsonb, COALESCE($13::timestamptz, now()))
     RETURNING *`,
    [
      id,
      input.runId,
      input.projectId,
      input.environment,
      input.baseRef,
      input.baseCommit,
      input.evaluatedCommit,
      input.operationId ?? null,
      JSON.stringify(input.actor),
      JSON.stringify(input.proofIds ?? []),
      JSON.stringify(input.evidence ?? []),
      JSON.stringify(cleanup),
      input.createdAt ?? null,
    ],
  );
  return rowToRunEnvironmentPublication(result.rows[0]!);
}

export async function queryRunEnvironmentPublicationForRun(
  executor: Executor,
  runId: string,
): Promise<RunEnvironmentPublicationRecord | null> {
  const result = await executor.query(
    "SELECT * FROM run_environment_publications WHERE run_id = $1",
    [runId],
  );
  return result.rows[0]
    ? rowToRunEnvironmentPublication(result.rows[0])
    : null;
}

export async function queryRunEnvironmentPublications(
  executor: Executor,
  options: { projectId?: string; runId?: string } = {},
): Promise<RunEnvironmentPublicationRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.runId) {
    params.push(options.runId);
    conditions.push(`run_id = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await executor.query(
    `SELECT * FROM run_environment_publications ${where}
     ORDER BY created_at ASC, id ASC`,
    params,
  );
  return result.rows.map(rowToRunEnvironmentPublication);
}
