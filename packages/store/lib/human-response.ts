import type { Pool } from "pg";
import {
  buildRunLineage,
  buildTriggerOrigin,
  classifyTicket,
  evaluateTriggerRecursion,
  redactSensitiveText,
  type TaskKind,
  type TicketClassification,
  TRIGGER_RECURSION_REASON,
  type TriggerLineage,
  type TriggerOrigin,
} from "@software-factory/core";
import { recordRunFailureClassification } from "./failures";
import {
  evaluateIntakePause,
  insertIntakePauseEventsInTransaction,
} from "./intake";
import {
  jsonbObject,
  jsonbOrNull,
  projectFactsFromRow,
  runFactsFromRow,
  triggerFactsFromRow,
} from "./lineage";
import {
  insertOperationRecord,
  insertOperationRecordEvent,
  type OperationRecord,
  type RecordOperationInput,
} from "./operations";
import { refreshProjectQueueState } from "./queues";
import { reviewEventPayload, rowToRunReview } from "./reviews";
import {
  blockedRecursionOperationInput,
  rowToRun,
  type RunRecord,
} from "./run-records";
import { StoreError } from "./store-error";
import { cloneScheduledVisualReviewInTransaction } from "./visual-reviews";

export interface HumanResponseTriggerInput {
  projectId: string;
  previousRunId: string;
  response: string;
  author: string;
  identity: string;
  stateDigest: string;
  repository: string | null;
  issueNumber: number | null;
  issueId: string | null;
  issueAuthor: string | null;
  runId?: string;
  classification?: TicketClassification;
  modelTier?: "economy" | "standard" | "premium";
  surface?: string | null;
  operation?: RecordOperationInput;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface HumanResponseAcceptedAcceptance {
  status: "accepted" | "deduplicated";
  triggerId: string;
  runId: string | null;
  run: RunRecord | null;
  operation?: OperationRecord;
}

export interface HumanResponseRejectedAcceptance {
  status: "rejected";
  reason: string;
  origin: TriggerOrigin;
  lineage: TriggerLineage;
  operation?: OperationRecord;
}

export type HumanResponseAcceptance =
  HumanResponseAcceptedAcceptance | HumanResponseRejectedAcceptance;

export async function acceptHumanResponse(
  pool: Pool,
  input: HumanResponseTriggerInput,
): Promise<HumanResponseAcceptance | null> {
  const secrets = input.knownSecrets ?? [];
  input = {
    ...input,
    response: redactSensitiveText(input.response, secrets),
    author: redactSensitiveText(input.author, secrets),
  };
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const previousResult = await client.query(
      "SELECT * FROM runs WHERE id = $1 AND project_id = $2 FOR UPDATE",
      [input.previousRunId, input.projectId],
    );
    const previousRow = previousResult.rows[0];
    if (!previousRow || previousRow.status !== "blocked") {
      await client.query("ROLLBACK");
      return null;
    }
    const previous = rowToRun(previousRow);
    const expectedPrompt = `${previous.prompt}\n\nHuman response:\n${input.response}`;
    const activeSuccessor = await client.query(
      `SELECT * FROM runs
         WHERE previous_run_id=$1 AND lineage_kind='human-response'
           AND status IN ('queued','assigned','running')
         ORDER BY created_at ASC LIMIT 1`,
      [input.previousRunId],
    );
    if (
      activeSuccessor.rows[0] &&
      activeSuccessor.rows[0].prompt !== expectedPrompt
    ) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "lineage-conflict",
        "an active successor already carries a different human response",
      );
    }
    if (previous.task === "ratchet") {
      throw new StoreError(
        "special-task-trigger-required",
        "ratchet tasks must be created by the ratchet schedule with a bounded debt item selection",
      );
    }
    const repository = input.repository ?? previous.issueRepository;
    const issueNumber = input.issueNumber ?? previous.issueNumber;
    const issueId = input.issueId ?? previous.issueId;
    const issueAuthor = input.issueAuthor ?? previous.issueAuthor;
    const projectResult = await client.query(
      "SELECT * FROM projects WHERE id = $1",
      [input.projectId],
    );
    const projectFacts = projectResult.rows[0]
      ? projectFactsFromRow(projectResult.rows[0])
      : { id: input.projectId };
    const sourceRunFacts = runFactsFromRow(
      previousRow as Record<string, unknown>,
      projectFacts,
    );
    let sourceTriggerFacts = null;
    if (previousRow.trigger_id) {
      const sourceTriggerResult = await client.query(
        "SELECT * FROM triggers WHERE id = $1",
        [previousRow.trigger_id],
      );
      if (sourceTriggerResult.rows[0])
        sourceTriggerFacts = triggerFactsFromRow(sourceTriggerResult.rows[0]);
    }
    const triggerId = crypto.randomUUID();
    const rawOrigin = buildTriggerOrigin({
      kind: "human-decision",
      source: "blocked-run-response",
      actorId: input.author,
      surface: input.surface ?? "github",
      sourceRunId: previous.id,
      sourceTriggerId: previous.triggerId ?? null,
      repository,
      task: previous.task,
    });
    const admission = evaluateTriggerRecursion({
      project: projectFacts,
      task: previous.task,
      triggerId,
      origin: rawOrigin,
      sourceRun: sourceRunFacts,
      sourceTrigger: sourceTriggerFacts,
    });
    if (!admission.allowed) {
      const reason = admission.reason ?? TRIGGER_RECURSION_REASON;
      const rejection = {
        version: 1,
        projectId: input.projectId,
        task: previous.task,
        ticketRef: previous.ticketRef,
        source: "response",
        eventType: "response",
        labelOrCommand: "human-response",
        author: input.author,
        identity: input.identity,
        previousRunId: input.previousRunId,
        sourceRunId: previous.id,
        sourceTriggerId: previous.triggerId ?? null,
        origin: admission.origin,
        lineage: admission.lineage,
        decision: "blocked",
        reason,
        result: {
          status: "blocked",
          reason,
          runId: null,
          runtimeCreated: false,
        },
      };
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [previous.id, "trigger.rejected", rejection],
      );
      let blockedOperation: OperationRecord | undefined;
      if (input.operation) {
        const blockedInput = blockedRecursionOperationInput(input.operation, {
          reason,
          relation: "response",
          origin: admission.origin,
          lineage: admission.lineage,
          sourceRunId: previous.id,
          sourceTriggerId: previous.triggerId ?? null,
          runId: previous.id,
          knownSecrets: secrets,
        });
        blockedOperation = await insertOperationRecord(client, blockedInput);
        await insertOperationRecordEvent(client, blockedOperation);
      }
      await client.query("COMMIT");
      return {
        status: "rejected",
        reason,
        origin: admission.origin,
        lineage: admission.lineage,
        ...(blockedOperation ? { operation: blockedOperation } : {}),
      };
    }
    const origin = admission.origin;
    const triggerLineage = admission.lineage;
    const inserted = await client.query(
      `INSERT INTO triggers
          (id, project_id, repository, issue_number, issue_id, issue_author, event_type, trigger_value, task, author, identity, state_digest, status, origin, lineage)
         VALUES ($1, $2, $3, $4, $5, $6, 'response', 'human-response', $7, $8, $9, $10, 'accepted', $11::jsonb, $12::jsonb)
         ON CONFLICT (identity) DO NOTHING
         RETURNING *`,
      [
        triggerId,
        input.projectId,
        repository,
        issueNumber,
        issueId,
        issueAuthor,
        previous.task,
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
            repository,
            issueNumber,
            issueId,
            issueAuthor,
            eventType: "response",
            labelOrCommand: "human-response",
            task: previous.task,
            author: input.author,
            identity: input.identity,
            reason: "identity already consumed",
            previousRunId: input.previousRunId,
          },
          `trigger:deduplicated:${input.identity}`,
        ],
      );
      let existingRun: RunRecord | null = null;
      if (existing.run_id) {
        const existingRunResult = await client.query(
          "SELECT * FROM runs WHERE id = $1",
          [existing.run_id],
        );
        if (existingRunResult.rows[0])
          existingRun = rowToRun(existingRunResult.rows[0]);
      }
      let operation: OperationRecord | undefined;
      if (input.operation) {
        operation = await insertOperationRecord(client, {
          ...input.operation,
          triggerId: existing.id,
          runId: existing.run_id ?? null,
          effectiveChoice: "deduplicate-human-response",
          result: {
            ...input.operation.result,
            status: "deduplicated",
            deduplicated: true,
            triggerId: existing.id,
            runId: existing.run_id ?? null,
            previousRunId: input.previousRunId,
            lineageKind: "human-response",
          },
        });
        await insertOperationRecordEvent(client, operation);
      }
      await client.query("COMMIT");
      return {
        status: "deduplicated",
        triggerId: existing.id,
        runId: existing.run_id ?? null,
        run: existingRun,
        ...(operation ? { operation } : {}),
      };
    }
    const trigger = inserted.rows[0];
    const runId =
      typeof input.runId === "string" && input.runId.trim()
        ? input.runId.trim()
        : crypto.randomUUID();
    const classification =
      input.classification ??
      classifyTicket({
        title: previous.ticketRef,
        body: `${previous.prompt}\n\nHuman response:\n${input.response}`,
      });
    const modelTier = input.modelTier ?? classification.recommendedModelTier;
    const pause = await evaluateIntakePause(
      client,
      input.projectId,
      previous.task as TaskKind,
    );
    const runLineage = buildRunLineage({
      runId,
      task: previous.task,
      origin,
      lineageKind: "human-response",
      project: projectFacts,
      triggerId: trigger.id,
      triggerLineage,
      sourceRun: sourceRunFacts,
      sourceTrigger: sourceTriggerFacts,
    });
    let runResult;
    try {
      runResult = await client.query(
        `INSERT INTO runs
            (id, project_id, task, ticket_ref, prompt, status, error, result, selection, finished_at,
             priority, requirements, model_tier, trigger_id, issue_number, issue_id, issue_repository, issue_author, slice_id, mission_id, previous_run_id, lineage_kind, classification, origin, lineage,
             project_name, project_base_branch, project_policy, base_ref, base_commit, visual_capture_contract)
           SELECT $1, p.id, r.task, r.ticket_ref,
             r.prompt || E'\n\nHuman response:\n' || $2,
             CASE WHEN $7::boolean THEN 'blocked' ELSE 'queued' END,
             $8, $9::jsonb, $10::jsonb,
             CASE WHEN $7::boolean THEN now() ELSE NULL END,
             r.priority, r.requirements, $6::text, $3,
             r.issue_number, r.issue_id, r.issue_repository, r.issue_author, r.slice_id, r.mission_id,
             $4, 'human-response', $5::jsonb, $11::jsonb, $12::jsonb,
             p.name, p.base_branch, p.policy, 'refs/remotes/origin/' || p.base_branch, NULL, r.visual_capture_contract
           FROM runs r JOIN projects p ON p.id = r.project_id
           WHERE r.id = $4
           RETURNING *`,
        [
          runId,
          input.response,
          trigger.id,
          input.previousRunId,
          classification,
          modelTier,
          pause !== null,
          pause?.error ?? null,
          pause ? JSON.stringify(pause.result) : null,
          pause ? JSON.stringify(pause.selectionRecord) : null,
          jsonbOrNull(origin),
          jsonbOrNull(runLineage),
        ],
      );
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      const constraint = (error as { constraint?: string } | null)?.constraint;
      if (code === "23505" && constraint === "runs_lineage_active_successor") {
        await client.query("ROLLBACK");
        throw new StoreError(
          "lineage-conflict",
          "an active successor already carries a different human response",
        );
      }
      throw error;
    }
    const runRow = runResult.rows[0];
    if (!runRow) throw new Error("previous run disappeared");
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
          repository,
          issueNumber,
          issueId,
          issueAuthor,
          eventType: "response",
          labelOrCommand: "human-response",
          task: previous.task,
          author: input.author,
          identity: input.identity,
          stateDigest: input.stateDigest,
          previousRunId: input.previousRunId,
          lineageKind: "human-response",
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
          task: previous.task,
          ticketRef: previous.ticketRef,
          requirements: previous.requirements,
          modelTier,
          triggerId: trigger.id,
          issueNumber: previous.issueNumber,
          issueId: previous.issueId,
          issueRepository: previous.issueRepository,
          sliceId: previous.sliceId,
          ...(previous.missionId ? { missionId: previous.missionId } : {}),
          previousRunId: input.previousRunId,
          lineageKind: "human-response",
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
          modelTier,
        },
      ],
    );
    if (previous.missionId) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          runId,
          "run.mission-linked",
          {
            runId,
            projectId: input.projectId,
            missionId: previous.missionId,
            source: "human-response",
            previousRunId: input.previousRunId,
          },
        ],
      );
    }
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runId,
        "run.responded",
        {
          previousRunId: input.previousRunId,
          kind: "human-response",
        },
      ],
    );
    if (previous.task === "automated-review") {
      const parentReview = await client.query(
        "SELECT * FROM run_reviews WHERE review_run_id = $1 FOR UPDATE",
        [input.previousRunId],
      );
      if (parentReview.rows[0]) {
        const oldReview = rowToRunReview(parentReview.rows[0]);
        const reviewId = crypto.randomUUID();
        const insertedReview = await client.query(
          `INSERT INTO run_reviews
              (id, review_run_id, source_run_id, branch_owner_run_id, project_id, status,
               base_ref, base_commit, evaluated_commit, diff_checksum,
               source_context_checksum, source_delivery_checksum)
             VALUES ($1, $2, $3, $4, $5, 'scheduled', $6, $7, $8, $9, $10, $11)
             RETURNING *`,
          [
            reviewId,
            runId,
            oldReview.sourceRunId,
            oldReview.branchOwnerRunId ?? oldReview.sourceRunId,
            oldReview.projectId,
            oldReview.baseRef,
            oldReview.baseCommit,
            oldReview.evaluatedCommit,
            oldReview.diffChecksum,
            oldReview.sourceContextChecksum,
            oldReview.sourceDeliveryChecksum,
          ],
        );
        const review = rowToRunReview(insertedReview.rows[0]);
        const scheduledData = reviewEventPayload({
          review,
          reviewRunId: runId,
          sourceRunId: oldReview.sourceRunId,
          status: "scheduled",
          baseRef: oldReview.baseRef,
          baseCommit: oldReview.baseCommit,
          evaluatedCommit: oldReview.evaluatedCommit,
          diffChecksum: oldReview.diffChecksum,
          sourceContextChecksum: oldReview.sourceContextChecksum,
          sourceDeliveryChecksum: oldReview.sourceDeliveryChecksum,
        });
        for (const eventRunId of [runId, oldReview.sourceRunId]) {
          await client.query(
            `INSERT INTO events (run_id, type, data, idempotency_key)
               VALUES ($1, $2, $3, $4)
               ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
            [
              eventRunId,
              "review.scheduled",
              scheduledData,
              `review:${eventRunId}:scheduled:${runId}`,
            ],
          );
        }
        await cloneScheduledVisualReviewInTransaction(client, {
          previousReviewRunId: input.previousRunId,
          reviewRunId: runId,
          sourceRunId: oldReview.sourceRunId,
        });
      }
    }
    if (pause) {
      await insertIntakePauseEventsInTransaction(client, {
        runId,
        projectId: input.projectId,
        task: previous.task as TaskKind,
        pause,
      });
      const classified = await recordRunFailureClassification(client, runRow);
      if (classified) runRow.result = classified.result;
    }
    await refreshProjectQueueState(client, input.projectId);
    let operation: OperationRecord | undefined;
    if (input.operation) {
      operation = await insertOperationRecord(client, {
        ...input.operation,
        triggerId: trigger.id,
        runId,
        result: {
          ...input.operation.result,
          status: "accepted",
          deduplicated: false,
          triggerId: trigger.id,
          runId,
          previousRunId: input.previousRunId,
          lineageKind: "human-response",
        },
      });
      await insertOperationRecordEvent(client, operation);
    }
    await client.query("COMMIT");
    return {
      status: "accepted",
      triggerId: trigger.id,
      runId,
      run: rowToRun(runRow),
      ...(operation ? { operation } : {}),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
