import type { QueryResultRow } from "pg";
import {
  type CapacityPolicy,
  type CapacityStage,
  type CapacityStageValues,
  type DecisionActivationConfig,
  type DecisionObservationConfig,
  isGitCommitSha,
  isPlainObject,
  isRunLineageKind,
  type RetroTriggerConfig,
  type RunLineageKind,
  type RunnerCapabilities,
  type RunnerKind,
  type RunnerManifestReport,
  type RunnerSignal,
  type RunnerSnapshot,
  type RunReassignment,
  type RunRequirements,
  type RunStatus,
  sanitizeOperationValue,
  type TaskKind,
  type TicketClassification,
  type TriggerLineage,
  type TriggerOrigin,
  validateVisualCaptureContract,
  type VisualCaptureContract,
} from "@software-factory/core";
import type { GitHubEventType } from "@software-factory/github";
import { parseTriggerLineage, parseTriggerOrigin } from "./lineage";
import type { RecordOperationInput } from "./operations";
import type { ProjectBaseSnapshot } from "./proofs";

function declaredResourceCount(alias: string): string {
  return `jsonb_array_length(COALESCE(${alias}.requirements->'sharedResources','[]'::jsonb))`;
}

function authorizedResourceCount(alias: string): string {
  return `(
    SELECT count(DISTINCT res.resource_key)::int
    FROM shared_resource_reservations res
    WHERE res.run_id = ${alias}.id
      AND res.state = 'active'
      AND res.expires_at > now()
      AND res.resource_key IN (
        SELECT jsonb_array_elements_text(COALESCE(${alias}.requirements->'sharedResources','[]'::jsonb))
      )
  )`;
}

export function hasResourceAuthority(alias: string): string {
  return `(${declaredResourceCount(alias)} = 0 OR ${authorizedResourceCount(alias)} = ${declaredResourceCount(alias)})`;
}

export function hasCapacityAuthority(alias: string): string {
  return `EXISTS (
    SELECT 1 FROM capacity_reservations cap
    WHERE cap.run_id = ${alias}.id
      AND cap.state = 'active'
      AND cap.expires_at > now()
  )`;
}

export interface RunProjectSnapshot {
  name: string;
  baseBranch: string;
  policy: Record<string, unknown>;
}

export interface RunBaseSnapshot {
  ref: string;
  commit: string | null;
}

export function toIsoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return String(value);
}

export interface ProjectRecord {
  id: string;
  name: string;
  repoPath: string;
  gitRemote: string;
  baseBranch: string;
  policy: Record<string, unknown>;
  github: Record<string, unknown>;
  decisionObservation?: DecisionObservationConfig | null;
  // Snapshot of the explicitly activated, evaluated decision version.
  decisionActivation?: DecisionActivationConfig | null;
  retroConfig?: RetroTriggerConfig | null;
  baseSnapshot?: ProjectBaseSnapshot | null;
  createdAt: string;
}

/** What a person fixed for a Run. Whatever is absent, IntraCode chooses. */
export interface RunDispatch {
  runnerId?: string;
  /** `provider/model#effort`, one of the models the project allows. */
  model?: string;
}

export interface RunRecord {
  id: string;
  projectId: string;
  task: TaskKind;
  ticketRef: string;
  prompt: string;
  status: RunStatus;
  priority: number;
  requirements: RunRequirements;
  modelTier: "economy" | "standard" | "premium";
  classification?: TicketClassification | null;
  assignedRunner: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  /** Absent in records that predate directed dispatch. */
  dispatch?: RunDispatch | null;
  selection: Record<string, unknown> | null;
  triggerId: string | null;
  issueNumber: number | null;
  issueId: string | null;
  issueRepository: string | null;
  issueAuthor: string | null;
  sliceId: string | null;
  missionId?: string | null;
  progressSeq: number;
  fencingToken: number;
  attempts?: string[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  previousRunId: string | null;
  lineageKind: RunLineageKind | null;
  visualCaptureContract?: VisualCaptureContract | null;
  reassignments?: RunReassignment[];
  projectSnapshot?: RunProjectSnapshot | null;
  baseSnapshot?: RunBaseSnapshot | null;
  origin?: TriggerOrigin | null;
  lineage?: TriggerLineage | null;
}

export interface TriggerRecord {
  id: string;
  projectId: string;
  repository: string | null;
  issueNumber: number | null;
  issueId: string | null;
  issueAuthor: string | null;
  eventType: GitHubEventType | "manual";
  labelOrCommand: string;
  task: TaskKind;
  author: string;
  identity: string;
  stateDigest: string;
  status: string;
  runId: string | null;
  createdAt: string;
  origin?: TriggerOrigin | null;
  lineage?: TriggerLineage | null;
}

export interface ArtifactRecord {
  id: string;
  runId: string;
  kind: string;
  path: string;
  checksum: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface RunnerRecord {
  id: string;
  name: string;
  kind: RunnerKind;
  profile: string;
  host: string;
  workspaceRoot: string;
  capabilities: RunnerCapabilities;
  measurementLimits: RunnerSignal[];
  margins: CapacityPolicy;
  metrics: RunnerSnapshot;
  lastSeen: string | null;
  reconciliationRequired: boolean;
  reconciledAt: string | null;
  manifestReports?: RunnerManifestReport[];
  manifestReportedAt?: string | null;
  stage: CapacityStage;
  stageUpdatedAt: string | null;
  recoveryVerifiedAt: string | null;
  stageReasons: string[];
  stageValues: CapacityStageValues | null;
}

export function mapArtifact(row: QueryResultRow): ArtifactRecord {
  return {
    id: row.id,
    runId: row.run_id,
    kind: row.kind,
    path: row.path,
    checksum: row.checksum,
    metadata: row.metadata,
    createdAt: row.created_at,
  };
}

export function parseRunReassignments(value: unknown): RunReassignment[] {
  if (!Array.isArray(value)) return [];
  const result: RunReassignment[] = [];
  for (const entry of value) {
    if (!isPlainObject(entry)) continue;
    if (
      typeof entry.at !== "string" ||
      typeof entry.toRunnerId !== "string" ||
      typeof entry.fromFencingToken !== "number" ||
      typeof entry.toFencingToken !== "number" ||
      typeof entry.reason !== "string" ||
      typeof entry.contextChecksum !== "string"
    )
      continue;
    result.push({
      at: entry.at,
      fromRunnerId:
        typeof entry.fromRunnerId === "string" ? entry.fromRunnerId : null,
      toRunnerId: entry.toRunnerId,
      fromFencingToken: entry.fromFencingToken,
      toFencingToken: entry.toFencingToken,
      reason: entry.reason,
      contextChecksum: entry.contextChecksum,
      trigger: typeof entry.trigger === "string" ? entry.trigger : null,
    });
  }
  return result;
}

export function parseStoredVisualCaptureContract(
  value: unknown,
): VisualCaptureContract | null {
  if (value === null || value === undefined) return null;
  const parsed = validateVisualCaptureContract(value);
  return parsed.ok ? parsed.contract : null;
}

export function rowToRun(row: QueryResultRow): RunRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    task: row.task,
    ticketRef: row.ticket_ref,
    prompt: row.prompt,
    status: row.status,
    priority: row.priority,
    requirements: row.requirements,
    modelTier: row.model_tier,
    classification: isPlainObject(row.classification)
      ? (row.classification as unknown as TicketClassification)
      : null,
    assignedRunner: row.assigned_runner,
    result: row.result,
    error: row.error,
    selection: row.selection ?? null,
    dispatch: isPlainObject(row.dispatch)
      ? (row.dispatch as RunDispatch)
      : null,
    triggerId: row.trigger_id ?? null,
    issueNumber: row.issue_number ?? null,
    issueId: row.issue_id ?? null,
    issueRepository: row.issue_repository ?? null,
    issueAuthor: row.issue_author ?? null,
    sliceId: row.slice_id ?? null,
    missionId: row.mission_id ?? null,
    progressSeq: Number(row.progress_seq ?? 0),
    fencingToken: Number(row.fencing_token ?? 0),
    attempts: Array.isArray(row.attempts)
      ? row.attempts.filter(
          (entry: unknown): entry is string => typeof entry === "string",
        )
      : [],
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    previousRunId: row.previous_run_id ?? null,
    lineageKind: isRunLineageKind(row.lineage_kind) ? row.lineage_kind : null,
    visualCaptureContract: parseStoredVisualCaptureContract(
      row.visual_capture_contract,
    ),
    reassignments: parseRunReassignments(row.reassignments),
    projectSnapshot:
      row.project_name || row.project_base_branch || row.project_policy
        ? {
            name: typeof row.project_name === "string" ? row.project_name : "",
            baseBranch:
              typeof row.project_base_branch === "string"
                ? row.project_base_branch
                : "",
            policy: isPlainObject(row.project_policy) ? row.project_policy : {},
          }
        : null,
    baseSnapshot:
      typeof row.base_ref === "string" && row.base_ref.length > 0
        ? {
            ref: row.base_ref,
            commit: isGitCommitSha(row.base_commit) ? row.base_commit : null,
          }
        : null,
    origin: parseTriggerOrigin(row.origin),
    lineage: parseTriggerLineage(row.lineage),
  };
}

export function toIsoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function rowToTrigger(row: QueryResultRow): TriggerRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    repository: row.repository ?? null,
    issueNumber: row.issue_number ?? null,
    issueId: row.issue_id ?? null,
    issueAuthor: row.issue_author ?? null,
    eventType: row.event_type,
    labelOrCommand: row.trigger_value,
    task: row.task,
    author: row.author,
    identity: row.identity,
    stateDigest: row.state_digest,
    status: row.status,
    runId: row.run_id,
    createdAt: row.created_at,
    origin: parseTriggerOrigin(row.origin),
    lineage: parseTriggerLineage(row.lineage),
  };
}

export function blockedRecursionOperationInput(
  base: RecordOperationInput,
  details: {
    reason: string;
    relation: "response" | "retry";
    origin: TriggerOrigin;
    lineage: TriggerLineage;
    sourceRunId: string;
    sourceTriggerId: string | null;
    runId: string;
    knownSecrets?: readonly (string | null | undefined)[];
  },
): RecordOperationInput {
  const policies = [
    ...base.policies.filter((entry) => entry.name !== "prohibition"),
    {
      name: "prohibition",
      ok: false,
      reason: details.reason,
      details: {
        triggerRecursion: true,
        relation: details.relation,
        origin: details.origin,
        lineage: details.lineage,
        sourceRunId: details.sourceRunId,
        sourceTriggerId: details.sourceTriggerId,
        runId: null,
        runtimeCreated: false,
      },
    },
  ];
  const result = {
    ...base.result,
    status: "blocked",
    decision: "blocked",
    reason: details.reason,
    runId: null,
    runtimeCreated: false,
    previousRunId: details.sourceRunId,
    sourceRunId: details.sourceRunId,
    sourceTriggerId: details.sourceTriggerId,
    origin: details.origin,
    lineage: details.lineage,
  };
  const sanitized = sanitizeOperationValue(
    {
      ...base,
      runId: details.runId,
      decision: "blocked",
      effectiveChoice: "blocked",
      policies,
      alternatives: base.alternatives.map((alternative) => ({
        ...alternative,
        selected: alternative.option === "blocked",
        reason:
          alternative.option === "blocked"
            ? details.reason
            : alternative.reason,
      })),
      result,
    },
    details.knownSecrets ?? [],
  ) as unknown as RecordOperationInput;
  return sanitized;
}
