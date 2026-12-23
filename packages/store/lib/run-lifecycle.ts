import type { Pool, PoolClient } from "pg";
import {
  buildRunLineage,
  buildTriggerOrigin,
  classifyTicket,
  type ConsumptionObservation,
  type DecompositionArtifact,
  evaluateTriggerRecursion,
  isPlainObject,
  isTerminalRunStatus,
  redactSensitiveText,
  RUN_CONTEXT_KIND,
  type RunFailureClassification,
  type RunLineageKind,
  type RunStatus,
  taskChangeNature,
  type TaskKind,
  type TicketClassification,
  TRIGGER_RECURSION_REASON,
  WRITE_TASKS,
} from "@software-factory/core";
import { releaseRunCapacityReservations } from "./capacity";
import {
  parseStoredDecomposition,
  recordDecompositionResult,
  validateStoredCodeDelivery,
} from "./contracts";
import {
  classifyRunFailureForTransition,
  insertFailureClassifiedEvent,
  recordRunFailureClassification,
  withoutFailureField,
} from "./failures";
import {
  evaluateIntakePause,
  insertIntakePauseEventsInTransaction,
} from "./intake";
import {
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
import { applyReviewAndReworkOutcomesInTransaction } from "./outcomes";
import { recordTerminalRunProofs } from "./proofs";
import { refreshProjectQueueState } from "./queues";
import { syncRatchetDebtItemLifecycleInTransaction } from "./ratchet";
import {
  lockResourceAuthority,
  releaseOfferedOfferForRun,
  releaseRunReservations,
} from "./reservations";
import {
  reviewEventPayload,
  rowToRunReview,
  type StoredReviewValidation,
  validateStoredReviewForRun,
} from "./reviews";
import { type PreparedReworkDecision, prepareReworkDecision } from "./reworks";
import { contextMetadata } from "./run-context";
import {
  blockedRecursionOperationInput,
  hasCapacityAuthority,
  hasResourceAuthority,
  mapArtifact,
  rowToRun,
  type RunRecord,
  toIsoTimestamp,
} from "./run-records";
import { StoreError } from "./store-error";
import {
  type StoredValidationValidation,
  validateStoredValidationForRun,
} from "./validations";
import { storedVisualCaptureCoverage } from "./visual-records";
import { cloneScheduledVisualReviewInTransaction } from "./visual-reviews";

async function persistConsumptionObservation(
  client: PoolClient,
  input: {
    runId: string;
    runnerId: string | null;
    consumption: ConsumptionObservation;
    requirements: unknown;
  },
): Promise<void> {
  const { diskMb, memoryMb, cpuCores, measuredAt } = input.consumption;
  if (
    ![diskMb, memoryMb, cpuCores].every(
      (value) =>
        typeof value === "number" && Number.isFinite(value) && value >= 0,
    )
  )
    return;
  const measuredDate = measuredAt ? new Date(measuredAt) : null;
  const inserted = await client.query(
    `INSERT INTO capacity_observations
       (run_id, project_id, task, runner_id, disk_mb, memory_mb, cpu_cores, observed_at, measured_at)
     SELECT id, project_id, task, COALESCE($2::text, assigned_runner), $3, $4, $5, now(), $6
     FROM runs WHERE id = $1
     ON CONFLICT (run_id) DO NOTHING
     RETURNING run_id, project_id, task, runner_id, disk_mb, memory_mb, cpu_cores, observed_at, measured_at`,
    [
      input.runId,
      input.runnerId,
      diskMb,
      memoryMb,
      cpuCores,
      measuredDate && Number.isFinite(measuredDate.getTime())
        ? measuredDate.toISOString()
        : null,
    ],
  );
  if (!inserted.rows[0]) return;
  const row = inserted.rows[0];
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      input.runId,
      "capacity.observed",
      {
        runId: input.runId,
        projectId: row.project_id,
        task: row.task,
        runnerId: row.runner_id,
        diskMb: row.disk_mb,
        memoryMb: row.memory_mb,
        cpuCores: row.cpu_cores,
        requested: input.requirements,
        observedAt: toIsoTimestamp(row.observed_at),
        measuredAt: row.measured_at ? toIsoTimestamp(row.measured_at) : null,
      },
    ],
  );
}

export interface RequeueBlockedRunResult extends RunRecord {
  operation?: OperationRecord;
  deduplicated?: boolean;
}

export async function updateRunStatus(
  pool: Pool,
  runId: string,
  status: RunStatus,
  options: {
    result?: Record<string, unknown>;
    error?: string;
    runnerId?: string;
    consumption?: ConsumptionObservation;
    fencingToken: number;
  },
): Promise<RunRecord | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const previous = await client.query(
      `SELECT * FROM runs
         WHERE id = $1 AND assigned_runner = $2
         FOR UPDATE`,
      [runId, options.runnerId ?? null],
    );
    const previousRow = previous.rows[0];
    const previousStatus = previousRow?.status as RunStatus | undefined;
    const requestedResult = isPlainObject(options.result)
      ? withoutFailureField(options.result)
      : options.result;
    let effectiveStatus = status;
    let effectiveError = options.error;
    let effectiveResult = requestedResult;
    let reviewValidation: StoredReviewValidation | null = null;
    let reworkDecision: PreparedReworkDecision | null = null;
    let validationValidation: StoredValidationValidation | null = null;
    if (
      status === "succeeded" &&
      previousRow?.task === "integration-validation"
    ) {
      validationValidation = await validateStoredValidationForRun(
        client,
        previousRow,
        options.result,
      );
      if (!validationValidation.ok) {
        effectiveStatus = "failed";
        effectiveError = `invalid integration validation artifact: ${validationValidation.reasons.join(", ")}`;
        effectiveResult = {
          ...(isPlainObject(options.result) ? options.result : {}),
          reason: "validation-invalid",
          validationRejection: validationValidation.reasons,
        };
      }
    }
    if (status === "succeeded" && previousRow?.task === "automated-review") {
      reviewValidation = await validateStoredReviewForRun(
        client,
        previousRow,
        requestedResult,
      );
      if (!reviewValidation.ok) {
        effectiveStatus = "failed";
        effectiveError = `invalid review artifact: ${reviewValidation.reasons.join(", ")}`;
        effectiveResult = {
          ...(isPlainObject(requestedResult) ? requestedResult : {}),
          reason: "review-invalid",
          reviewRejection: reviewValidation.reasons,
        };
      } else {
        reworkDecision = await prepareReworkDecision(
          client,
          previousRow,
          reviewValidation,
        );
        if (reworkDecision.action === "exhausted") {
          effectiveStatus = "blocked";
          effectiveError = "rework limit exhausted for human decision";
          effectiveResult = {
            ...(isPlainObject(requestedResult) ? requestedResult : {}),
            reason: "rework-limit-exhausted",
            rework: {
              status: "exhausted",
              attempt: reworkDecision.attempt,
              maxAttempts: reworkDecision.maxAttempts,
            },
          };
        }
      }
    }
    if (
      status === "succeeded" &&
      effectiveStatus === "succeeded" &&
      previousRow
    ) {
      const coverage = await storedVisualCaptureCoverage(client, previousRow);
      if (!coverage.ok) {
        effectiveStatus = "failed";
        effectiveError = "invalid visual capture: missing-capture";
        effectiveResult = {
          ...(isPlainObject(options.result) ? options.result : {}),
          reason: "visual-capture-incomplete",
          visualCaptureRejection: coverage,
        };
      }
    }
    const finished = isTerminalRunStatus(effectiveStatus);
    let classification: RunFailureClassification | null = null;
    if (
      previousRow &&
      (effectiveStatus === "failed" || effectiveStatus === "blocked")
    ) {
      const baseResult = isPlainObject(effectiveResult)
        ? effectiveResult
        : isPlainObject(previousRow.result)
          ? previousRow.result
          : {};
      classification = await classifyRunFailureForTransition(
        client,
        previousRow,
        {
          status: effectiveStatus,
          result: baseResult,
          error:
            effectiveError ??
            (typeof previousRow.error === "string" ? previousRow.error : null),
        },
      );
      if (classification)
        effectiveResult = { ...baseResult, failure: classification };
    }
    const result = await client.query(
      `UPDATE runs
         SET status = $2,
             result = CASE
               WHEN $3::jsonb IS NULL THEN result
               WHEN jsonb_typeof(result) = 'object' AND jsonb_typeof($3::jsonb) = 'object'
                 THEN CASE WHEN result ? 'restoration'
                        THEN jsonb_build_object('restoration', result->'restoration')
                        ELSE '{}'::jsonb END
                      || ($3::jsonb - 'cleanBase')
                      -- Only recordCleanBaseProof writes this proof.
                      || CASE WHEN result ? 'cleanBase'
                        THEN jsonb_build_object('cleanBase', result->'cleanBase')
                        ELSE '{}'::jsonb END
               WHEN jsonb_typeof($3::jsonb) = 'object' THEN $3::jsonb - 'cleanBase'
               ELSE $3::jsonb END,
             error = COALESCE($4, error),
             base_ref = COALESCE(
               CASE WHEN jsonb_typeof($3::jsonb) = 'object'
                    AND jsonb_typeof($3::jsonb->'baseRef') = 'string'
                    AND length($3::jsonb->>'baseRef') > 0
                 THEN $3::jsonb->>'baseRef' END,
               base_ref),
             base_commit = COALESCE(
               CASE WHEN jsonb_typeof($3::jsonb) = 'object'
                    AND jsonb_typeof($3::jsonb->'baseCommit') = 'string'
                    AND ($3::jsonb->>'baseCommit') ~ '^[a-f0-9]{40}$'
                 THEN $3::jsonb->>'baseCommit' END,
               base_commit),
             finished_at = CASE WHEN $5 THEN COALESCE(finished_at, now()) ELSE finished_at END
         WHERE id = $1
           AND assigned_runner = $6 AND status IN ('assigned','running')
           AND fencing_token = $7::bigint
           AND (
             ${hasResourceAuthority("runs")}
             OR (
               $2 IN ('blocked','failed','expired','cancelled')
               AND NOT EXISTS (
                 SELECT 1 FROM shared_resource_reservations rr WHERE rr.run_id = runs.id
               )
             )
           )
           AND (
             ${hasCapacityAuthority("runs")}
             OR (
               status = 'assigned'
               AND $2 IN ('blocked','failed','expired','cancelled')
               AND EXISTS (
                 SELECT 1 FROM capacity_reservations cap
                 WHERE cap.run_id = runs.id
                   AND cap.state = 'pending'
                   AND cap.expires_at > now()
               )
             )
           )
           AND ($2 IN ('blocked','failed','expired','cancelled') OR
                ($2='running' AND status IN ('assigned','running')) OR
                ($2='succeeded' AND status='running' AND
                  (SELECT count(*) FROM artifacts WHERE run_id=$1 AND kind IN ('report','run-summary')
                    AND content IS NOT NULL AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex'))=2 AND
                  (task <> 'decompose' OR EXISTS (
                    SELECT 1 FROM artifacts WHERE run_id=$1 AND kind='decomposition'
                    AND content IS NOT NULL AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex'))) AND
                  (NOT (task = ANY($8::text[])) OR EXISTS (
                    SELECT 1 FROM artifacts WHERE run_id=$1 AND kind='code-delivery'
                    AND content IS NOT NULL AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')))))
         RETURNING *`,
      [
        runId,
        effectiveStatus,
        effectiveResult ?? null,
        effectiveError ?? null,
        finished,
        options.runnerId ?? null,
        options.fencingToken,
        WRITE_TASKS,
      ],
    );
    if (!result.rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }
    const row = result.rows[0];
    if (effectiveStatus === "succeeded") {
      await validateStoredCodeDelivery(client, row, row.result);
    }
    if (effectiveStatus === "succeeded" && row.task === "decompose") {
      const parsed = await parseStoredDecomposition(client, runId);
      if (!parsed.ok)
        throw new Error(`invalid decomposition artifact: ${parsed.error}`);
      await recordDecompositionResult(client, row, parsed.artifact);
    }
    if (effectiveStatus === "succeeded")
      await recordTerminalRunProofs(client, row);
    await applyReviewAndReworkOutcomesInTransaction(client, row, {
      status: effectiveStatus,
      result: effectiveResult,
      reviewValidation,
      reworkDecision,
      validationValidation,
      failure: classification,
    });
    if (!(effectiveStatus === "running" && previousStatus === "running")) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          runId,
          `run.${effectiveStatus}`,
          {
            runnerId: options.runnerId,
            error: effectiveError,
            result: effectiveResult,
          },
        ],
      );
    }
    if (classification)
      await insertFailureClassifiedEvent(
        client,
        runId,
        effectiveStatus,
        classification,
      );
    if (finished && options.consumption) {
      await persistConsumptionObservation(client, {
        runId,
        runnerId: options.runnerId ?? null,
        consumption: options.consumption,
        requirements: row.requirements,
      });
    }
    if (finished) {
      await releaseRunReservations(client, runId, `run-${effectiveStatus}`);
      await releaseRunCapacityReservations(
        client,
        runId,
        `run-${effectiveStatus}`,
      );
      await releaseOfferedOfferForRun(client, runId, `run-${effectiveStatus}`);
    }
    if (finished) {
      await refreshProjectQueueState(client, String(row.project_id));
    }
    if (finished && row.task === "ratchet") {
      const result = isPlainObject(effectiveResult)
        ? effectiveResult
        : isPlainObject(row.result)
          ? row.result
          : {};
      const reason =
        typeof result.reason === "string" && result.reason.trim()
          ? result.reason.trim()
          : (effectiveError ?? null);
      await syncRatchetDebtItemLifecycleInTransaction(client, {
        runId: String(row.id),
        task: "ratchet",
        status: effectiveStatus,
        reason,
      });
    }
    await client.query("COMMIT");
    return rowToRun(row);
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

export async function requeueBlockedRun(
  pool: Pool,
  runId: string,
  options: {
    kind?: RunLineageKind;
    response?: string;
    missionId?: string | null;
    id?: string;
    classification?: TicketClassification;
    modelTier?: "economy" | "standard" | "premium";
    operation?: RecordOperationInput;
    actorId?: string | null;
    surface?: string | null;
    knownSecrets?: readonly (string | null | undefined)[];
  } = {},
): Promise<RequeueBlockedRunResult | null> {
  const secrets = options.knownSecrets ?? [];
  const kind: RunLineageKind =
    options.kind === "human-response" ? "human-response" : "retry";
  const response =
    kind === "human-response" && options.response
      ? redactSensitiveText(options.response, secrets)
      : null;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const parent = await client.query(
      "SELECT * FROM runs WHERE id=$1 FOR UPDATE",
      [runId],
    );
    if (!parent.rows[0] || parent.rows[0].status !== "blocked") {
      await client.query("COMMIT");
      return null;
    }
    // Deduplicate only while the successor is still active: a finished
    // successor (for example failed by quota) must not close the lineage.
    const parentRow = parent.rows[0];
    if (String(parentRow.task) === "ratchet") {
      throw new StoreError(
        "special-task-trigger-required",
        "ratchet tasks must be created by the ratchet schedule with a bounded debt item selection",
      );
    }
    let targetMissionId: string | null = parentRow.mission_id ?? null;
    if (options.missionId !== undefined) {
      if (options.missionId === null) {
        targetMissionId = null;
      } else {
        const mission = await client.query(
          "SELECT id, project_id FROM missions WHERE id = $1",
          [options.missionId],
        );
        if (!mission.rows[0])
          throw new StoreError("mission-not-found", "mission not found");
        if (mission.rows[0].project_id !== parentRow.project_id)
          throw new StoreError(
            "mission-project-mismatch",
            "mission belongs to another project",
          );
        targetMissionId = options.missionId;
      }
    }
    const parentPrompt = String(parentRow.prompt ?? "");
    const requeuedPrompt =
      response === null
        ? parentPrompt
        : `${parentPrompt}\n\nHuman response:\n${response}`;
    const classification =
      options.classification ??
      classifyTicket({
        title: String(parentRow.ticket_ref ?? ""),
        body: requeuedPrompt,
      });
    const modelTier = options.modelTier ?? classification.recommendedModelTier;
    const projectResult = await client.query(
      "SELECT * FROM projects WHERE id = $1",
      [parentRow.project_id],
    );
    const projectFacts = projectResult.rows[0]
      ? projectFactsFromRow(projectResult.rows[0])
      : { id: String(parentRow.project_id) };
    const sourceRunFacts = runFactsFromRow(
      parentRow as Record<string, unknown>,
      projectFacts,
    );
    let sourceTriggerFacts: ReturnType<typeof triggerFactsFromRow> | null =
      null;
    if (parentRow.trigger_id) {
      const sourceTriggerResult = await client.query(
        "SELECT * FROM triggers WHERE id = $1",
        [parentRow.trigger_id],
      );
      if (sourceTriggerResult.rows[0])
        sourceTriggerFacts = triggerFactsFromRow(sourceTriggerResult.rows[0]);
    }
    const origin = buildTriggerOrigin({
      kind: "human-decision",
      source:
        kind === "human-response"
          ? "blocked-run-response"
          : "retry-blocked-run",
      actorId: options.actorId ?? "human",
      surface: options.surface ?? "api",
      sourceRunId: runId,
      sourceTriggerId: parentRow.trigger_id ?? null,
      repository: parentRow.issue_repository ?? projectFacts.gitRemote ?? null,
      task: String(parentRow.task ?? ""),
    });
    const admission = evaluateTriggerRecursion({
      project: projectFacts,
      task: parentRow.task,
      triggerId: null,
      origin,
      sourceRun: sourceRunFacts,
      sourceTrigger: sourceTriggerFacts,
    });
    if (!admission.allowed) {
      const reason = admission.reason ?? TRIGGER_RECURSION_REASON;
      const rejection = {
        version: 1,
        projectId: String(parentRow.project_id),
        task: parentRow.task,
        ticketRef: parentRow.ticket_ref,
        source: kind === "human-response" ? "response" : "retry",
        eventType: "manual",
        labelOrCommand: "retry-blocked-run",
        author: options.actorId ?? "human",
        identity: null,
        previousRunId: runId,
        sourceRunId: runId,
        sourceTriggerId: parentRow.trigger_id ?? null,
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
        [runId, "trigger.rejected", rejection],
      );
      let blockedOperation: OperationRecord | undefined;
      if (options.operation) {
        const blockedInput = blockedRecursionOperationInput(options.operation, {
          reason,
          relation: kind === "human-response" ? "response" : "retry",
          origin: admission.origin,
          lineage: admission.lineage,
          sourceRunId: runId,
          sourceTriggerId: parentRow.trigger_id ?? null,
          runId,
          knownSecrets: secrets,
        });
        blockedOperation = await insertOperationRecord(client, blockedInput);
        await insertOperationRecordEvent(client, blockedOperation);
      }
      await client.query("COMMIT");
      const error = new StoreError(
        TRIGGER_RECURSION_REASON,
        reason,
      ) as StoreError & { operation?: OperationRecord };
      if (blockedOperation) error.operation = blockedOperation;
      throw error;
    }
    const existing = await client.query(
      `SELECT * FROM runs
         WHERE previous_run_id=$1 AND lineage_kind=$2
         AND status IN ('queued','assigned','running')
         ORDER BY created_at ASC LIMIT 1`,
      [runId, kind],
    );
    if (existing.rows[0]) {
      const expectedPrompt =
        response === null
          ? parentPrompt
          : `${parentPrompt}\n\nHuman response:\n${response}`;
      if (existing.rows[0].prompt !== expectedPrompt) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "lineage-conflict",
          "an active successor already carries a different human response",
        );
      }
      let operation: OperationRecord | undefined;
      if (options.operation) {
        const existingRunId = String(existing.rows[0].id);
        operation = await insertOperationRecord(client, {
          ...options.operation,
          triggerId: null,
          runId: existingRunId,
          effectiveChoice: "deduplicate-retry",
          result: {
            ...options.operation.result,
            status: "deduplicated",
            deduplicated: true,
            runId: existingRunId,
            previousRunId: runId,
            lineageKind: kind,
          },
        });
        await insertOperationRecordEvent(client, operation);
      }
      await client.query("COMMIT");
      return {
        ...rowToRun(existing.rows[0]),
        ...(operation ? { operation } : {}),
        deduplicated: true,
      };
    }
    const successorId =
      typeof options.id === "string" && options.id.trim()
        ? options.id.trim()
        : crypto.randomUUID();
    const pause = await evaluateIntakePause(
      client,
      String(parent.rows[0].project_id),
      parent.rows[0].task as TaskKind,
    );
    const runLineage = buildRunLineage({
      runId: successorId,
      task: String(parentRow.task ?? ""),
      origin: admission.origin,
      lineageKind: kind,
      project: projectFacts,
      triggerId: parentRow.trigger_id ?? null,
      triggerLineage: sourceTriggerFacts?.lineage ?? null,
      sourceTrigger: sourceTriggerFacts,
      sourceRun: sourceRunFacts,
    });
    const result = await client.query(
      `INSERT INTO runs
          (id, project_id, task, ticket_ref, prompt, status, error, result, selection, finished_at,
           priority, requirements, model_tier, classification, mission_id,
           trigger_id, issue_number, issue_id, issue_repository, issue_author, slice_id,
           previous_run_id, lineage_kind, origin, lineage,
           project_name, project_base_branch, project_policy, base_ref, base_commit,
           visual_capture_contract)
         SELECT $4::uuid, r.project_id, r.task, r.ticket_ref,
           CASE WHEN $2::text IS NULL THEN r.prompt ELSE r.prompt || E'\n\nHuman response:\n' || $2::text END,
           CASE WHEN $8::boolean THEN 'blocked' ELSE 'queued' END,
           $9, $10::jsonb, $11::jsonb,
           CASE WHEN $8::boolean THEN now() ELSE NULL END,
           r.priority, r.requirements, $5::text, $6::jsonb, $7::text,
           r.trigger_id, r.issue_number, r.issue_id, r.issue_repository, r.issue_author, r.slice_id,
           r.id, $3, $12::jsonb, $13::jsonb,
           p.name,
           p.base_branch,
           p.policy,
           'refs/remotes/origin/' || p.base_branch,
           NULL,
           r.visual_capture_contract
         FROM runs r JOIN projects p ON p.id = r.project_id
         WHERE r.id = $1 AND r.status = 'blocked'
         RETURNING *`,
      [
        runId,
        response,
        kind,
        successorId,
        modelTier,
        classification,
        targetMissionId,
        pause !== null,
        pause?.error ?? null,
        pause ? JSON.stringify(pause.result) : null,
        pause ? JSON.stringify(pause.selectionRecord) : null,
        jsonbOrNull(admission.origin),
        jsonbOrNull(runLineage),
      ],
    );
    if (!result.rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }
    const created = rowToRun(result.rows[0]);
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        created.id,
        kind === "human-response" ? "run.responded" : "run.retry",
        {
          previousRunId: runId,
          kind,
          ...(targetMissionId ? { missionId: targetMissionId } : {}),
        },
      ],
    );
    if (targetMissionId) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          created.id,
          "run.mission-linked",
          {
            runId: created.id,
            projectId: parentRow.project_id,
            missionId: targetMissionId,
            source: kind,
            previousRunId: runId,
          },
        ],
      );
    }
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        result.rows[0].id,
        "run.classified",
        {
          runId: result.rows[0].id,
          classification,
          modelTier,
        },
      ],
    );
    if (pause) {
      await insertIntakePauseEventsInTransaction(client, {
        runId: String(result.rows[0].id),
        projectId: String(result.rows[0].project_id),
        task: result.rows[0].task as TaskKind,
        pause,
      });
      const classified = await recordRunFailureClassification(
        client,
        result.rows[0],
      );
      if (classified) result.rows[0].result = classified.result;
    }
    if (parent.rows[0].task === "automated-review") {
      const parentReview = await client.query(
        "SELECT * FROM run_reviews WHERE review_run_id = $1 FOR UPDATE",
        [runId],
      );
      if (parentReview.rows[0]) {
        const previous = rowToRunReview(parentReview.rows[0]);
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
            result.rows[0].id,
            previous.sourceRunId,
            previous.branchOwnerRunId ?? previous.sourceRunId,
            previous.projectId,
            previous.baseRef,
            previous.baseCommit,
            previous.evaluatedCommit,
            previous.diffChecksum,
            previous.sourceContextChecksum,
            previous.sourceDeliveryChecksum,
          ],
        );
        const review = rowToRunReview(insertedReview.rows[0]);
        const scheduledData = reviewEventPayload({
          review,
          reviewRunId: String(result.rows[0].id),
          sourceRunId: previous.sourceRunId,
          status: "scheduled",
          baseRef: previous.baseRef,
          baseCommit: previous.baseCommit,
          evaluatedCommit: previous.evaluatedCommit,
          diffChecksum: previous.diffChecksum,
          sourceContextChecksum: previous.sourceContextChecksum,
          sourceDeliveryChecksum: previous.sourceDeliveryChecksum,
        });
        for (const eventRunId of [
          String(result.rows[0].id),
          previous.sourceRunId,
        ]) {
          await client.query(
            `INSERT INTO events (run_id, type, data, idempotency_key)
               VALUES ($1, $2, $3, $4)
               ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
            [
              eventRunId,
              "review.scheduled",
              scheduledData,
              `review:${eventRunId}:scheduled:${result.rows[0].id}`,
            ],
          );
        }
        await cloneScheduledVisualReviewInTransaction(client, {
          previousReviewRunId: runId,
          reviewRunId: String(result.rows[0].id),
          sourceRunId: previous.sourceRunId,
        });
      }
    }
    await refreshProjectQueueState(client, String(result.rows[0].project_id));
    let operation: OperationRecord | undefined;
    if (options.operation) {
      const newRunId = String(result.rows[0].id);
      operation = await insertOperationRecord(client, {
        ...options.operation,
        triggerId: null,
        runId: newRunId,
        result: {
          ...options.operation.result,
          status: "accepted",
          deduplicated: false,
          runId: newRunId,
          previousRunId: runId,
          lineageKind: kind,
        },
      });
      await insertOperationRecordEvent(client, operation);
    }
    await client.query("COMMIT");
    return {
      ...rowToRun(result.rows[0]),
      ...(operation ? { operation } : {}),
      deduplicated: false,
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

export async function completeTerminalRun(
  pool: Pool,
  runId: string,
  input: {
    status: RunStatus;
    runnerId: string;
    result?: Record<string, unknown>;
    error?: string;
    fencingToken: number;
    consumption?: ConsumptionObservation;
    context: {
      mode: "persist" | "finalize";
      content: string;
      checksum: string;
      version: number;
      previousChecksum?: string;
      maxBytes?: number;
    };
  },
): Promise<RunRecord | null> {
  if (!isTerminalRunStatus(input.status))
    throw new StoreError("context-rejected", "status is not terminal");
  if (!Number.isInteger(input.context.version) || input.context.version < 1)
    throw new StoreError("context-rejected", "invalid run context version");
  if (
    input.context.maxBytes !== undefined &&
    (!Number.isSafeInteger(input.context.maxBytes) ||
      input.context.maxBytes <= 0)
  )
    throw new StoreError("context-rejected", "invalid max bytes");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `context:${runId}`,
    ]);
    const runResult = await client.query(
      `SELECT r.*,
           (${hasResourceAuthority("r")}) AS resource_authority,
           (${hasCapacityAuthority("r")}) AS capacity_authority,
           EXISTS (
             SELECT 1 FROM shared_resource_reservations rr WHERE rr.run_id = r.id
           ) AS has_shared_rows,
           EXISTS (
             SELECT 1 FROM capacity_reservations cap
             WHERE cap.run_id = r.id
               AND cap.state = 'pending'
               AND cap.expires_at > now()
           ) AS has_pending_capacity
         FROM runs r WHERE r.id=$1 FOR UPDATE`,
      [runId],
    );
    const runRow = runResult.rows[0];
    const active =
      runRow &&
      runRow.assigned_runner === input.runnerId &&
      (runRow.status === "assigned" || runRow.status === "running") &&
      runRow.resource_authority === true;
    const transitionAllowed =
      active &&
      (input.status !== "succeeded" || runRow.status === "running") &&
      Number.isInteger(input.fencingToken) &&
      Number(runRow.fencing_token) === input.fencingToken;
    if (!transitionAllowed) {
      await client.query("ROLLBACK");
      return null;
    }
    const terminalFailure = input.status !== "succeeded";
    const resourceOk =
      runRow.resource_authority === true ||
      (terminalFailure && !runRow.has_shared_rows);
    const capacityOk =
      runRow.capacity_authority === true ||
      (runRow.status === "assigned" &&
        terminalFailure &&
        runRow.has_pending_capacity === true);
    if (!resourceOk || !capacityOk) {
      await client.query("ROLLBACK");
      return null;
    }
    const requestedResult = isPlainObject(input.result)
      ? withoutFailureField(input.result)
      : input.result;
    let parsedDecomposition: DecompositionArtifact | null = null;
    if (input.status === "succeeded") {
      const artifactCheck = await client.query(
        `SELECT count(*)::int AS count FROM artifacts
           WHERE run_id=$1 AND kind IN ('report','run-summary')
           AND content IS NOT NULL
           AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')`,
        [runId],
      );
      if (artifactCheck.rows[0]?.count !== 2) {
        await client.query("ROLLBACK");
        return null;
      }
      if (taskChangeNature(runRow.task as TaskKind) === "write") {
        const deliveryCheck = await client.query(
          `SELECT count(*)::int AS count FROM artifacts
             WHERE run_id=$1 AND kind='code-delivery'
             AND content IS NOT NULL
             AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')`,
          [runId],
        );
        if (deliveryCheck.rows[0]?.count !== 1) {
          await client.query("ROLLBACK");
          return null;
        }
        await validateStoredCodeDelivery(client, runRow, requestedResult);
      }
      if (runRow.task === "decompose") {
        const parsed = await parseStoredDecomposition(client, runId);
        if (!parsed.ok) {
          await client.query("ROLLBACK");
          throw new Error(`invalid decomposition artifact: ${parsed.error}`);
        }
        parsedDecomposition = parsed.artifact;
      }
    }
    let effectiveStatus = input.status;
    let effectiveError = input.error;
    let effectiveResult = requestedResult;
    let reviewValidation: StoredReviewValidation | null = null;
    let reworkDecision: PreparedReworkDecision | null = null;
    let validationValidation: StoredValidationValidation | null = null;
    if (
      input.status === "succeeded" &&
      runRow.task === "integration-validation"
    ) {
      validationValidation = await validateStoredValidationForRun(
        client,
        runRow,
        input.result,
      );
      if (!validationValidation.ok) {
        effectiveStatus = "failed";
        effectiveError = `invalid integration validation artifact: ${validationValidation.reasons.join(", ")}`;
        effectiveResult = {
          ...(isPlainObject(input.result) ? input.result : {}),
          reason: "validation-invalid",
          validationRejection: validationValidation.reasons,
        };
      }
    }
    if (input.status === "succeeded" && effectiveStatus === "succeeded") {
      const coverage = await storedVisualCaptureCoverage(client, runRow);
      if (!coverage.ok) {
        effectiveStatus = "failed";
        effectiveError = "invalid visual capture: missing-capture";
        effectiveResult = {
          ...(isPlainObject(input.result) ? input.result : {}),
          reason: "visual-capture-incomplete",
          visualCaptureRejection: coverage,
        };
      }
    }
    if (
      input.status === "succeeded" &&
      effectiveStatus === "succeeded" &&
      runRow.task === "automated-review"
    ) {
      reviewValidation = await validateStoredReviewForRun(
        client,
        runRow,
        requestedResult,
      );
      if (!reviewValidation.ok) {
        effectiveStatus = "failed";
        effectiveError = `invalid review artifact: ${reviewValidation.reasons.join(", ")}`;
        effectiveResult = {
          ...(isPlainObject(requestedResult) ? requestedResult : {}),
          reason: "review-invalid",
          reviewRejection: reviewValidation.reasons,
        };
      } else {
        reworkDecision = await prepareReworkDecision(
          client,
          runRow,
          reviewValidation,
        );
        if (reworkDecision.action === "exhausted") {
          effectiveStatus = "blocked";
          effectiveError = "rework limit exhausted for human decision";
          effectiveResult = {
            ...(isPlainObject(requestedResult) ? requestedResult : {}),
            reason: "rework-limit-exhausted",
            rework: {
              status: "exhausted",
              attempt: reworkDecision.attempt,
              maxAttempts: reworkDecision.maxAttempts,
            },
          };
        }
      }
    }
    let failureClassification: RunFailureClassification | null = null;
    if (effectiveStatus === "failed" || effectiveStatus === "blocked") {
      const baseResult = isPlainObject(effectiveResult)
        ? effectiveResult
        : isPlainObject(runRow.result)
          ? runRow.result
          : {};
      failureClassification = await classifyRunFailureForTransition(
        client,
        runRow,
        {
          status: effectiveStatus,
          result: baseResult,
          error:
            effectiveError ??
            (typeof runRow.error === "string" ? runRow.error : null),
        },
      );
      if (failureClassification)
        effectiveResult = {
          ...baseResult,
          failure: failureClassification,
        };
    }
    const existing = await client.query(
      `SELECT * FROM artifacts
         WHERE run_id=$1 AND kind=$2 AND content IS NOT NULL
         FOR UPDATE`,
      [runId, RUN_CONTEXT_KIND],
    );
    const existingRow = existing.rows[0];
    const packaged = await client.query(
      `SELECT id,data FROM events
         WHERE run_id=$1 AND type='context.packaged'
         ORDER BY created_at ASC, id ASC`,
      [runId],
    );
    const finalizedEvents = await client.query(
      `SELECT 1 FROM events WHERE run_id=$1 AND type='context.finalized'`,
      [runId],
    );
    if (input.context.mode === "finalize") {
      if (
        !existingRow ||
        !input.context.previousChecksum ||
        existingRow.checksum !== input.context.previousChecksum
      ) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "context-conflict",
          "run context snapshot changed before finalization",
        );
      }
      const packagedRow = packaged.rows.length === 1 ? packaged.rows[0] : null;
      const packagedData =
        packagedRow && isPlainObject(packagedRow.data)
          ? packagedRow.data
          : null;
      if (
        !packagedData ||
        packagedData.checksum !== input.context.previousChecksum ||
        packagedData.artifactId !== existingRow.id
      ) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "context-conflict",
          "run context packaging history inconsistent",
        );
      }
      if (finalizedEvents.rows.length > 0) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "context-already-finalized",
          "run context already finalized",
        );
      }
      const existingMetadata = isPlainObject(existingRow.metadata)
        ? existingRow.metadata
        : {};
      const inheritedMaxBytes =
        typeof existingMetadata.maxBytes === "number" &&
        Number.isSafeInteger(existingMetadata.maxBytes) &&
        existingMetadata.maxBytes > 0
          ? existingMetadata.maxBytes
          : undefined;
      const metadata = {
        ...existingMetadata,
        ...contextMetadata({
          version: input.context.version,
          checksum: input.context.checksum,
          maxBytes: input.context.maxBytes ?? inheritedMaxBytes,
          finalized: true,
          previousChecksum: input.context.previousChecksum,
        }),
      };
      const updated = await client.query(
        `UPDATE artifacts
           SET content=$2, checksum=$3, metadata=$4
           WHERE id=$1 AND run_id=$5 AND kind=$6 AND checksum=$7
           AND encode(sha256(convert_to($2,'UTF8')),'hex')=$3
           RETURNING *`,
        [
          existingRow.id,
          input.context.content,
          input.context.checksum,
          metadata,
          runId,
          RUN_CONTEXT_KIND,
          input.context.previousChecksum,
        ],
      );
      if (!updated.rows[0]) {
        await client.query("ROLLBACK");
        throw new StoreError("context-conflict", "run context changed");
      }
      const record = mapArtifact(updated.rows[0]);
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          runId,
          "context.finalized",
          {
            version: input.context.version,
            checksum: input.context.checksum,
            previousChecksum: input.context.previousChecksum,
            artifactId: record.id,
            bytes: new TextEncoder().encode(input.context.content).length,
          },
        ],
      );
    } else {
      if (existingRow || packaged.rows.length > 0) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "context-conflict",
          "run context lifecycle inconsistent before persistence",
        );
      }
      const artifactId = crypto.randomUUID();
      const metadata = contextMetadata({
        version: input.context.version,
        checksum: input.context.checksum,
        maxBytes: input.context.maxBytes,
        packagedStatus: effectiveStatus,
      });
      const inserted = await client.query(
        `INSERT INTO artifacts (id, run_id, kind, path, checksum, metadata, content)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           RETURNING *`,
        [
          artifactId,
          runId,
          RUN_CONTEXT_KIND,
          "run-context.json",
          input.context.checksum,
          metadata,
          input.context.content,
        ],
      );
      const record = mapArtifact(inserted.rows[0]);
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          runId,
          "context.packaged",
          {
            version: input.context.version,
            checksum: input.context.checksum,
            artifactId: record.id,
            bytes: new TextEncoder().encode(input.context.content).length,
          },
        ],
      );
    }
    if (finalizedEvents.rows.length > 0 && input.context.mode !== "finalize") {
      await client.query("ROLLBACK");
      throw new StoreError(
        "context-already-finalized",
        "run context already finalized",
      );
    }
    const updatedRun = await client.query(
      `UPDATE runs
         SET status=$4,
             result=CASE
               WHEN $2::jsonb IS NULL THEN result
               WHEN jsonb_typeof(result) = 'object' AND jsonb_typeof($2::jsonb) = 'object'
                 THEN CASE WHEN result ? 'restoration'
                        THEN jsonb_build_object('restoration', result->'restoration')
                        ELSE '{}'::jsonb END
                      || ($2::jsonb - 'cleanBase')
                      -- Only recordCleanBaseProof writes this proof.
                      || CASE WHEN result ? 'cleanBase'
                        THEN jsonb_build_object('cleanBase', result->'cleanBase')
                        ELSE '{}'::jsonb END
               WHEN jsonb_typeof($2::jsonb) = 'object' THEN $2::jsonb - 'cleanBase'
               ELSE $2::jsonb END,
             error=COALESCE($3,error),
             base_ref = COALESCE(
               CASE WHEN jsonb_typeof($2::jsonb) = 'object'
                    AND jsonb_typeof($2::jsonb->'baseRef') = 'string'
                    AND length($2::jsonb->>'baseRef') > 0
                 THEN $2::jsonb->>'baseRef' END,
               base_ref),
             base_commit = COALESCE(
               CASE WHEN jsonb_typeof($2::jsonb) = 'object'
                    AND jsonb_typeof($2::jsonb->'baseCommit') = 'string'
                    AND ($2::jsonb->>'baseCommit') ~ '^[a-f0-9]{40}$'
                 THEN $2::jsonb->>'baseCommit' END,
               base_commit),
             finished_at=COALESCE(finished_at,now())
         WHERE id=$1
           AND assigned_runner=$5
           AND status IN ('assigned','running')
           AND fencing_token=$6::bigint
           AND (
             ${hasResourceAuthority("runs")}
             OR (
               $4 IN ('blocked','failed','expired','cancelled')
               AND NOT EXISTS (
                 SELECT 1 FROM shared_resource_reservations rr WHERE rr.run_id = runs.id
               )
             )
           )
           AND (
             ${hasCapacityAuthority("runs")}
             OR (
               status = 'assigned'
               AND $4 IN ('blocked','failed','expired','cancelled')
               AND EXISTS (
                 SELECT 1 FROM capacity_reservations cap
                 WHERE cap.run_id = runs.id
                   AND cap.state = 'pending'
                   AND cap.expires_at > now()
               )
             )
           )
         RETURNING *`,
      [
        runId,
        effectiveResult ?? null,
        effectiveError ?? null,
        effectiveStatus,
        input.runnerId,
        input.fencingToken,
      ],
    );
    if (!updatedRun.rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }
    if (
      effectiveStatus === "succeeded" &&
      parsedDecomposition &&
      runRow.task === "decompose"
    ) {
      await recordDecompositionResult(client, runRow, parsedDecomposition);
    }
    if (effectiveStatus === "succeeded")
      await recordTerminalRunProofs(client, updatedRun.rows[0]);
    await applyReviewAndReworkOutcomesInTransaction(
      client,
      updatedRun.rows[0],
      {
        status: effectiveStatus,
        result: effectiveResult,
        reviewValidation,
        reworkDecision,
        validationValidation,
        failure: failureClassification,
      },
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runId,
        `run.${effectiveStatus}`,
        {
          runnerId: input.runnerId,
          error: effectiveError,
          result: effectiveResult,
        },
      ],
    );
    if (failureClassification)
      await insertFailureClassifiedEvent(
        client,
        runId,
        effectiveStatus,
        failureClassification,
      );
    if (input.consumption) {
      await persistConsumptionObservation(client, {
        runId,
        runnerId: input.runnerId ?? null,
        consumption: input.consumption,
        requirements: updatedRun.rows[0].requirements,
      });
    }
    await releaseRunReservations(client, runId, `run-${effectiveStatus}`);
    await releaseRunCapacityReservations(
      client,
      runId,
      `run-${effectiveStatus}`,
    );
    await releaseOfferedOfferForRun(client, runId, `run-${effectiveStatus}`);
    await refreshProjectQueueState(
      client,
      String(updatedRun.rows[0].project_id),
    );
    await client.query("COMMIT");
    return rowToRun(updatedRun.rows[0]);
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
