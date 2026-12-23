import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  DEFAULT_RATCHET_INTERVAL_SECONDS,
  DEFAULT_RATCHET_MAX_CHANGED_LINES,
  DEFAULT_RATCHET_MAX_FILES,
  isPlainObject,
  type RatchetConfigView,
  type RatchetDebtItemStatus,
  type RatchetDebtItemView,
  type RatchetScope,
} from "@software-factory/core";
import type { RunPublicationRecord } from "./publications";
import type { RunRecord } from "./run-records";
import { toIsoTimestamp } from "./timestamps";

export type RatchetQueryExecutor = Pool | PoolClient;

export type RatchetSelectionStatus = "selected" | "blocked" | "skipped";

export interface RatchetSelectionRecord {
  id: string;
  projectId: string;
  runId: string | null;
  debtItemId: string | null;
  debtItemKey: string | null;
  title: string | null;
  status: RatchetSelectionStatus;
  reason: string | null;
  triggerSource: "clock" | "policy";
  triggerAt: string;
  scope: RatchetScope | null;
  evidence: string[];
  limits: { maxFiles?: number; maxChangedLines?: number };
  admission: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface RatchetRunSummary {
  id: string;
  status: string;
  task: string;
  ticketRef: string;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface RatchetSelectionView extends RatchetSelectionRecord {
  run: RatchetRunSummary | null;
  publication: RunPublicationRecord | null;
}

export interface RatchetOverviewRecord {
  configs: RatchetConfigView[];
  debtItems: RatchetDebtItemView[];
  selections: RatchetSelectionView[];
  generatedAt: string;
}

export interface RatchetTriggerResult {
  status: RatchetSelectionStatus | "skipped";
  reason: string | null;
  selection: RatchetSelectionView | null;
  run: RunRecord | null;
  decision: {
    allowed: boolean;
    reason: string;
    message: string | null;
    budget: unknown;
    capacity: unknown;
    task?: string;
    projectId?: string;
  } | null;
  artifact: {
    kind: string;
    path: string;
    checksum: string;
  } | null;
}

export function mapRatchetConfigRow(row: QueryResultRow): RatchetConfigView {
  const enabled = row.enabled === true;
  const intervalSeconds = Math.max(
    1,
    Math.floor(
      Number(row.interval_seconds) || DEFAULT_RATCHET_INTERVAL_SECONDS,
    ),
  );
  const maxFiles = Math.max(
    1,
    Math.floor(Number(row.max_files) || DEFAULT_RATCHET_MAX_FILES),
  );
  const maxChangedLines = Math.max(
    1,
    Math.floor(
      Number(row.max_changed_lines) || DEFAULT_RATCHET_MAX_CHANGED_LINES,
    ),
  );
  const lastTriggeredAt = row.last_triggered_at
    ? toIsoTimestamp(row.last_triggered_at)
    : null;
  let nextDueAt: string | null = null;
  if (enabled && lastTriggeredAt) {
    const last = Date.parse(lastTriggeredAt);
    if (Number.isFinite(last))
      nextDueAt = new Date(last + intervalSeconds * 1000).toISOString();
  }
  return {
    projectId: String(row.project_id),
    enabled,
    intervalSeconds,
    maxFiles,
    maxChangedLines,
    lastTriggeredAt,
    lastDecision: isPlainObject(row.last_decision)
      ? (row.last_decision as Record<string, unknown>)
      : null,
    nextDueAt,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

export function mapRatchetDebtItemRow(
  row: QueryResultRow,
): RatchetDebtItemView {
  const paths = Array.isArray(row.paths)
    ? row.paths.filter(
        (entry: unknown): entry is string => typeof entry === "string",
      )
    : [];
  const evidence = Array.isArray(row.evidence)
    ? row.evidence.filter(
        (entry: unknown): entry is string => typeof entry === "string",
      )
    : [];
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    key: String(row.item_key),
    title: String(row.title),
    description: String(row.description),
    area: String(row.area),
    paths,
    evidence,
    priority: Number(row.priority) || 0,
    maxFiles: Math.max(
      1,
      Math.floor(Number(row.max_files) || DEFAULT_RATCHET_MAX_FILES),
    ),
    maxChangedLines: Math.max(
      1,
      Math.floor(
        Number(row.max_changed_lines) || DEFAULT_RATCHET_MAX_CHANGED_LINES,
      ),
    ),
    status: String(row.status) as RatchetDebtItemStatus,
    selectedAt: row.selected_at ? toIsoTimestamp(row.selected_at) : null,
    selectedRunId: row.selected_run_id ? String(row.selected_run_id) : null,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

export function mapRatchetSelectionRow(
  row: QueryResultRow,
): RatchetSelectionRecord {
  const scope = isPlainObject(row.scope)
    ? {
        area: typeof row.scope.area === "string" ? row.scope.area : "",
        paths: Array.isArray(row.scope.paths)
          ? row.scope.paths.filter(
              (entry: unknown): entry is string => typeof entry === "string",
            )
          : [],
        maxFiles: Number(row.scope.maxFiles) || 0,
        maxChangedLines: Number(row.scope.maxChangedLines) || 0,
      }
    : null;
  const evidence = Array.isArray(row.evidence)
    ? row.evidence.filter(
        (entry: unknown): entry is string => typeof entry === "string",
      )
    : [];
  const limits = isPlainObject(row.limits)
    ? {
        ...(typeof row.limits.maxFiles === "number"
          ? { maxFiles: row.limits.maxFiles }
          : {}),
        ...(typeof row.limits.maxChangedLines === "number"
          ? { maxChangedLines: row.limits.maxChangedLines }
          : {}),
      }
    : {};
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    runId: row.run_id ? String(row.run_id) : null,
    debtItemId: row.debt_item_id ? String(row.debt_item_id) : null,
    debtItemKey: row.debt_item_key ? String(row.debt_item_key) : null,
    title: row.title ? String(row.title) : null,
    status: String(row.status) as RatchetSelectionStatus,
    reason: row.reason ? String(row.reason) : null,
    triggerSource: row.trigger_source === "policy" ? "policy" : "clock",
    triggerAt: toIsoTimestamp(row.trigger_at),
    scope,
    evidence,
    limits,
    admission: isPlainObject(row.admission)
      ? (row.admission as Record<string, unknown>)
      : null,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

function mapJoinedPublicationRow(
  row: QueryResultRow,
): RunPublicationRecord | null {
  if (!row.publication_run_id) return null;
  return {
    runId: String(row.publication_run_id),
    projectId: String(row.publication_project_id),
    repository: row.publication_repository
      ? String(row.publication_repository)
      : null,
    branch: String(row.publication_branch),
    branchOwnerRunId: row.publication_branch_owner_run_id
      ? String(row.publication_branch_owner_run_id)
      : null,
    baseBranch: String(row.publication_base_branch),
    baseSha: String(row.publication_base_sha),
    commitSha: String(row.publication_commit_sha),
    status: String(row.publication_status),
    remoteCommitSha: row.publication_remote_commit_sha
      ? String(row.publication_remote_commit_sha)
      : null,
    prNumber:
      row.publication_pr_number === null ||
      row.publication_pr_number === undefined
        ? null
        : Number(row.publication_pr_number),
    prUrl: row.publication_pr_url ? String(row.publication_pr_url) : null,
    forcePush: row.publication_force_push === true,
    reason: row.publication_reason ? String(row.publication_reason) : null,
    error: row.publication_error ? String(row.publication_error) : null,
    createdAt: toIsoTimestamp(row.publication_created_at),
    updatedAt: toIsoTimestamp(row.publication_updated_at),
  };
}

function mapJoinedSelectionRow(row: QueryResultRow): RatchetSelectionView {
  const selection = mapRatchetSelectionRow(row);
  const hasRun = Boolean(row.joined_run_id);
  return {
    ...selection,
    run: hasRun
      ? {
          id: String(row.joined_run_id),
          status: String(row.run_status ?? ""),
          task: String(row.run_task ?? ""),
          ticketRef: String(row.run_ticket_ref ?? ""),
          error: row.run_error ? String(row.run_error) : null,
          createdAt: toIsoTimestamp(row.run_created_at),
          finishedAt: row.run_finished_at
            ? toIsoTimestamp(row.run_finished_at)
            : null,
        }
      : null,
    publication: mapJoinedPublicationRow(row),
  };
}

const SELECTION_SELECT = `
  SELECT s.*,
         r.id AS joined_run_id,
         r.status AS run_status,
         r.task AS run_task,
         r.ticket_ref AS run_ticket_ref,
         r.error AS run_error,
         r.created_at AS run_created_at,
         r.finished_at AS run_finished_at,
         p.run_id AS publication_run_id,
         p.project_id AS publication_project_id,
         p.repository AS publication_repository,
         p.branch AS publication_branch,
         p.branch_owner_run_id AS publication_branch_owner_run_id,
         p.base_branch AS publication_base_branch,
         p.base_sha AS publication_base_sha,
         p.commit_sha AS publication_commit_sha,
         p.status AS publication_status,
         p.remote_commit_sha AS publication_remote_commit_sha,
         p.pr_number AS publication_pr_number,
         p.pr_url AS publication_pr_url,
         p.force_push AS publication_force_push,
         p.reason AS publication_reason,
         p.error AS publication_error,
         p.created_at AS publication_created_at,
         p.updated_at AS publication_updated_at
  FROM ratchet_selections s
  LEFT JOIN runs r ON r.id = s.run_id
  LEFT JOIN run_publications p ON p.run_id = s.run_id
`;

export async function queryRatchetConfig(
  executor: RatchetQueryExecutor,
  projectId: string,
): Promise<RatchetConfigView | null> {
  const result = await executor.query(
    "SELECT * FROM ratchet_configs WHERE project_id = $1",
    [projectId],
  );
  return result.rows[0] ? mapRatchetConfigRow(result.rows[0]) : null;
}

export async function listRatchetConfigsFromExecutor(
  executor: RatchetQueryExecutor,
  options: { projectId?: string } = {},
): Promise<RatchetConfigView[]> {
  const result = options.projectId
    ? await executor.query(
        "SELECT * FROM ratchet_configs WHERE project_id = $1 ORDER BY project_id ASC",
        [options.projectId],
      )
    : await executor.query(
        "SELECT * FROM ratchet_configs ORDER BY project_id ASC",
      );
  return result.rows.map(mapRatchetConfigRow);
}

export async function loadRatchetDebtItems(
  executor: RatchetQueryExecutor,
  options: { projectId?: string; status?: RatchetDebtItemStatus } = {},
): Promise<RatchetDebtItemView[]> {
  const params: unknown[] = [];
  const conditions: string[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.status) {
    params.push(options.status);
    conditions.push(`status = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await executor.query(
    `SELECT * FROM ratchet_debt_items
     ${where}
     ORDER BY priority DESC, created_at ASC, item_key ASC`,
    params,
  );
  return result.rows.map(mapRatchetDebtItemRow);
}

export async function loadRatchetSelectionByRunId(
  executor: RatchetQueryExecutor,
  runId: string,
): Promise<RatchetSelectionView | null> {
  const result = await executor.query(
    `${SELECTION_SELECT} WHERE s.run_id = $1 ORDER BY s.created_at DESC, s.id DESC LIMIT 1`,
    [runId],
  );
  return result.rows[0] ? mapJoinedSelectionRow(result.rows[0]) : null;
}

export async function loadRatchetSelections(
  executor: RatchetQueryExecutor,
  options: { projectId?: string; runId?: string; limit?: number } = {},
): Promise<RatchetSelectionView[]> {
  const params: unknown[] = [];
  const conditions: string[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`s.project_id = $${params.length}`);
  }
  if (options.runId) {
    params.push(options.runId);
    conditions.push(`s.run_id = $${params.length}`);
  }
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 200), 1), 500);
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await executor.query(
    `${SELECTION_SELECT}
     ${where}
     ORDER BY s.created_at DESC, s.id DESC
     LIMIT $${params.length}`,
    params,
  );
  return result.rows.map(mapJoinedSelectionRow);
}

export async function loadRatchetOverview(
  executor: RatchetQueryExecutor,
  options: { projectId?: string; limit?: number } = {},
): Promise<RatchetOverviewRecord> {
  const [configs, debtItems, selections] = await Promise.all([
    listRatchetConfigsFromExecutor(executor, {
      projectId: options.projectId,
    }),
    loadRatchetDebtItems(executor, { projectId: options.projectId }),
    loadRatchetSelections(executor, {
      projectId: options.projectId,
      limit: options.limit,
    }),
  ]);
  return {
    configs,
    debtItems,
    selections,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Ties the bounded debt item lifecycle to the outcome of the Ratchet Run that
 * selected it. Success completes the item; blocked/failed/cancelled/expired
 * Runs release it back to `open` with an audited reason so failures never
 * strand the item permanently in `selected`.
 */
export async function syncRatchetDebtItemLifecycleInTransaction(
  executor: RatchetQueryExecutor,
  input: {
    runId: string;
    task?: string | null;
    status: string;
    reason?: string | null;
  },
): Promise<"completed" | "released" | null> {
  if (input.task && input.task !== "ratchet") return null;
  const itemResult = await executor.query(
    `SELECT * FROM ratchet_debt_items
     WHERE selected_run_id = $1::uuid AND status = 'selected'
     FOR UPDATE`,
    [input.runId],
  );
  const row = itemResult.rows[0];
  if (!row) return null;
  const itemId = String(row.id);
  const projectId = String(row.project_id);
  if (input.status === "succeeded") {
    await executor.query(
      `UPDATE ratchet_debt_items
       SET status = 'completed', updated_at = now()
       WHERE id = $1 AND status = 'selected'`,
      [itemId],
    );
    await executor.query(
      `INSERT INTO events (run_id, type, data, idempotency_key)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [
        input.runId,
        "ratchet.debt-completed",
        {
          projectId,
          debtItemId: itemId,
          key: String(row.item_key),
          runId: input.runId,
          status: "completed",
        },
        `ratchet:debt:${itemId}:run:${input.runId}:completed`,
      ],
    );
    return "completed";
  }
  const reason =
    typeof input.reason === "string" && input.reason.trim()
      ? input.reason.trim()
      : `ratchet-run-${input.status}`;
  await executor.query(
    `UPDATE ratchet_debt_items
     SET status = 'open',
         selected_at = NULL,
         selected_run_id = NULL,
         updated_at = now()
     WHERE id = $1 AND status = 'selected'`,
    [itemId],
  );
  await executor.query(
    `INSERT INTO events (run_id, type, data, idempotency_key)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
    [
      input.runId,
      "ratchet.debt-released",
      {
        projectId,
        debtItemId: itemId,
        key: String(row.item_key),
        runId: input.runId,
        status: input.status,
        outcome: input.status,
        reason,
      },
      `ratchet:debt:${itemId}:run:${input.runId}:released`,
    ],
  );
  return "released";
}
