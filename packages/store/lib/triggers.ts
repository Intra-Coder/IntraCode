import type { Pool } from "pg";
import {
  buildRunLineage,
  buildTriggerLineage,
  buildTriggerOrigin,
  classifyTicket,
  redactSensitiveText,
  type RunRequirements,
  sanitizeOperationValue,
  type TaskKind,
  type TicketClassification,
  type TriggerLineage,
  type TriggerOrigin,
  validateVisualCaptureContract,
  type VisualCaptureContract,
} from "@software-factory/core";
import type {
  AcceptedTriggerInput,
  IgnoredTriggerInput,
  TriggerAcceptance,
} from "@software-factory/github";
import { recordRunFailureClassification } from "./failures";
import {
  evaluateIntakePause,
  insertIntakePauseEventsInTransaction,
} from "./intake";
import { jsonbObject, jsonbOrNull, projectFactsFromRow } from "./lineage";
import {
  insertOperationRecord,
  insertOperationRecordEvent,
  type OperationRecord,
  type RecordOperationInput,
} from "./operations";
import { refreshProjectQueueState } from "./queues";
import { addEvent } from "./run-events";
import {
  rowToRun,
  rowToTrigger,
  type RunDispatch,
  type RunRecord,
  type TriggerRecord,
} from "./run-records";
import { StoreError } from "./store-error";

export interface StructuredTriggerInput {
  projectId: string;
  task: TaskKind;
  ticketRef: string;
  prompt: string;
  priority: number;
  requirements: RunRequirements;
  modelTier: "economy" | "standard" | "premium";
  author: string;
  identity: string;
  stateDigest: string;
  labelOrCommand?: string;
  id?: string;
  sliceId?: string | null;
  missionId?: string | null;
  dispatch?: RunDispatch | null;
  classification?: TicketClassification;
  labels?: string[];
  visualCaptureContract?: VisualCaptureContract | null;
  triggerId?: string | null;
  origin?: TriggerOrigin | null;
  lineage?: TriggerLineage | null;
  operation: RecordOperationInput;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface StructuredTriggerAcceptance {
  status: "accepted" | "deduplicated";
  trigger: TriggerRecord;
  run: RunRecord | null;
  triggerId: string;
  runId: string | null;
  operation: OperationRecord;
}

export async function acceptStructuredTrigger(
  pool: Pool,
  input: StructuredTriggerInput,
): Promise<StructuredTriggerAcceptance> {
  if (input.task === "ratchet") {
    throw new StoreError(
      "special-task-trigger-required",
      "ratchet tasks must be created by the ratchet schedule",
    );
  }
  const knownSecrets = input.knownSecrets ?? [];
  const safeTicketRef = redactSensitiveText(input.ticketRef, knownSecrets);
  const safePrompt = redactSensitiveText(input.prompt, knownSecrets);
  const safeAuthor = redactSensitiveText(input.author, knownSecrets);
  const sanitizedInput: StructuredTriggerInput = {
    ...input,
    ticketRef: safeTicketRef,
    prompt: safePrompt,
    author: safeAuthor,
    operation: sanitizeOperationValue(
      input.operation,
      knownSecrets,
    ) as unknown as RecordOperationInput,
    ...(input.classification
      ? {
          classification: sanitizeOperationValue(
            input.classification,
            knownSecrets,
          ) as unknown as TicketClassification,
        }
      : {}),
    ...(input.origin
      ? {
          origin: sanitizeOperationValue(
            input.origin,
            knownSecrets,
          ) as unknown as StructuredTriggerInput["origin"],
        }
      : {}),
    ...(input.lineage
      ? {
          lineage: sanitizeOperationValue(
            input.lineage,
            knownSecrets,
          ) as unknown as StructuredTriggerInput["lineage"],
        }
      : {}),
  };
  input = sanitizedInput;
  let visualCaptureContract: VisualCaptureContract | null = null;
  if (
    input.visualCaptureContract !== undefined &&
    input.visualCaptureContract !== null
  ) {
    const validated = validateVisualCaptureContract(
      input.visualCaptureContract,
    );
    if (!validated.ok)
      throw new StoreError("invalid-capture-contract", validated.error);
    visualCaptureContract = validated.contract;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const projectResult = await client.query(
      "SELECT * FROM projects WHERE id = $1",
      [input.projectId],
    );
    const projectFacts = projectResult.rows[0]
      ? projectFactsFromRow(projectResult.rows[0])
      : { id: input.projectId };
    const triggerId =
      typeof input.triggerId === "string" && input.triggerId.trim()
        ? input.triggerId.trim()
        : crypto.randomUUID();
    const labelOrCommand = input.labelOrCommand ?? "manual-trigger";
    const origin =
      input.origin ??
      buildTriggerOrigin({
        kind: "manual",
        source: "manual-create",
        actorId: input.author,
        task: input.task,
      });
    const triggerLineage =
      input.lineage ??
      buildTriggerLineage({
        triggerId,
        task: input.task,
        origin,
        project: projectFacts,
      });
    const inserted = await client.query(
      `INSERT INTO triggers
          (id, project_id, repository, issue_number, issue_id, issue_author, event_type, trigger_value, task, author, identity, state_digest, status, origin, lineage)
         VALUES ($1, $2, NULL, NULL, NULL, NULL, 'manual', $3, $4, $5, $6, $7, 'accepted', $8::jsonb, $9::jsonb)
         ON CONFLICT (identity) DO NOTHING
         RETURNING *`,
      [
        triggerId,
        input.projectId,
        labelOrCommand,
        input.task,
        input.author,
        input.identity,
        input.stateDigest,
        jsonbObject(origin),
        jsonbObject(triggerLineage),
      ],
    );
    if (!inserted.rows[0]) {
      const existingResult = await client.query(
        "SELECT * FROM triggers WHERE identity = $1",
        [input.identity],
      );
      const existing = existingResult.rows[0];
      if (!existing)
        throw new Error("trigger identity conflict without existing trigger");
      await client.query(
        `INSERT INTO events (run_id, type, data, idempotency_key)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [
          existing.run_id,
          "trigger.deduplicated",
          {
            triggerId: existing.id,
            runId: existing.run_id,
            projectId: input.projectId,
            repository: null,
            issueNumber: null,
            issueId: null,
            issueAuthor: null,
            eventType: "manual",
            labelOrCommand,
            task: input.task,
            author: input.author,
            identity: input.identity,
            reason: "identity already consumed",
          },
          `trigger:deduplicated:${input.identity}`,
        ],
      );
      const operation = await insertOperationRecord(client, {
        ...input.operation,
        triggerId: existing.id,
        runId: existing.run_id ?? null,
        effectiveChoice: "deduplicate-trigger",
        result: {
          ...input.operation.result,
          status: "deduplicated",
          triggerId: existing.id,
          runId: existing.run_id ?? null,
          triggerIdentity: input.identity,
          deduplicated: true,
        },
      });
      await insertOperationRecordEvent(client, operation);
      let run: RunRecord | null = null;
      if (existing.run_id) {
        const existingRun = await client.query(
          "SELECT * FROM runs WHERE id = $1",
          [existing.run_id],
        );
        if (existingRun.rows[0]) run = rowToRun(existingRun.rows[0]);
      }
      await client.query("COMMIT");
      return {
        status: "deduplicated",
        trigger: rowToTrigger(existing),
        run,
        triggerId: existing.id,
        runId: existing.run_id ?? null,
        operation,
      };
    }
    const trigger = inserted.rows[0];
    const pause = await evaluateIntakePause(
      client,
      input.projectId,
      input.task,
    );
    const runId =
      typeof input.id === "string" && input.id.trim()
        ? input.id.trim()
        : crypto.randomUUID();
    const classification =
      input.classification ??
      classifyTicket({
        title: input.ticketRef,
        body: input.prompt,
        ...(input.labels?.length ? { labels: input.labels } : {}),
      });
    let missionId: string | null = input.missionId ?? null;
    if (missionId) {
      const mission = await client.query(
        "SELECT id, project_id FROM missions WHERE id = $1",
        [missionId],
      );
      if (!mission.rows[0]) {
        await client.query("ROLLBACK");
        throw new StoreError("mission-not-found", "mission not found");
      }
      if (mission.rows[0].project_id !== input.projectId) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "mission-project-mismatch",
          "mission belongs to another project",
        );
      }
      missionId = String(mission.rows[0].id);
    }
    const runLineage = buildRunLineage({
      runId,
      task: input.task,
      origin,
      lineageKind: "trigger",
      project: projectFacts,
      triggerId: trigger.id,
      triggerLineage,
    });
    await client.query(
      `INSERT INTO runs
          (id, project_id, task, ticket_ref, prompt, status, error, result, selection, finished_at,
           priority, requirements, model_tier, trigger_id, classification, slice_id, mission_id, origin, lineage,
           project_name, project_base_branch, project_policy, base_ref, base_commit,
           visual_capture_contract)
         SELECT $1, p.id, $3, $4, $5,
           CASE WHEN $10::boolean THEN 'blocked' ELSE 'queued' END,
           $11, $12::jsonb, $13::jsonb,
           CASE WHEN $10::boolean THEN now() ELSE NULL END,
           $6, $7, $8, $9, $14::jsonb, $15, $16, $17::jsonb, $18::jsonb,
           p.name, p.base_branch, p.policy, 'refs/remotes/origin/' || p.base_branch, NULL,
           $19::jsonb
         FROM projects p WHERE p.id = $2`,
      [
        runId,
        input.projectId,
        input.task,
        input.ticketRef,
        input.prompt,
        input.priority,
        input.requirements,
        input.modelTier,
        trigger.id,
        pause !== null,
        pause?.error ?? null,
        pause ? JSON.stringify(pause.result) : null,
        pause ? JSON.stringify(pause.selectionRecord) : null,
        JSON.stringify(classification),
        input.sliceId ?? null,
        missionId,
        jsonbOrNull(origin),
        jsonbOrNull(runLineage),
        visualCaptureContract ? JSON.stringify(visualCaptureContract) : null,
      ],
    );
    if (input.dispatch)
      await client.query("UPDATE runs SET dispatch = $2::jsonb WHERE id = $1", [
        runId,
        JSON.stringify(input.dispatch),
      ]);
    await client.query("UPDATE triggers SET run_id = $1 WHERE id = $2", [
      runId,
      trigger.id,
    ]);
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runId,
        "trigger.accepted",
        {
          triggerId: trigger.id,
          runId,
          projectId: input.projectId,
          repository: null,
          issueNumber: null,
          issueId: null,
          issueAuthor: null,
          eventType: "manual",
          labelOrCommand,
          task: input.task,
          author: input.author,
          identity: input.identity,
          stateDigest: input.stateDigest,
          sliceId: null,
          sliceKey: null,
          origin,
          lineage: triggerLineage,
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runId,
        "run.created",
        {
          task: input.task,
          ticketRef: input.ticketRef,
          requirements: input.requirements,
          modelTier: input.modelTier,
          triggerId: trigger.id,
          issueNumber: null,
          issueId: null,
          issueRepository: null,
          sliceId: input.sliceId ?? null,
          ...(missionId ? { missionId } : {}),
          status: pause ? "blocked" : "queued",
          classification,
          origin,
          lineage: runLineage,
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runId,
        "run.classified",
        {
          runId,
          classification,
          modelTier: input.modelTier,
        },
      ],
    );
    if (missionId) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          runId,
          "run.mission-linked",
          {
            runId,
            projectId: input.projectId,
            missionId,
            source: "create",
          },
        ],
      );
    }
    if (pause) {
      await insertIntakePauseEventsInTransaction(client, {
        runId,
        projectId: input.projectId,
        task: input.task,
        pause,
      });
      const runRowResult = await client.query(
        "SELECT * FROM runs WHERE id = $1",
        [runId],
      );
      if (runRowResult.rows[0])
        await recordRunFailureClassification(client, runRowResult.rows[0]);
    }
    await refreshProjectQueueState(client, input.projectId);
    const runRow = await client.query("SELECT * FROM runs WHERE id = $1", [
      runId,
    ]);
    if (!runRow.rows[0]) throw new Error("run disappeared after creation");
    const run = rowToRun(runRow.rows[0]);
    const operation = await insertOperationRecord(client, {
      ...input.operation,
      triggerId: trigger.id,
      runId,
      effectiveChoice: input.operation.effectiveChoice || "create-trigger",
      result: {
        ...input.operation.result,
        status: "accepted",
        triggerId: trigger.id,
        runId,
        triggerIdentity: input.identity,
        deduplicated: false,
        runStatus: run.status,
        origin,
        lineage: triggerLineage,
      },
    });
    await insertOperationRecordEvent(client, operation);
    await client.query("COMMIT");
    return {
      status: "accepted",
      trigger: rowToTrigger({ ...trigger, run_id: runId }),
      run,
      triggerId: trigger.id,
      runId,
      operation,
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

export async function acceptGitHubTrigger(
  pool: Pool,
  input: AcceptedTriggerInput,
): Promise<TriggerAcceptance> {
  if (input.task === "ratchet") {
    throw new StoreError(
      "special-task-trigger-required",
      "ratchet tasks must be created by the ratchet schedule",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const triggerId = crypto.randomUUID();
    const projectResult = await client.query(
      "SELECT * FROM projects WHERE id = $1",
      [input.projectId],
    );
    const projectFacts = projectResult.rows[0]
      ? projectFactsFromRow(projectResult.rows[0])
      : { id: input.projectId };
    const origin = buildTriggerOrigin({
      kind: "github",
      source: "github-issue-event",
      actorId: input.author,
      surface: "github",
      repository: input.repository,
      task: input.task,
    });
    const triggerLineage = buildTriggerLineage({
      triggerId,
      task: input.task,
      origin,
      project: projectFacts,
    });
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `trigger:${input.repository}#${input.issueNumber}`,
    ]);
    // The state of an Issue keeps changing, but each command or label starts a
    // single Run. Triggers without `acted_at` came after their own action.
    const consumed = await client.query(
      `SELECT * FROM triggers
         WHERE identity = $1
            OR (repository = $2 AND issue_number = $3 AND event_type = $4
                AND trigger_value = $5
                AND COALESCE(acted_at, created_at) >= $6)
         ORDER BY identity = $1 DESC, created_at DESC
         LIMIT 1`,
      [
        input.identity,
        input.repository,
        input.issueNumber,
        input.eventType,
        input.labelOrCommand,
        input.actedAt,
      ],
    );
    const existing = consumed.rows[0];
    if (existing) {
      await client.query(
        `INSERT INTO events (run_id, type, data, idempotency_key)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [
          existing.run_id,
          "trigger.deduplicated",
          {
            triggerId: existing.id,
            runId: existing.run_id,
            projectId: input.projectId,
            repository: input.repository,
            issueNumber: input.issueNumber,
            issueId: input.issueId,
            issueAuthor: input.issueAuthor,
            eventType: input.eventType,
            labelOrCommand: input.labelOrCommand,
            task: input.task,
            author: input.author,
            identity: input.identity,
            reason:
              existing.identity === input.identity
                ? "identity already consumed"
                : "action already consumed",
          },
          `trigger:deduplicated:${input.identity}`,
        ],
      );
      await client.query("COMMIT");
      return {
        status: "deduplicated",
        triggerId: existing.id,
        runId: existing.run_id,
      };
    }
    const inserted = await client.query(
      `INSERT INTO triggers
          (id, project_id, repository, issue_number, issue_id, issue_author, event_type, trigger_value, task, author, identity, state_digest, status, origin, lineage, acted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'accepted', $13::jsonb, $14::jsonb, $15)
         RETURNING *`,
      [
        triggerId,
        input.projectId,
        input.repository,
        input.issueNumber,
        input.issueId,
        input.issueAuthor,
        input.eventType,
        input.labelOrCommand,
        input.task,
        input.author,
        input.identity,
        input.stateDigest,
        jsonbObject(origin),
        jsonbObject(triggerLineage),
        input.actedAt,
      ],
    );
    const trigger = inserted.rows[0];
    const sliceResult = await client.query(
      `SELECT id, slice_key FROM decomposition_slices
         WHERE project_id = $1 AND repository = $2 AND github_issue_number = $3
         LIMIT 1`,
      [input.projectId, input.repository, input.issueNumber],
    );
    const sliceId: string | null = sliceResult.rows[0]?.id ?? null;
    const sliceKey: string | null = sliceResult.rows[0]?.slice_key ?? null;
    const classification =
      input.run.classification ??
      classifyTicket({
        title: input.run.ticketRef,
        body: input.run.prompt,
      });
    const modelTier =
      input.run.modelTier ?? classification.recommendedModelTier;
    const runId =
      typeof input.run.id === "string" && input.run.id.trim()
        ? input.run.id.trim()
        : crypto.randomUUID();
    const pause = await evaluateIntakePause(
      client,
      input.projectId,
      input.task,
    );
    const runLineage = buildRunLineage({
      runId,
      task: input.task,
      origin,
      lineageKind: "trigger",
      project: projectFacts,
      triggerId: trigger.id,
      triggerLineage,
    });
    await client.query(
      `INSERT INTO runs
          (id, project_id, task, ticket_ref, prompt, status, error, result, selection, finished_at,
           priority, requirements, model_tier, trigger_id, issue_number, issue_id, issue_repository, issue_author, slice_id, classification, origin, lineage,
           project_name, project_base_branch, project_policy, base_ref, base_commit)
         SELECT $1, p.id, $3, $4, $5,
           CASE WHEN $16::boolean THEN 'blocked' ELSE 'queued' END,
           $17, $18::jsonb, $19::jsonb,
           CASE WHEN $16::boolean THEN now() ELSE NULL END,
           $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $20::jsonb, $21::jsonb,
           p.name, p.base_branch, p.policy, 'refs/remotes/origin/' || p.base_branch, NULL
         FROM projects p WHERE p.id = $2`,
      [
        runId,
        input.projectId,
        input.task,
        input.run.ticketRef,
        input.run.prompt,
        input.run.priority,
        input.run.requirements,
        modelTier,
        trigger.id,
        input.issueNumber,
        input.issueId,
        input.repository,
        input.issueAuthor,
        sliceId,
        classification,
        pause !== null,
        pause?.error ?? null,
        pause ? JSON.stringify(pause.result) : null,
        pause ? JSON.stringify(pause.selectionRecord) : null,
        jsonbOrNull(origin),
        jsonbOrNull(runLineage),
      ],
    );
    await client.query("UPDATE triggers SET run_id = $1 WHERE id = $2", [
      runId,
      trigger.id,
    ]);
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runId,
        "trigger.accepted",
        {
          triggerId: trigger.id,
          runId,
          projectId: input.projectId,
          repository: input.repository,
          issueNumber: input.issueNumber,
          issueId: input.issueId,
          issueAuthor: input.issueAuthor,
          eventType: input.eventType,
          labelOrCommand: input.labelOrCommand,
          task: input.task,
          author: input.author,
          identity: input.identity,
          stateDigest: input.stateDigest,
          sliceId,
          sliceKey,
          origin,
          lineage: triggerLineage,
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runId,
        "run.created",
        {
          task: input.task,
          ticketRef: input.run.ticketRef,
          requirements: input.run.requirements,
          modelTier,
          triggerId: trigger.id,
          issueNumber: input.issueNumber,
          issueId: input.issueId,
          issueRepository: input.repository,
          sliceId,
          classification,
          status: pause ? "blocked" : "queued",
          origin,
          lineage: runLineage,
        },
      ],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runId,
        "run.classified",
        {
          runId,
          classification,
          modelTier,
        },
      ],
    );
    if (pause) {
      await insertIntakePauseEventsInTransaction(client, {
        runId,
        projectId: input.projectId,
        task: input.task,
        pause,
      });
      const runRowResult = await client.query(
        "SELECT * FROM runs WHERE id = $1",
        [runId],
      );
      if (runRowResult.rows[0])
        await recordRunFailureClassification(client, runRowResult.rows[0]);
    }
    await refreshProjectQueueState(client, input.projectId);
    await client.query("COMMIT");
    return { status: "accepted", triggerId: trigger.id, runId };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function recordTriggerIgnored(
  pool: Pool,
  input: IgnoredTriggerInput,
): Promise<void> {
  await addEvent(
    pool,
    null,
    "trigger.ignored",
    { ...input },
    `trigger:ignored:${input.projectId}:${input.identity}:${input.reason}`,
  );
}

export async function listTriggers(
  pool: Pool,
  options: { projectId?: string; limit?: number } = {},
): Promise<TriggerRecord[]> {
  const params: unknown[] = [];
  let where = "";
  if (options.projectId) {
    params.push(options.projectId);
    where = `WHERE project_id = $${params.length}`;
  }
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 100), 1), 500);
  params.push(limit);
  const result = await pool.query(
    `SELECT * FROM triggers ${where} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
    params,
  );
  return result.rows.map(rowToTrigger);
}

export async function getTrigger(
  pool: Pool,
  id: string,
): Promise<TriggerRecord | null> {
  const result = await pool.query("SELECT * FROM triggers WHERE id = $1", [id]);
  return result.rows[0] ? rowToTrigger(result.rows[0]) : null;
}
