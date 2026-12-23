import { describe, expect, test } from "bun:test";
import {
  budgetRemainingUsd,
  classifyTicket,
  evaluateAttemptBudgetReservation,
  roundBudgetUsd,
  type AttemptBudgetDecision,
  type BudgetScope,
  type CapacityReservation,
  type RunnerOffer,
} from "@software-factory/core";
import {
  StoreError,
  type BudgetRecord,
  type BudgetReservationRecord,
  type FactoryStore,
  type MissionRecord,
  type ProjectRecord,
  type RunRecord,
} from "@software-factory/store";
import { buildBudgetBlock } from "./budgets";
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
      allowedModels: ["opencode-go/deepseek-v4.1-flash#low"],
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
    ticketRef: "TICKET-78",
    prompt: "Ajuste simples de redação",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.5 },
    modelTier: "economy",
    classification: classifyTicket({
      title: "TICKET-78",
      body: "Ajuste simples de redação",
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

function budgetKey(scope: string, scopeId: string): string {
  return `${scope}:${scopeId}`;
}

class BudgetMemoryStore {
  projects = new Map<string, ProjectRecord>();
  missions = new Map<string, MissionRecord>();
  runs = new Map<string, RunRecord>();
  budgets = new Map<string, BudgetRecord>();
  reservations: BudgetReservationRecord[] = [];
  attempts = new Map<string, string[]>();
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
    createdAt: string;
  }> = [];
  selectionUpdates: Array<{
    runId: string;
    selection: Record<string, unknown>;
  }> = [];
  private keys = new Set<string>();

  seedProject(project: ProjectRecord): void {
    this.projects.set(project.id, structuredClone(project));
  }

  seedMission(mission: MissionRecord): void {
    this.missions.set(mission.id, structuredClone(mission));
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

  async getMission(id: string): Promise<MissionRecord | null> {
    const value = this.missions.get(id);
    return value ? structuredClone(value) : null;
  }

  async listMissions(
    options: { projectId?: string } = {},
  ): Promise<MissionRecord[]> {
    return [...this.missions.values()]
      .filter(
        (mission) =>
          !options.projectId || mission.projectId === options.projectId,
      )
      .map((mission) => structuredClone(mission));
  }

  async upsertBudget(input: {
    scope: BudgetScope;
    scopeId: string;
    limitUsd: number;
  }): Promise<BudgetRecord> {
    let projectId: string | null = null;
    if (input.scope === "run") {
      projectId = this.runs.get(input.scopeId)?.projectId ?? null;
    } else if (input.scope === "project") {
      projectId = this.projects.has(input.scopeId) ? input.scopeId : null;
    } else {
      projectId = this.missions.get(input.scopeId)?.projectId ?? null;
    }
    if (!projectId) {
      throw new StoreError("budget-scope-not-found", "budget scope not found");
    }
    const existing = this.budgets.get(budgetKey(input.scope, input.scopeId));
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
      remainingUsd: budgetRemainingUsd({
        limitUsd,
        reservedUsd: existing?.reservedUsd ?? 0,
      }),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.budgets.set(budgetKey(input.scope, input.scopeId), record);
    await this.addEvent(
      input.scope === "run" ? input.scopeId : null,
      "budget.configured",
      {
        scope: record.scope,
        scopeId: record.scopeId,
        projectId: record.projectId,
        limitUsd: record.limitUsd,
        previousLimitUsd: existing?.limitUsd ?? null,
        reservedUsd: record.reservedUsd,
      },
    );
    return structuredClone(record);
  }

  async getBudget(
    scope: BudgetScope,
    scopeId: string,
  ): Promise<BudgetRecord | null> {
    const value = this.budgets.get(budgetKey(scope, scopeId));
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
      .sort((left, right) =>
        `${left.scope}:${left.scopeId}`.localeCompare(
          `${right.scope}:${right.scopeId}`,
        ),
      )
      .map((budget) => structuredClone(budget));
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
        this.budgets.get(budgetKey(scope, scopeId)),
      )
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
          (!options.missionId ||
            reservation.missionId === options.missionId) &&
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

  async getRun(id: string): Promise<RunRecord | null> {
    const value = this.runs.get(id);
    return value ? structuredClone(value) : null;
  }

  async listRuns(): Promise<RunRecord[]> {
    return [...this.runs.values()].map((run) => structuredClone(run));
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
    if (["succeeded", "failed", "blocked", "cancelled", "expired"].includes(status))
      run.finishedAt = now;
    this.events.push({
      runId,
      type: `run.${status}`,
      data: {
        runnerId: options.runnerId,
        error: options.error,
        result: options.result ?? null,
      },
      createdAt: now,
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
    });
    let amountUsd = 0;
    let reservationId: string | null = null;
    if (budgets.length > 0) {
      const decisionValue = options.selection?.decision as
        | { choice?: { estimate?: { costUsd?: unknown } } | null }
        | undefined;
      const estimate = decisionValue?.choice?.estimate?.costUsd;
      const decision: AttemptBudgetDecision =
        evaluateAttemptBudgetReservation({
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
          budgetKey(scope.scope, scope.scopeId),
        )!;
        const before = stored.remainingUsd;
        stored.reservedUsd = roundBudgetUsd(
          stored.reservedUsd + decision.amountUsd,
        );
        stored.remainingUsd = budgetRemainingUsd(stored);
        stored.updatedAt = now;
        return {
          scope: scope.scope,
          scopeId: scope.scopeId,
          amountUsd: decision.amountUsd,
          remainingBeforeUsd: before,
          remainingAfterUsd: stored.remainingUsd,
        };
      });
      const reservation: BudgetReservationRecord = {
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
      };
      this.reservations.push(reservation);
      await this.addEvent(id, "budget.reserved", {
        runId: id,
        projectId: run.projectId,
        ...(run.missionId ? { missionId: run.missionId } : {}),
        reservationId,
        attempt: reservation.attempt,
        runnerId: runner,
        spec,
        amountUsd,
        remainingUsd: decision.remainingUsd,
        scopes: decision.scopes,
        debits,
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

  async getEvents(runId: string) {
    return this.events
      .filter((event) => event.runId === runId)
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
  const store = new BudgetMemoryStore();
  store.seedProject(makeProject());
  store.seedMission({
    id: "mission-alpha",
    projectId: "fixture",
    name: "Mission Alpha",
    scope: { ticketRef: "TICKET-78" },
    createdAt: now,
  });
  const run = makeRun({ missionId: "mission-alpha" });
  store.seedRun(run);
  const handler = createOrchestratorFetch(
    store as unknown as FactoryStore,
    {},
    { clock: () => new Date(now) },
  );
  return { store, run, handler };
}

describe("budget block classification", () => {
  test("ignores policy rejections whose model or identifier contains budget", () => {
    const decision = {
      choice: null,
      reasons: ["model provider/budget-fast#low forbidden by policy"],
      rejected: [
        {
          source: "policy",
          reasons: ["model provider/budget-fast#low forbidden by policy"],
        },
      ],
    } as never;
    expect(
      buildBudgetBlock({
        budgets: [
          {
            scope: "project",
            scopeId: "fixture",
            projectId: "fixture",
            limitUsd: 1,
            reservedUsd: 0,
            remainingUsd: 1,
            createdAt: now,
            updatedAt: now,
          },
        ],
        decision,
      }),
    ).toBeNull();
  });

  test("still blocks structured cost rejections that exceed the remaining budget", () => {
    const decision = {
      choice: null,
      reasons: ["estimated cost $0.4 exceeds remaining budget $0.2"],
      rejected: [
        {
          source: "cost",
          reasons: ["estimated cost $0.4 exceeds remaining budget $0.2"],
        },
      ],
    } as never;
    expect(
      buildBudgetBlock({
        budgets: [
          {
            scope: "project",
            scopeId: "fixture",
            projectId: "fixture",
            limitUsd: 0.2,
            reservedUsd: 0,
            remainingUsd: 0.2,
            createdAt: now,
            updatedAt: now,
          },
        ],
        decision,
      }),
    ).toMatchObject({ reason: "budget-insufficient" });
  });
});

describe("orchestrator budgets API and reservation", () => {
  test("configures and inspects budgets per Run, project and Mission", async () => {
    const { store, run, handler } = setup();
    for (const [scope, scopeId, limitUsd] of [
      ["run", run.id, 1],
      ["project", "fixture", 0.75],
      ["mission", "mission-alpha", 5],
    ] as const) {
      const created = await request(handler, "POST", "/api/budgets", {
        scope,
        scopeId,
        limitUsd,
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        scope,
        scopeId,
        projectId: "fixture",
        limitUsd,
        reservedUsd: 0,
        remainingUsd: limitUsd,
      });
    }
    const applicable = await request(
      handler,
      "GET",
      `/api/budgets?runId=${run.id}`,
    );
    expect(applicable.status).toBe(200);
    expect(
      applicable.body.map((entry: BudgetRecord) => [
        entry.scope,
        entry.scopeId,
      ]),
    ).toEqual([
      ["run", run.id],
      ["project", "fixture"],
      ["mission", "mission-alpha"],
    ]);
    const projectList = await request(
      handler,
      "GET",
      "/api/budgets?projectId=fixture",
    );
    expect(projectList.body).toHaveLength(3);
    const detail = await request(
      handler,
      "GET",
      "/api/budgets/project/fixture",
    );
    expect(detail.status).toBe(200);
    expect(detail.body.reservations).toEqual([]);
    expect(detail.body.remainingUsd).toBe(0.75);
    expect(
      store.events.filter((event) => event.type === "budget.configured"),
    ).toHaveLength(3);

    const invalid = await request(handler, "POST", "/api/budgets", {
      scope: "runner",
      scopeId: "bad",
      limitUsd: -1,
    });
    expect(invalid.status).toBe(400);
    expect(String(invalid.body.error)).toContain("scope");
    const missing = await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "unknown",
      limitUsd: 1,
    });
    expect(missing.status).toBe(404);
    const notFound = await request(
      handler,
      "GET",
      "/api/budgets/run/missing",
    );
    expect(notFound.status).toBe(404);
  });

  test("reserves budget before the attempt and blocks the run when exhausted", async () => {
    const { store, run, handler } = setup();
    await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "fixture",
      limitUsd: 0.5,
    });
    const available = ["opencode-go/deepseek-v4.1-flash"];
    const first = await request(handler, "POST", `/api/runs/${run.id}/permit`, {
      runnerId: "runner-1",
      available,
      attempted: [],
    });
    expect(first.status).toBe(200);
    expect(first.body.candidate).toMatchObject({
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      effort: "low",
    });
    expect(store.attempts.get(run.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash#low",
    ]);
    const budget = await request(handler, "GET", "/api/budgets/project/fixture");
    expect(budget.body).toMatchObject({
      limitUsd: 0.5,
      reservedUsd: 0.5,
      remainingUsd: 0,
    });
    expect(budget.body.reservations).toHaveLength(1);
    expect(budget.body.reservations[0]).toMatchObject({
      runId: run.id,
      attempt: 1,
      spec: "opencode-go/deepseek-v4.1-flash#low",
      amountUsd: 0.5,
    });
    expect(
      store.events.some(
        (event) =>
          event.type === "budget.checked" &&
          event.data.outcome === "allowed",
      ),
    ).toBe(true);
    expect(
      store.events.some(
        (event) =>
          event.type === "budget.reserved" &&
          event.data.amountUsd === 0.5,
      ),
    ).toBe(true);

    const detailAfterFirst = await request(
      handler,
      "GET",
      `/api/runs/${run.id}`,
    );
    expect(detailAfterFirst.status).toBe(200);
    expect(detailAfterFirst.body.budgets).toHaveLength(1);
    expect(detailAfterFirst.body.budgetReservations).toHaveLength(1);

    const second = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available,
        attempted: ["opencode-go/deepseek-v4.1-flash#low"],
      },
    );
    expect(second.status).toBe(200);
    expect(second.body.blocked).toBe(true);
    expect(second.body.reason).toBe("budget-exhausted");
    expect(second.body.error).toContain("budget exhausted");
    expect(second.body.budget.scopes[0]).toMatchObject({
      scope: "project",
      scopeId: "fixture",
      limitUsd: 0.5,
      reservedUsd: 0.5,
      remainingUsd: 0,
    });
    expect(second.body.selection.choice).toBeNull();
    expect(second.body.selection.reasons.join(" ")).toContain(
      "budget exhausted",
    );
    const blockedRun = await store.getRun(run.id);
    expect(blockedRun?.status).toBe("blocked");
    expect(blockedRun?.error).toContain("budget exhausted");
    expect(blockedRun?.result?.reason).toBe("budget-exhausted");
    expect(store.attempts.get(run.id)).toHaveLength(1);
    expect(
      store.events.filter((event) => event.type === "model.attempt"),
    ).toHaveLength(1);
    expect(
      store.events.some(
        (event) =>
          event.type === "budget.blocked" &&
          event.data.reason === "budget-exhausted",
      ),
    ).toBe(true);
    expect(
      store.events.some(
        (event) =>
          event.type === "budget.checked" &&
          event.data.outcome === "exhausted",
      ),
    ).toBe(true);
  });

  test("blocks when the transactional reservation finds insufficient budget", async () => {
    const { store, run, handler } = setup();
    await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "fixture",
      limitUsd: 0.3,
    });
    const permit = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available: ["opencode-go/deepseek-v4.1-flash"],
        attempted: [],
      },
    );
    expect(permit.status).toBe(200);
    expect(permit.body.blocked).toBe(true);
    expect(permit.body.reason).toBe("budget-insufficient");
    expect(permit.body.budget.amountUsd).toBe(0.5);
    expect(permit.body.budget.remainingUsd).toBe(0.3);
    expect(permit.body.selection.choice).not.toBeNull();
    expect(store.attempts.get(run.id)).toBeUndefined();
    const blockedRun = await store.getRun(run.id);
    expect(blockedRun?.status).toBe("blocked");
    expect(blockedRun?.result?.reason).toBe("budget-insufficient");
    expect(
      store.events.some(
        (event) =>
          event.type === "budget.checked" &&
          event.data.outcome === "insufficient",
      ),
    ).toBe(true);
    expect(
      store.events.some(
        (event) =>
          event.type === "budget.blocked" &&
          event.data.reason === "budget-insufficient",
      ),
    ).toBe(true);
    const budget = await request(handler, "GET", "/api/budgets/project/fixture");
    expect(budget.body.reservedUsd).toBe(0);
    expect(budget.body.reservations).toEqual([]);
  });

  test("blocks an already exhausted run at permit confirmation without spending", async () => {
    const { store, run, handler } = setup();
    await request(handler, "POST", "/api/budgets", {
      scope: "run",
      scopeId: run.id,
      limitUsd: 0,
    });
    const confirmation = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      { runnerId: "runner-1", confirm: true },
    );
    expect(confirmation.status).toBe(200);
    expect(confirmation.body.blocked).toBe(true);
    expect(confirmation.body.reason).toBe("budget-exhausted");
    expect(store.attempts.get(run.id)).toBeUndefined();
    const blockedRun = await store.getRun(run.id);
    expect(blockedRun?.status).toBe("blocked");
    expect(blockedRun?.result?.reason).toBe("budget-exhausted");
    expect(
      store.events.some(
        (event) =>
          event.type === "budget.blocked" &&
          event.data.reason === "budget-exhausted",
      ),
    ).toBe(true);
    expect(
      store.events.some((event) => event.type === "model.attempt"),
    ).toBe(false);
  });
});
