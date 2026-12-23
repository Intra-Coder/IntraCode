import { describe, expect, test } from "bun:test";
import {
  budgetRemainingUsd,
  evaluateAttemptBudgetReservation,
  evaluateAttemptQuotaReservation,
  quotaWindowBounds,
  roundBudgetUsd,
  type AttemptBudgetDecision,
  type AttemptQuotaDecision,
  type BudgetScope,
  type QuotaWindow,
} from "@software-factory/core";
import {
  StoreError,
  type BudgetRecord,
  type BudgetReservationRecord,
  type FactoryStore,
  type ProjectRecord,
  type QuotaRecord,
  type QuotaReservationRecord,
  type RunRecord,
} from "@software-factory/store";
import { buildQuotaBlock } from "./quotas";
import { createOrchestratorFetch } from "./server";

const now = "2026-12-18T18:00:00.000Z";

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/tmp/repo",
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 0,
      allowedModels: [
        "opencode-go/deepseek-v4.1-flash-fast#low",
        "opencode-go/deepseek-v4.1-flash#low",
      ],
      maxAttempts: 2,
      maxAttemptCostUsd: 0.5,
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
    ticketRef: "TICKET-79",
    prompt: "Ajuste simples de redação",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.5 },
    modelTier: "economy",
    classification: null,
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

function quotaKey(
  provider: string,
  account: string,
  model: string,
  window: string,
): string {
  return `${provider}|${account}|${model}|${window}`;
}

class QuotaMemoryStore {
  projects = new Map<string, ProjectRecord>();
  runs = new Map<string, RunRecord>();
  quotas = new Map<string, QuotaRecord>();
  quotaReservations: QuotaReservationRecord[] = [];
  budgets = new Map<string, BudgetRecord>();
  budgetReservations: BudgetReservationRecord[] = [];
  attempts = new Map<string, string[]>();
  selectionUpdates: Array<{
    runId: string;
    selection: Record<string, unknown>;
  }> = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
    createdAt: string;
  }> = [];
  clock = new Date().toISOString();
  private keys = new Set<string>();

  seedProject(project: ProjectRecord): void {
    this.projects.set(project.id, structuredClone(project));
  }

  seedRun(run: RunRecord): void {
    this.runs.set(run.id, structuredClone(run));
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

  async getRun(id: string): Promise<RunRecord | null> {
    const value = this.runs.get(id);
    return value ? structuredClone(value) : null;
  }

  async listRuns(): Promise<RunRecord[]> {
    return [...this.runs.values()].map((value) => structuredClone(value));
  }

  async updateRunSelection(
    runId: string,
    selection: Record<string, unknown>,
  ): Promise<RunRecord | null> {
    const run = this.runs.get(runId);
    if (!run) return null;
    run.selection = structuredClone(selection);
    this.selectionUpdates.push({
      runId,
      selection: structuredClone(selection),
    });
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
    if (
      ["succeeded", "failed", "blocked", "cancelled", "expired"].includes(
        status,
      )
    )
      run.finishedAt = this.clock;
    this.events.push({
      runId,
      type: `run.${status}`,
      data: {
        runnerId: options.runnerId,
        error: options.error,
        result: options.result ?? null,
      },
      createdAt: this.clock,
    });
    return structuredClone(run);
  }

  private effectiveQuota(record: QuotaRecord): QuotaRecord {
    const bounds = quotaWindowBounds(record.window, this.clock);
    if (record.windowStartedAt === bounds.startedAt) {
      return {
        ...record,
        remainingUnits: Math.max(0, record.limitUnits - record.usedUnits),
      };
    }
    return {
      ...record,
      usedUnits: 0,
      remainingUnits: record.limitUnits,
      windowStartedAt: bounds.startedAt,
      windowResetsAt: bounds.resetsAt,
      updatedAt: this.clock,
    };
  }

  async upsertQuota(input: {
    provider: string;
    account: string;
    model: string;
    window: QuotaWindow;
    limitUnits: number;
  }): Promise<QuotaRecord> {
    const key = quotaKey(
      input.provider,
      input.account,
      input.model,
      input.window,
    );
    const existing = this.quotas.get(key);
    const bounds = quotaWindowBounds(input.window, this.clock);
    const current = existing ? this.effectiveQuota(existing) : null;
    if (current && input.limitUnits < current.usedUnits) {
      throw new StoreError(
        "quota-below-used",
        "quota limit cannot be below used units",
      );
    }
    const record: QuotaRecord = {
      provider: input.provider,
      account: input.account,
      model: input.model,
      window: input.window,
      limitUnits: input.limitUnits,
      usedUnits: current?.usedUnits ?? 0,
      remainingUnits: Math.max(
        0,
        input.limitUnits - (current?.usedUnits ?? 0),
      ),
      windowStartedAt: bounds.startedAt,
      windowResetsAt: bounds.resetsAt,
      createdAt: existing?.createdAt ?? this.clock,
      updatedAt: this.clock,
    };
    this.quotas.set(key, record);
    await this.addEvent(null, "quota.configured", {
      provider: record.provider,
      account: record.account,
      model: record.model,
      window: record.window,
      limitUnits: record.limitUnits,
      previousLimitUnits: existing?.limitUnits ?? null,
      usedUnits: record.usedUnits,
      windowStartedAt: record.windowStartedAt,
      windowResetsAt: record.windowResetsAt,
    });
    return structuredClone(record);
  }

  async getQuota(
    provider: string,
    account: string,
    model: string,
    window: QuotaWindow,
  ): Promise<QuotaRecord | null> {
    const value = this.quotas.get(quotaKey(provider, account, model, window));
    return value ? structuredClone(this.effectiveQuota(value)) : null;
  }

  async listQuotas(
    options: {
      provider?: string;
      account?: string;
      model?: string;
      window?: QuotaWindow;
    } = {},
  ): Promise<QuotaRecord[]> {
    return [...this.quotas.values()]
      .filter(
        (quota) =>
          (!options.provider || quota.provider === options.provider) &&
          (!options.account || quota.account === options.account) &&
          (!options.model || quota.model === options.model) &&
          (!options.window || quota.window === options.window),
      )
      .map((quota) => this.effectiveQuota(quota))
      .sort((left, right) =>
        quotaKey(
          left.provider,
          left.account,
          left.model,
          left.window,
        ).localeCompare(
          quotaKey(
            right.provider,
            right.account,
            right.model,
            right.window,
          ),
        ),
      )
      .map((quota) => structuredClone(quota));
  }

  async listQuotaReservations(
    options: {
      runId?: string;
      provider?: string;
      account?: string;
      model?: string;
      window?: QuotaWindow;
    } = {},
  ): Promise<QuotaReservationRecord[]> {
    return this.quotaReservations
      .filter(
        (reservation) =>
          (!options.runId || reservation.runId === options.runId) &&
          (!options.provider ||
            !options.account ||
            !options.model ||
            !options.window ||
            reservation.debits.some(
              (debit) =>
                debit.provider === options.provider &&
                debit.account === options.account &&
                debit.model === options.model &&
                debit.window === options.window,
            )),
      )
      .map((reservation) => structuredClone(reservation));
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
      createdAt: this.clock,
    });
  }

  async getEvents(runId: string) {
    return this.events
      .filter((event) => event.runId === runId)
      .map((event) => ({ ...event, createdAt: this.clock }));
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

  async listCapacityReservations() {
    return [];
  }

  async listOffers() {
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

  async upsertBudget(input: {
    scope: BudgetScope;
    scopeId: string;
    limitUsd: number;
  }): Promise<BudgetRecord> {
    let projectId: string | null = null;
    if (input.scope === "project") {
      projectId = this.projects.has(input.scopeId) ? input.scopeId : null;
    } else if (input.scope === "run") {
      projectId = this.runs.get(input.scopeId)?.projectId ?? null;
    }
    if (!projectId) {
      throw new StoreError("budget-scope-not-found", "budget scope not found");
    }
    const key = `${input.scope}:${input.scopeId}`;
    const existing = this.budgets.get(key);
    if (existing && input.limitUsd < existing.reservedUsd) {
      throw new StoreError(
        "budget-below-reserved",
        "budget limit cannot be below reserved amount",
      );
    }
    const limitUsd = roundBudgetUsd(input.limitUsd);
    const reservedUsd = existing?.reservedUsd ?? 0;
    const record: BudgetRecord = {
      scope: input.scope,
      scopeId: input.scopeId,
      projectId,
      limitUsd,
      reservedUsd,
      remainingUsd: budgetRemainingUsd({ limitUsd, reservedUsd }),
      createdAt: existing?.createdAt ?? this.clock,
      updatedAt: this.clock,
    };
    this.budgets.set(key, record);
    await this.addEvent(input.scope === "run" ? input.scopeId : null, "budget.configured", {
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
    const value = this.budgets.get(`${scope}:${scopeId}`);
    return value ? structuredClone(value) : null;
  }

  async listBudgets(): Promise<BudgetRecord[]> {
    return [...this.budgets.values()].map((value) => structuredClone(value));
  }

  async listApplicableBudgets(input: {
    runId: string;
    projectId: string;
    missionId?: string | null;
  }): Promise<BudgetRecord[]> {
    const wanted: Array<[BudgetScope, string]> = [
      ["run", input.runId],
      ["project", input.projectId],
      ...(input.missionId
        ? ([["mission", input.missionId]] as Array<[BudgetScope, string]>)
        : []),
    ];
    return wanted
      .map(([scope, scopeId]) =>
        this.budgets.get(`${scope}:${scopeId}`),
      )
      .filter((budget): budget is BudgetRecord => Boolean(budget))
      .map((budget) => structuredClone(budget));
  }

  async listBudgetReservations(
    options: {
      runId?: string;
      scope?: BudgetScope;
      scopeId?: string;
    } = {},
  ): Promise<BudgetReservationRecord[]> {
    return this.budgetReservations
      .filter(
        (reservation) =>
          (!options.runId || reservation.runId === options.runId) &&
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
    const attempt = current.length + 1;
    const decisionValue = options.selection?.decision as
      | {
          choice?: {
            estimate?: { costUsd?: unknown } | null;
            account?: unknown;
          } | null;
        }
      | undefined;
    const choice = decisionValue?.choice ?? null;
    const budgets = await this.listApplicableBudgets({
      runId: id,
      projectId: run.projectId,
      missionId: run.missionId ?? null,
    });
    let budgetDecision: AttemptBudgetDecision | null = null;
    if (budgets.length > 0) {
      const estimate = choice?.estimate?.costUsd;
      budgetDecision = evaluateAttemptBudgetReservation({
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
        attempt,
        spec,
        amountUsd: budgetDecision.amountUsd,
        remainingUsd: budgetDecision.remainingUsd,
        outcome: budgetDecision.allowed ? "allowed" : budgetDecision.reason,
        scopes: budgetDecision.scopes,
        ...(budgetDecision.message
          ? { message: budgetDecision.message }
          : {}),
      });
    }
    const allQuotas = await this.listQuotas();
    const quotaDecision = evaluateAttemptQuotaReservation({
      quotas: allQuotas,
      spec,
      account:
        typeof choice?.account === "string" ? choice.account : null,
      now: this.clock,
    });
    if (allQuotas.length > 0) {
      await this.addEvent(id, "quota.checked", {
        runId: id,
        projectId: run.projectId,
        attempt,
        spec,
        outcome: quotaDecision.allowed ? "allowed" : "exhausted",
        units: quotaDecision.units,
        matched: quotaDecision.matched,
        entries: quotaDecision.entries,
        ...(quotaDecision.message
          ? { message: quotaDecision.message }
          : {}),
      });
    }
    if (budgetDecision && !budgetDecision.allowed) {
      return {
        status: "rejected" as const,
        reason: "budget" as const,
        budget: budgetDecision,
      };
    }
    if (!quotaDecision.allowed) {
      return {
        status: "rejected" as const,
        reason: "quota" as const,
        quota: quotaDecision,
      };
    }
    let amountUsd = 0;
    let reservationId: string | null = null;
    let budgetReservation: BudgetReservationRecord | null = null;
    if (budgetDecision && budgets.length > 0) {
      amountUsd = budgetDecision.amountUsd;
      reservationId = crypto.randomUUID();
      const debits = budgets.map((entry) => {
        const stored = this.budgets.get(`${entry.scope}:${entry.scopeId}`)!;
        const before = stored.remainingUsd;
        stored.reservedUsd = roundBudgetUsd(
          stored.reservedUsd + budgetDecision!.amountUsd,
        );
        stored.remainingUsd = budgetRemainingUsd(stored);
        stored.updatedAt = this.clock;
        return {
          scope: entry.scope,
          scopeId: entry.scopeId,
          amountUsd: budgetDecision!.amountUsd,
          remainingBeforeUsd: before,
          remainingAfterUsd: stored.remainingUsd,
        };
      });
      budgetReservation = {
        id: reservationId,
        runId: id,
        projectId: run.projectId,
        missionId: run.missionId ?? null,
        attempt,
        runnerId: runner,
        spec,
        amountUsd,
        createdAt: this.clock,
        scopes: debits,
      };
      this.budgetReservations.push(budgetReservation);
      await this.addEvent(id, "budget.reserved", {
        runId: id,
        projectId: run.projectId,
        attempt,
        runnerId: runner,
        spec,
        amountUsd,
        remainingUsd: budgetDecision.remainingUsd,
        scopes: budgetDecision.scopes,
        debits,
      });
    }
    let quotaUnits = 0;
    let quotaReservationId: string | null = null;
    let quotaReservation: QuotaReservationRecord | null = null;
    if (quotaDecision.matched > 0 && quotaDecision.units > 0) {
      quotaUnits = quotaDecision.units;
      quotaReservationId = crypto.randomUUID();
      const debits = quotaDecision.entries.map((entry) => {
        const stored = this.quotas.get(
          quotaKey(entry.provider, entry.account, entry.model, entry.window),
        )!;
        stored.usedUnits = entry.usedAfterUnits;
        stored.remainingUnits = entry.remainingAfterUnits;
        stored.windowStartedAt = entry.windowStartedAt;
        stored.windowResetsAt = entry.windowResetsAt;
        stored.updatedAt = this.clock;
        return {
          provider: entry.provider,
          account: entry.account,
          model: entry.model,
          window: entry.window,
          units: quotaDecision.units,
          usedBeforeUnits: entry.usedBeforeUnits,
          usedAfterUnits: entry.usedAfterUnits,
          windowStartedAt: entry.windowStartedAt,
          windowResetsAt: entry.windowResetsAt,
        };
      });
      quotaReservation = {
        id: quotaReservationId,
        runId: id,
        projectId: run.projectId,
        missionId: run.missionId ?? null,
        attempt,
        runnerId: runner,
        spec,
        units: quotaUnits,
        createdAt: this.clock,
        debits,
      };
      this.quotaReservations.push(quotaReservation);
      await this.addEvent(id, "quota.reserved", {
        runId: id,
        projectId: run.projectId,
        attempt,
        runnerId: runner,
        spec,
        reservationId: quotaReservationId,
        units: quotaUnits,
        debits,
        entries: quotaDecision.entries,
      });
    }
    current.push(spec);
    this.attempts.set(id, current);
    if (options.selection) {
      run.selection = structuredClone(options.selection);
      this.selectionUpdates.push({
        runId: id,
        selection: structuredClone(options.selection),
      });
    }
    await this.addEvent(id, "model.attempt", {
      model: spec,
      attempt,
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
      attempt,
      amountUsd,
      reservationId,
      budgetReservation,
      quotaUnits,
      quotaReservationId,
      quotaReservation,
    };
  }
}

async function request(
  handler: (request: Request) => Promise<Response>,
  method: "GET" | "POST",
  pathname: string,
  body?: unknown,
) {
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
  const store = new QuotaMemoryStore();
  store.clock = now;
  store.seedProject(makeProject());
  const run = makeRun();
  store.seedRun(run);
  const handler = createOrchestratorFetch(
    store as unknown as FactoryStore,
    { FACTORY_GITHUB_TOKEN: "super-secret-token-value" },
    { clock: () => new Date(store.clock) },
  );
  return { store, run, handler };
}

describe("quota block classification", () => {
  test("ignores policy rejections whose model or identifier contains quota", () => {
    const decision = {
      choice: null,
      reasons: ["model provider/quota-fast#low forbidden by policy"],
      rejected: [
        {
          source: "policy",
          reasons: ["model provider/quota-fast#low forbidden by policy"],
        },
      ],
    } as never;
    expect(
      buildQuotaBlock({
        quotas: [],
        decision,
        now,
      }),
    ).toBeNull();
  });

  test("still blocks structured quota rejections", () => {
    const decision = {
      choice: null,
      reasons: [
        "quota exhausted for provider provider-a/model model-a/account acct-1/window hour",
      ],
      rejected: [
        {
          source: "quota",
          spec: "provider-a/model-a#low",
          reasons: [
            "quota exhausted for provider provider-a/model model-a/account acct-1/window hour",
          ],
        },
      ],
    } as never;
    expect(
      buildQuotaBlock({
        quotas: [],
        decision,
        now,
      }),
    ).toMatchObject({ reason: "quota-exhausted" });
  });
});

describe("shared provider quotas API and reservation", () => {
  test("configures, lists and inspects quotas by provider, account, model and window", async () => {
    const { store, handler } = setup();
    const bounds = quotaWindowBounds("hour", store.clock);
    const created = await request(handler, "POST", "/api/quotas", {
      provider: "opencode-go",
      account: "acct-one",
      model: "deepseek-v4.1-flash",
      window: "hour",
      limitUnits: 2,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      provider: "opencode-go",
      account: "acct-one",
      model: "deepseek-v4.1-flash",
      window: "hour",
      limitUnits: 2,
      usedUnits: 0,
      remainingUnits: 2,
      windowStartedAt: bounds.startedAt,
      windowResetsAt: bounds.resetsAt,
    });
    const wildcard = await request(handler, "POST", "/api/quotas", {
      provider: "opencode-go",
      window: "day",
      limitUnits: 5,
    });
    expect(wildcard.status).toBe(201);
    expect(wildcard.body).toMatchObject({
      provider: "opencode-go",
      account: "*",
      model: "*",
      window: "day",
      limitUnits: 5,
    });

    const listed = await request(handler, "GET", "/api/quotas");
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(2);
    const filtered = await request(
      handler,
      "GET",
      "/api/quotas?provider=opencode-go&model=deepseek-v4.1-flash&window=hour",
    );
    expect(filtered.body).toHaveLength(1);
    expect(filtered.body[0].account).toBe("acct-one");

    const detail = await request(
      handler,
      "GET",
      "/api/quotas/opencode-go/acct-one/deepseek-v4.1-flash/hour",
    );
    expect(detail.status).toBe(200);
    expect(detail.body.remainingUnits).toBe(2);
    expect(detail.body.reservations).toEqual([]);
    const notFound = await request(
      handler,
      "GET",
      "/api/quotas/opencode-go/acct-one/missing/hour",
    );
    expect(notFound.status).toBe(404);

    const invalid = await request(handler, "POST", "/api/quotas", {
      provider: "bad provider",
      window: "decade",
      limitUnits: -1,
    });
    expect(invalid.status).toBe(400);
    expect(String(invalid.body.error)).toContain("window");
    const secret = await request(handler, "POST", "/api/quotas", {
      provider: "opencode-go",
      account: "super-secret-token-value",
      window: "hour",
      limitUnits: 1,
    });
    expect(secret.status).toBe(400);
    expect(
      store.events.filter((event) => event.type === "quota.configured"),
    ).toHaveLength(2);
    expect(JSON.stringify(store.events)).not.toContain(
      "super-secret-token-value",
    );
  });

  test("reserves budget and quota in the same attempt transaction and blocks when exhausted", async () => {
    const { store, run, handler } = setup();
    const budget = await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "fixture",
      limitUsd: 1.5,
    });
    expect(budget.status).toBe(201);
    const quota = await request(handler, "POST", "/api/quotas", {
      provider: "opencode-go",
      account: "*",
      model: "*",
      window: "hour",
      limitUnits: 2,
    });
    expect(quota.status).toBe(201);
    const available = [
      "opencode-go/deepseek-v4.1-flash-fast",
      "opencode-go/deepseek-v4.1-flash",
    ];
    const first = await request(handler, "POST", `/api/runs/${run.id}/permit`, {
      runnerId: "runner-1",
      available,
      attempted: [],
    });
    expect(first.status).toBe(200);
    expect(first.body.candidate).toMatchObject({
      provider: "opencode-go",
      model: "deepseek-v4.1-flash-fast",
      effort: "low",
    });
    const spec1 = first.body.selection.choice.spec as string;
    const quotaAfterFirst = await request(
      handler,
      "GET",
      "/api/quotas/opencode-go/*/*/hour",
    );
    expect(quotaAfterFirst.status).toBe(200);
    expect(quotaAfterFirst.body).toMatchObject({
      limitUnits: 2,
      usedUnits: 1,
      remainingUnits: 1,
    });
    expect(quotaAfterFirst.body.reservations).toHaveLength(1);
    expect(quotaAfterFirst.body.reservations[0]).toMatchObject({
      runId: run.id,
      attempt: 1,
      spec: spec1,
      units: 1,
    });
    expect(quotaAfterFirst.body.reservations[0].debits).toHaveLength(1);
    expect(
      quotaAfterFirst.body.reservations[0].debits[0],
    ).toMatchObject({
      provider: "opencode-go",
      account: "*",
      model: "*",
      window: "hour",
      units: 1,
      usedBeforeUnits: 0,
      usedAfterUnits: 1,
    });
    const budgetAfterFirst = await request(
      handler,
      "GET",
      "/api/budgets/project/fixture",
    );
    expect(budgetAfterFirst.body).toMatchObject({
      reservedUsd: 0.5,
      remainingUsd: 1,
    });
    expect(budgetAfterFirst.body.reservations).toHaveLength(1);
    expect(
      store.events.some(
        (event) =>
          event.type === "quota.checked" &&
          event.data.outcome === "allowed" &&
          event.data.matched === 1,
      ),
    ).toBe(true);
    expect(
      store.events.some(
        (event) =>
          event.type === "quota.reserved" &&
          event.data.units === 1 &&
          event.data.spec === spec1,
      ),
    ).toBe(true);

    const second = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available,
        attempted: [spec1],
      },
    );
    expect(second.status).toBe(200);
    expect(second.body.candidate).not.toBeNull();
    expect(
      store.events.filter((event) => event.type === "quota.reserved"),
    ).toHaveLength(2);
    const quotaAfterSecond = await request(
      handler,
      "GET",
      "/api/quotas/opencode-go/*/*/hour",
    );
    expect(quotaAfterSecond.body).toMatchObject({
      usedUnits: 2,
      remainingUnits: 0,
    });
    const belowUsed = await request(handler, "POST", "/api/quotas", {
      provider: "opencode-go",
      account: "*",
      model: "*",
      window: "hour",
      limitUnits: 1,
    });
    expect(belowUsed.status).toBe(409);

    const third = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available,
        attempted: [spec1, second.body.selection.choice.spec],
      },
    );
    expect(third.status).toBe(200);
    expect(third.body.blocked).toBe(true);
    expect(third.body.reason).toBe("quota-exhausted");
    expect(String(third.body.error)).toContain("quota exhausted");
    expect(third.body.selection.choice).toBeNull();
    expect(third.body.quota.entries.length).toBeGreaterThan(0);
    const blockedRun = await store.getRun(run.id);
    expect(blockedRun?.status).toBe("blocked");
    expect(blockedRun?.result?.reason).toBe("quota-exhausted");
    expect(store.attempts.get(run.id)).toHaveLength(2);
    expect(
      store.events.filter((event) => event.type === "model.attempt"),
    ).toHaveLength(2);
    expect(
      store.events.filter((event) => event.type === "quota.reserved"),
    ).toHaveLength(2);
    expect(
      store.events.some(
        (event) =>
          event.type === "quota.blocked" &&
          event.data.reason === "quota-exhausted",
      ),
    ).toBe(true);
    expect(
      store.events.some(
        (event) =>
          event.type === "quota.checked" &&
          event.data.outcome === "exhausted",
      ),
    ).toBe(true);
    const detail = await request(handler, "GET", `/api/runs/${run.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.quotaReservations).toHaveLength(2);
  });

  test("selects an authorized alternative provider when the preferred provider quota is exhausted", async () => {
    const { store, run, handler } = setup();
    store.projects.set(
      "fixture",
      makeProject({
        policy: {
          autonomy: 0,
          allowedModels: [
            "opencode-go/deepseek-v4.1-flash-fast#low",
            "other-provider/model-x#low",
          ],
          maxAttempts: 2,
          maxAttemptCostUsd: 0.5,
        },
      }),
    );
    await request(handler, "POST", "/api/quotas", {
      provider: "opencode-go",
      account: "*",
      model: "*",
      window: "hour",
      limitUnits: 0,
    });
    const permit = await request(handler, "POST", `/api/runs/${run.id}/permit`, {
      runnerId: "runner-1",
      available: [
        "opencode-go/deepseek-v4.1-flash-fast",
        "other-provider/model-x",
      ],
      attempted: [],
    });
    expect(permit.status).toBe(200);
    expect(permit.body.blocked).toBeUndefined();
    expect(permit.body.candidate).toMatchObject({
      provider: "other-provider",
      model: "model-x",
      effort: "low",
    });
    const rejected = permit.body.selection.rejected as Array<{
      provider: string;
      reasons: string[];
    }>;
    expect(
      rejected.some(
        (entry) =>
          entry.provider === "opencode-go" &&
          entry.reasons.some((reason) => reason.includes("quota exhausted")),
      ),
    ).toBe(true);
    expect(
      store.events.filter((event) => event.type === "quota.reserved"),
    ).toHaveLength(0);
    const quota = await request(
      handler,
      "GET",
      "/api/quotas/opencode-go/*/*/hour",
    );
    expect(quota.body.usedUnits).toBe(0);
    const blockedRun = await store.getRun(run.id);
    expect(blockedRun?.status).toBe("running");
    expect(store.attempts.get(run.id)).toEqual(["other-provider/model-x#low"]);
  });

  test("blocks at permit confirmation when all allowed models are exhausted without spending", async () => {
    const { store, run, handler } = setup();
    await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "fixture",
      limitUsd: 1,
    });
    await request(handler, "POST", "/api/quotas", {
      provider: "opencode-go",
      account: "*",
      model: "*",
      window: "hour",
      limitUnits: 0,
    });
    const confirmation = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      { runnerId: "runner-1", confirm: true },
    );
    expect(confirmation.status).toBe(200);
    expect(confirmation.body.blocked).toBe(true);
    expect(confirmation.body.reason).toBe("quota-exhausted");
    expect(String(confirmation.body.error)).toContain("quota exhausted");
    expect(confirmation.body.quota.entries.length).toBeGreaterThan(0);
    expect(store.attempts.get(run.id)).toBeUndefined();
    const blockedRun = await store.getRun(run.id);
    expect(blockedRun?.status).toBe("blocked");
    expect(blockedRun?.result?.reason).toBe("quota-exhausted");
    expect(
      store.events.filter((event) => event.type === "model.attempt"),
    ).toHaveLength(0);
    expect(
      store.events.some(
        (event) =>
          event.type === "quota.blocked" &&
          event.data.reason === "quota-exhausted",
      ),
    ).toBe(true);
    expect(
      store.events.some(
        (event) =>
          event.type === "quota.checked" &&
          event.data.outcome === "exhausted",
      ),
    ).toBe(true);
    const budget = await request(
      handler,
      "GET",
      "/api/budgets/project/fixture",
    );
    expect(budget.body.reservedUsd).toBe(0);
    expect(budget.body.reservations).toEqual([]);
    const quota = await request(
      handler,
      "GET",
      "/api/quotas/opencode-go/*/*/hour",
    );
    expect(quota.body.usedUnits).toBe(0);
    expect(quota.body.reservations).toEqual([]);
  });

  test("does not debit quota when the transactional budget reservation rejects", async () => {
    const { store, run, handler } = setup();
    await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "fixture",
      limitUsd: 0.3,
    });
    await request(handler, "POST", "/api/quotas", {
      provider: "opencode-go",
      account: "*",
      model: "*",
      window: "hour",
      limitUnits: 5,
    });
    const permit = await request(handler, "POST", `/api/runs/${run.id}/permit`, {
      runnerId: "runner-1",
      available: ["opencode-go/deepseek-v4.1-flash-fast"],
      attempted: [],
    });
    expect(permit.status).toBe(200);
    expect(permit.body.blocked).toBe(true);
    expect(permit.body.reason).toBe("budget-insufficient");
    expect(store.attempts.get(run.id)).toBeUndefined();
    const quota = await request(
      handler,
      "GET",
      "/api/quotas/opencode-go/*/*/hour",
    );
    expect(quota.body.usedUnits).toBe(0);
    expect(quota.body.remainingUnits).toBe(5);
    expect(quota.body.reservations).toEqual([]);
    expect(
      store.events.filter((event) => event.type === "quota.reserved"),
    ).toHaveLength(0);
    const budget = await request(
      handler,
      "GET",
      "/api/budgets/project/fixture",
    );
    expect(budget.body.reservedUsd).toBe(0);
    expect(budget.body.reservations).toEqual([]);
  });

  test("never leaks secrets into quota audit events", async () => {
    const { store, handler } = setup();
    const secret = "quota-prompt-secret-456";
    const run = makeRun({ prompt: `read\n\n${secret}` });
    store.seedRun(run);
    await request(handler, "POST", "/api/quotas", {
      provider: "opencode-go",
      account: "*",
      model: "*",
      window: "hour",
      limitUnits: 1,
    });
    const available = ["opencode-go/deepseek-v4.1-flash-fast"];
    const first = await request(handler, "POST", `/api/runs/${run.id}/permit`, {
      runnerId: "runner-1",
      available,
      attempted: [],
    });
    expect(first.status).toBe(200);
    const second = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available,
        attempted: [first.body.selection.choice.spec],
      },
    );
    expect(second.body.blocked).toBe(true);
    expect(JSON.stringify(store.events)).not.toContain(secret);
  });
});
