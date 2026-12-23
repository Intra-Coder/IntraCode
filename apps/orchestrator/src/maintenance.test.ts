import { describe, expect, test } from "bun:test";
import {
  buildMaintenanceLimitState,
  classifyTicket,
  evaluateAttemptBudgetReservation,
  evaluateMaintenanceAdmission,
  isMaintenanceTask,
  roundBudgetUsd,
  validateMaintenanceLimitsInput,
  type AttemptBudgetDecision,
  type BudgetScope,
  type CapacityReservation,
  type MaintenanceAdmissionDecision,
  type MaintenanceLimitState,
  type RunnerOffer,
  type TaskKind,
} from "@software-factory/core";
import {
  StoreError,
  type BudgetRecord,
  type BudgetReservationRecord,
  type FactoryStore,
  type ProjectRecord,
  type RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const now = "2026-12-18T19:00:00.000Z";

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/tmp/repo",
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 0,
      allowedModels: ["opencode-go/deepseek-v4.1-flash#low"],
      maxAttempts: 2,
      maxAttemptCostUsd: 0.25,
      maxConcurrentRuns: 1,
    },
    github: {},
    createdAt: now,
    ...overrides,
  };
}

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    projectId: "fixture",
    task: "explore",
    ticketRef: "TICKET-52",
    prompt: "General work",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.5 },
    modelTier: "economy",
    classification: classifyTicket({
      title: "TICKET-52",
      body: "General work",
    }),
    assignedRunner: "runner-1",
    result: null,
    error: null,
    selection: {
      selectedRunnerId: "runner-1",
      selectedRunnerName: "Runner 1",
      selectedProfile: "standard",
      selectedFitRank: 0,
      selectedHeadroom: 0.9,
      evaluations: [
        {
          runnerId: "runner-1",
          runnerName: "Runner 1",
          profile: "standard",
          eligible: true,
          selected: true,
          reasons: [],
        },
      ],
      reasons: [],
      evaluatedAt: now,
    },
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    missionId: null,
    progressSeq: 0,
    fencingToken: 2,
    createdAt: now,
    startedAt: now,
    finishedAt: null,
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

class MaintenanceMemoryStore {
  projects = new Map<string, ProjectRecord>();
  runs = new Map<string, RunRecord>();
  budgets = new Map<string, BudgetRecord>();
  capacities = new Map<
    string,
    { maxConcurrentRuns: number; createdAt: string; updatedAt: string }
  >();
  reservations: BudgetReservationRecord[] = [];
  attempts = new Map<string, string[]>();
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
    createdAt: string;
  }> = [];
  private keys = new Set<string>();

  seedProject(project: ProjectRecord): void {
    this.projects.set(project.id, structuredClone(project));
  }

  seedRun(run: RunRecord): void {
    this.runs.set(run.id, structuredClone(run));
  }

  private key(scope: string, scopeId: string): string {
    return `${scope}:${scopeId}`;
  }

  async getProject(id: string): Promise<ProjectRecord | null> {
    const value = this.projects.get(id);
    return value ? structuredClone(value) : null;
  }

  async listProjects(): Promise<ProjectRecord[]> {
    return [...this.projects.values()].map((value) =>
      structuredClone(value),
    );
  }

  async listRunners() {
    return [];
  }

  async getRun(id: string): Promise<RunRecord | null> {
    const value = this.runs.get(id);
    return value ? structuredClone(value) : null;
  }

  async listRuns(
    options: number | { limit?: number; missionId?: string } = {},
  ): Promise<RunRecord[]> {
    const limit =
      typeof options === "number" ? options : (options.limit ?? 50);
    return [...this.runs.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((value) => structuredClone(value));
  }

  activeMaintenanceRunIds(projectId: string, excludeRunId?: string | null) {
    return [...this.runs.values()]
      .filter(
        (run) =>
          run.projectId === projectId &&
          isMaintenanceTask(run.task) &&
          (run.status === "assigned" || run.status === "running") &&
          run.id !== excludeRunId,
      )
      .map((run) => run.id);
  }

  async getMaintenanceAdmission(input: {
    projectId: string;
    task: TaskKind;
    excludeRunId?: string | null;
  }): Promise<MaintenanceAdmissionDecision> {
    const budget = this.budgets.get(
      this.key("maintenance", input.projectId),
    );
    const capacity = this.capacities.get(input.projectId);
    return evaluateMaintenanceAdmission({
      task: input.task,
      projectId: input.projectId,
      budget: budget
        ? { limitUsd: budget.limitUsd, reservedUsd: budget.reservedUsd }
        : null,
      capacity: capacity
        ? { maxConcurrentRuns: capacity.maxConcurrentRuns }
        : null,
      activeMaintenanceRuns: this.activeMaintenanceRunIds(
        input.projectId,
        input.excludeRunId,
      ).length,
    });
  }

  async getMaintenanceOverview(
    options: { projectId?: string } = {},
  ): Promise<{
    limits: MaintenanceLimitState[];
    blockedRuns: Array<{
      id: string;
      projectId: string;
      task: string;
      ticketRef: string;
      status: string;
      reason: string;
      error: string | null;
      result: Record<string, unknown> | null;
      createdAt: string;
      finishedAt: string | null;
    }>;
    generatedAt: string;
  }> {
    const projects = [...this.projects.values()]
      .filter((project) => !options.projectId || project.id === options.projectId)
      .sort((a, b) => a.id.localeCompare(b.id));
    const limits = projects.map((project) => {
      const budget = this.budgets.get(
        this.key("maintenance", project.id),
      );
      const capacity = this.capacities.get(project.id);
      return buildMaintenanceLimitState({
        projectId: project.id,
        budget: budget
          ? { limitUsd: budget.limitUsd, reservedUsd: budget.reservedUsd }
          : null,
        capacity: capacity
          ? { maxConcurrentRuns: capacity.maxConcurrentRuns }
          : null,
        activeMaintenanceRuns: this.activeMaintenanceRunIds(project.id)
          .length,
      });
    });
    const blockedRuns = [...this.runs.values()]
      .filter(
        (run) =>
          (!options.projectId || run.projectId === options.projectId) &&
          isMaintenanceTask(run.task) &&
          run.status === "blocked" &&
          typeof run.result?.reason === "string" &&
          run.result.reason.startsWith("maintenance-"),
      )
      .map((run) => ({
        id: run.id,
        projectId: run.projectId,
        task: run.task,
        ticketRef: run.ticketRef,
        status: run.status,
        reason: String(run.result?.reason),
        error: run.error,
        result: run.result ? structuredClone(run.result) : null,
        createdAt: run.createdAt,
        finishedAt: run.finishedAt,
      }));
    return { limits, blockedRuns, generatedAt: now };
  }

  async upsertMaintenanceLimits(input: unknown): Promise<MaintenanceLimitState> {
    const validation = validateMaintenanceLimitsInput(input);
    if (!validation.ok) {
      throw new StoreError("maintenance-invalid", validation.errors.join("; "));
    }
    const draft = validation.value;
    if (!this.projects.has(draft.projectId)) {
      throw new StoreError(
        "maintenance-project-not-found",
        "project not found",
      );
    }
    const budgetKey = this.key("maintenance", draft.projectId);
    const existingBudget = this.budgets.get(budgetKey);
    if (
      draft.budgetUsd !== undefined &&
      existingBudget &&
      draft.budgetUsd + 1e-9 < existingBudget.reservedUsd
    ) {
      throw new StoreError(
        "budget-below-reserved",
        "budget limit cannot be below reserved amount",
      );
    }
    if (draft.budgetUsd !== undefined) {
      const limitUsd = roundBudgetUsd(draft.budgetUsd);
      const record: BudgetRecord = {
        scope: "maintenance",
        scopeId: draft.projectId,
        projectId: draft.projectId,
        limitUsd,
        reservedUsd: existingBudget?.reservedUsd ?? 0,
        remainingUsd: roundBudgetUsd(
          Math.max(0, limitUsd - (existingBudget?.reservedUsd ?? 0)),
        ),
        createdAt: existingBudget?.createdAt ?? now,
        updatedAt: now,
      };
      this.budgets.set(budgetKey, record);
      await this.addEvent(null, "budget.configured", {
        scope: record.scope,
        scopeId: record.scopeId,
        projectId: record.projectId,
        limitUsd: record.limitUsd,
        previousLimitUsd: existingBudget?.limitUsd ?? null,
        reservedUsd: record.reservedUsd,
      });
    }
    if (draft.maxConcurrentRuns !== undefined) {
      const existing = this.capacities.get(draft.projectId);
      this.capacities.set(draft.projectId, {
        maxConcurrentRuns: draft.maxConcurrentRuns,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
    }
    await this.addEvent(null, "maintenance.configured", {
      projectId: draft.projectId,
      budgetLimitUsd: this.budgets.get(budgetKey)?.limitUsd ?? null,
      maxConcurrentRuns:
        this.capacities.get(draft.projectId)?.maxConcurrentRuns ?? null,
    });
    return buildMaintenanceLimitState({
      projectId: draft.projectId,
      budget: this.budgets.get(budgetKey)
        ? {
            limitUsd: this.budgets.get(budgetKey)!.limitUsd,
            reservedUsd: this.budgets.get(budgetKey)!.reservedUsd,
          }
        : null,
      capacity: this.capacities.get(draft.projectId)
        ? {
            maxConcurrentRuns:
              this.capacities.get(draft.projectId)!.maxConcurrentRuns,
          }
        : null,
      activeMaintenanceRuns: this.activeMaintenanceRunIds(draft.projectId)
        .length,
    });
  }

  async upsertBudget(input: {
    scope: BudgetScope;
    scopeId: string;
    limitUsd: number;
  }): Promise<BudgetRecord> {
    let projectId: string | null = null;
    if (input.scope === "run") {
      projectId = this.runs.get(input.scopeId)?.projectId ?? null;
    } else if (
      input.scope === "project" ||
      input.scope === "maintenance"
    ) {
      projectId = this.projects.has(input.scopeId) ? input.scopeId : null;
    }
    if (!projectId) {
      throw new StoreError("budget-scope-not-found", "budget scope not found");
    }
    const key = this.key(input.scope, input.scopeId);
    const existing = this.budgets.get(key);
    if (existing && input.limitUsd < existing.reservedUsd) {
      throw new StoreError(
        "budget-below-reserved",
        "budget limit cannot be below reserved amount",
      );
    }
    const limitUsd = roundBudgetUsd(input.limitUsd);
    const record: BudgetRecord = {
      scope: input.scope,
      scopeId: input.scopeId,
      projectId,
      limitUsd,
      reservedUsd: existing?.reservedUsd ?? 0,
      remainingUsd: roundBudgetUsd(
        Math.max(0, limitUsd - (existing?.reservedUsd ?? 0)),
      ),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.budgets.set(key, record);
    await this.addEvent(null, "budget.configured", {
      scope: record.scope,
      scopeId: record.scopeId,
      projectId: record.projectId,
      limitUsd: record.limitUsd,
      previousLimitUsd: existing?.limitUsd ?? null,
      reservedUsd: record.reservedUsd,
    });
    return structuredClone(record);
  }

  async getBudget(
    scope: BudgetScope,
    scopeId: string,
  ): Promise<BudgetRecord | null> {
    const value = this.budgets.get(this.key(scope, scopeId));
    return value ? structuredClone(value) : null;
  }

  async listBudgets(
    options: {
      projectId?: string;
      scope?: BudgetScope;
      scopeId?: string;
    } = {},
  ): Promise<BudgetRecord[]> {
    return [...this.budgets.values()]
      .filter(
        (budget) =>
          (!options.projectId || budget.projectId === options.projectId) &&
          (!options.scope || budget.scope === options.scope) &&
          (!options.scopeId || budget.scopeId === options.scopeId),
      )
      .map((budget) => structuredClone(budget));
  }

  async listApplicableBudgets(input: {
    runId: string;
    projectId: string;
    missionId?: string | null;
    task?: TaskKind;
  }): Promise<BudgetRecord[]> {
    const wanted: Array<[BudgetScope, string]> = isMaintenanceTask(input.task)
      ? [["maintenance", input.projectId]]
      : [
          ["run", input.runId],
          ["project", input.projectId],
          ...(input.missionId
            ? ([["mission", input.missionId]] as Array<[BudgetScope, string]>)
            : []),
        ];
    return wanted
      .map(([scope, scopeId]) => this.budgets.get(this.key(scope, scopeId)))
      .filter((budget): budget is BudgetRecord => Boolean(budget))
      .map((budget) => structuredClone(budget));
  }

  async listBudgetReservations(
    options: {
      runId?: string;
      projectId?: string;
      missionId?: string;
      scope?: BudgetScope;
      scopeId?: string;
    } = {},
  ): Promise<BudgetReservationRecord[]> {
    return this.reservations
      .filter(
        (reservation) =>
          (!options.runId || reservation.runId === options.runId) &&
          (!options.projectId ||
            reservation.projectId === options.projectId) &&
          (!options.scope ||
            !options.scopeId ||
            reservation.scopes.some(
              (debit) =>
                debit.scope === options.scope &&
                debit.scopeId === options.scopeId,
            )),
      )
      .map((reservation) => structuredClone(reservation));
  }

  async updateRunSelection(
    runId: string,
    selection: Record<string, unknown>,
  ): Promise<RunRecord | null> {
    const run = this.runs.get(runId);
    if (!run) return null;
    run.selection = structuredClone(selection);
    return structuredClone(run);
  }

  async updateRunStatus(
    runId: string,
    status: RunRecord["status"],
    options: {
      result?: Record<string, unknown>;
      error?: string;
      runnerId?: string;
      fencingToken: number;
    },
  ): Promise<RunRecord | null> {
    const run = this.runs.get(runId);
    if (!run || !["assigned", "running"].includes(run.status)) return null;
    if (
      options.runnerId !== undefined &&
      run.assignedRunner !== options.runnerId
    )
      return null;
    run.status = status;
    run.error = options.error ?? run.error;
    run.result = options.result
      ? structuredClone(options.result)
      : run.result;
    if (["succeeded", "failed", "blocked", "cancelled", "expired"].includes(status))
      run.finishedAt = now;
    await this.addEvent(runId, `run.${status}`, {
      runnerId: options.runnerId,
      error: options.error,
      result: options.result ?? null,
    });
    return structuredClone(run);
  }

  async reserveAttempt(
    id: string,
    runner: string,
    prior: string[],
    spec: string,
    policy: Record<string, unknown>,
    _fencingToken: number,
    options: {
      selection?: Record<string, unknown>;
      selectionEvent?: {
        type: string;
        data: Record<string, unknown>;
        idempotencyKey?: string;
      };
    } = {},
  ) {
    const run = this.runs.get(id);
    if (!run || run.assignedRunner !== runner)
      return { status: "rejected" as const, reason: "inactive" as const };
    const current = this.attempts.get(id) ?? [];
    if (
      current.length !== prior.length ||
      current.some((entry, index) => entry !== prior[index])
    )
      return { status: "rejected" as const, reason: "inactive" as const };
    const budgets = await this.listApplicableBudgets({
      runId: id,
      projectId: run.projectId,
      missionId: run.missionId ?? null,
      task: run.task,
    });
    if (isMaintenanceTask(run.task) && budgets.length === 0) {
      const decision: AttemptBudgetDecision = {
        allowed: false,
        reason: "exhausted",
        amountUsd: 0,
        remainingUsd: null,
        scopes: [
          {
            scope: "maintenance",
            scopeId: run.projectId,
            limitUsd: 0,
            reservedUsd: 0,
            remainingUsd: 0,
            sufficient: false,
          },
        ],
        message: `maintenance budget is not configured for project:${run.projectId}`,
      };
      await this.addEvent(id, "budget.checked", {
        runId: id,
        projectId: run.projectId,
        attempt: current.length + 1,
        spec,
        amountUsd: decision.amountUsd,
        remainingUsd: decision.remainingUsd,
        outcome: "exhausted",
        scopes: decision.scopes,
        message: decision.message,
      });
      return {
        status: "rejected" as const,
        reason: "budget" as const,
        budget: decision,
      };
    }
    let amountUsd = 0;
    let reservationId: string | null = null;
    if (budgets.length > 0) {
      const decisionValue = options.selection?.decision as
        | { choice?: { estimate?: { costUsd?: unknown } } | null }
        | undefined;
      const estimate = decisionValue?.choice?.estimate?.costUsd;
      const decision = evaluateAttemptBudgetReservation({
        budgets: budgets.map((entry) => ({
          scope: entry.scope,
          scopeId: entry.scopeId,
          limitUsd: entry.limitUsd,
          reservedUsd: entry.reservedUsd,
        })),
        estimatedCostUsd: typeof estimate === "number" ? estimate : null,
        policyMaxAttemptCostUsd:
          typeof policy.maxAttemptCostUsd === "number"
            ? policy.maxAttemptCostUsd
            : null,
      });
      await this.addEvent(id, "budget.checked", {
        runId: id,
        projectId: run.projectId,
        attempt: current.length + 1,
        spec,
        amountUsd: decision.amountUsd,
        remainingUsd: decision.remainingUsd,
        outcome: decision.allowed ? "allowed" : decision.reason,
        scopes: decision.scopes,
        ...(decision.message ? { message: decision.message } : {}),
      });
      if (!decision.allowed) {
        return {
          status: "rejected" as const,
          reason: "budget" as const,
          budget: decision,
        };
      }
      amountUsd = decision.amountUsd;
      reservationId = crypto.randomUUID();
      const debits = decision.scopes.map((scope) => {
        const stored = this.budgets.get(
          this.key(scope.scope, scope.scopeId),
        )!;
        const before = stored.remainingUsd;
        stored.reservedUsd = roundBudgetUsd(
          stored.reservedUsd + decision.amountUsd,
        );
        stored.remainingUsd = roundBudgetUsd(
          Math.max(0, stored.limitUsd - stored.reservedUsd),
        );
        stored.updatedAt = now;
        return {
          scope: scope.scope,
          scopeId: scope.scopeId,
          amountUsd: decision.amountUsd,
          remainingBeforeUsd: before,
          remainingAfterUsd: stored.remainingUsd,
        };
      });
      this.reservations.push({
        id: reservationId,
        runId: id,
        projectId: run.projectId,
        missionId: run.missionId ?? null,
        attempt: current.length + 1,
        runnerId: runner,
        spec,
        amountUsd,
        createdAt: now,
        scopes: debits,
      });
      await this.addEvent(id, "budget.reserved", {
        runId: id,
        projectId: run.projectId,
        reservationId,
        attempt: current.length + 1,
        spec,
        amountUsd,
        scopes: decision.scopes,
        debits,
      });
    }
    current.push(spec);
    this.attempts.set(id, current);
    if (options.selection) run.selection = structuredClone(options.selection);
    await this.addEvent(id, "model.attempt", {
      model: spec,
      attempt: current.length,
    });
    if (options.selectionEvent) {
      await this.addEvent(
        id,
        options.selectionEvent.type,
        options.selectionEvent.data,
        options.selectionEvent.idempotencyKey,
      );
    }
    return {
      status: "reserved" as const,
      attempt: current.length,
      amountUsd,
      reservationId,
      budgetReservation: null,
    };
  }

  async listSharedResourceReservations() {
    return [];
  }

  async reconcileSharedResources() {
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
  }

  async getConsumptionObservation() {
    return null;
  }

  async listArtifacts() {
    return [];
  }

  async listCapacityReservations(): Promise<CapacityReservation[]> {
    return [];
  }

  async listOffers(): Promise<RunnerOffer[]> {
    return [];
  }

  async getRunReconciliation() {
    return null;
  }

  async getRunContextArtifact() {
    return null;
  }

  async getRunContextLifecycle() {
    return {
      packagedChecksum: null,
      finalizedChecksum: null,
      previousChecksum: null,
      finalized: false,
    };
  }

  async getSlice() {
    return null;
  }

  async listProofs() {
    return [];
  }

  async getRunPublication() {
    return null;
  }

  async listAttemptUsage() {
    return [];
  }

  async getReconciliationState() {
    return null;
  }

  async getStatusSummary() {
    return {
      runners: [],
      projects: [...this.projects.values()],
      runsByStatus: {},
      recentRuns: await this.listRuns(20),
      recentTriggers: [],
      triggerEvents: [],
      generatedAt: now,
    };
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<void> {
    if (idempotencyKey) {
      if (this.keys.has(idempotencyKey)) return;
      this.keys.add(idempotencyKey);
    }
    this.events.push({
      runId,
      type,
      data: structuredClone(data),
      idempotencyKey,
      createdAt: now,
    });
  }

  async getEvents(runId: string | null) {
    return this.events
      .filter((event) => (runId === null ? true : event.runId === runId))
      .map((event) => ({ ...event, createdAt: now }));
  }
}

async function request(
  handler: (request: Request) => Promise<Response>,
  method: "GET" | "POST",
  pathname: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const response = await handler(
    new Request(`http://127.0.0.1:4310${pathname}`, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    }),
  );
  return { status: response.status, body: await response.json() };
}

function setup() {
  const store = new MaintenanceMemoryStore();
  store.seedProject(makeProject());
  const handler = createOrchestratorFetch(store as unknown as FactoryStore, {});
  return { store, handler };
}

describe("orchestrator dedicated maintenance budget and capacity", () => {
  test("configures and exposes dedicated maintenance limits in API, status and audit events", async () => {
    const { store, handler } = setup();
    const budget = await request(handler, "POST", "/api/budgets", {
      scope: "maintenance",
      scopeId: "fixture",
      limitUsd: 0.75,
    });
    expect(budget.status).toBe(201);
    expect(budget.body).toMatchObject({
      scope: "maintenance",
      scopeId: "fixture",
      projectId: "fixture",
      limitUsd: 0.75,
    });

    const capacity = await request(
      handler,
      "POST",
      "/api/maintenance/limits",
      { projectId: "fixture", maxConcurrentRuns: 2 },
    );
    expect(capacity.status).toBe(201);
    expect(capacity.body).toMatchObject({
      projectId: "fixture",
      allowed: true,
      reason: "allowed",
      budget: { configured: true, limitUsd: 0.75, reservedUsd: 0 },
      capacity: { configured: true, maxConcurrentRuns: 2, activeRuns: 0 },
    });

    const updated = await request(
      handler,
      "POST",
      "/api/maintenance/limits",
      { projectId: "fixture", budgetUsd: 1.5 },
    );
    expect(updated.status).toBe(201);
    expect(updated.body).toMatchObject({
      budget: { limitUsd: 1.5, remainingUsd: 1.5 },
      capacity: { maxConcurrentRuns: 2 },
    });

    const overview = await request(handler, "GET", "/api/maintenance");
    expect(overview.status).toBe(200);
    expect(overview.body.limits).toHaveLength(1);
    expect(overview.body.limits[0]).toMatchObject({
      projectId: "fixture",
      allowed: true,
    });
    expect(overview.body.blockedRuns).toEqual([]);

    const single = await request(
      handler,
      "GET",
      "/api/maintenance/limits/fixture",
    );
    expect(single.status).toBe(200);
    expect(single.body).toMatchObject({
      projectId: "fixture",
      budget: { limitUsd: 1.5 },
      capacity: { maxConcurrentRuns: 2 },
    });

    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.maintenance.limits[0]).toMatchObject({
      projectId: "fixture",
      allowed: true,
    });

    const invalid = await request(
      handler,
      "POST",
      "/api/maintenance/limits",
      { projectId: "fixture", budgetUsd: -1, maxConcurrentRuns: 1.5 },
    );
    expect(invalid.status).toBe(400);
    const missing = await request(
      handler,
      "POST",
      "/api/maintenance/limits",
      { projectId: "unknown", budgetUsd: 1, maxConcurrentRuns: 1 },
    );
    expect(missing.status).toBe(404);
    const missingShow = await request(
      handler,
      "GET",
      "/api/maintenance/limits/unknown",
    );
    expect(missingShow.status).toBe(404);

    expect(
      store.events.some(
        (event) =>
          event.type === "maintenance.configured" &&
          event.data.projectId === "fixture",
      ),
    ).toBe(true);
    expect(
      store.events.some((event) => event.type === "budget.configured"),
    ).toBe(true);
  });

  test("blocks a Retro Run at permit when dedicated budget is exhausted without touching the main project budget", async () => {
    const { store, handler } = setup();
    await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "fixture",
      limitUsd: 1,
    });
    await request(handler, "POST", "/api/maintenance/limits", {
      projectId: "fixture",
      budgetUsd: 0,
      maxConcurrentRuns: 1,
    });
    const retro = makeRun({
      id: "22222222-2222-4222-8222-222222222222",
      task: "retro",
      ticketRef: "RETRO-1",
      prompt: "maintenance-secret-prompt",
    });
    store.seedRun(retro);
    const blocked = await request(
      handler,
      "POST",
      `/api/runs/${retro.id}/permit`,
      { runnerId: "runner-1", confirm: true },
    );
    expect(blocked.status).toBe(200);
    expect(blocked.body).toMatchObject({
      blocked: true,
      reason: "maintenance-budget-exhausted",
      maintenance: {
        task: "retro",
        projectId: "fixture",
        budget: { configured: true, limitUsd: 0, reservedUsd: 0 },
      },
    });
    expect(String(blocked.body.error)).toContain("maintenance budget");

    const stored = await store.getRun(retro.id);
    expect(stored?.status).toBe("blocked");
    expect(stored?.result?.reason).toBe("maintenance-budget-exhausted");
    expect(store.attempts.get(retro.id)).toBeUndefined();
    expect(
      store.events.some(
        (event) =>
          event.type === "maintenance.blocked" &&
          event.data.reason === "maintenance-budget-exhausted",
      ),
    ).toBe(true);
    expect(
      store.events.some((event) => event.type === "model.attempt"),
    ).toBe(false);
    expect(JSON.stringify(store.events)).not.toContain(
      "maintenance-secret-prompt",
    );

    const projectBudget = await request(
      handler,
      "GET",
      "/api/budgets/project/fixture",
    );
    expect(projectBudget.body).toMatchObject({
      reservedUsd: 0,
      remainingUsd: 1,
      reservations: [],
    });

    const overview = await request(
      handler,
      "GET",
      "/api/maintenance?projectId=fixture",
    );
    expect(overview.body.blockedRuns).toHaveLength(1);
    expect(overview.body.blockedRuns[0]).toMatchObject({
      id: retro.id,
      task: "retro",
      reason: "maintenance-budget-exhausted",
    });
  });

  test("blocks maintenance at permit with dedicated capacity exhausted while main Explore stays eligible and does not use the maintenance budget", async () => {
    const { store, handler } = setup();
    await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "fixture",
      limitUsd: 1,
    });
    await request(handler, "POST", "/api/maintenance/limits", {
      projectId: "fixture",
      budgetUsd: 1,
      maxConcurrentRuns: 1,
    });
    const activeRetro = makeRun({
      id: "33333333-3333-4333-8333-333333333333",
      task: "retro",
      status: "running",
      assignedRunner: "runner-other",
    });
    store.seedRun(activeRetro);
    const targetRetro = makeRun({
      id: "44444444-4444-4444-8444-444444444444",
      task: "retro",
      ticketRef: "RETRO-CAPACITY",
    });
    store.seedRun(targetRetro);

    const blocked = await request(
      handler,
      "POST",
      `/api/runs/${targetRetro.id}/permit`,
      {
        runnerId: "runner-1",
        available: ["opencode-go/deepseek-v4.1-flash"],
        attempted: [],
      },
    );
    expect(blocked.status).toBe(200);
    expect(blocked.body).toMatchObject({
      blocked: true,
      reason: "maintenance-capacity-exhausted",
      maintenance: {
        capacity: { configured: true, maxConcurrentRuns: 1, activeRuns: 1 },
      },
    });
    const storedRetro = await store.getRun(targetRetro.id);
    expect(storedRetro?.status).toBe("blocked");
    expect(storedRetro?.result?.reason).toBe("maintenance-capacity-exhausted");

    const explore = makeRun({
      id: "55555555-5555-4555-8555-555555555555",
      task: "explore",
      ticketRef: "MAIN-WORK",
    });
    store.seedRun(explore);
    const mainPermit = await request(
      handler,
      "POST",
      `/api/runs/${explore.id}/permit`,
      {
        runnerId: "runner-1",
        available: ["opencode-go/deepseek-v4.1-flash"],
        attempted: [],
      },
    );
    expect(mainPermit.status).toBe(200);
    expect(mainPermit.body.blocked).toBeUndefined();
    expect(mainPermit.body.candidate).toMatchObject({
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
    });
    expect(store.attempts.get(explore.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash#low",
    ]);

    const projectBudget = await request(
      handler,
      "GET",
      "/api/budgets/project/fixture",
    );
    expect(projectBudget.body.reservedUsd).toBe(0.25);
    const maintenanceBudget = await request(
      handler,
      "GET",
      "/api/budgets/maintenance/fixture",
    );
    expect(maintenanceBudget.body).toMatchObject({
      reservedUsd: 0,
      remainingUsd: 1,
      reservations: [],
    });
  });

  test("blocks a dedicated maintenance race between phase-1 confirmation and first selection without reserving attempts", async () => {
    const { store, handler } = setup();
    await request(handler, "POST", "/api/maintenance/limits", {
      projectId: "fixture",
      budgetUsd: 1,
      maxConcurrentRuns: 2,
    });
    const retro = makeRun({
      id: "99999999-9999-4999-8999-999999999999",
      task: "retro",
      ticketRef: "RETRO-RACE",
      status: "assigned",
      assignedRunner: "runner-1",
      fencingToken: 2,
    });
    store.seedRun(retro);
    const confirmation = await request(
      handler,
      "POST",
      `/api/runs/${retro.id}/permit`,
      { runnerId: "runner-1", confirm: true, fencingToken: 2 },
    );
    expect(confirmation.status).toBe(200);
    expect(confirmation.body.blocked).toBeUndefined();

    // Another maintenance action exhausts the dedicated budget after the
    // Runner's phase-1 confirmation but before its first selection permit.
    await request(handler, "POST", "/api/maintenance/limits", {
      projectId: "fixture",
      budgetUsd: 0,
    });
    const selection = await request(
      handler,
      "POST",
      `/api/runs/${retro.id}/permit`,
      {
        runnerId: "runner-1",
        fencingToken: 2,
        available: ["opencode-go/deepseek-v4.1-flash"],
        attempted: [],
      },
    );
    expect(selection.status).toBe(200);
    expect(selection.body).toMatchObject({
      blocked: true,
      reason: "maintenance-budget-exhausted",
    });
    const stored = await store.getRun(retro.id);
    expect(stored?.status).toBe("blocked");
    expect(store.attempts.get(retro.id)).toBeUndefined();
    const budget = await request(
      handler,
      "GET",
      "/api/budgets/maintenance/fixture",
    );
    expect(budget.body.reservations).toHaveLength(0);
  });

  test("admits Retro inside dedicated limits using only the maintenance budget and blocks unconfigured maintenance without affecting main runs", async () => {
    const { store, handler } = setup();
    await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "fixture",
      limitUsd: 0.1,
    });
    await request(handler, "POST", "/api/maintenance/limits", {
      projectId: "fixture",
      budgetUsd: 1,
      maxConcurrentRuns: 2,
    });
    const retro = makeRun({
      id: "66666666-6666-4666-8666-666666666666",
      task: "retro",
      ticketRef: "RETRO-OK",
    });
    store.seedRun(retro);
    const permit = await request(
      handler,
      "POST",
      `/api/runs/${retro.id}/permit`,
      {
        runnerId: "runner-1",
        available: ["opencode-go/deepseek-v4.1-flash"],
        attempted: [],
      },
    );
    expect(permit.status).toBe(200);
    expect(permit.body.blocked).toBeUndefined();
    expect(permit.body.candidate).toMatchObject({
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
    });
    expect(store.attempts.get(retro.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash#low",
    ]);
    const maintenanceBudget = await request(
      handler,
      "GET",
      "/api/budgets/maintenance/fixture",
    );
    expect(maintenanceBudget.body.reservedUsd).toBe(0.25);
    expect(maintenanceBudget.body.reservations).toHaveLength(1);
    expect(maintenanceBudget.body.reservations[0].scopes).toEqual([
      {
        scope: "maintenance",
        scopeId: "fixture",
        amountUsd: 0.25,
        remainingBeforeUsd: 1,
        remainingAfterUsd: 0.75,
      },
    ]);
    const projectBudget = await request(
      handler,
      "GET",
      "/api/budgets/project/fixture",
    );
    expect(projectBudget.body).toMatchObject({
      reservedUsd: 0,
      remainingUsd: 0.1,
      reservations: [],
    });

    const secondProject = makeProject({
      id: "unconfigured",
      name: "Unconfigured",
    });
    store.seedProject(secondProject);
    const unconfiguredRetro = makeRun({
      id: "77777777-7777-4777-8777-777777777777",
      projectId: "unconfigured",
      task: "retro",
      ticketRef: "RETRO-UNCONFIGURED",
      status: "assigned",
      result: null,
    });
    store.seedRun(unconfiguredRetro);
    const blocked = await request(
      handler,
      "POST",
      `/api/runs/${unconfiguredRetro.id}/permit`,
      { runnerId: "runner-1", confirm: true },
    );
    expect(blocked.status).toBe(200);
    expect(blocked.body.blocked).toBe(true);
    expect(blocked.body.reason).toBe("maintenance-budget-unconfigured");

    const main = makeRun({
      id: "88888888-8888-4888-8888-888888888888",
      projectId: "fixture",
      task: "explore",
      ticketRef: "MAIN-AFTER-RETRO",
    });
    store.seedRun(main);
    const mainBlocked = await request(
      handler,
      "POST",
      `/api/runs/${main.id}/permit`,
      {
        runnerId: "runner-1",
        available: ["opencode-go/deepseek-v4.1-flash"],
        attempted: [],
      },
    );
    expect(mainBlocked.status).toBe(200);
    expect(mainBlocked.body.blocked).toBe(true);
    expect(mainBlocked.body.reason).toBe("budget-insufficient");
    expect(mainBlocked.body.selection.choice).not.toBeNull();
  });
});
