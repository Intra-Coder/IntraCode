import type { Pool, QueryResultRow } from "pg";
import {
  type AttemptBudgetReconciliation,
  evaluateAttemptBudgetReconciliation,
  roundBudgetUsd,
} from "@software-factory/core";
import {
  type BudgetReservationRecord,
  mapBudgetDebitRow,
  mapBudgetReservationRow,
  mapBudgetRow,
} from "./budgets";
import { lockResourceAuthority } from "./reservations";
import { hasCapacityAuthority, hasResourceAuthority } from "./run-records";
import {
  type AttemptUsageRecord,
  type ListAttemptUsageOptions,
  mapAttemptUsageRow,
  type RecordAttemptUsageInput,
  type RecordAttemptUsageOutcome,
} from "./usage";

export async function listAttemptUsage(
  pool: Pool,
  options: ListAttemptUsageOptions = {},
): Promise<AttemptUsageRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.runId) {
    params.push(options.runId);
    conditions.push(`run_id::text = $${params.length}`);
  }
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.missionId) {
    params.push(options.missionId);
    conditions.push(`mission_id = $${params.length}`);
  }
  if (options.task) {
    params.push(options.task);
    conditions.push(`task = $${params.length}`);
  }
  if (options.spec) {
    params.push(options.spec);
    conditions.push(`spec = $${params.length}`);
  }
  const rawLimit = options.limit ?? 1000;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.floor(rawLimit), 1), 10000)
    : 1000;
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const direction = options.latest === false ? "ASC" : "DESC";
  const usageQuery = `SELECT * FROM attempt_usage ${where}
       ORDER BY reported_at ${direction}, run_id ${direction}, attempt ${direction}
       LIMIT $${params.length}`;
  const result = await pool.query(
    options.latest === false
      ? usageQuery
      : `SELECT * FROM (${usageQuery}) recent ORDER BY reported_at ASC, run_id ASC, attempt ASC`,
    params,
  );
  return result.rows.map(mapAttemptUsageRow);
}

export async function recordAttemptUsage(
  pool: Pool,
  input: RecordAttemptUsageInput,
): Promise<RecordAttemptUsageOutcome> {
  const report = input.report;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const runResult = await client.query(
      `SELECT r.*
         FROM runs r
         WHERE r.id = $1::uuid
           AND r.assigned_runner = $2
           AND r.status IN ('assigned', 'running')
           AND r.fencing_token = $3::bigint
           AND ${hasResourceAuthority("r")}
           AND ${hasCapacityAuthority("r")}
         FOR UPDATE OF r`,
      [input.runId, input.runnerId, input.fencingToken],
    );
    const runRow = runResult.rows[0];
    if (!runRow) {
      await client.query("ROLLBACK");
      return { status: "rejected", reason: "inactive" };
    }
    const attempts: string[] = Array.isArray(runRow.attempts)
      ? (runRow.attempts as string[])
      : [];
    const attemptSpec = attempts[report.attempt - 1];
    if (!attemptSpec) {
      await client.query("ROLLBACK");
      return { status: "rejected", reason: "attempt-mismatch" };
    }
    if (attemptSpec !== report.spec) {
      await client.query("ROLLBACK");
      return { status: "rejected", reason: "spec-mismatch" };
    }
    const reservationResult = await client.query(
      `SELECT * FROM budget_reservations
         WHERE run_id = $1::uuid AND attempt = $2
         ORDER BY created_at DESC
         LIMIT 1
         FOR UPDATE`,
      [input.runId, report.attempt],
    );
    const reservationRow = reservationResult.rows[0];
    const loadReservation = async (
      row: QueryResultRow,
    ): Promise<BudgetReservationRecord> => {
      const debits = await client.query(
        `SELECT * FROM budget_debits
           WHERE reservation_id = $1::uuid
           ORDER BY CASE scope
             WHEN 'run' THEN 0
             WHEN 'project' THEN 1
             WHEN 'mission' THEN 2
             ELSE 3
           END ASC, scope_id ASC`,
        [String(row.id)],
      );
      return mapBudgetReservationRow(row, debits.rows.map(mapBudgetDebitRow));
    };
    const id = crypto.randomUUID();
    const inserted = await client.query(
      `INSERT INTO attempt_usage
           (id, run_id, project_id, mission_id, task, attempt, runner_id,
            harness, provider, model, effort, spec,
            input_tokens, output_tokens, reasoning_tokens,
            cache_read_tokens, cache_write_tokens, total_tokens,
            cost_usd, duration_ms, outcome, failure_cause, reported_at)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7,
                 $8, $9, $10, $11, $12,
                 $13, $14, $15, $16, $17, $18,
                 $19, $20, $21, $22, $23)
         ON CONFLICT (run_id, attempt) DO NOTHING
         RETURNING *`,
      [
        id,
        String(runRow.id),
        String(runRow.project_id),
        typeof runRow.mission_id === "string" ? runRow.mission_id : null,
        String(runRow.task),
        report.attempt,
        input.runnerId,
        report.harness,
        report.provider,
        report.model,
        report.effort,
        report.spec,
        report.tokens.input,
        report.tokens.output,
        report.tokens.reasoning,
        report.tokens.cacheRead,
        report.tokens.cacheWrite,
        report.tokens.total,
        report.costUsd,
        report.durationMs,
        report.outcome,
        report.failureCause,
        new Date(report.reportedAt),
      ],
    );
    if (!inserted.rows[0]) {
      const existing = await client.query(
        "SELECT * FROM attempt_usage WHERE run_id = $1::uuid AND attempt = $2",
        [input.runId, report.attempt],
      );
      const budgetReservation = reservationRow
        ? await loadReservation(reservationRow)
        : null;
      await client.query("COMMIT");
      return {
        status: "duplicate",
        usage: mapAttemptUsageRow(existing.rows[0]),
        budgetReservation,
        reconciliation: null,
      };
    }
    const usage = mapAttemptUsageRow(inserted.rows[0]);
    let budgetReservation: BudgetReservationRecord | null = reservationRow
      ? await loadReservation(reservationRow)
      : null;
    let reconciliation: AttemptBudgetReconciliation | null = null;
    if (reservationRow) {
      const reservationAmountUsd = roundBudgetUsd(
        Number(reservationRow.amount_usd),
      );
      const budgetsResult = await client.query(
        `SELECT b.*
           FROM budgets b
           JOIN budget_debits d
             ON d.scope = b.scope AND d.scope_id = b.scope_id
           WHERE d.reservation_id = $1::uuid
           ORDER BY CASE b.scope
             WHEN 'run' THEN 0
             WHEN 'project' THEN 1
             WHEN 'mission' THEN 2
             ELSE 3
           END ASC, b.scope_id ASC
           FOR UPDATE OF b`,
        [String(reservationRow.id)],
      );
      const budgets = budgetsResult.rows.map(mapBudgetRow);
      reconciliation = evaluateAttemptBudgetReconciliation({
        reservationAmountUsd,
        actualCostUsd: report.costUsd,
        outcome: report.outcome,
        failureCause: report.failureCause,
        scopes: budgets.map((budget) => ({
          scope: budget.scope,
          scopeId: budget.scopeId,
          limitUsd: budget.limitUsd,
          reservedUsd: budget.reservedUsd,
        })),
      });
      if (reconciliation.reconciled) {
        for (const scope of reconciliation.scopes) {
          await client.query(
            `UPDATE budgets
               SET reserved_usd = $3, updated_at = now()
               WHERE scope = $1 AND scope_id = $2`,
            [scope.scope, scope.scopeId, scope.reservedAfterUsd],
          );
        }
        const status =
          reconciliation.reason === "capped" ? "capped" : "reconciled";
        const updatedReservation = await client.query(
          `UPDATE budget_reservations
             SET actual_cost_usd = $2,
                 settled_usd = $3,
                 capped_usd = $4,
                 reconciliation_status = $5,
                 reconciled_at = now()
             WHERE id = $1::uuid
             RETURNING *`,
          [
            String(reservationRow.id),
            reconciliation.actualCostUsd,
            reconciliation.settledUsd,
            reconciliation.cappedUsd,
            status,
          ],
        );
        budgetReservation = await loadReservation(updatedReservation.rows[0]);
        await client.query(
          "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
          [
            String(runRow.id),
            "budget.reconciled",
            {
              runId: String(runRow.id),
              projectId: String(runRow.project_id),
              ...(typeof runRow.mission_id === "string"
                ? { missionId: runRow.mission_id }
                : {}),
              reservationId: String(reservationRow.id),
              attempt: report.attempt,
              runnerId: input.runnerId,
              spec: report.spec,
              outcome: report.outcome,
              failureCause: report.failureCause,
              reservationAmountUsd: reconciliation.reservationAmountUsd,
              actualCostUsd: reconciliation.actualCostUsd,
              settledUsd: reconciliation.settledUsd,
              cappedUsd: reconciliation.cappedUsd,
              deltaUsd: reconciliation.deltaUsd,
              harnessFailure: reconciliation.harnessFailure,
              reason: reconciliation.reason,
              scopes: reconciliation.scopes,
            },
          ],
        );
      } else if (reconciliation.reason === "no-usage") {
        // The reservation stays intact (conservative), but the attempt is
        // reconciled as no-usage so its tokens/duration/outcome are kept and
        // the reservation no longer looks forever pending.
        const updatedReservation = await client.query(
          `UPDATE budget_reservations
             SET actual_cost_usd = NULL,
                 settled_usd = NULL,
                 capped_usd = 0,
                 reconciliation_status = 'no-usage',
                 reconciled_at = now()
             WHERE id = $1::uuid
             RETURNING *`,
          [String(reservationRow.id)],
        );
        budgetReservation = await loadReservation(updatedReservation.rows[0]);
        await client.query(
          "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
          [
            String(runRow.id),
            "budget.reconciled",
            {
              runId: String(runRow.id),
              projectId: String(runRow.project_id),
              ...(typeof runRow.mission_id === "string"
                ? { missionId: runRow.mission_id }
                : {}),
              reservationId: String(reservationRow.id),
              attempt: report.attempt,
              runnerId: input.runnerId,
              spec: report.spec,
              outcome: report.outcome,
              failureCause: report.failureCause,
              reservationAmountUsd: reconciliation.reservationAmountUsd,
              actualCostUsd: null,
              settledUsd: null,
              cappedUsd: 0,
              deltaUsd: 0,
              harnessFailure: reconciliation.harnessFailure,
              reason: "no-usage",
              scopes: reconciliation.scopes,
            },
          ],
        );
      }
    }
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        String(runRow.id),
        "usage.recorded",
        {
          usageId: usage.id,
          runId: usage.runId,
          projectId: usage.projectId,
          ...(usage.missionId ? { missionId: usage.missionId } : {}),
          task: usage.task,
          attempt: usage.attempt,
          runnerId: usage.runnerId,
          spec: usage.spec,
          harness: usage.harness,
          provider: usage.provider,
          model: usage.model,
          effort: usage.effort,
          tokens: usage.tokens,
          costUsd: usage.costUsd,
          durationMs: usage.durationMs,
          outcome: usage.outcome,
          failureCause: usage.failureCause,
          reportedAt: usage.reportedAt,
          ...(budgetReservation
            ? {
                budgetReservationId: budgetReservation.id,
                reconciliationStatus: budgetReservation.reconciliationStatus,
              }
            : {}),
        },
      ],
    );
    await client.query("COMMIT");
    return {
      status: "recorded",
      usage,
      budgetReservation,
      reconciliation,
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
