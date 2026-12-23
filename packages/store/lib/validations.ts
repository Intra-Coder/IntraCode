import crypto from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import { insertIdempotentEvent } from "./events";
import {
  INTEGRATION_VALIDATION_ARTIFACT_KIND,
  INTEGRATION_VALIDATION_REFUSAL_REASONS,
  INTEGRATION_VALIDATION_VERDICTS,
  isPlainObject,
  parseIntegrationValidationArtifact,
  summarizeIntegrationValidation,
  validateIntegrationValidationArtifact,
  type IntegrationValidationArtifact,
  type IntegrationValidationEvidence,
  type IntegrationValidationRefusalReason,
  type IntegrationValidationSummary,
  type IntegrationValidationVerdict,
} from "@software-factory/core";
import type { RunRecord } from "./run-records";
import { sameJson } from "./same-json";

export type RunValidationStatus =
  | "scheduled"
  | "valid"
  | "conflict"
  | "invalid"
  | "environment-failure"
  | "failed";

const RUN_VALIDATION_STATUSES: readonly RunValidationStatus[] = [
  "scheduled",
  "valid",
  "conflict",
  "invalid",
  "environment-failure",
  "failed",
];

export interface RunValidationRecord {
  version: 1;
  id: string;
  validationRunId: string;
  sourceRunId: string;
  reviewRunId: string | null;
  branchOwnerRunId: string;
  projectId: string;
  status: RunValidationStatus;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef: string | null;
  sourceBaseCommit: string | null;
  trigger: string;
  conflictFiles: string[];
  composedTree: string | null;
  alreadyIntegrated: boolean;
  verdict: IntegrationValidationVerdict | null;
  evidence: IntegrationValidationEvidence[];
  bindingChecksum: string | null;
  artifactChecksum: string | null;
  rejectionReasons: string[];
  failure: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateScheduledValidationInput {
  sourceRunId: string;
  reviewRunId: string | null;
  branchOwnerRunId?: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef: string | null;
  sourceBaseCommit: string | null;
  trigger?: string;
  prompt: string;
  requirements: {
    diskMb: number;
    memoryMb: number;
    cpuCores: number;
    sharedResources?: string[];
  };
  modelTier: "economy" | "standard" | "premium";
  priority?: number;
  sliceId?: string | null;
}

export interface ScheduledValidationResult {
  validation: RunValidationRecord;
  run: RunRecord;
  created: boolean;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function parseJsonObject(value: unknown): Record<string, unknown> | null {
  if (isPlainObject(value)) return value;
  return null;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function rowToRunValidation(row: QueryResultRow): RunValidationRecord {
  return {
    version: 1,
    id: String(row.id),
    validationRunId: String(row.validation_run_id),
    sourceRunId: String(row.source_run_id),
    reviewRunId:
      typeof row.review_run_id === "string" ? row.review_run_id : null,
    branchOwnerRunId:
      typeof row.branch_owner_run_id === "string"
        ? row.branch_owner_run_id
        : String(row.source_run_id),
    projectId: String(row.project_id),
    status: RUN_VALIDATION_STATUSES.includes(row.status as RunValidationStatus)
      ? (row.status as RunValidationStatus)
      : "scheduled",
    baseRef: String(row.base_ref),
    baseCommit: String(row.base_commit),
    evaluatedCommit: String(row.evaluated_commit),
    sourceBaseRef:
      typeof row.source_base_ref === "string" ? row.source_base_ref : null,
    sourceBaseCommit:
      typeof row.source_base_commit === "string"
        ? row.source_base_commit
        : null,
    trigger:
      typeof row.trigger_kind === "string"
        ? row.trigger_kind
        : typeof row.trigger === "string"
          ? row.trigger
          : "approved-candidate",
    conflictFiles: asArray<string>(row.conflict_files).filter(
      (entry): entry is string => typeof entry === "string",
    ),
    composedTree:
      typeof row.composed_tree === "string" ? row.composed_tree : null,
    alreadyIntegrated: row.already_integrated === true,
    verdict:
      typeof row.verdict === "string" &&
      (INTEGRATION_VALIDATION_VERDICTS as readonly string[]).includes(
        row.verdict,
      )
        ? (row.verdict as IntegrationValidationVerdict)
        : null,
    evidence: asArray<IntegrationValidationEvidence>(row.evidence).filter(
      (entry): entry is IntegrationValidationEvidence =>
        isPlainObject(entry) &&
        typeof entry.kind === "string" &&
        typeof entry.checksum === "string" &&
        typeof entry.bytes === "number",
    ),
    bindingChecksum:
      typeof row.binding_checksum === "string" ? row.binding_checksum : null,
    artifactChecksum:
      typeof row.artifact_checksum === "string" ? row.artifact_checksum : null,
    rejectionReasons: asArray<string>(row.rejection_reasons).filter(
      (entry): entry is string => typeof entry === "string",
    ),
    failure: parseJsonObject(row.failure),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

interface ValidationRunRow {
  id: string;
  project_id: string;
  task?: unknown;
  result?: unknown;
}

export interface StoredValidationSuccess {
  ok: true;
  validation: RunValidationRecord;
  artifact: IntegrationValidationArtifact;
  summary: IntegrationValidationSummary;
  artifactChecksum: string;
}

export interface StoredValidationFailure {
  ok: false;
  reasons: IntegrationValidationRefusalReason[];
  error: string;
  validation: RunValidationRecord;
  artifactChecksum: string | null;
}

export type StoredValidationValidation =
  StoredValidationSuccess | StoredValidationFailure;

function sameValidationSummary(
  raw: unknown,
  summary: IntegrationValidationSummary,
): boolean {
  if (!isPlainObject(raw)) return false;
  if (
    raw.version !== summary.version ||
    raw.validationRunId !== summary.validationRunId ||
    raw.sourceRunId !== summary.sourceRunId ||
    raw.reviewRunId !== summary.reviewRunId ||
    raw.baseRef !== summary.baseRef ||
    raw.baseCommit !== summary.baseCommit ||
    raw.evaluatedCommit !== summary.evaluatedCommit ||
    raw.sourceBaseRef !== summary.sourceBaseRef ||
    raw.sourceBaseCommit !== summary.sourceBaseCommit ||
    raw.verdict !== summary.verdict ||
    raw.composedTree !== summary.composedTree ||
    raw.alreadyIntegrated !== summary.alreadyIntegrated ||
    raw.bindingChecksum !== summary.bindingChecksum
  )
    return false;
  return (
    JSON.stringify(raw.conflictFiles) ===
      JSON.stringify(summary.conflictFiles) &&
    sameJson(raw.evidence, summary.evidence)
  );
}

export async function validateStoredValidationForRun(
  client: PoolClient,
  runRow: ValidationRunRow,
  result: unknown,
): Promise<StoredValidationValidation> {
  const validationResult = await client.query(
    "SELECT * FROM run_validations WHERE validation_run_id = $1 FOR UPDATE",
    [runRow.id],
  );
  if (!validationResult.rows[0]) {
    const fallback: RunValidationRecord = {
      version: 1,
      id: "",
      validationRunId: String(runRow.id),
      sourceRunId: "",
      reviewRunId: null,
      branchOwnerRunId: "",
      projectId: String(runRow.project_id),
      status: "invalid",
      baseRef: "",
      baseCommit: "",
      evaluatedCommit: "",
      sourceBaseRef: null,
      sourceBaseCommit: null,
      trigger: "approved-candidate",
      conflictFiles: [],
      composedTree: null,
      alreadyIntegrated: false,
      verdict: null,
      evidence: [],
      bindingChecksum: null,
      artifactChecksum: null,
      rejectionReasons: ["missing"],
      failure: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid integration validation artifact: missing",
      validation: fallback,
      artifactChecksum: null,
    };
  }
  const validationRow = rowToRunValidation(validationResult.rows[0]);
  const artifactResult = await client.query(
    `SELECT content, checksum FROM artifacts
     WHERE run_id = $1 AND kind = $2
       AND content IS NOT NULL
       AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
    [runRow.id, INTEGRATION_VALIDATION_ARTIFACT_KIND],
  );
  const content = artifactResult.rows[0]?.content;
  const artifactChecksum =
    typeof artifactResult.rows[0]?.checksum === "string"
      ? String(artifactResult.rows[0].checksum)
      : null;
  if (typeof content !== "string") {
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid integration validation artifact: missing",
      validation: validationRow,
      artifactChecksum,
    };
  }
  const structural = parseIntegrationValidationArtifact(content);
  if (!structural.ok) {
    return {
      ok: false,
      reasons: structural.reasons,
      error: structural.error,
      validation: validationRow,
      artifactChecksum,
    };
  }
  const evidenceArtifacts = await client.query(
    `SELECT kind, checksum FROM artifacts
     WHERE run_id = $1
       AND kind IN ('report', 'run-summary')
       AND content IS NOT NULL
       AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
    [runRow.id],
  );
  const persistedEvidence: Record<string, string> = {};
  for (const row of evidenceArtifacts.rows) {
    persistedEvidence[String(row.kind)] = String(row.checksum);
  }
  const validated = validateIntegrationValidationArtifact(
    structural.validation,
    {
      expectedBinding: {
        validationRunId: String(runRow.id),
        sourceRunId: validationRow.sourceRunId,
        reviewRunId: validationRow.reviewRunId,
        baseRef: validationRow.baseRef,
        baseCommit: validationRow.baseCommit,
        evaluatedCommit: validationRow.evaluatedCommit,
        sourceBaseRef: validationRow.sourceBaseRef,
        sourceBaseCommit: validationRow.sourceBaseCommit,
      },
      persistedEvidence,
    },
  );
  const reasons = new Set<IntegrationValidationRefusalReason>(
    validated.ok ? [] : validated.reasons,
  );
  const summary = validated.ok
    ? validated.summary
    : summarizeIntegrationValidation(structural.validation);
  if (
    !sameValidationSummary(
      isPlainObject(result) ? result.validation : null,
      summary,
    )
  )
    reasons.add("invalid");
  if (reasons.size > 0) {
    const finalReasons = INTEGRATION_VALIDATION_REFUSAL_REASONS.filter(
      (reason) => reasons.has(reason),
    );
    return {
      ok: false,
      reasons: finalReasons,
      error: `invalid integration validation artifact: ${finalReasons.join(", ")}`,
      validation: validationRow,
      artifactChecksum,
    };
  }
  return {
    ok: true,
    validation: validationRow,
    artifact: (
      validated as { ok: true; validation: IntegrationValidationArtifact }
    ).validation,
    summary: (validated as { ok: true; summary: IntegrationValidationSummary })
      .summary,
    artifactChecksum: artifactChecksum!,
  };
}

function validationEventData(
  record: RunValidationRecord,
  summary: IntegrationValidationSummary | null,
): Record<string, unknown> {
  return {
    validationId: record.id,
    validationRunId: record.validationRunId,
    sourceRunId: record.sourceRunId,
    reviewRunId: record.reviewRunId,
    branchOwnerRunId: record.branchOwnerRunId,
    projectId: record.projectId,
    status: record.status,
    verdict: record.verdict,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    evaluatedCommit: record.evaluatedCommit,
    sourceBaseRef: record.sourceBaseRef,
    sourceBaseCommit: record.sourceBaseCommit,
    trigger: record.trigger,
    conflictFiles: record.conflictFiles,
    composedTree: record.composedTree,
    alreadyIntegrated: record.alreadyIntegrated,
    artifactChecksum: record.artifactChecksum,
    bindingChecksum: record.bindingChecksum,
    evidence: record.evidence,
    requiredAction: record.status === "conflict" ? "rework" : null,
    ...(summary
      ? {
          summary: {
            verdict: summary.verdict,
            conflictFiles: summary.conflictFiles,
            composedTree: summary.composedTree,
            alreadyIntegrated: summary.alreadyIntegrated,
            bindingChecksum: summary.bindingChecksum,
          },
        }
      : {}),
  };
}

export function validationEventRecipients(record: {
  validationRunId: string;
  sourceRunId: string;
  reviewRunId: string | null;
}): string[] {
  return [
    record.validationRunId,
    record.sourceRunId,
    ...(record.reviewRunId ? [record.reviewRunId] : []),
  ];
}

export function validationOutcomeEventKey(
  runId: string,
  recordId: string,
  kind: "recorded" | string,
  artifactChecksum: string | null,
): string {
  return `validation:${runId}:${kind}:${recordId}:${artifactChecksum}`;
}

export function validationRejectionEventKey(
  runId: string,
  recordId: string,
  suffix: string,
): string {
  return `validation:${runId}:rejected:${recordId}:${suffix}`;
}

export function validationFailureEventKey(
  runId: string,
  type: string,
  recordId: string,
  category: string,
  cause: string,
): string {
  return `validation:${runId}:${type}:${recordId}:${category}:${cause}`;
}

export async function recordValidationOutcomeInTransaction(
  client: PoolClient,
  validation: StoredValidationSuccess,
): Promise<RunValidationRecord> {
  const summary = validation.summary;
  const status: RunValidationStatus =
    summary.verdict === "conflict" ? "conflict" : "valid";
  const updated = await client.query(
    `UPDATE run_validations
     SET status = $2,
         verdict = $3,
         conflict_files = $4::jsonb,
         composed_tree = $5,
         already_integrated = $6,
         evidence = $7::jsonb,
         binding_checksum = $8,
         artifact_checksum = $9,
         rejection_reasons = '[]'::jsonb,
         updated_at = now()
     WHERE validation_run_id = $1
     RETURNING *`,
    [
      validation.validation.validationRunId,
      status,
      summary.verdict,
      JSON.stringify(summary.conflictFiles),
      summary.composedTree,
      summary.alreadyIntegrated,
      JSON.stringify(summary.evidence),
      summary.bindingChecksum,
      validation.artifactChecksum,
    ],
  );
  const record = rowToRunValidation(updated.rows[0]);
  const data = validationEventData(record, summary);
  const runIds = validationEventRecipients(record);
  for (const runId of runIds) {
    await insertIdempotentEvent(client, {
      runId,
      type: "validation.recorded",
      data,
      idempotencyKey: validationOutcomeEventKey(
        runId,
        record.id,
        "recorded",
        validation.artifactChecksum,
      ),
    });
    await insertIdempotentEvent(client, {
      runId,
      type: `validation.${status}`,
      data,
      idempotencyKey: validationOutcomeEventKey(
        runId,
        record.id,
        status,
        validation.artifactChecksum,
      ),
    });
  }
  return record;
}

export async function recordValidationRejectionInTransaction(
  client: PoolClient,
  failure: StoredValidationFailure,
): Promise<RunValidationRecord | null> {
  if (!failure.validation.id) return null;
  const updated = await client.query(
    `UPDATE run_validations
     SET status = 'invalid',
         verdict = NULL,
         artifact_checksum = COALESCE($2, artifact_checksum),
         rejection_reasons = $3::jsonb,
         updated_at = now()
     WHERE validation_run_id = $1
     RETURNING *`,
    [
      failure.validation.validationRunId,
      failure.artifactChecksum,
      JSON.stringify(failure.reasons),
    ],
  );
  if (!updated.rows[0]) return null;
  const record = rowToRunValidation(updated.rows[0]);
  const data = {
    validationId: record.id,
    validationRunId: record.validationRunId,
    sourceRunId: record.sourceRunId,
    reviewRunId: record.reviewRunId,
    projectId: record.projectId,
    status: "invalid",
    reasons: failure.reasons,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    evaluatedCommit: record.evaluatedCommit,
    artifactChecksum: failure.artifactChecksum,
  };
  const suffix = `${failure.reasons.join("+")}:${failure.artifactChecksum ?? "none"}`;
  for (const runId of validationEventRecipients(record)) {
    await insertIdempotentEvent(client, {
      runId,
      type: "validation.rejected",
      data,
      idempotencyKey: validationRejectionEventKey(runId, record.id, suffix),
    });
  }
  return record;
}

export async function recordValidationRunFailureInTransaction(
  client: PoolClient,
  runRow: ValidationRunRow,
  failure: Record<string, unknown> | null,
): Promise<RunValidationRecord | null> {
  const existing = await client.query(
    "SELECT * FROM run_validations WHERE validation_run_id = $1 FOR UPDATE",
    [runRow.id],
  );
  if (!existing.rows[0]) return null;
  const existingRecord = rowToRunValidation(existing.rows[0]);
  if (
    existingRecord.status === "valid" ||
    existingRecord.status === "conflict" ||
    existingRecord.status === "invalid"
  )
    return existingRecord;
  const effectiveFailure: Record<string, unknown> = failure ?? {
    category: "functional",
    cause: "blocked",
  };
  const category =
    typeof effectiveFailure.category === "string"
      ? effectiveFailure.category
      : "functional";
  const status: RunValidationStatus =
    category === "environment" ? "environment-failure" : "failed";
  const updated = await client.query(
    `UPDATE run_validations
     SET status = $2,
         failure = $3::jsonb,
         rejection_reasons = '[]'::jsonb,
         updated_at = now()
     WHERE validation_run_id = $1
     RETURNING *`,
    [runRow.id, status, JSON.stringify(effectiveFailure)],
  );
  if (!updated.rows[0]) return null;
  const record = rowToRunValidation(updated.rows[0]);
  const data = {
    validationId: record.id,
    validationRunId: record.validationRunId,
    sourceRunId: record.sourceRunId,
    reviewRunId: record.reviewRunId,
    projectId: record.projectId,
    status,
    failure: effectiveFailure,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    evaluatedCommit: record.evaluatedCommit,
  };
  const type =
    status === "environment-failure"
      ? "validation.environment_failed"
      : "validation.failed";
  const cause =
    typeof effectiveFailure.cause === "string"
      ? effectiveFailure.cause
      : "unknown";
  for (const runId of validationEventRecipients(record)) {
    await insertIdempotentEvent(client, {
      runId,
      type,
      data,
      idempotencyKey: validationFailureEventKey(
        runId,
        type,
        record.id,
        category,
        cause,
      ),
    });
  }
  return record;
}

export function validationEventPayload(input: {
  validation: RunValidationRecord;
  validationRunId: string;
  sourceRunId: string;
  reviewRunId: string | null;
  status: RunValidationStatus;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef: string | null;
  sourceBaseCommit: string | null;
  trigger: string;
}): Record<string, unknown> {
  return {
    validationId: input.validation.id,
    validationRunId: input.validationRunId,
    sourceRunId: input.sourceRunId,
    reviewRunId: input.reviewRunId,
    branchOwnerRunId: input.validation.branchOwnerRunId,
    projectId: input.validation.projectId,
    status: input.status,
    baseRef: input.baseRef,
    baseCommit: input.baseCommit,
    evaluatedCommit: input.evaluatedCommit,
    sourceBaseRef: input.sourceBaseRef,
    sourceBaseCommit: input.sourceBaseCommit,
    trigger: input.trigger,
  };
}

export function createValidationId(): string {
  return crypto.randomUUID();
}
