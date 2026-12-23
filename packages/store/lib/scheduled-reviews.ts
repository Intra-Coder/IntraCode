import type { Pool, PoolClient } from "pg";
import {
  buildRunLineage,
  buildTriggerOrigin,
  isGitCommitSha,
  type RunRequirements,
  type TaskKind,
  WRITE_TASKS,
} from "@software-factory/core";
import {
  jsonbOrNull,
  projectFactsFromRow,
  runFactsFromRow,
  runProjectFactsFromRow,
  triggerFactsFromRow,
} from "./lineage";
import { refreshProjectQueueState } from "./queues";
import { lockResourceAuthority } from "./reservations";
import {
  reviewEventPayload,
  rowToRunReview,
  type RunReviewRecord,
} from "./reviews";
import { rowToRunRework, type RunReworkRecord } from "./reworks";
import { rowToRun, type RunRecord } from "./run-records";
import { StoreError } from "./store-error";
import {
  type CreateScheduledValidationInput,
  rowToRunValidation,
  type RunValidationRecord,
  type ScheduledValidationResult,
  validationEventPayload,
} from "./validations";
import {
  createScheduledVisualReviewInTransaction,
  rowToRunVisualReview,
  type RunVisualReviewRecord,
} from "./visual-reviews";

export interface CreateScheduledReviewInput {
  sourceRunId: string;
  prompt: string;
  requirements: RunRequirements;
  modelTier: "economy" | "standard" | "premium";
  priority?: number;
  sliceId?: string | null;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  sourceContextChecksum: string;
  sourceDeliveryChecksum: string;
}

export interface ScheduledReviewResult {
  review: RunReviewRecord;
  run: RunRecord;
  created: boolean;
}

export async function getRunReviewForRun(
  pool: Pool,
  runId: string,
): Promise<RunReviewRecord | null> {
  const result = await pool.query(
    `SELECT * FROM run_reviews
       WHERE review_run_id::text = $1 OR source_run_id::text = $1
       ORDER BY CASE WHEN review_run_id::text = $1 THEN 0 ELSE 1 END,
                created_at DESC, id DESC
       LIMIT 1`,
    [runId],
  );
  return result.rows[0] ? rowToRunReview(result.rows[0]) : null;
}

export async function listRunReviews(pool: Pool): Promise<RunReviewRecord[]> {
  const result = await pool.query(
    "SELECT * FROM run_reviews ORDER BY created_at ASC, id ASC",
  );
  return result.rows.map(rowToRunReview);
}

export async function getRunReworkForRun(
  pool: Pool,
  runId: string,
): Promise<RunReworkRecord | null> {
  const result = await pool.query(
    `SELECT * FROM run_reworks
       WHERE review_run_id::text = $1
          OR rework_run_id::text = $1
          OR source_run_id::text = $1
       ORDER BY CASE
         WHEN review_run_id::text = $1 THEN 0
         WHEN rework_run_id::text = $1 THEN 1
         ELSE 2 END,
         created_at DESC, id DESC
       LIMIT 1`,
    [runId],
  );
  return result.rows[0] ? rowToRunRework(result.rows[0]) : null;
}

export async function getVisualReviewForRun(
  pool: Pool,
  runId: string,
): Promise<RunVisualReviewRecord | null> {
  const result = await pool.query(
    `SELECT * FROM visual_reviews
       WHERE review_run_id::text = $1 OR source_run_id::text = $1
       ORDER BY CASE WHEN review_run_id::text = $1 THEN 0 ELSE 1 END,
                created_at DESC, id DESC
       LIMIT 1`,
    [runId],
  );
  return result.rows[0] ? rowToRunVisualReview(result.rows[0]) : null;
}

export async function listVisualReviews(
  pool: Pool,
): Promise<RunVisualReviewRecord[]> {
  const result = await pool.query(
    "SELECT * FROM visual_reviews ORDER BY created_at ASC, id ASC",
  );
  return result.rows.map(rowToRunVisualReview);
}

export async function listRunReworks(pool: Pool): Promise<RunReworkRecord[]> {
  const result = await pool.query(
    "SELECT * FROM run_reworks ORDER BY created_at ASC, id ASC",
  );
  return result.rows.map(rowToRunRework);
}

/**
 * The Orchestrator schedules reviews and validations on every cycle. When the
 * Runs for one commit keep ending without a verdict, each new one waits twice
 * as long, from 10 seconds to an hour. The first retry is immediate.
 */
async function mustWaitToSchedule(
  client: PoolClient,
  runIds: readonly string[],
): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT count(*) > 1 AND max(finished_at) + least(
              interval '10 seconds' * power(2, least(count(*), 20) - 2),
              interval '1 hour') > now() AS wait
       FROM runs WHERE id = ANY($1::uuid[]) AND finished_at IS NOT NULL`,
    [runIds],
  );
  return rows[0].wait === true;
}

export async function createScheduledReview(
  pool: Pool,
  input: CreateScheduledReviewInput,
): Promise<ScheduledReviewResult | null> {
  if (
    !isGitCommitSha(input.baseCommit) ||
    !isGitCommitSha(input.evaluatedCommit)
  )
    throw new StoreError("review-rejected", "invalid review binding");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const sourceResult = await client.query(
      "SELECT * FROM runs WHERE id = $1 FOR UPDATE",
      [input.sourceRunId],
    );
    const source = sourceResult.rows[0];
    if (
      !source ||
      source.status !== "succeeded" ||
      !WRITE_TASKS.includes(source.task as TaskKind)
    ) {
      await client.query("COMMIT");
      return null;
    }
    const existingReviews = await client.query(
      `SELECT * FROM run_reviews
         WHERE source_run_id = $1
         ORDER BY created_at DESC, id DESC`,
      [input.sourceRunId],
    );
    const latestExisting = existingReviews.rows[0];
    if (latestExisting) {
      const existingRecord = rowToRunReview(latestExisting);
      if (
        existingRecord.status === "approved" ||
        existingRecord.status === "findings"
      ) {
        const existingRun = await client.query(
          "SELECT * FROM runs WHERE id = $1",
          [existingRecord.reviewRunId],
        );
        await client.query("COMMIT");
        if (!existingRun.rows[0]) return null;
        return {
          review: existingRecord,
          run: rowToRun(existingRun.rows[0]),
          created: false,
        };
      }
      if (existingRecord.status === "scheduled") {
        const existingRun = await client.query(
          "SELECT * FROM runs WHERE id = $1",
          [existingRecord.reviewRunId],
        );
        const runStatus = existingRun.rows[0]?.status;
        if (
          existingRun.rows[0] &&
          (runStatus === "queued" ||
            runStatus === "assigned" ||
            runStatus === "running")
        ) {
          await client.query("COMMIT");
          return {
            review: existingRecord,
            run: rowToRun(existingRun.rows[0]),
            created: false,
          };
        }
      }
      const attempts = existingReviews.rows
        .map(rowToRunReview)
        .filter(
          ({ evaluatedCommit }) =>
            evaluatedCommit === existingRecord.evaluatedCommit,
        );
      if (
        existingRecord.evaluatedCommit === input.evaluatedCommit &&
        (await mustWaitToSchedule(
          client,
          attempts.map(({ reviewRunId }) => reviewRunId),
        ))
      ) {
        const { rows } = await client.query(
          "SELECT * FROM runs WHERE id = $1",
          [existingRecord.reviewRunId],
        );
        await client.query("COMMIT");
        return {
          review: existingRecord,
          run: rowToRun(rows[0]),
          created: false,
        };
      }
    }
    const branchOwnerResult =
      source.task === "rework"
        ? await client.query(
            `SELECT branch_owner_run_id FROM run_reworks
               WHERE rework_run_id = $1
               ORDER BY created_at DESC, id DESC LIMIT 1`,
            [input.sourceRunId],
          )
        : null;
    const branchOwnerRunId =
      typeof branchOwnerResult?.rows[0]?.branch_owner_run_id === "string"
        ? String(branchOwnerResult.rows[0].branch_owner_run_id)
        : String(source.id);
    const projectResult = await client.query(
      "SELECT * FROM projects WHERE id = $1",
      [source.project_id],
    );
    const projectFacts = projectResult.rows[0]
      ? projectFactsFromRow(projectResult.rows[0])
      : runProjectFactsFromRow(source);
    const sourceRunFacts = runFactsFromRow(
      source as Record<string, unknown>,
      projectFacts,
    );
    let sourceTriggerFacts = null;
    if (source.trigger_id) {
      const sourceTriggerResult = await client.query(
        "SELECT * FROM triggers WHERE id = $1",
        [source.trigger_id],
      );
      if (sourceTriggerResult.rows[0])
        sourceTriggerFacts = triggerFactsFromRow(sourceTriggerResult.rows[0]);
    }
    const reviewRunId = crypto.randomUUID();
    const origin = buildTriggerOrigin({
      kind: "automation",
      source: "automated-review-schedule",
      actorId: "orchestrator",
      surface: "system",
      sourceRunId: input.sourceRunId,
      sourceTriggerId: source.trigger_id ?? null,
      repository: source.issue_repository ?? projectFacts.gitRemote ?? null,
      task: "automated-review",
    });
    const runLineage = buildRunLineage({
      runId: reviewRunId,
      task: "automated-review",
      origin,
      lineageKind: "automated-review",
      project: projectFacts,
      triggerId: source.trigger_id ?? null,
      sourceTrigger: sourceTriggerFacts,
      sourceRun: sourceRunFacts,
    });
    const insertedRun = await client.query(
      `INSERT INTO runs
          (id, project_id, task, ticket_ref, prompt, status, priority, requirements, model_tier,
           trigger_id, origin, lineage, issue_number, issue_id, issue_repository, issue_author, slice_id,
           project_name, project_base_branch, project_policy, base_ref, base_commit)
         SELECT $1, r.project_id, 'automated-review', r.ticket_ref, $2, 'queued', $3, $4, $5,
           NULL, $8::jsonb, $9::jsonb, r.issue_number, r.issue_id, r.issue_repository, r.issue_author, r.slice_id,
           p.name, p.base_branch, p.policy, $6, NULL
         FROM runs r JOIN projects p ON p.id = r.project_id
         WHERE r.id = $7
         RETURNING *`,
      [
        reviewRunId,
        input.prompt,
        input.priority ?? source.priority,
        input.requirements,
        input.modelTier,
        input.baseRef,
        input.sourceRunId,
        jsonbOrNull(origin),
        jsonbOrNull(runLineage),
      ],
    );
    if (!insertedRun.rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }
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
        reviewRunId,
        input.sourceRunId,
        branchOwnerRunId,
        source.project_id,
        input.baseRef,
        input.baseCommit,
        input.evaluatedCommit,
        input.diffChecksum,
        input.sourceContextChecksum,
        input.sourceDeliveryChecksum,
      ],
    );
    const review = rowToRunReview(insertedReview.rows[0]);
    const run = rowToRun(insertedRun.rows[0]);
    if (
      source.visual_capture_contract !== null &&
      source.visual_capture_contract !== undefined
    ) {
      await createScheduledVisualReviewInTransaction(client, {
        reviewRunId,
        sourceRunId: input.sourceRunId,
        projectId: String(source.project_id),
        baseRef: input.baseRef,
        baseCommit: input.baseCommit,
        evaluatedCommit: input.evaluatedCommit,
      });
    }
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        reviewRunId,
        "run.created",
        {
          task: "automated-review",
          ticketRef: source.ticket_ref,
          requirements: input.requirements,
          modelTier: input.modelTier,
          sliceId: input.sliceId ?? source.slice_id ?? null,
          sourceRunId: input.sourceRunId,
          reviewId,
          origin,
          lineage: runLineage,
        },
      ],
    );
    const scheduledData = reviewEventPayload({
      review,
      reviewRunId,
      sourceRunId: input.sourceRunId,
      status: "scheduled",
      baseRef: input.baseRef,
      baseCommit: input.baseCommit,
      evaluatedCommit: input.evaluatedCommit,
      diffChecksum: input.diffChecksum,
      sourceContextChecksum: input.sourceContextChecksum,
      sourceDeliveryChecksum: input.sourceDeliveryChecksum,
    });
    for (const runId of [reviewRunId, input.sourceRunId]) {
      await client.query(
        `INSERT INTO events (run_id, type, data, idempotency_key)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [
          runId,
          "review.scheduled",
          scheduledData,
          `review:${runId}:scheduled:${reviewRunId}`,
        ],
      );
    }
    await refreshProjectQueueState(client, String(source.project_id));
    await client.query("COMMIT");
    return { review, run, created: true };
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

export async function getRunValidationForRun(
  pool: Pool,
  runId: string,
): Promise<RunValidationRecord | null> {
  const result = await pool.query(
    `SELECT * FROM run_validations
       WHERE validation_run_id::text = $1 OR source_run_id::text = $1
       ORDER BY CASE WHEN validation_run_id::text = $1 THEN 0 ELSE 1 END,
                created_at DESC, id DESC
       LIMIT 1`,
    [runId],
  );
  return result.rows[0] ? rowToRunValidation(result.rows[0]) : null;
}

export async function listRunValidations(
  pool: Pool,
): Promise<RunValidationRecord[]> {
  const result = await pool.query(
    "SELECT * FROM run_validations ORDER BY created_at ASC, id ASC",
  );
  return result.rows.map(rowToRunValidation);
}

export async function createScheduledIntegrationValidation(
  pool: Pool,
  input: CreateScheduledValidationInput,
): Promise<ScheduledValidationResult | null> {
  if (
    !isGitCommitSha(input.baseCommit) ||
    !isGitCommitSha(input.evaluatedCommit)
  )
    throw new StoreError("review-rejected", "invalid validation binding");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `validation-schedule:${input.sourceRunId}`,
    ]);
    const sourceResult = await client.query(
      "SELECT * FROM runs WHERE id = $1 FOR UPDATE",
      [input.sourceRunId],
    );
    const source = sourceResult.rows[0];
    if (
      !source ||
      source.status !== "succeeded" ||
      !WRITE_TASKS.includes(source.task as TaskKind)
    ) {
      await client.query("COMMIT");
      return null;
    }
    const existingResult = await client.query(
      `SELECT * FROM run_validations
         WHERE source_run_id = $1
         ORDER BY created_at DESC, id DESC`,
      [input.sourceRunId],
    );
    const latestExisting = existingResult.rows[0]
      ? rowToRunValidation(existingResult.rows[0])
      : null;
    if (
      latestExisting &&
      latestExisting.baseRef === input.baseRef &&
      latestExisting.baseCommit === input.baseCommit &&
      latestExisting.evaluatedCommit === input.evaluatedCommit
    ) {
      if (
        latestExisting.status === "valid" ||
        latestExisting.status === "conflict"
      ) {
        const existingRun = await client.query(
          "SELECT * FROM runs WHERE id = $1",
          [latestExisting.validationRunId],
        );
        await client.query("COMMIT");
        if (!existingRun.rows[0]) return null;
        return {
          validation: latestExisting,
          run: rowToRun(existingRun.rows[0]),
          created: false,
        };
      }
      if (latestExisting.status === "scheduled") {
        const existingRun = await client.query(
          "SELECT * FROM runs WHERE id = $1",
          [latestExisting.validationRunId],
        );
        const runStatus = existingRun.rows[0]?.status;
        if (
          existingRun.rows[0] &&
          (runStatus === "queued" ||
            runStatus === "assigned" ||
            runStatus === "running")
        ) {
          await client.query("COMMIT");
          return {
            validation: latestExisting,
            run: rowToRun(existingRun.rows[0]),
            created: false,
          };
        }
      }
      const attempts = existingResult.rows
        .map(rowToRunValidation)
        .filter(
          ({ baseCommit, evaluatedCommit }) =>
            baseCommit === input.baseCommit &&
            evaluatedCommit === input.evaluatedCommit,
        );
      if (
        await mustWaitToSchedule(
          client,
          attempts.map(({ validationRunId }) => validationRunId),
        )
      ) {
        const { rows } = await client.query(
          "SELECT * FROM runs WHERE id = $1",
          [latestExisting.validationRunId],
        );
        await client.query("COMMIT");
        return {
          validation: latestExisting,
          run: rowToRun(rows[0]),
          created: false,
        };
      }
    }
    const branchOwnerRunId =
      typeof input.branchOwnerRunId === "string" &&
      input.branchOwnerRunId.trim()
        ? input.branchOwnerRunId.trim()
        : String(source.id);
    const trigger =
      typeof input.trigger === "string" && input.trigger.trim()
        ? input.trigger.trim()
        : latestExisting &&
            (latestExisting.baseCommit !== input.baseCommit ||
              latestExisting.baseRef !== input.baseRef)
          ? "base-advanced"
          : "approved-candidate";
    const validationRunId = crypto.randomUUID();
    const projectResult = await client.query(
      "SELECT * FROM projects WHERE id = $1",
      [source.project_id],
    );
    const projectFacts = projectResult.rows[0]
      ? projectFactsFromRow(projectResult.rows[0])
      : runProjectFactsFromRow(source);
    const sourceRunFacts = runFactsFromRow(
      source as Record<string, unknown>,
      projectFacts,
    );
    let sourceTriggerFacts: ReturnType<typeof triggerFactsFromRow> | null =
      null;
    if (source.trigger_id) {
      const sourceTriggerResult = await client.query(
        "SELECT * FROM triggers WHERE id = $1",
        [source.trigger_id],
      );
      if (sourceTriggerResult.rows[0])
        sourceTriggerFacts = triggerFactsFromRow(sourceTriggerResult.rows[0]);
    }
    const origin = buildTriggerOrigin({
      kind: "automation",
      source: `integration-validation-schedule:${trigger}`,
      actorId: "orchestrator",
      surface: "system",
      sourceRunId: input.sourceRunId,
      sourceTriggerId: source.trigger_id ?? null,
      repository: source.issue_repository ?? projectFacts.gitRemote ?? null,
      task: "integration-validation",
    });
    const runLineage = buildRunLineage({
      runId: validationRunId,
      task: "integration-validation",
      origin,
      lineageKind: "integration-validation",
      project: projectFacts,
      triggerId: source.trigger_id ?? null,
      sourceTrigger: sourceTriggerFacts,
      sourceRun: sourceRunFacts,
    });
    const insertedRun = await client.query(
      `INSERT INTO runs
          (id, project_id, task, ticket_ref, prompt, status, priority, requirements, model_tier,
           trigger_id, origin, lineage, issue_number, issue_id, issue_repository, issue_author, slice_id,
           project_name, project_base_branch, project_policy, base_ref, base_commit)
         SELECT $1, r.project_id, 'integration-validation', r.ticket_ref, $2, 'queued', $3, $4, $5,
           NULL, $9::jsonb, $10::jsonb, r.issue_number, r.issue_id, r.issue_repository, r.issue_author, r.slice_id,
           p.name, p.base_branch, p.policy, $6, $7
         FROM runs r JOIN projects p ON p.id = r.project_id
         WHERE r.id = $8
         RETURNING *`,
      [
        validationRunId,
        input.prompt,
        input.priority ?? source.priority,
        input.requirements,
        input.modelTier,
        input.baseRef,
        input.baseCommit,
        input.sourceRunId,
        jsonbOrNull(origin),
        jsonbOrNull(runLineage),
      ],
    );
    if (!insertedRun.rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }
    const validationId = crypto.randomUUID();
    const insertedValidation = await client.query(
      `INSERT INTO run_validations
          (id, validation_run_id, source_run_id, review_run_id, branch_owner_run_id,
           project_id, status, base_ref, base_commit, evaluated_commit,
           source_base_ref, source_base_commit, trigger_kind)
         VALUES ($1, $2, $3, $4, $5, $6, 'scheduled', $7, $8, $9, $10, $11, $12)
         RETURNING *`,
      [
        validationId,
        validationRunId,
        input.sourceRunId,
        input.reviewRunId,
        branchOwnerRunId,
        source.project_id,
        input.baseRef,
        input.baseCommit,
        input.evaluatedCommit,
        input.sourceBaseRef,
        input.sourceBaseCommit,
        trigger,
      ],
    );
    const validation = rowToRunValidation(insertedValidation.rows[0]);
    const run = rowToRun(insertedRun.rows[0]);
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        validationRunId,
        "run.created",
        {
          task: "integration-validation",
          ticketRef: source.ticket_ref,
          requirements: input.requirements,
          modelTier: input.modelTier,
          sliceId: input.sliceId ?? source.slice_id ?? null,
          sourceRunId: input.sourceRunId,
          reviewRunId: input.reviewRunId,
          validationId,
          trigger,
          baseRef: input.baseRef,
          baseCommit: input.baseCommit,
          evaluatedCommit: input.evaluatedCommit,
          origin,
          lineage: runLineage,
        },
      ],
    );
    const scheduledData = validationEventPayload({
      validation,
      validationRunId,
      sourceRunId: input.sourceRunId,
      reviewRunId: input.reviewRunId,
      status: "scheduled",
      baseRef: input.baseRef,
      baseCommit: input.baseCommit,
      evaluatedCommit: input.evaluatedCommit,
      sourceBaseRef: input.sourceBaseRef,
      sourceBaseCommit: input.sourceBaseCommit,
      trigger,
    });
    const eventRunIds = [
      validationRunId,
      input.sourceRunId,
      ...(input.reviewRunId ? [input.reviewRunId] : []),
    ];
    for (const runId of eventRunIds) {
      await client.query(
        `INSERT INTO events (run_id, type, data, idempotency_key)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [
          runId,
          "validation.scheduled",
          scheduledData,
          `validation:${runId}:scheduled:${validationRunId}`,
        ],
      );
    }
    await refreshProjectQueueState(client, String(source.project_id));
    await client.query("COMMIT");
    return { validation, run, created: true };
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
