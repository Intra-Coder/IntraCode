import type { Pool, QueryResultRow } from "pg";
import {
  type AttemptQuotaDecision,
  evaluateAttemptBudgetReservation,
  evaluateAttemptQuotaReservation,
  isMaintenanceTask,
  isPlainObject,
  type SelectionEstimate,
} from "@software-factory/core";
import {
  type AttemptReservationOutcome,
  type BudgetDebitRecord,
  type BudgetReservationRecord,
  budgetSnapshotFromRecord,
  mapBudgetReservationRow,
  mapBudgetRow,
} from "./budgets";
import {
  mapQuotaReservationRow,
  mapQuotaRow,
  type QuotaDebitRecord,
  type QuotaReservationRecord,
  quotaSnapshotFromRecord,
} from "./quotas";
import { lockResourceAuthority } from "./reservations";
import { hasCapacityAuthority, hasResourceAuthority } from "./run-records";

export async function reserveAttempt(
  pool: Pool,
  id: string,
  runner: string,
  prior: string[],
  spec: string,
  policy: Record<string, unknown>,
  fencingToken: number,
  options: {
    selection?: Record<string, unknown>;
    selectionEvent?: {
      type: string;
      data: Record<string, unknown>;
      idempotencyKey?: string;
    };
  } = {},
): Promise<AttemptReservationOutcome> {
  const event = options.selectionEvent;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const runResult = await client.query(
      `SELECT r.*, p.policy AS current_policy
         FROM runs r JOIN projects p ON p.id = r.project_id
         WHERE r.id = $1::uuid
           AND r.assigned_runner = $2
           AND r.attempts = $3::text[]
           AND r.status IN ('assigned', 'running')
           AND p.policy = $4::jsonb
           AND r.fencing_token = $5::bigint
           AND ${hasResourceAuthority("r")}
           AND ${hasCapacityAuthority("r")}
         FOR UPDATE OF r, p`,
      [id, runner, prior, policy, fencingToken],
    );
    const runRow = runResult.rows[0];
    if (!runRow) {
      await client.query("ROLLBACK");
      return { status: "rejected", reason: "inactive" };
    }
    const projectId = String(runRow.project_id);
    const missionId =
      typeof runRow.mission_id === "string" ? runRow.mission_id : null;
    const priorAttempts = Array.isArray(runRow.attempts)
      ? runRow.attempts.length
      : 0;
    const attempt = priorAttempts + 1;
    const maintenanceTask = isMaintenanceTask(runRow.task);
    const budgetResult = maintenanceTask
      ? await client.query(
          `SELECT * FROM budgets
             WHERE scope = 'maintenance' AND scope_id = $1
             FOR UPDATE`,
          [projectId],
        )
      : await client.query(
          `SELECT * FROM budgets
             WHERE (scope = 'run' AND scope_id = $1)
                OR (scope = 'project' AND scope_id = $2)
                OR ($3::text IS NOT NULL AND scope = 'mission' AND scope_id = $3)
             ORDER BY CASE scope
               WHEN 'run' THEN 0
               WHEN 'project' THEN 1
               WHEN 'mission' THEN 2
               ELSE 3
             END ASC, scope_id ASC
             FOR UPDATE`,
          [String(runRow.id), projectId, missionId],
        );
    const budgets = budgetResult.rows.map(mapBudgetRow);
    if (maintenanceTask && budgets.length === 0) {
      const decision = {
        allowed: false,
        reason: "exhausted" as const,
        amountUsd: 0,
        remainingUsd: null,
        scopes: [
          {
            scope: "maintenance" as const,
            scopeId: projectId,
            limitUsd: 0,
            reservedUsd: 0,
            remainingUsd: 0,
            sufficient: false,
          },
        ],
        message: `maintenance budget is not configured for project:${projectId}`,
      };
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          String(runRow.id),
          "budget.checked",
          {
            runId: String(runRow.id),
            projectId,
            ...(missionId ? { missionId } : {}),
            attempt,
            spec,
            amountUsd: decision.amountUsd,
            remainingUsd: decision.remainingUsd,
            outcome: "exhausted",
            scopes: decision.scopes,
            message: decision.message,
          },
        ],
      );
      await client.query("COMMIT");
      return {
        status: "rejected",
        reason: "budget",
        budget: decision,
      };
    }
    const decision = isPlainObject(options.selection?.decision)
      ? options.selection!.decision
      : null;
    const choice =
      decision && isPlainObject(decision.choice) ? decision.choice : null;
    const choiceAccount =
      choice &&
      typeof choice.account === "string" &&
      choice.account.trim().length > 0
        ? choice.account.trim()
        : null;
    const estimate =
      choice && isPlainObject(choice.estimate) ? choice.estimate : null;
    const estimatedCostUsd =
      estimate && typeof estimate.costUsd === "number"
        ? estimate.costUsd
        : null;
    const selectionEstimate: SelectionEstimate | null =
      estimate && isPlainObject(estimate)
        ? {
            costUsd:
              typeof estimate.costUsd === "number" &&
              Number.isFinite(estimate.costUsd) &&
              estimate.costUsd >= 0
                ? estimate.costUsd
                : null,
            durationMs:
              typeof estimate.durationMs === "number" &&
              Number.isFinite(estimate.durationMs) &&
              estimate.durationMs >= 0
                ? estimate.durationMs
                : null,
            source:
              estimate.source === "observed" ||
              estimate.source === "catalog" ||
              estimate.source === "unknown"
                ? estimate.source
                : "unknown",
            sampleCount:
              typeof estimate.sampleCount === "number" &&
              Number.isSafeInteger(estimate.sampleCount) &&
              estimate.sampleCount >= 0
                ? estimate.sampleCount
                : 0,
            history: Array.isArray(estimate.history)
              ? (estimate.history.filter(
                  isPlainObject,
                ) as unknown as SelectionEstimate["history"])
              : [],
          }
        : null;
    const trimmedSpec = spec.trim();
    const specHashIndex = trimmedSpec.indexOf("#");
    const specBase =
      specHashIndex >= 0 ? trimmedSpec.slice(0, specHashIndex) : trimmedSpec;
    const specSlashIndex = specBase.indexOf("/");
    const specProvider =
      specSlashIndex > 0 ? specBase.slice(0, specSlashIndex).trim() : "";
    const specModel =
      specSlashIndex > 0 ? specBase.slice(specSlashIndex + 1).trim() : "";
    const quotaNow = new Date();
    const quotaResult =
      specProvider && specModel
        ? await client.query(
            `SELECT * FROM quotas
               WHERE provider = $1
                 AND (account = '*' OR $2::text IS NULL OR account = $2)
                 AND (model = '*' OR model = $3)
               ORDER BY provider ASC, account ASC, model ASC, quota_window ASC
               FOR UPDATE`,
            [specProvider, choiceAccount, specModel],
          )
        : { rows: [] as QueryResultRow[] };
    const quotas = quotaResult.rows.map((row) => mapQuotaRow(row, quotaNow));
    const quotaDecision: AttemptQuotaDecision = evaluateAttemptQuotaReservation(
      {
        quotas: quotas.map(quotaSnapshotFromRecord),
        spec,
        account: choiceAccount,
        now: quotaNow,
      },
    );
    let budgetDecision: ReturnType<
      typeof evaluateAttemptBudgetReservation
    > | null = null;
    let budgetReservation: BudgetReservationRecord | null = null;
    let quotaReservation: QuotaReservationRecord | null = null;
    if (budgets.length > 0) {
      const policyCap = policy.maxAttemptCostUsd;
      budgetDecision = evaluateAttemptBudgetReservation({
        budgets: budgets.map(budgetSnapshotFromRecord),
        estimatedCostUsd,
        policyMaxAttemptCostUsd:
          typeof policyCap === "number" && Number.isFinite(policyCap)
            ? policyCap
            : null,
        estimate: selectionEstimate,
      });
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          String(runRow.id),
          "budget.checked",
          {
            runId: String(runRow.id),
            projectId,
            ...(missionId ? { missionId } : {}),
            attempt,
            spec,
            amountUsd: budgetDecision.amountUsd,
            remainingUsd: budgetDecision.remainingUsd,
            outcome: budgetDecision.allowed ? "allowed" : budgetDecision.reason,
            scopes: budgetDecision.scopes,
            ...(selectionEstimate ? { estimate: selectionEstimate } : {}),
            ...(budgetDecision.message
              ? { message: budgetDecision.message }
              : {}),
          },
        ],
      );
    }
    if (quotas.length > 0) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          String(runRow.id),
          "quota.checked",
          {
            runId: String(runRow.id),
            projectId,
            ...(missionId ? { missionId } : {}),
            attempt,
            spec,
            outcome: quotaDecision.allowed ? "allowed" : "exhausted",
            units: quotaDecision.units,
            matched: quotaDecision.matched,
            entries: quotaDecision.entries,
            ...(quotaDecision.message
              ? { message: quotaDecision.message }
              : {}),
          },
        ],
      );
    }
    if (budgetDecision && !budgetDecision.allowed) {
      await client.query("COMMIT");
      return {
        status: "rejected",
        reason: "budget",
        budget: budgetDecision,
      };
    }
    if (!quotaDecision.allowed) {
      await client.query("COMMIT");
      return {
        status: "rejected",
        reason: "quota",
        quota: quotaDecision,
      };
    }
    if (budgets.length > 0 && budgetDecision) {
      const reservationId = crypto.randomUUID();
      const debits: BudgetDebitRecord[] = [];
      for (const scope of budgetDecision.scopes) {
        const updated = await client.query(
          `UPDATE budgets
             SET reserved_usd = reserved_usd + $3,
                 updated_at = now()
             WHERE scope = $1 AND scope_id = $2
               AND reserved_usd + $3 <= limit_usd + 0.000000001
             RETURNING limit_usd, reserved_usd`,
          [scope.scope, scope.scopeId, budgetDecision.amountUsd],
        );
        if (!updated.rows[0]) {
          await client.query("ROLLBACK");
          return {
            status: "rejected",
            reason: "budget",
            budget: {
              ...budgetDecision,
              allowed: false,
              reason: "insufficient",
              message: `budget changed concurrently for ${scope.scope}:${scope.scopeId}`,
            },
          };
        }
        const remainingAfter = Math.max(
          0,
          Number(updated.rows[0].limit_usd) -
            Number(updated.rows[0].reserved_usd),
        );
        debits.push({
          scope: scope.scope,
          scopeId: scope.scopeId,
          amountUsd: budgetDecision.amountUsd,
          remainingBeforeUsd: scope.remainingUsd,
          remainingAfterUsd: remainingAfter,
        });
      }
      const insertedReservation = await client.query(
        `INSERT INTO budget_reservations
             (id, run_id, project_id, mission_id, attempt, runner_id, spec, amount_usd, estimate)
           VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9::jsonb)
           RETURNING *`,
        [
          reservationId,
          String(runRow.id),
          projectId,
          missionId,
          attempt,
          runner,
          spec,
          budgetDecision.amountUsd,
          selectionEstimate ? JSON.stringify(selectionEstimate) : null,
        ],
      );
      for (const debit of debits) {
        await client.query(
          `INSERT INTO budget_debits
               (reservation_id, scope, scope_id, amount_usd, remaining_before_usd, remaining_after_usd)
             VALUES ($1::uuid, $2, $3, $4, $5, $6)`,
          [
            reservationId,
            debit.scope,
            debit.scopeId,
            debit.amountUsd,
            debit.remainingBeforeUsd,
            debit.remainingAfterUsd,
          ],
        );
      }
      budgetReservation = mapBudgetReservationRow(
        insertedReservation.rows[0],
        debits,
      );
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          String(runRow.id),
          "budget.reserved",
          {
            runId: String(runRow.id),
            projectId,
            ...(missionId ? { missionId } : {}),
            reservationId,
            attempt,
            runnerId: runner,
            spec,
            amountUsd: budgetDecision.amountUsd,
            remainingUsd: budgetDecision.remainingUsd,
            scopes: budgetDecision.scopes,
            debits,
            ...(selectionEstimate ? { estimate: selectionEstimate } : {}),
          },
        ],
      );
    }
    if (quotaDecision.matched > 0 && quotaDecision.units > 0) {
      const quotaReservationId = crypto.randomUUID();
      const quotaDebits: QuotaDebitRecord[] = [];
      for (const entry of quotaDecision.entries) {
        const updated = await client.query(
          `UPDATE quotas
             SET used_units = $5,
                 window_started_at = $6,
                 window_resets_at = $7,
                 updated_at = now()
             WHERE provider = $1 AND account = $2 AND model = $3 AND quota_window = $4
               AND limit_units >= $5
             RETURNING limit_units, used_units`,
          [
            entry.provider,
            entry.account,
            entry.model,
            entry.window,
            entry.usedAfterUnits,
            entry.windowStartedAt,
            entry.windowResetsAt,
          ],
        );
        if (!updated.rows[0]) {
          await client.query("ROLLBACK");
          return {
            status: "rejected",
            reason: "quota",
            quota: {
              ...quotaDecision,
              allowed: false,
              reason: "exhausted",
              units: 0,
              message: `quota changed concurrently for ${entry.provider}/${entry.account}/${entry.model}/${entry.window}`,
            },
          };
        }
        quotaDebits.push({
          provider: entry.provider,
          account: entry.account,
          model: entry.model,
          window: entry.window,
          units: quotaDecision.units,
          usedBeforeUnits: entry.usedBeforeUnits,
          usedAfterUnits: Number(updated.rows[0].used_units),
          windowStartedAt: entry.windowStartedAt,
          windowResetsAt: entry.windowResetsAt,
        });
      }
      const insertedQuotaReservation = await client.query(
        `INSERT INTO quota_reservations
             (id, run_id, project_id, mission_id, attempt, runner_id, spec, units)
           VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8)
           RETURNING *`,
        [
          quotaReservationId,
          String(runRow.id),
          projectId,
          missionId,
          attempt,
          runner,
          spec,
          quotaDecision.units,
        ],
      );
      for (const debit of quotaDebits) {
        await client.query(
          `INSERT INTO quota_debits
               (reservation_id, provider, account, model, quota_window, units,
                used_before_units, used_after_units, window_started_at, window_resets_at)
             VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            quotaReservationId,
            debit.provider,
            debit.account,
            debit.model,
            debit.window,
            debit.units,
            debit.usedBeforeUnits,
            debit.usedAfterUnits,
            debit.windowStartedAt,
            debit.windowResetsAt,
          ],
        );
      }
      quotaReservation = mapQuotaReservationRow(
        insertedQuotaReservation.rows[0],
        quotaDebits,
      );
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          String(runRow.id),
          "quota.reserved",
          {
            runId: String(runRow.id),
            projectId,
            ...(missionId ? { missionId } : {}),
            reservationId: quotaReservationId,
            attempt,
            runnerId: runner,
            spec,
            units: quotaDecision.units,
            debits: quotaDebits,
            entries: quotaDecision.entries,
          },
        ],
      );
    }
    const reserved = await client.query(
      `WITH reserved AS (
          UPDATE runs
          SET attempts = array_append(attempts, $2::text),
              selection = COALESCE($3::jsonb, selection)
          WHERE id = $1::uuid
            AND assigned_runner = $5
            AND attempts = $4::text[]
            AND status IN ('assigned', 'running')
            AND fencing_token = $6::bigint
            AND EXISTS (
              SELECT 1 FROM projects p
              WHERE p.id = runs.project_id AND p.policy = $10::jsonb
            )
          RETURNING id, cardinality(attempts) AS attempt
        ), attempt_event AS (
          INSERT INTO events (run_id, type, data)
          SELECT id, 'model.attempt',
                 jsonb_build_object('model', $2::text, 'attempt', attempt)
          FROM reserved
          RETURNING run_id
        ), selection_event AS (
          INSERT INTO events (run_id, type, data, idempotency_key)
          SELECT $1::uuid, $7::text, $8::jsonb, $9::text
          WHERE $7::text IS NOT NULL AND EXISTS (SELECT 1 FROM reserved)
          ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
          RETURNING run_id
        )
        SELECT count(*)::int AS reserved_count,
               max(attempt)::int AS attempt
        FROM reserved`,
      [
        String(runRow.id),
        spec,
        options.selection ? JSON.stringify(options.selection) : null,
        prior,
        runner,
        fencingToken,
        event?.type ?? null,
        event ? JSON.stringify(event.data) : null,
        event?.idempotencyKey ?? null,
        policy,
      ],
    );
    if (!reserved.rows[0] || Number(reserved.rows[0].reserved_count) !== 1) {
      await client.query("ROLLBACK");
      return { status: "rejected", reason: "inactive" };
    }
    const attemptNumber = Number(reserved.rows[0].attempt);
    await client.query("COMMIT");
    return {
      status: "reserved",
      attempt: attemptNumber,
      amountUsd: budgetDecision?.amountUsd ?? 0,
      reservationId: budgetReservation?.id ?? null,
      budgetReservation,
      quotaUnits: quotaDecision.units,
      quotaReservationId: quotaReservation?.id ?? null,
      quotaReservation,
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
