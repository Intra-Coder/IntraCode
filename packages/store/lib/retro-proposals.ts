import { createHash } from "node:crypto";
import type { Pool } from "pg";
import {
  buildRunLineage,
  buildTriggerOrigin,
  classifyTicket,
  evaluateTriggerRecursion,
  isPlainObject,
  redactSensitiveText,
  type RetroIntegratedDeliveryRecord,
  type RetroProposalDraft,
  type RetroTriggerConfig,
  type RunRequirements,
  sanitizeOperationValue,
  TRIGGER_RECURSION_REASON,
} from "@software-factory/core";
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
import { mapProject } from "./projects";
import { refreshProjectQueueState } from "./queues";
import {
  type ApplyRetroProposalDecisionInput,
  createRetroProposalInPool,
  getRetroProposalFromPool,
  listRetroProposalsFromPool,
  type ListRetroProposalsOptions,
  loadRetroIntegratedDeliveriesFromPool,
  type RetroProposalRecord,
  rowToRetroProposal,
} from "./retro";
import {
  type ProjectRecord,
  rowToRun,
  rowToTrigger,
  type RunRecord,
  type TriggerRecord,
} from "./run-records";
import { StoreError } from "./store-error";

export interface ApplyRetroProposalDecisionOutcome {
  proposal: RetroProposalRecord;
  operation: OperationRecord;
  triggerId: string | null;
  runId: string | null;
  trigger: TriggerRecord | null;
  run: RunRecord | null;
}

export async function setProjectRetroConfig(
  pool: Pool,
  projectId: string,
  config: RetroTriggerConfig,
): Promise<ProjectRecord | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE projects
         SET retro_config = $2::jsonb
         WHERE id = $1
         RETURNING *`,
      [projectId, JSON.stringify(config)],
    );
    if (!result.rows[0]) {
      await client.query("COMMIT");
      return null;
    }
    const eventHash = createHash("sha256")
      .update(JSON.stringify(config))
      .digest("hex");
    await client.query(
      `INSERT INTO events (run_id, type, data, idempotency_key)
         VALUES (NULL, 'retro.configured', $1, $2)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [
        { projectId, trigger: config },
        `retro:configured:${projectId}:${eventHash}`,
      ],
    );
    await client.query("COMMIT");
    return mapProject(result.rows[0]);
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

export async function clearProjectRetroConfig(
  pool: Pool,
  projectId: string,
): Promise<ProjectRecord | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query(
      "SELECT retro_config FROM projects WHERE id = $1 FOR UPDATE",
      [projectId],
    );
    if (!existing.rows[0]) {
      await client.query("COMMIT");
      return null;
    }
    const result = await client.query(
      `UPDATE projects
         SET retro_config = NULL
         WHERE id = $1
         RETURNING *`,
      [projectId],
    );
    const previousTrigger = isPlainObject(existing.rows[0].retro_config)
      ? existing.rows[0].retro_config
      : null;
    const clearedHash = createHash("sha256")
      .update(JSON.stringify(previousTrigger))
      .digest("hex");
    await client.query(
      `INSERT INTO events (run_id, type, data, idempotency_key)
         VALUES (NULL, 'retro.config-cleared', $1, $2)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [
        { projectId, previousTrigger },
        `retro:config-cleared:${projectId}:${clearedHash}`,
      ],
    );
    await client.query("COMMIT");
    return result.rows[0] ? mapProject(result.rows[0]) : null;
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

export async function listRetroIntegratedDeliveries(
  pool: Pool,
  projectId: string,
): Promise<RetroIntegratedDeliveryRecord[]> {
  return loadRetroIntegratedDeliveriesFromPool(pool, projectId);
}

export async function createRetroProposal(
  pool: Pool,
  input: RetroProposalDraft & { id?: string },
): Promise<RetroProposalRecord> {
  return createRetroProposalInPool(pool, input);
}

export async function listRetroProposals(
  pool: Pool,
  options: ListRetroProposalsOptions = {},
): Promise<RetroProposalRecord[]> {
  return listRetroProposalsFromPool(pool, options);
}

export async function getRetroProposal(
  pool: Pool,
  id: string,
): Promise<RetroProposalRecord | null> {
  return getRetroProposalFromPool(pool, id);
}

export async function applyRetroProposalDecision(
  pool: Pool,
  input: ApplyRetroProposalDecisionInput,
): Promise<ApplyRetroProposalDecisionOutcome> {
  const proposalId =
    typeof input.proposalId === "string" ? input.proposalId.trim() : "";
  if (!proposalId) {
    throw new StoreError(
      "retro-proposal-not-found",
      "retro proposal not found",
    );
  }
  const secrets = input.knownSecrets ?? [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const proposalResult = await client.query(
      `SELECT * FROM retro_proposals
         WHERE id::text = $1 AND project_id = $2
         FOR UPDATE`,
      [proposalId, input.projectId],
    );
    const proposalRow = proposalResult.rows[0];
    if (!proposalRow) {
      throw new StoreError(
        "retro-proposal-not-found",
        "retro proposal not found",
      );
    }
    const proposal = rowToRetroProposal(proposalRow);
    if (proposal.status !== "pending") {
      throw new StoreError(
        "retro-proposal-not-pending",
        "retro proposal is not pending",
      );
    }
    const projectResult = await client.query(
      "SELECT * FROM projects WHERE id = $1",
      [input.projectId],
    );
    const projectRow = projectResult.rows[0];
    if (!projectRow) {
      throw new StoreError("project-not-found", "project not found");
    }
    const projectFacts = projectFactsFromRow(projectRow);
    const choice = input.decision.choice;
    let triggerId: string | null = null;
    let runId: string | null = null;
    let triggerRecord: TriggerRecord | null = null;
    let runRecord: RunRecord | null = null;

    if (choice === "accept") {
      const work = input.work;
      if (
        !work ||
        work.proposalId !== proposal.id ||
        work.projectId !== proposal.projectId
      ) {
        throw new StoreError(
          "retro-proposal-invalid",
          "accepted retro decision requires linked work for the proposal",
        );
      }
      triggerId = crypto.randomUUID();
      const origin = buildTriggerOrigin({
        kind: "human-decision",
        source: "retro-proposal-accepted",
        actorId: input.decision.actor.id,
        surface: input.decision.actor.surface,
        operationId: input.decision.operationId ?? input.operation.id,
        decisionId: work.decisionId,
        repository: projectFacts.gitRemote ?? null,
        task: work.task,
        knownSecrets: secrets,
      });
      const admission = evaluateTriggerRecursion({
        project: projectFacts,
        task: work.task,
        triggerId,
        origin,
        sourceRun: null,
        sourceTrigger: null,
        knownSecrets: secrets,
      });
      if (!admission.allowed) {
        throw new StoreError(
          "recursive-self-maintenance-trigger",
          admission.reason ?? TRIGGER_RECURSION_REASON,
        );
      }
      const triggerLineage = admission.lineage;
      const safeTicketRef = redactSensitiveText(work.ticketRef, secrets);
      const safePrompt = redactSensitiveText(work.prompt, secrets);
      const safeAuthor = redactSensitiveText(input.decision.actor.id, secrets);
      const identity = `retro-proposal:${proposal.id}`;
      const stateDigest = `retro-proposal:${proposal.id}:${proposal.inputChecksum}`;
      const insertedTrigger = await client.query(
        `INSERT INTO triggers
            (id, project_id, repository, issue_number, issue_id, issue_author, event_type, trigger_value, task, author, identity, state_digest, status, origin, lineage)
           VALUES ($1, $2, $3, NULL, NULL, NULL, 'manual', $4, $5, $6, $7, $8, 'accepted', $9::jsonb, $10::jsonb)
           ON CONFLICT (identity) DO NOTHING
           RETURNING *`,
        [
          triggerId,
          input.projectId,
          projectFacts.gitRemote ?? null,
          work.labelOrCommand,
          work.task,
          safeAuthor,
          identity,
          stateDigest,
          jsonbObject(admission.origin),
          jsonbObject(triggerLineage),
        ],
      );
      if (!insertedTrigger.rows[0]) {
        throw new StoreError(
          "retro-proposal-decision-conflict",
          "retro proposal trigger identity already consumed",
        );
      }
      const triggerRow = insertedTrigger.rows[0];
      const classification = classifyTicket({
        title: safeTicketRef,
        body: safePrompt,
      });
      const modelTier = classification.recommendedModelTier;
      runId = crypto.randomUUID();
      const requirements: RunRequirements = {
        diskMb: 2048,
        memoryMb: 1024,
        cpuCores: 1,
      };
      const priority = 50;
      const pause = await evaluateIntakePause(
        client,
        input.projectId,
        work.task,
      );
      const runLineage = buildRunLineage({
        runId,
        task: work.task,
        origin: admission.origin,
        lineageKind: "trigger",
        project: projectFacts,
        triggerId,
        triggerLineage,
        sourceRun: null,
        sourceTrigger: null,
        knownSecrets: secrets,
      });
      const insertedRun = await client.query(
        `INSERT INTO runs
            (id, project_id, task, ticket_ref, prompt, status, error, result, selection, finished_at,
             priority, requirements, model_tier, trigger_id, classification, slice_id, mission_id, origin, lineage,
             project_name, project_base_branch, project_policy, base_ref, base_commit)
           SELECT $1, p.id, $3, $4, $5,
             CASE WHEN $10::boolean THEN 'blocked' ELSE 'queued' END,
             $11, $12::jsonb, $13::jsonb,
             CASE WHEN $10::boolean THEN now() ELSE NULL END,
             $6, $7, $8, $9, $14::jsonb, $15, $16, $17::jsonb, $18::jsonb,
             p.name, p.base_branch, p.policy, 'refs/remotes/origin/' || p.base_branch, NULL
           FROM projects p WHERE p.id = $2
           RETURNING *`,
        [
          runId,
          input.projectId,
          work.task,
          safeTicketRef,
          safePrompt,
          priority,
          requirements,
          modelTier,
          triggerId,
          pause !== null,
          pause?.error ?? null,
          pause ? JSON.stringify(pause.result) : null,
          pause ? JSON.stringify(pause.selectionRecord) : null,
          JSON.stringify(classification),
          null,
          null,
          jsonbOrNull(admission.origin),
          jsonbOrNull(runLineage),
        ],
      );
      const runRow = insertedRun.rows[0];
      if (!runRow) throw new Error("retro accepted run was not created");
      await client.query("UPDATE triggers SET run_id = $1 WHERE id = $2", [
        runId,
        triggerId,
      ]);
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          runId,
          "trigger.accepted",
          {
            triggerId,
            runId,
            projectId: input.projectId,
            repository: projectFacts.gitRemote ?? null,
            issueNumber: null,
            issueId: null,
            issueAuthor: null,
            eventType: "manual",
            labelOrCommand: work.labelOrCommand,
            task: work.task,
            author: safeAuthor,
            identity,
            stateDigest,
            sliceId: null,
            sliceKey: null,
            proposalId: proposal.id,
            origin: admission.origin,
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
            task: work.task,
            ticketRef: safeTicketRef,
            requirements,
            modelTier,
            triggerId,
            issueNumber: null,
            issueId: null,
            issueRepository: null,
            sliceId: null,
            status: pause ? "blocked" : "queued",
            classification,
            proposalId: proposal.id,
            origin: admission.origin,
            lineage: runLineage,
          },
        ],
      );
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [runId, "run.classified", { runId, classification, modelTier }],
      );
      if (pause) {
        await insertIntakePauseEventsInTransaction(client, {
          runId,
          projectId: input.projectId,
          task: work.task,
          pause,
        });
        await recordRunFailureClassification(client, runRow);
      }
      await refreshProjectQueueState(client, input.projectId);
      triggerRecord = rowToTrigger({
        ...triggerRow,
        run_id: runId,
      });
      runRecord = rowToRun(runRow);
    }

    const decidedAt = input.decision.decidedAt;
    const decisionRecord = sanitizeOperationValue(
      {
        ...input.decision,
        proposalId: proposal.id,
        operationId: input.decision.operationId ?? input.operation.id,
        triggerId,
        runId,
        materializedWork: choice === "accept",
      },
      secrets,
    ) as unknown as typeof input.decision & {
      proposalId: string;
      operationId: string;
      triggerId: string | null;
      runId: string | null;
      materializedWork: boolean;
    };
    const updatedResult = await client.query(
      `UPDATE retro_proposals
         SET status = $2,
             decided_at = $3::timestamptz,
             decision = $4::jsonb,
             updated_at = now()
         WHERE id::text = $1
         RETURNING *`,
      [
        proposal.id,
        decisionRecord.status,
        decidedAt,
        JSON.stringify(decisionRecord),
      ],
    );
    const updatedProposal = rowToRetroProposal(updatedResult.rows[0]);
    const operationInput = sanitizeOperationValue(
      {
        ...input.operation,
        triggerId,
        runId,
        effectiveChoice:
          input.operation.effectiveChoice || `${choice}-retro-proposal`,
        result: {
          ...input.operation.result,
          status: "accepted",
          proposalId: proposal.id,
          decision: choice,
          proposalStatus: decisionRecord.status,
          reason: decisionRecord.reason,
          triggerId,
          runId,
          materializedWork: decisionRecord.materializedWork,
        },
      },
      secrets,
    ) as unknown as RecordOperationInput;
    const operation = await insertOperationRecord(client, operationInput);
    await insertOperationRecordEvent(client, operation);
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runId,
        "retro.proposal-decided",
        sanitizeOperationValue(
          {
            proposalId: proposal.id,
            projectId: proposal.projectId,
            decision: choice,
            status: decisionRecord.status,
            reason: decisionRecord.reason,
            actor: decisionRecord.actor,
            operationId: operation.id,
            triggerId,
            runId,
            materializedWork: decisionRecord.materializedWork,
          },
          secrets,
        ),
      ],
    );
    await client.query("COMMIT");
    return {
      proposal: updatedProposal,
      operation,
      triggerId,
      runId,
      trigger: triggerRecord,
      run: runRecord,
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
