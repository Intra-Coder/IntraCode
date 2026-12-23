import type { Pool } from "pg";
import {
  buildRatchetPrompt,
  buildRunLineage,
  buildTriggerOrigin,
  classifyTicket,
  createRatchetSelectionDocument,
  DEFAULT_RATCHET_INTERVAL_SECONDS,
  DEFAULT_RATCHET_MAX_CHANGED_LINES,
  DEFAULT_RATCHET_MAX_FILES,
  evaluateRatchetSchedule,
  MAX_RATCHET_DEBT_ITEMS,
  RATCHET_SELECTION_ARTIFACT_KIND,
  type RatchetConfigView,
  type RatchetDebtItemDraft,
  type RatchetDebtItemStatus,
  type RatchetDebtItemView,
  type RatchetScope,
  redactSensitiveText,
  selectRatchetDebtItem,
  validateRatchetConfigInput,
  validateRatchetDebtItemInput,
} from "@software-factory/core";
import { recordRunFailureClassification } from "./failures";
import {
  evaluateIntakePause,
  insertIntakePauseEventsInTransaction,
} from "./intake";
import { jsonbOrNull, projectFactsFromRow } from "./lineage";
import { loadMaintenanceAdmission } from "./maintenance";
import { refreshProjectQueueState } from "./queues";
import {
  listRatchetConfigsFromExecutor,
  loadRatchetDebtItems,
  loadRatchetOverview,
  loadRatchetSelectionByRunId,
  mapRatchetConfigRow,
  mapRatchetDebtItemRow,
  mapRatchetSelectionRow,
  type RatchetOverviewRecord,
  type RatchetSelectionView,
  type RatchetTriggerResult,
  syncRatchetDebtItemLifecycleInTransaction,
} from "./ratchet";
import { lockResourceAuthority } from "./reservations";
import { rowToRun } from "./run-records";
import { StoreError } from "./store-error";

export async function upsertRatchetConfig(
  pool: Pool,
  input: unknown,
  options: {
    knownSecrets?: readonly (string | null | undefined)[];
  } = {},
): Promise<RatchetConfigView> {
  const validation = validateRatchetConfigInput(
    input,
    options.knownSecrets ?? [],
  );
  if (!validation.ok) {
    throw new StoreError("ratchet-invalid", validation.errors.join("; "));
  }
  const draft = validation.value;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const project = await client.query(
      "SELECT id FROM projects WHERE id = $1 FOR UPDATE",
      [draft.projectId],
    );
    if (!project.rows[0]) {
      throw new StoreError("ratchet-project-not-found", "project not found");
    }
    const existing = await client.query(
      "SELECT * FROM ratchet_configs WHERE project_id = $1 FOR UPDATE",
      [draft.projectId],
    );
    const previous = existing.rows[0]
      ? mapRatchetConfigRow(existing.rows[0])
      : null;
    const enabled = draft.enabled ?? previous?.enabled ?? true;
    const intervalSeconds =
      draft.intervalSeconds ??
      previous?.intervalSeconds ??
      DEFAULT_RATCHET_INTERVAL_SECONDS;
    const maxFiles =
      draft.maxFiles ?? previous?.maxFiles ?? DEFAULT_RATCHET_MAX_FILES;
    const maxChangedLines =
      draft.maxChangedLines ??
      previous?.maxChangedLines ??
      DEFAULT_RATCHET_MAX_CHANGED_LINES;
    const result = await client.query(
      `INSERT INTO ratchet_configs
           (project_id, enabled, interval_seconds, max_files, max_changed_lines)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (project_id) DO UPDATE SET
           enabled = EXCLUDED.enabled,
           interval_seconds = EXCLUDED.interval_seconds,
           max_files = EXCLUDED.max_files,
           max_changed_lines = EXCLUDED.max_changed_lines,
           updated_at = now()
         RETURNING *`,
      [draft.projectId, enabled, intervalSeconds, maxFiles, maxChangedLines],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES (NULL, 'ratchet.configured', $1)",
      [
        {
          projectId: draft.projectId,
          enabled,
          intervalSeconds,
          maxFiles,
          maxChangedLines,
          previous: previous
            ? {
                enabled: previous.enabled,
                intervalSeconds: previous.intervalSeconds,
                maxFiles: previous.maxFiles,
                maxChangedLines: previous.maxChangedLines,
              }
            : null,
        },
      ],
    );
    await client.query("COMMIT");
    return mapRatchetConfigRow(result.rows[0]);
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function getRatchetConfig(
  pool: Pool,
  projectId: string,
): Promise<RatchetConfigView | null> {
  const result = await pool.query(
    "SELECT * FROM ratchet_configs WHERE project_id = $1",
    [projectId],
  );
  return result.rows[0] ? mapRatchetConfigRow(result.rows[0]) : null;
}

export async function listRatchetConfigs(
  pool: Pool,
  options: { projectId?: string } = {},
): Promise<RatchetConfigView[]> {
  return listRatchetConfigsFromExecutor(pool, options);
}

export async function addRatchetDebtItem(
  pool: Pool,
  input: unknown,
  options: {
    knownSecrets?: readonly (string | null | undefined)[];
  } = {},
): Promise<RatchetDebtItemView> {
  const validation = validateRatchetDebtItemInput(
    input,
    options.knownSecrets ?? [],
  );
  if (!validation.ok) {
    throw new StoreError("ratchet-invalid", validation.errors.join("; "));
  }
  const draft = validation.value;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `ratchet:${draft.projectId}`,
    ]);
    const project = await client.query(
      "SELECT id FROM projects WHERE id = $1 FOR UPDATE",
      [draft.projectId],
    );
    if (!project.rows[0]) {
      throw new StoreError("ratchet-project-not-found", "project not found");
    }
    const count = await client.query(
      "SELECT count(*)::int AS count FROM ratchet_debt_items WHERE project_id = $1",
      [draft.projectId],
    );
    if (Number(count.rows[0]?.count ?? 0) >= MAX_RATCHET_DEBT_ITEMS) {
      throw new StoreError(
        "ratchet-invalid",
        `ratchet debt items are limited to ${MAX_RATCHET_DEBT_ITEMS} per project`,
      );
    }
    const config = await client.query(
      "SELECT * FROM ratchet_configs WHERE project_id = $1",
      [draft.projectId],
    );
    const configMaxFiles = config.rows[0]
      ? Math.max(1, Number(config.rows[0].max_files))
      : DEFAULT_RATCHET_MAX_FILES;
    const configMaxChangedLines = config.rows[0]
      ? Math.max(1, Number(config.rows[0].max_changed_lines))
      : DEFAULT_RATCHET_MAX_CHANGED_LINES;
    const maxFiles = draft.maxFiles ?? configMaxFiles;
    const maxChangedLines = draft.maxChangedLines ?? configMaxChangedLines;
    const itemId = crypto.randomUUID();
    const result = await client.query(
      `INSERT INTO ratchet_debt_items
           (id, project_id, item_key, title, description, area, paths, evidence,
            priority, max_files, max_changed_lines, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11, 'open')
         ON CONFLICT (project_id, item_key) DO NOTHING
         RETURNING *`,
      [
        itemId,
        draft.projectId,
        draft.key,
        draft.title,
        draft.description,
        draft.area,
        JSON.stringify(draft.paths),
        JSON.stringify(draft.evidence),
        draft.priority,
        maxFiles,
        maxChangedLines,
      ],
    );
    if (!result.rows[0]) {
      throw new StoreError(
        "ratchet-item-exists",
        "ratchet debt item already exists",
      );
    }
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES (NULL, 'ratchet.debt-registered', $1)",
      [
        {
          projectId: draft.projectId,
          debtItemId: itemId,
          key: draft.key,
          title: draft.title,
          area: draft.area,
          priority: draft.priority,
          maxFiles,
          maxChangedLines,
        },
      ],
    );
    await client.query("COMMIT");
    return mapRatchetDebtItemRow(result.rows[0]);
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function listRatchetDebtItems(
  pool: Pool,
  options: { projectId?: string; status?: RatchetDebtItemStatus } = {},
): Promise<RatchetDebtItemView[]> {
  return loadRatchetDebtItems(pool, options);
}

export async function getRatchetOverview(
  pool: Pool,
  options: { projectId?: string; limit?: number } = {},
): Promise<RatchetOverviewRecord> {
  return loadRatchetOverview(pool, options);
}

export async function getRatchetSelectionForRun(
  pool: Pool,
  runId: string,
): Promise<RatchetSelectionView | null> {
  return loadRatchetSelectionByRunId(pool, runId);
}

export async function triggerRatchet(
  pool: Pool,
  input: {
    projectId: string;
    source?: "clock" | "policy";
    now?: string | Date;
    knownSecrets?: readonly (string | null | undefined)[];
  },
): Promise<RatchetTriggerResult> {
  const secrets = input.knownSecrets ?? [];
  const sanitizeText = (value: string): string =>
    redactSensitiveText(value, secrets);
  const projectId =
    typeof input.projectId === "string" ? input.projectId.trim() : "";
  if (!projectId) {
    throw new StoreError("ratchet-invalid", "projectId is required");
  }
  const source = input.source ?? "policy";
  if (source !== "clock" && source !== "policy") {
    throw new StoreError("ratchet-invalid", "source must be clock or policy");
  }
  const nowDate = input.now ? new Date(input.now) : new Date();
  if (!Number.isFinite(nowDate.getTime())) {
    throw new StoreError("ratchet-invalid", "now must be a valid timestamp");
  }
  const nowIso = nowDate.toISOString();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `ratchet:${projectId}`,
    ]);
    const project = await client.query(
      "SELECT * FROM projects WHERE id = $1 FOR UPDATE",
      [projectId],
    );
    if (!project.rows[0]) {
      throw new StoreError("ratchet-project-not-found", "project not found");
    }
    const configResult = await client.query(
      "SELECT * FROM ratchet_configs WHERE project_id = $1 FOR UPDATE",
      [projectId],
    );
    if (!configResult.rows[0]) {
      await client.query("COMMIT");
      return {
        status: "skipped",
        reason: "ratchet-unconfigured",
        selection: null,
        run: null,
        decision: null,
        artifact: null,
      };
    }
    const config = mapRatchetConfigRow(configResult.rows[0]);
    const schedule = evaluateRatchetSchedule({
      config,
      now: nowIso,
      source,
    });
    if (!schedule.allowed) {
      await client.query("COMMIT");
      return {
        status: "skipped",
        reason: schedule.reason,
        selection: null,
        run: null,
        decision: null,
        artifact: null,
      };
    }
    const admission = await loadMaintenanceAdmission(client, {
      projectId,
      task: "ratchet",
    });
    const admissionRecord: Record<string, unknown> = {
      task: "ratchet",
      projectId,
      allowed: admission.allowed,
      reason: admission.reason,
      message: admission.message,
      budget: admission.budget,
      capacity: admission.capacity,
    };
    const decision = {
      allowed: admission.allowed,
      reason: admission.reason,
      message: admission.message,
      budget: admission.budget,
      capacity: admission.capacity,
      task: "ratchet",
      projectId,
    };
    if (!admission.allowed) {
      const selectionId = crypto.randomUUID();
      const inserted = await client.query(
        `INSERT INTO ratchet_selections
             (id, project_id, run_id, status, reason, trigger_source, trigger_at,
              scope, evidence, limits, admission)
           VALUES ($1, $2, NULL, 'blocked', $3, $4, $5::timestamptz,
                   NULL, '[]'::jsonb, '{}'::jsonb, $6::jsonb)
           RETURNING *`,
        [
          selectionId,
          projectId,
          admission.reason,
          source,
          nowIso,
          JSON.stringify(admissionRecord),
        ],
      );
      const lastDecision = {
        status: "blocked",
        reason: admission.reason,
        selectionId,
        runId: null,
        debtItemKey: null,
        at: nowIso,
      };
      await client.query(
        `UPDATE ratchet_configs
           SET last_triggered_at = $2::timestamptz,
               last_decision = $3::jsonb,
               updated_at = now()
           WHERE project_id = $1`,
        [projectId, nowIso, JSON.stringify(lastDecision)],
      );
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES (NULL, 'ratchet.blocked', $1)",
        [
          {
            selectionId,
            projectId,
            task: "ratchet",
            reason: admission.reason,
            error: admission.message,
            budget: admission.budget,
            capacity: admission.capacity,
            triggerSource: source,
            triggerAt: nowIso,
          },
        ],
      );
      await client.query("COMMIT");
      const selection = mapRatchetSelectionRow(inserted.rows[0]);
      return {
        status: "blocked",
        reason: admission.reason,
        selection: { ...selection, run: null, publication: null },
        run: null,
        decision,
        artifact: null,
      };
    }

    const itemsResult = await client.query(
      `SELECT * FROM ratchet_debt_items
         WHERE project_id = $1 AND status = 'open'
         ORDER BY priority DESC, created_at ASC, item_key ASC
         FOR UPDATE`,
      [projectId],
    );
    const items = itemsResult.rows.map(mapRatchetDebtItemRow);
    const selected = selectRatchetDebtItem(items);
    if (!selected) {
      const selectionId = crypto.randomUUID();
      const inserted = await client.query(
        `INSERT INTO ratchet_selections
             (id, project_id, run_id, status, reason, trigger_source, trigger_at,
              scope, evidence, limits, admission)
           VALUES ($1, $2, NULL, 'skipped', 'ratchet-no-debt-item', $3, $4::timestamptz,
                   NULL, '[]'::jsonb, '{}'::jsonb, $5::jsonb)
           RETURNING *`,
        [
          selectionId,
          projectId,
          source,
          nowIso,
          JSON.stringify(admissionRecord),
        ],
      );
      const lastDecision = {
        status: "skipped",
        reason: "ratchet-no-debt-item",
        selectionId,
        runId: null,
        debtItemKey: null,
        at: nowIso,
      };
      await client.query(
        `UPDATE ratchet_configs
           SET last_triggered_at = $2::timestamptz,
               last_decision = $3::jsonb,
               updated_at = now()
           WHERE project_id = $1`,
        [projectId, nowIso, JSON.stringify(lastDecision)],
      );
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES (NULL, 'ratchet.skipped', $1)",
        [
          {
            selectionId,
            projectId,
            task: "ratchet",
            reason: "ratchet-no-debt-item",
            triggerSource: source,
            triggerAt: nowIso,
          },
        ],
      );
      await client.query("COMMIT");
      const selection = mapRatchetSelectionRow(inserted.rows[0]);
      return {
        status: "skipped",
        reason: "ratchet-no-debt-item",
        selection: { ...selection, run: null, publication: null },
        run: null,
        decision,
        artifact: null,
      };
    }

    const safeItem = {
      ...selected,
      title: sanitizeText(selected.title),
      description: sanitizeText(selected.description),
      area: sanitizeText(selected.area),
      paths: selected.paths.map(sanitizeText),
      evidence: selected.evidence.map(sanitizeText),
    };
    const validation = validateRatchetDebtItemInput(
      {
        projectId: safeItem.projectId,
        key: safeItem.key,
        title: safeItem.title,
        description: safeItem.description,
        area: safeItem.area,
        paths: safeItem.paths,
        evidence: safeItem.evidence,
        priority: safeItem.priority,
        maxFiles: safeItem.maxFiles,
        maxChangedLines: safeItem.maxChangedLines,
      },
      secrets,
    );
    if (!validation.ok) {
      throw new StoreError("ratchet-invalid", validation.errors.join("; "));
    }
    const itemDraft: RatchetDebtItemDraft = {
      projectId: safeItem.projectId,
      key: safeItem.key,
      title: safeItem.title,
      description: safeItem.description,
      area: safeItem.area,
      paths: [...safeItem.paths],
      evidence: [...safeItem.evidence],
      priority: safeItem.priority,
      maxFiles: safeItem.maxFiles,
      maxChangedLines: safeItem.maxChangedLines,
    };
    const maxFiles = Math.min(config.maxFiles, selected.maxFiles);
    const maxChangedLines = Math.min(
      config.maxChangedLines,
      selected.maxChangedLines,
    );
    const scope: RatchetScope = {
      area: safeItem.area,
      paths: [...safeItem.paths],
      maxFiles,
      maxChangedLines,
    };
    const pause = await evaluateIntakePause(client, projectId, "ratchet");
    const selectionId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const ticketRef = `ratchet:${safeItem.key}`;
    const requirements = { diskMb: 1024, memoryMb: 512, cpuCores: 0.5 };
    const classification = classifyTicket({
      title: safeItem.title,
      body: `${safeItem.description}\n${safeItem.evidence.join("\n")}`,
    });
    const modelTier = classification.recommendedModelTier;
    const prompt = sanitizeText(buildRatchetPrompt(safeItem, scope));
    const document = createRatchetSelectionDocument({
      id: selectionId,
      projectId,
      runId,
      item: itemDraft,
      scope,
      evidence: safeItem.evidence,
      trigger: { source, at: nowIso },
    });
    const projectRow = project.rows[0];
    const ratchetProjectFacts = projectFactsFromRow(projectRow);
    const origin = buildTriggerOrigin({
      kind: "automation",
      source: "ratchet-schedule",
      actorId: "orchestrator",
      surface: "system",
      repository: ratchetProjectFacts.gitRemote ?? null,
      task: "ratchet",
      knownSecrets: secrets,
    });
    const runLineage = buildRunLineage({
      runId,
      task: "ratchet",
      origin,
      lineageKind: "trigger",
      project: ratchetProjectFacts,
      knownSecrets: secrets,
    });
    const runResult = await client.query(
      `INSERT INTO runs
           (id, project_id, task, ticket_ref, prompt, status, error, result, selection,
            finished_at, priority, requirements,
            model_tier, classification, origin, lineage, project_name, project_base_branch, project_policy,
            base_ref, base_commit)
         VALUES ($1, $2, 'ratchet', $3, $4,
                 CASE WHEN $13::boolean THEN 'blocked' ELSE 'queued' END,
                 $14, $15::jsonb, $16::jsonb,
                 CASE WHEN $13::boolean THEN now() ELSE NULL END,
                 50, $5::jsonb,
                 $6, $7::jsonb, $11::jsonb, $12::jsonb, $8, $9, $10::jsonb,
                 'refs/remotes/origin/' || $9, NULL)
         RETURNING *`,
      [
        runId,
        projectId,
        ticketRef,
        prompt,
        JSON.stringify(requirements),
        modelTier,
        JSON.stringify(classification),
        projectRow.name,
        projectRow.base_branch,
        JSON.stringify(projectRow.policy ?? {}),
        jsonbOrNull(origin),
        jsonbOrNull(runLineage),
        pause !== null,
        pause?.error ?? null,
        pause ? JSON.stringify(pause.result) : null,
        pause ? JSON.stringify(pause.selectionRecord) : null,
      ],
    );
    const artifactId = crypto.randomUUID();
    await client.query(
      `INSERT INTO artifacts
           (id, run_id, kind, path, checksum, metadata, content)
         VALUES ($1, $2, $3, 'ratchet-selection.json', $4, $5::jsonb, $6)`,
      [
        artifactId,
        runId,
        RATCHET_SELECTION_ARTIFACT_KIND,
        document.checksum,
        JSON.stringify({
          version: 1,
          selectionId,
          itemKey: safeItem.key,
        }),
        document.content,
      ],
    );
    const selectionResult = await client.query(
      `INSERT INTO ratchet_selections
           (id, project_id, run_id, debt_item_id, debt_item_key, title, status,
            reason, trigger_source, trigger_at, scope, evidence, limits, admission)
         VALUES ($1, $2, $3, $4, $5, $6, 'selected',
                 NULL, $7, $8::timestamptz, $9::jsonb, $10::jsonb, $11::jsonb, $12::jsonb)
         RETURNING *`,
      [
        selectionId,
        projectId,
        runId,
        selected.id,
        safeItem.key,
        safeItem.title,
        source,
        nowIso,
        JSON.stringify(scope),
        JSON.stringify(safeItem.evidence),
        JSON.stringify({ maxFiles, maxChangedLines }),
        JSON.stringify(admissionRecord),
      ],
    );
    await client.query(
      `UPDATE ratchet_debt_items
         SET status = 'selected',
             title = $4,
             description = $5,
             area = $6,
             paths = $7::jsonb,
             evidence = $8::jsonb,
             selected_at = $2::timestamptz,
             selected_run_id = $3,
             updated_at = now()
         WHERE id = $1 AND status = 'open'`,
      [
        selected.id,
        nowIso,
        runId,
        safeItem.title,
        safeItem.description,
        safeItem.area,
        JSON.stringify(safeItem.paths),
        JSON.stringify(safeItem.evidence),
      ],
    );
    const lastDecision = {
      status: "selected",
      reason: pause ? "implementation-paused" : null,
      selectionId,
      runId,
      debtItemKey: safeItem.key,
      at: nowIso,
    };
    await client.query(
      `UPDATE ratchet_configs
         SET last_triggered_at = $2::timestamptz,
             last_decision = $3::jsonb,
             updated_at = now()
         WHERE project_id = $1`,
      [projectId, nowIso, JSON.stringify(lastDecision)],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.created', $2)",
      [
        runId,
        {
          task: "ratchet",
          ticketRef,
          requirements,
          modelTier,
          classification,
          status: pause ? "blocked" : "queued",
          selectionId,
          debtItemKey: safeItem.key,
          origin,
          lineage: runLineage,
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, 'run.classified', $2)",
      [runId, { runId, classification, modelTier }],
    );
    if (pause) {
      await insertIntakePauseEventsInTransaction(client, {
        runId,
        projectId,
        task: "ratchet",
        pause,
      });
      if (runResult.rows[0]) {
        await recordRunFailureClassification(client, runResult.rows[0]);
      }
      await syncRatchetDebtItemLifecycleInTransaction(client, {
        runId,
        task: "ratchet",
        status: "blocked",
        reason: "implementation-paused",
      });
    }
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, 'artifact.recorded', $2)",
      [
        runId,
        {
          artifactId,
          kind: RATCHET_SELECTION_ARTIFACT_KIND,
          path: "ratchet-selection.json",
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, 'ratchet.selected', $2)",
      [
        runId,
        {
          selectionId,
          runId,
          projectId,
          task: "ratchet",
          triggerSource: source,
          triggerAt: nowIso,
          debtItemKey: safeItem.key,
          title: safeItem.title,
          scope,
          evidence: safeItem.evidence,
          limits: { maxFiles, maxChangedLines },
          artifactChecksum: document.checksum,
          budget: admission.budget,
          capacity: admission.capacity,
          origin,
          lineage: runLineage,
        },
      ],
    );
    await refreshProjectQueueState(client, projectId);
    await client.query("COMMIT");
    const run = rowToRun(runResult.rows[0]);
    const selectionRow = mapRatchetSelectionRow(selectionResult.rows[0]);
    const runSummary = {
      id: run.id,
      status: run.status,
      task: run.task,
      ticketRef: run.ticketRef,
      error: run.error,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
    };
    return {
      status: "selected",
      reason: null,
      selection: {
        ...selectionRow,
        run: runSummary,
        publication: null,
      },
      run,
      decision,
      artifact: {
        kind: RATCHET_SELECTION_ARTIFACT_KIND,
        path: "ratchet-selection.json",
        checksum: document.checksum,
      },
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    throw error;
  } finally {
    client.release();
  }
}
