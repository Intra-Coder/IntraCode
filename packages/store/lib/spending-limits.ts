import type { Pool } from "pg";
import {
  type BudgetScope,
  isMaintenanceTask,
  type MaintenanceAdmissionDecision,
  type MaintenanceLimitState,
  type QuotaDraft,
  type QuotaWindow,
  quotaWindowBounds,
  type TaskKind,
  validateBudgetInput,
  validateMaintenanceLimitsInput,
  validateQuotaInput,
} from "@software-factory/core";
import {
  type BudgetDebitRecord,
  type BudgetRecord,
  type BudgetReservationRecord,
  mapBudgetDebitRow,
  mapBudgetReservationRow,
  mapBudgetRow,
} from "./budgets";
import {
  applyMaintenanceLimitsUpsertInTransaction,
  loadMaintenanceAdmission,
  loadMaintenanceOverview,
  type MaintenanceOverviewRecord,
} from "./maintenance";
import {
  mapQuotaDebitRow,
  mapQuotaReservationRow,
  mapQuotaRow,
  type QuotaDebitRecord,
  type QuotaRecord,
  type QuotaReservationRecord,
} from "./quotas";
import { lockResourceAuthority } from "./reservations";
import { StoreError } from "./store-error";

export async function upsertBudget(
  pool: Pool,
  input: {
    scope: BudgetScope;
    scopeId: string;
    limitUsd: number;
  },
): Promise<BudgetRecord> {
  const validation = validateBudgetInput(input);
  if (!validation.ok) {
    throw new StoreError("budget-invalid", validation.errors.join("; "));
  }
  const draft = validation.value;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    let projectId: string | null = null;
    if (draft.scope === "run") {
      const row = await client.query(
        "SELECT project_id FROM runs WHERE id::text = $1",
        [draft.scopeId],
      );
      if (row.rows[0]) projectId = String(row.rows[0].project_id);
    } else if (draft.scope === "project" || draft.scope === "maintenance") {
      const row = await client.query("SELECT id FROM projects WHERE id = $1", [
        draft.scopeId,
      ]);
      if (row.rows[0]) projectId = String(row.rows[0].id);
    } else {
      const row = await client.query(
        "SELECT project_id FROM missions WHERE id = $1",
        [draft.scopeId],
      );
      if (row.rows[0]) projectId = String(row.rows[0].project_id);
    }
    if (!projectId) {
      throw new StoreError("budget-scope-not-found", "budget scope not found");
    }
    const existing = await client.query(
      "SELECT * FROM budgets WHERE scope = $1 AND scope_id = $2 FOR UPDATE",
      [draft.scope, draft.scopeId],
    );
    const previousLimitUsd = existing.rows[0]
      ? Number(existing.rows[0].limit_usd)
      : null;
    if (
      existing.rows[0] &&
      draft.limitUsd + 1e-9 < Number(existing.rows[0].reserved_usd)
    ) {
      throw new StoreError(
        "budget-below-reserved",
        "budget limit cannot be below reserved amount",
      );
    }
    const result = await client.query(
      `INSERT INTO budgets (scope, scope_id, project_id, limit_usd)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (scope, scope_id) DO UPDATE SET
           limit_usd = EXCLUDED.limit_usd,
           updated_at = now()
         RETURNING *`,
      [draft.scope, draft.scopeId, projectId, draft.limitUsd],
    );
    const record = mapBudgetRow(result.rows[0]);
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        draft.scope === "run" ? draft.scopeId : null,
        "budget.configured",
        {
          scope: record.scope,
          scopeId: record.scopeId,
          projectId: record.projectId,
          limitUsd: record.limitUsd,
          previousLimitUsd,
          reservedUsd: record.reservedUsd,
        },
      ],
    );
    await client.query("COMMIT");
    return record;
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

export async function getBudget(
  pool: Pool,
  scope: BudgetScope,
  scopeId: string,
): Promise<BudgetRecord | null> {
  const result = await pool.query(
    "SELECT * FROM budgets WHERE scope = $1 AND scope_id = $2",
    [scope, scopeId],
  );
  return result.rows[0] ? mapBudgetRow(result.rows[0]) : null;
}

export async function listBudgets(
  pool: Pool,
  options: {
    projectId?: string;
    scope?: BudgetScope;
    scopeId?: string;
  } = {},
): Promise<BudgetRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.scope) {
    params.push(options.scope);
    conditions.push(`scope = $${params.length}`);
  }
  if (options.scopeId) {
    params.push(options.scopeId);
    conditions.push(`scope_id = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT * FROM budgets ${where}
       ORDER BY created_at ASC, scope ASC, scope_id ASC`,
    params,
  );
  return result.rows.map(mapBudgetRow);
}

export async function listApplicableBudgets(
  pool: Pool,
  input: {
    runId: string;
    projectId: string;
    missionId?: string | null;
    task?: TaskKind;
  },
): Promise<BudgetRecord[]> {
  const result = isMaintenanceTask(input.task)
    ? await pool.query(
        `SELECT * FROM budgets
           WHERE scope = 'maintenance' AND scope_id = $1
           ORDER BY scope_id ASC`,
        [input.projectId],
      )
    : await pool.query(
        `SELECT * FROM budgets
           WHERE ((scope = 'run' AND scope_id = $1)
              OR (scope = 'project' AND scope_id = $2)
              OR ($3::text IS NOT NULL AND scope = 'mission' AND scope_id = $3))
           ORDER BY CASE scope
             WHEN 'run' THEN 0
             WHEN 'project' THEN 1
             WHEN 'mission' THEN 2
             ELSE 3
           END ASC, scope_id ASC`,
        [input.runId, input.projectId, input.missionId ?? null],
      );
  return result.rows.map(mapBudgetRow);
}

export async function listBudgetReservations(
  pool: Pool,
  options: {
    runId?: string;
    projectId?: string;
    missionId?: string;
    scope?: BudgetScope;
    scopeId?: string;
    limit?: number;
    latest?: boolean;
  } = {},
): Promise<BudgetReservationRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.runId) {
    params.push(options.runId);
    conditions.push(`br.run_id::text = $${params.length}`);
  }
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`br.project_id = $${params.length}`);
  }
  if (options.missionId) {
    params.push(options.missionId);
    conditions.push(`br.mission_id = $${params.length}`);
  }
  if (options.scope && options.scopeId) {
    params.push(options.scope, options.scopeId);
    conditions.push(
      `EXISTS (
          SELECT 1 FROM budget_debits d
          WHERE d.reservation_id = br.id
            AND d.scope = $${params.length - 1}
            AND d.scope_id = $${params.length}
        )`,
    );
  }
  const rawLimit = options.limit ?? 200;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.floor(rawLimit), 1), 1000)
    : 200;
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const direction = options.latest ? "DESC" : "ASC";
  const reservationQuery = `SELECT br.* FROM budget_reservations br ${where}
       ORDER BY br.created_at ${direction}, br.id ${direction}
       LIMIT $${params.length}`;
  const reservations = await pool.query(
    options.latest
      ? `SELECT * FROM (${reservationQuery}) recent ORDER BY created_at ASC, id ASC`
      : reservationQuery,
    params,
  );
  const ids = reservations.rows.map((row) => String(row.id));
  if (ids.length === 0) return [];
  const debits = await pool.query(
    `SELECT * FROM budget_debits
       WHERE reservation_id = ANY($1::uuid[])
       ORDER BY scope ASC, scope_id ASC`,
    [ids],
  );
  const debitsByReservation = new Map<string, BudgetDebitRecord[]>();
  for (const row of debits.rows) {
    const reservationId = String(row.reservation_id);
    const list = debitsByReservation.get(reservationId) ?? [];
    list.push(mapBudgetDebitRow(row));
    debitsByReservation.set(reservationId, list);
  }
  return reservations.rows.map((row) =>
    mapBudgetReservationRow(row, debitsByReservation.get(String(row.id)) ?? []),
  );
}

export async function upsertMaintenanceLimits(
  pool: Pool,
  input: unknown,
): Promise<MaintenanceLimitState> {
  const validation = validateMaintenanceLimitsInput(input);
  if (!validation.ok) {
    throw new StoreError("maintenance-invalid", validation.errors.join("; "));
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
      throw new StoreError(
        "maintenance-project-not-found",
        "project not found",
      );
    }
    let result;
    try {
      result = await applyMaintenanceLimitsUpsertInTransaction(client, draft);
    } catch (error) {
      if (error instanceof Error && error.message === "budget-below-reserved") {
        throw new StoreError(
          "budget-below-reserved",
          "budget limit cannot be below reserved amount",
        );
      }
      throw error;
    }
    if (result.budgetChanged && result.budget) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES (NULL, 'budget.configured', $1)",
        [
          {
            scope: result.budget.scope,
            scopeId: result.budget.scopeId,
            projectId: result.budget.projectId,
            limitUsd: result.budget.limitUsd,
            previousLimitUsd: result.previousBudgetLimitUsd,
            reservedUsd: result.budget.reservedUsd,
          },
        ],
      );
    }
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES (NULL, 'maintenance.configured', $1)",
      [
        {
          projectId: draft.projectId,
          budgetLimitUsd: result.state.budget.configured
            ? result.state.budget.limitUsd
            : null,
          previousBudgetLimitUsd: result.previousBudgetLimitUsd,
          reservedUsd: result.state.budget.reservedUsd,
          maxConcurrentRuns: result.state.capacity.configured
            ? result.state.capacity.maxConcurrentRuns
            : null,
          previousMaxConcurrentRuns: result.previousMaxConcurrentRuns,
          activeMaintenanceRuns: result.state.capacity.activeRuns,
        },
      ],
    );
    await client.query("COMMIT");
    return result.state;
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

export async function getMaintenanceAdmission(
  pool: Pool,
  input: {
    projectId: string;
    task: TaskKind;
    excludeRunId?: string | null;
  },
): Promise<MaintenanceAdmissionDecision> {
  return loadMaintenanceAdmission(pool, input);
}

export async function getMaintenanceOverview(
  pool: Pool,
  options: { projectId?: string } = {},
): Promise<MaintenanceOverviewRecord> {
  return loadMaintenanceOverview(pool, options);
}

export async function upsertQuota(
  pool: Pool,
  input: QuotaDraft,
): Promise<QuotaRecord> {
  const validation = validateQuotaInput(input);
  if (!validation.ok) {
    throw new StoreError("quota-invalid", validation.errors.join("; "));
  }
  const draft = validation.value;
  const now = new Date();
  const bounds = quotaWindowBounds(draft.window, now);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const existing = await client.query(
      `SELECT * FROM quotas
         WHERE provider = $1 AND account = $2 AND model = $3 AND quota_window = $4
         FOR UPDATE`,
      [draft.provider, draft.account, draft.model, draft.window],
    );
    const previous = existing.rows[0]
      ? mapQuotaRow(existing.rows[0], now)
      : null;
    if (previous && draft.limitUnits < previous.usedUnits) {
      throw new StoreError(
        "quota-below-used",
        "quota limit cannot be below used units",
      );
    }
    const previousLimitUnits = previous ? previous.limitUnits : null;
    const usedUnits = previous?.usedUnits ?? 0;
    const result = await client.query(
      `INSERT INTO quotas
           (provider, account, model, quota_window, limit_units, used_units,
            window_started_at, window_resets_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (provider, account, model, quota_window) DO UPDATE SET
           limit_units = EXCLUDED.limit_units,
           used_units = EXCLUDED.used_units,
           window_started_at = EXCLUDED.window_started_at,
           window_resets_at = EXCLUDED.window_resets_at,
           updated_at = now()
         RETURNING *`,
      [
        draft.provider,
        draft.account,
        draft.model,
        draft.window,
        draft.limitUnits,
        usedUnits,
        bounds.startedAt,
        bounds.resetsAt,
      ],
    );
    const record = mapQuotaRow(result.rows[0], now);
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        null,
        "quota.configured",
        {
          provider: record.provider,
          account: record.account,
          model: record.model,
          window: record.window,
          limitUnits: record.limitUnits,
          previousLimitUnits,
          usedUnits: record.usedUnits,
          windowStartedAt: record.windowStartedAt,
          windowResetsAt: record.windowResetsAt,
        },
      ],
    );
    await client.query("COMMIT");
    return record;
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

export async function getQuota(
  pool: Pool,
  provider: string,
  account: string,
  model: string,
  window: QuotaWindow,
): Promise<QuotaRecord | null> {
  const result = await pool.query(
    `SELECT * FROM quotas
       WHERE provider = $1 AND account = $2 AND model = $3 AND quota_window = $4`,
    [provider, account, model, window],
  );
  return result.rows[0] ? mapQuotaRow(result.rows[0]) : null;
}

export async function listQuotas(
  pool: Pool,
  options: {
    provider?: string;
    account?: string;
    model?: string;
    window?: QuotaWindow;
  } = {},
): Promise<QuotaRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  for (const [column, value] of [
    ["provider", options.provider],
    ["account", options.account],
    ["model", options.model],
    ["quota_window", options.window],
  ] as const) {
    if (value) {
      params.push(value);
      conditions.push(`${column} = $${params.length}`);
    }
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT * FROM quotas ${where}
       ORDER BY provider ASC, account ASC, model ASC, quota_window ASC`,
    params,
  );
  const now = new Date();
  return result.rows.map((row) => mapQuotaRow(row, now));
}

export async function listQuotaReservations(
  pool: Pool,
  options: {
    runId?: string;
    provider?: string;
    account?: string;
    model?: string;
    window?: QuotaWindow;
    limit?: number;
    latest?: boolean;
  } = {},
): Promise<QuotaReservationRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.runId) {
    params.push(options.runId);
    conditions.push(`qr.run_id::text = $${params.length}`);
  }
  if (options.provider && options.account && options.model && options.window) {
    params.push(
      options.provider,
      options.account,
      options.model,
      options.window,
    );
    conditions.push(
      `EXISTS (
          SELECT 1 FROM quota_debits d
          WHERE d.reservation_id = qr.id
            AND d.provider = $${params.length - 3}
            AND d.account = $${params.length - 2}
            AND d.model = $${params.length - 1}
            AND d.quota_window = $${params.length}
        )`,
    );
  }
  const rawLimit = options.limit ?? 200;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.floor(rawLimit), 1), 1000)
    : 200;
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const direction = options.latest ? "DESC" : "ASC";
  const reservationQuery = `SELECT qr.* FROM quota_reservations qr ${where}
       ORDER BY qr.created_at ${direction}, qr.id ${direction}
       LIMIT $${params.length}`;
  const reservations = await pool.query(
    options.latest
      ? `SELECT * FROM (${reservationQuery}) recent ORDER BY created_at ASC, id ASC`
      : reservationQuery,
    params,
  );
  const ids = reservations.rows.map((row) => String(row.id));
  if (ids.length === 0) return [];
  const debits = await pool.query(
    `SELECT * FROM quota_debits
       WHERE reservation_id = ANY($1::uuid[])
       ORDER BY provider ASC, account ASC, model ASC, quota_window ASC`,
    [ids],
  );
  const debitsByReservation = new Map<string, QuotaDebitRecord[]>();
  for (const row of debits.rows) {
    const reservationId = String(row.reservation_id);
    const list = debitsByReservation.get(reservationId) ?? [];
    list.push(mapQuotaDebitRow(row));
    debitsByReservation.set(reservationId, list);
  }
  return reservations.rows.map((row) =>
    mapQuotaReservationRow(row, debitsByReservation.get(String(row.id)) ?? []),
  );
}
