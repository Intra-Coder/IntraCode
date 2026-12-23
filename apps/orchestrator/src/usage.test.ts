import { describe, expect, test } from "bun:test";
import {
  budgetRemainingUsd,
  classifyTicket,
  evaluateAttemptBudgetReconciliation,
  roundBudgetUsd,
  type AttemptBudgetReconciliation,
  type AttemptUsageReport,
  type AttemptUsageSample,
  type AttemptUsageTokens,
  type BudgetScope,
  type CapacityReservation,
  type RunnerOffer,
  type SelectionDecision,
  type SelectionEstimate,
} from "@software-factory/core";
import {
  StoreError,
  type AttemptUsageRecord,
  type BudgetRecord,
  type BudgetReservationRecord,
  type FactoryStore,
  type MissionRecord,
  type ProjectRecord,
  type RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const now = "2026-12-18T18:00:00.000Z";
const models = [
  "opencode-go/deepseek-v4.1-flash-fast",
  "opencode-go/deepseek-v4.1-flash",
];

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/tmp/repo",
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`, `${models[1]}#low`],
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
    ticketRef: "TICKET-82",
    prompt: "Ajuste simples de redação com segredo token-secret-12345",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.5 },
    modelTier: "economy",
    classification: classifyTicket({
      title: "TICKET-82",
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

function usageTokens(
  input: number,
  output: number,
  reasoning = 0,
  cacheRead = 0,
  cacheWrite = 0,
): AttemptUsageTokens {
  return {
    input,
    output,
    reasoning,
    cacheRead,
    cacheWrite,
    total: input + output + reasoning + cacheRead + cacheWrite,
  };
}

function usageRecord(
  overrides: Partial<AttemptUsageRecord> = {},
): AttemptUsageRecord {
  const spec = overrides.spec ?? `${models[0]}#low`;
  const base = spec.split("#")[0]!;
  const [provider, model] = base.split("/");
  const effort = (spec.split("#")[1] ?? "low") as "low" | "medium" | "high";
  return {
    id: crypto.randomUUID(),
    runId: "history-run-1",
    projectId: "fixture",
    missionId: null,
    task: "explore",
    attempt: 1,
    runnerId: "runner-1",
    harness: "opencode",
    provider: provider ?? "opencode-go",
    model: model ?? "deepseek-v4.1-flash",
    effort,
    spec,
    tokens: usageTokens(100, 20),
    costUsd: 0.03,
    durationMs: 100,
    outcome: "succeeded",
    failureCause: null,
    reportedAt: now,
    createdAt: now,
    ...overrides,
  };
}

class UsageMemoryStore {
  projects = new Map<string, ProjectRecord>();
  missions = new Map<string, MissionRecord>();
  runs = new Map<string, RunRecord>();
  budgets = new Map<string, BudgetRecord>();
  reservations: BudgetReservationRecord[] = [];
  attempts = new Map<string, string[]>();
  usage: AttemptUsageRecord[] = [];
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

  seedAttempts(runId: string, specs: string[]): void {
    this.attempts.set(runId, [...specs]);
  }

  seedUsage(record: AttemptUsageRecord): void {
    this.usage.push(structuredClone(record));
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

  async getRun(id: string): Promise<RunRecord | null> {
    const value = this.runs.get(id);
    return value ? structuredClone(value) : null;
  }

  async listRuns(): Promise<RunRecord[]> {
    return [...this.runs.values()].map((value) => structuredClone(value));
  }

  async listAttemptUsage(options: {
    runId?: string;
    projectId?: string;
    missionId?: string;
    task?: string;
    spec?: string;
    limit?: number;
  } = {}): Promise<AttemptUsageRecord[]> {
    return this.usage
      .filter(
        (record) =>
          (!options.runId || record.runId === options.runId) &&
          (!options.projectId || record.projectId === options.projectId) &&
          (!options.missionId || record.missionId === options.missionId) &&
          (!options.task || record.task === options.task) &&
          (!options.spec || record.spec === options.spec),
      )
      .sort(
        (left, right) =>
          left.reportedAt.localeCompare(right.reportedAt) ||
          left.runId.localeCompare(right.runId) ||
          left.attempt - right.attempt,
      )
      .slice(0, options.limit ?? 1000)
      .map((record) => structuredClone(record));
  }

  async recordAttemptUsage(input: {
    runId: string;
    runnerId: string;
    fencingToken: number;
    report: AttemptUsageReport;
  }) {
    const run = this.runs.get(input.runId);
    if (
      !run ||
      run.assignedRunner !== input.runnerId ||
      run.fencingToken !== input.fencingToken ||
      !["assigned", "running"].includes(run.status)
    ) {
      return { status: "rejected" as const, reason: "inactive" as const };
    }
    const attempts = this.attempts.get(input.runId) ?? [];
    const attemptSpec = attempts[input.report.attempt - 1];
    if (!attemptSpec) {
      return { status: "rejected" as const, reason: "attempt-mismatch" as const };
    }
    if (attemptSpec !== input.report.spec) {
      return { status: "rejected" as const, reason: "spec-mismatch" as const };
    }
    const existing = this.usage.find(
      (record) =>
        record.runId === input.runId &&
        record.attempt === input.report.attempt,
    );
    if (existing) {
      return {
        status: "duplicate" as const,
        usage: structuredClone(existing),
        budgetReservation: null,
        reconciliation: null,
      };
    }
    const report = input.report;
    const record: AttemptUsageRecord = {
      id: crypto.randomUUID(),
      runId: input.runId,
      projectId: run.projectId,
      missionId: run.missionId ?? null,
      task: run.task,
      attempt: report.attempt,
      runnerId: input.runnerId,
      harness: report.harness,
      provider: report.provider,
      model: report.model,
      effort: report.effort,
      spec: report.spec,
      tokens: { ...report.tokens },
      costUsd: report.costUsd,
      durationMs: report.durationMs,
      outcome: report.outcome,
      failureCause: report.failureCause,
      reportedAt: report.reportedAt,
      createdAt: now,
    };
    this.usage.push(record);
    let budgetReservation: BudgetReservationRecord | null = null;
    let reconciliation: AttemptBudgetReconciliation | null = null;
    const reservation = this.reservations.find(
      (entry) =>
        entry.runId === input.runId && entry.attempt === report.attempt,
    );
    if (reservation && reservation.reconciliationStatus !== "reconciled" && reservation.reconciliationStatus !== "capped") {
      const scopes = reservation.scopes
        .map((debit) => this.budgets.get(`${debit.scope}:${debit.scopeId}`))
        .filter((budget): budget is BudgetRecord => Boolean(budget));
      reconciliation = evaluateAttemptBudgetReconciliation({
        reservationAmountUsd: reservation.amountUsd,
        actualCostUsd: report.costUsd,
        outcome: report.outcome,
        failureCause: report.failureCause,
        scopes: scopes.map((budget) => ({
          scope: budget.scope,
          scopeId: budget.scopeId,
          limitUsd: budget.limitUsd,
          reservedUsd: budget.reservedUsd,
        })),
      });
      if (reconciliation.reconciled) {
        for (const scope of reconciliation.scopes) {
          const budget = this.budgets.get(`${scope.scope}:${scope.scopeId}`)!;
          budget.reservedUsd = scope.reservedAfterUsd;
          budget.remainingUsd = budgetRemainingUsd(budget);
          budget.updatedAt = now;
        }
        reservation.actualCostUsd = reconciliation.actualCostUsd;
        reservation.settledUsd = reconciliation.settledUsd;
        reservation.cappedUsd = reconciliation.cappedUsd;
        reservation.reconciliationStatus =
          reconciliation.reason === "capped" ? "capped" : "reconciled";
        reservation.reconciledAt = now;
        budgetReservation = structuredClone(reservation);
        await this.addEvent(input.runId, "budget.reconciled", {
          runId: input.runId,
          projectId: record.projectId,
          ...(record.missionId ? { missionId: record.missionId } : {}),
          reservationId: reservation.id,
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
        });
      }
    }
    await this.addEvent(input.runId, "usage.recorded", {
      usageId: record.id,
      runId: record.runId,
      projectId: record.projectId,
      ...(record.missionId ? { missionId: record.missionId } : {}),
      task: record.task,
      attempt: record.attempt,
      runnerId: record.runnerId,
      spec: record.spec,
      harness: record.harness,
      provider: record.provider,
      model: record.model,
      effort: record.effort,
      tokens: record.tokens,
      costUsd: record.costUsd,
      durationMs: record.durationMs,
      outcome: record.outcome,
      failureCause: record.failureCause,
      reportedAt: record.reportedAt,
      ...(budgetReservation
        ? {
            budgetReservationId: budgetReservation.id,
            reconciliationStatus: budgetReservation.reconciliationStatus,
          }
        : {}),
    });
    return {
      status: "recorded" as const,
      usage: structuredClone(record),
      budgetReservation,
      reconciliation,
    };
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
    const limitUsd = roundBudgetUsd(input.limitUsd);
    const record: BudgetRecord = {
      scope: input.scope,
      scopeId: input.scopeId,
      projectId,
      limitUsd,
      reservedUsd: 0,
      remainingUsd: limitUsd,
      createdAt: now,
      updatedAt: now,
    };
    this.budgets.set(`${input.scope}:${input.scopeId}`, record);
    return structuredClone(record);
  }

  async getBudget(
    scope: BudgetScope,
    scopeId: string,
  ): Promise<BudgetRecord | null> {
    const value = this.budgets.get(`${scope}:${scopeId}`);
    return value ? structuredClone(value) : null;
  }

  async listBudgets(options: {
    projectId?: string;
    scope?: BudgetScope;
    scopeId?: string;
  } = {}): Promise<BudgetRecord[]> {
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
  }): Promise<BudgetRecord[]> {
    const wanted: Array<[BudgetScope, string]> = [
      ["run", input.runId],
      ["project", input.projectId],
      ...(input.missionId
        ? ([["mission", input.missionId]] as Array<[BudgetScope, string]>)
        : []),
    ];
    return wanted
      .map(([scope, scopeId]) => this.budgets.get(`${scope}:${scopeId}`))
      .filter((budget): budget is BudgetRecord => Boolean(budget))
      .map((budget) => structuredClone(budget));
  }

  async listBudgetReservations(options: {
    runId?: string;
    projectId?: string;
    missionId?: string;
    scope?: BudgetScope;
    scopeId?: string;
  } = {}): Promise<BudgetReservationRecord[]> {
    return this.reservations
      .filter(
        (reservation) =>
          (!options.runId || reservation.runId === options.runId) &&
          (!options.projectId || reservation.projectId === options.projectId) &&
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
    });
    let amountUsd = 0;
    let reservationId: string | null = null;
    if (budgets.length > 0) {
      const decisionValue = options.selection?.decision as
        | { choice?: { estimate?: Record<string, unknown> } | null }
        | undefined;
      const selectionEstimate =
        decisionValue?.choice?.estimate &&
        typeof decisionValue.choice.estimate === "object"
          ? (structuredClone(
              decisionValue.choice.estimate,
            ) as unknown as SelectionEstimate)
          : null;
      const estimate = decisionValue?.choice?.estimate?.costUsd;
      const estimated =
        typeof estimate === "number" && Number.isFinite(estimate) && estimate >= 0
          ? roundBudgetUsd(estimate)
          : typeof policy.maxAttemptCostUsd === "number"
            ? roundBudgetUsd(policy.maxAttemptCostUsd)
            : roundBudgetUsd(
                Math.min(...budgets.map((entry) => entry.remainingUsd)),
              );
      const remaining = Math.min(...budgets.map((entry) => entry.remainingUsd));
      const exhausted = budgets.some((entry) => entry.remainingUsd <= 0);
      const allowed = !exhausted && remaining + 1e-9 >= estimated;
      const reason = exhausted ? "exhausted" : "insufficient";
      await this.addEvent(id, "budget.checked", {
        runId: id,
        projectId: run.projectId,
        attempt: current.length + 1,
        spec,
        amountUsd: estimated,
        remainingUsd: remaining,
        outcome: allowed ? "allowed" : reason,
        ...(selectionEstimate ? { estimate: selectionEstimate } : {}),
      });
      if (!allowed) {
        return {
          status: "rejected" as const,
          reason: "budget" as const,
          budget: {
            allowed: false,
            reason,
            amountUsd: estimated,
            remainingUsd: remaining,
            scopes: budgets.map((entry) => ({
              scope: entry.scope,
              scopeId: entry.scopeId,
              limitUsd: entry.limitUsd,
              reservedUsd: entry.reservedUsd,
              remainingUsd: entry.remainingUsd,
              sufficient: false,
            })),
            message: `${reason} budget`,
            ...(selectionEstimate ? { estimate: selectionEstimate } : {}),
          },
        };
      }
      amountUsd = estimated;
      reservationId = crypto.randomUUID();
      const debits = budgets.map((entry) => {
        const stored = this.budgets.get(`${entry.scope}:${entry.scopeId}`)!;
        const before = stored.remainingUsd;
        stored.reservedUsd = roundBudgetUsd(stored.reservedUsd + amountUsd);
        stored.remainingUsd = budgetRemainingUsd(stored);
        stored.updatedAt = now;
        return {
          scope: entry.scope,
          scopeId: entry.scopeId,
          amountUsd,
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
        actualCostUsd: null,
        settledUsd: null,
        cappedUsd: 0,
        reconciliationStatus: "reserved",
        reconciledAt: null,
        estimate: selectionEstimate,
      });
      await this.addEvent(id, "budget.reserved", {
        runId: id,
        projectId: run.projectId,
        ...(run.missionId ? { missionId: run.missionId } : {}),
        reservationId,
        attempt: current.length + 1,
        runnerId: runner,
        spec,
        amountUsd,
        scopes: debits,
        ...(selectionEstimate ? { estimate: selectionEstimate } : {}),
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

  async listRunners() {
    return [];
  }

  async getStatusSummary() {
    return {
      runners: [],
      projects: await this.listProjects(),
      runsByStatus: {},
      capacityReservations: [],
      recentRuns: await this.listRuns(),
      offers: [],
      recentTriggers: [],
      triggerEvents: [],
      failureMetrics: {
        total: 0,
        environmentFailures: 0,
        functionalRegressions: 0,
        byCategory: {},
      },
      generatedAt: now,
    };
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

function setup(options: { withBudget?: number } = {}) {
  const store = new UsageMemoryStore();
  store.seedProject(makeProject());
  store.seedMission({
    id: "mission-alpha",
    projectId: "fixture",
    name: "Mission Alpha",
    scope: { ticketRef: "TICKET-82" },
    createdAt: now,
  });
  const run = makeRun({ missionId: "mission-alpha" });
  store.seedRun(run);
  const handler = createOrchestratorFetch(
    store as unknown as FactoryStore,
    {
      FACTORY_GITHUB_TOKEN: "token-secret-12345",
    },
    { clock: () => new Date(now) },
  );
  return { store, run, handler, options };
}

describe("orchestrator usage reporting and aggregates", () => {
  test("records sanitized attempt usage associated with attempt, run, project and mission", async () => {
    const { store, run, handler } = setup();
    store.seedAttempts(run.id, [`${models[0]}#low`]);
    const report = {
      attempt: 1,
      spec: `${models[0]}#low`,
      harness: "opencode",
      provider: "opencode-go",
      model: models[0].split("/")[1],
      effort: "low",
      tokens: { input: 100, output: 20, reasoning: 5, cacheRead: 10, cacheWrite: 2 },
      costUsd: 0.031235,
      durationMs: 1234.5,
      outcome: "succeeded",
      reportedAt: "2026-12-18T18:10:00.000Z",
    };
    const envelopeExtra = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/usage`,
      {
        runnerId: "runner-1",
        fencingToken: 2,
        usage: report,
        prompt: "hidden prompt",
      },
    );
    expect(envelopeExtra.status).toBe(400);
    expect(store.usage).toHaveLength(0);
    const recorded = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/usage`,
      { runnerId: "runner-1", fencingToken: 2, usage: report },
    );
    expect(recorded.status).toBe(201);
    expect(recorded.body.status).toBe("recorded");
    expect(recorded.body.usage).toMatchObject({
      runId: run.id,
      projectId: "fixture",
      missionId: "mission-alpha",
      task: "explore",
      attempt: 1,
      spec: `${models[0]}#low`,
      costUsd: 0.031235,
      durationMs: 1234.5,
      outcome: "succeeded",
      tokens: {
        input: 100,
        output: 20,
        reasoning: 5,
        cacheRead: 10,
        cacheWrite: 2,
        total: 137,
      },
    });
    expect(recorded.body.summary).toMatchObject({
      attempts: 1,
      succeeded: 1,
      costUsd: 0.031235,
      durationMs: 1234.5,
      tokens: {
        input: 100,
        output: 20,
        reasoning: 5,
        cacheRead: 10,
        cacheWrite: 2,
        total: 137,
      },
    });

    const duplicate = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/usage`,
      { runnerId: "runner-1", fencingToken: 2, usage: report },
    );
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.status).toBe("duplicate");
    expect(store.usage).toHaveLength(1);

    const extra = await request(handler, "POST", `/api/runs/${run.id}/usage`, {
      runnerId: "runner-1",
      fencingToken: 2,
      usage: { ...report, reasoning: "private chain of thought" },
    });
    expect(extra.status).toBe(400);
    expect(String(extra.body.error)).toContain("reasoning");
    const secret = await request(handler, "POST", `/api/runs/${run.id}/usage`, {
      runnerId: "runner-1",
      fencingToken: 2,
      usage: {
        ...report,
        provider: "opencode-go",
        model: "sk-abcdefghijklmnopqrstuvwxyz",
        spec: `opencode-go/sk-abcdefghijklmnopqrstuvwxyz#low`,
      },
    });
    expect(secret.status).toBe(400);
    expect(String(secret.body.error)).toContain("secret");
    expect(store.usage).toHaveLength(1);

    const detail = await request(handler, "GET", `/api/runs/${run.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.usage).toHaveLength(1);
    expect(detail.body.usage[0].attempt).toBe(1);
    expect(detail.body.usageSummary).toMatchObject({
      attempts: 1,
      costUsd: 0.031235,
    });
    const runUsage = await request(
      handler,
      "GET",
      `/api/usage?runId=${run.id}`,
    );
    expect(runUsage.status).toBe(200);
    expect(runUsage.body.records).toHaveLength(1);
    expect(runUsage.body.summary.costUsd).toBe(0.031235);
    const projectUsage = await request(
      handler,
      "GET",
      "/api/usage?projectId=fixture",
    );
    expect(projectUsage.status).toBe(200);
    expect(projectUsage.body.summary.tokens.total).toBe(137);
    const missionUsage = await request(
      handler,
      "GET",
      "/api/usage?missionId=mission-alpha",
    );
    expect(missionUsage.status).toBe(200);
    expect(missionUsage.body.records[0].missionId).toBe("mission-alpha");
    const missionDetail = await request(
      handler,
      "GET",
      "/api/missions/mission-alpha",
    );
    expect(missionDetail.status).toBe(200);
    expect(missionDetail.body.usage).toHaveLength(1);
    expect(missionDetail.body.usageSummary.costUsd).toBe(0.031235);
    expect(
      (await request(handler, "GET", "/api/usage?runId=missing")).status,
    ).toBe(404);
    expect(
      JSON.stringify(store.events),
    ).not.toContain("token-secret-12345");
    expect(
      store.events.some((event) => event.type === "usage.recorded"),
    ).toBe(true);
  });

  test("aggregates attempt usage by Run, project and Mission and exposes it on status", async () => {
    const { store, handler } = setup();
    const fallbackRun = makeRun({
      id: "22222222-2222-4222-8222-222222222222",
      missionId: "mission-alpha",
      ticketRef: "TICKET-47",
    });
    const otherProject = makeProject({
      id: "fixture-two",
      name: "Fixture Two",
    });
    store.seedProject(otherProject);
    store.seedMission({
      id: "mission-beta",
      projectId: "fixture-two",
      name: "Mission Beta",
      scope: { ticketRef: "TICKET-47" },
      createdAt: now,
    });
    const otherProjectRun = makeRun({
      id: "33333333-3333-4333-8333-333333333333",
      projectId: "fixture-two",
      missionId: "mission-beta",
      ticketRef: "TICKET-47",
    });
    store.seedRun(fallbackRun);
    store.seedRun(otherProjectRun);
    store.seedAttempts(fallbackRun.id, [
      `${models[0]}#low`,
      `${models[1]}#low`,
    ]);
    store.seedAttempts(otherProjectRun.id, [`${models[0]}#low`]);

    const firstAttempt = await request(
      handler,
      "POST",
      `/api/runs/${fallbackRun.id}/usage`,
      {
        runnerId: "runner-1",
        fencingToken: 2,
        usage: {
          attempt: 1,
          spec: `${models[0]}#low`,
          harness: "opencode",
          provider: "opencode-go",
          model: models[0].split("/")[1],
          effort: "low",
          tokens: { input: 100, output: 20, reasoning: 5, cacheRead: 10, cacheWrite: 2 },
          costUsd: 0.03,
          durationMs: 100,
          outcome: "failed",
          failureCause: "quota-exhausted",
          reportedAt: "2026-12-18T18:00:00.000Z",
        },
      },
    );
    expect(firstAttempt.status).toBe(201);
    const secondAttempt = await request(
      handler,
      "POST",
      `/api/runs/${fallbackRun.id}/usage`,
      {
        runnerId: "runner-1",
        fencingToken: 2,
        usage: {
          attempt: 2,
          spec: `${models[1]}#low`,
          harness: "opencode",
          provider: "opencode-go",
          model: models[1].split("/")[1],
          effort: "low",
          tokens: { input: 300, output: 60, reasoning: 10, cacheRead: 20, cacheWrite: 4 },
          costUsd: 0.07,
          durationMs: 200,
          outcome: "succeeded",
          reportedAt: "2026-12-18T18:01:00.000Z",
        },
      },
    );
    expect(secondAttempt.status).toBe(201);
    const otherAttempt = await request(
      handler,
      "POST",
      `/api/runs/${otherProjectRun.id}/usage`,
      {
        runnerId: "runner-1",
        fencingToken: 2,
        usage: {
          attempt: 1,
          spec: `${models[0]}#low`,
          harness: "opencode",
          provider: "opencode-go",
          model: models[0].split("/")[1],
          effort: "low",
          tokens: { input: 10, output: 5 },
          costUsd: 0.02,
          durationMs: 50,
          outcome: "succeeded",
          reportedAt: "2026-12-18T18:02:00.000Z",
        },
      },
    );
    expect(otherAttempt.status).toBe(201);

    const allUsage = await request(handler, "GET", "/api/usage");
    expect(allUsage.status).toBe(200);
    expect(allUsage.body.records).toHaveLength(3);
    expect(allUsage.body.summary).toMatchObject({
      attempts: 3,
      succeeded: 2,
      failed: 1,
      costUsd: 0.12,
    });
    expect(allUsage.body.aggregates.version).toBe(1);
    expect(allUsage.body.aggregates.overall).toEqual(allUsage.body.summary);
    expect(
      allUsage.body.aggregates.byRun.map((group: any) => ({
        runId: group.runId,
        projectId: group.projectId,
        missionId: group.missionId,
        task: group.task,
        attempts: group.attempts,
        succeeded: group.succeeded,
        failed: group.failed,
        costUsd: group.costUsd,
        totalTokens: group.tokens.total,
      })),
    ).toEqual([
      {
        runId: fallbackRun.id,
        projectId: "fixture",
        missionId: "mission-alpha",
        task: "explore",
        attempts: 2,
        succeeded: 1,
        failed: 1,
        costUsd: 0.1,
        totalTokens: 531,
      },
      {
        runId: otherProjectRun.id,
        projectId: "fixture-two",
        missionId: "mission-beta",
        task: "explore",
        attempts: 1,
        succeeded: 1,
        failed: 0,
        costUsd: 0.02,
        totalTokens: 15,
      },
    ]);
    expect(
      allUsage.body.aggregates.byProject.map((group: any) => ({
        projectId: group.projectId,
        runCount: group.runCount,
        attempts: group.attempts,
        costUsd: group.costUsd,
      })),
    ).toEqual([
      { projectId: "fixture", runCount: 1, attempts: 2, costUsd: 0.1 },
      {
        projectId: "fixture-two",
        runCount: 1,
        attempts: 1,
        costUsd: 0.02,
      },
    ]);
    expect(
      allUsage.body.aggregates.byMission.map((group: any) => ({
        missionId: group.missionId,
        projectId: group.projectId,
        attempts: group.attempts,
        costUsd: group.costUsd,
      })),
    ).toEqual([
      {
        missionId: "mission-alpha",
        projectId: "fixture",
        attempts: 2,
        costUsd: 0.1,
      },
      {
        missionId: "mission-beta",
        projectId: "fixture-two",
        attempts: 1,
        costUsd: 0.02,
      },
    ]);

    const projectUsage = await request(
      handler,
      "GET",
      "/api/usage?projectId=fixture",
    );
    expect(projectUsage.body.summary.costUsd).toBe(0.1);
    expect(projectUsage.body.aggregates.byProject).toHaveLength(1);
    expect(projectUsage.body.aggregates.byProject[0]).toMatchObject({
      projectId: "fixture",
      attempts: 2,
      costUsd: 0.1,
    });
    const missionUsage = await request(
      handler,
      "GET",
      "/api/usage?missionId=mission-beta",
    );
    expect(missionUsage.body.summary.costUsd).toBe(0.02);
    expect(missionUsage.body.aggregates.byMission[0]).toMatchObject({
      missionId: "mission-beta",
      costUsd: 0.02,
    });

    const allowedRecordFields = [
      "attempt",
      "costUsd",
      "createdAt",
      "durationMs",
      "effort",
      "failureCause",
      "harness",
      "id",
      "missionId",
      "model",
      "outcome",
      "projectId",
      "provider",
      "reportedAt",
      "runnerId",
      "runId",
      "spec",
      "task",
      "tokens",
    ].sort();
    for (const record of allUsage.body.records) {
      expect(Object.keys(record).sort()).toEqual(allowedRecordFields);
    }
    const serialized = JSON.stringify(allUsage.body);
    expect(serialized).not.toContain("Ajuste simples de redação");
    expect(serialized).not.toContain("token-secret-12345");
    expect(serialized).not.toContain("private");

    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.usage).toHaveLength(3);
    expect(status.body.usageSummary.costUsd).toBe(0.12);
    expect(status.body.usageAggregates.byRun).toHaveLength(2);
    expect(status.body.usageAggregates.byProject).toHaveLength(2);
    expect(status.body.usageAggregates.byMission).toHaveLength(2);
    const fallbackRecent = status.body.recentRuns.find(
      (entry: any) => entry.id === fallbackRun.id,
    );
    expect(fallbackRecent.usageSummary).toMatchObject({
      attempts: 2,
      failed: 1,
      succeeded: 1,
      costUsd: 0.1,
      tokens: { total: 531 },
    });
    const statusUsageSerialized = JSON.stringify({
      usage: status.body.usage,
      usageSummary: status.body.usageSummary,
      usageAggregates: status.body.usageAggregates,
      recentRunUsage: status.body.recentRuns.map((entry: any) => ({
        id: entry.id,
        usageSummary: entry.usageSummary,
      })),
    });
    expect(statusUsageSerialized).not.toContain("Ajuste simples de redação");
    expect(statusUsageSerialized).not.toContain("token-secret-12345");
    expect(statusUsageSerialized).not.toContain("private");
    expect(JSON.stringify(store.events)).not.toContain("token-secret-12345");
  });

  test("exposes deterministic recalibrated estimates per project, task and model", async () => {
    const { store, handler } = setup();
    store.seedUsage(
      usageRecord({
        runId: "history-run-1",
        attempt: 1,
        costUsd: 0.1,
        durationMs: 100,
        reportedAt: "2026-12-18T17:00:00.000Z",
      }),
    );
    store.seedUsage(
      usageRecord({
        runId: "history-run-2",
        attempt: 1,
        costUsd: 0.3,
        durationMs: 300,
        reportedAt: "2026-12-18T17:10:00.000Z",
      }),
    );
    store.seedUsage(
      usageRecord({
        runId: "history-run-3",
        attempt: 1,
        spec: `${models[1]}#low`,
        costUsd: 0.05,
        durationMs: 150,
        reportedAt: "2026-12-18T17:20:00.000Z",
      }),
    );
    const estimates = await request(
      handler,
      "GET",
      "/api/estimates?projectId=fixture&task=explore",
    );
    expect(estimates.status).toBe(200);
    expect(estimates.body.projectId).toBe("fixture");
    expect(estimates.body.task).toBe("explore");
    expect(
      estimates.body.estimates.map((entry: any) => [
        entry.spec,
        entry.costUsd,
        entry.durationMs,
        entry.sampleCount,
        entry.source,
      ]),
    ).toEqual([
      [`${models[0]}#low`, 0.2, 200, 2, "history"],
      [`${models[1]}#low`, 0.05, 150, 1, "history"],
    ]);
    const first = estimates.body.estimates[0];
    expect(first.history.map((entry: any) => entry.runId)).toEqual([
      "history-run-2",
      "history-run-1",
    ]);
    const filtered = await request(
      handler,
      "GET",
      `/api/estimates?projectId=fixture&task=explore&spec=${encodeURIComponent(`${models[0]}#low`)}`,
    );
    expect(filtered.status).toBe(200);
    expect(filtered.body.estimates).toHaveLength(1);
    expect(filtered.body.estimates[0].costUsd).toBe(0.2);
    expect(
      (await request(handler, "GET", "/api/estimates?projectId=missing"))
        .status,
    ).toBe(404);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/estimates?projectId=fixture&task=nope",
        )
      ).status,
    ).toBe(400);
  });

  test("lists current estimates by project, Task and model with origin across tasks", async () => {
    const { store, handler } = setup();
    store.seedUsage(
      usageRecord({
        runId: "history-implement",
        attempt: 1,
        task: "implement",
        spec: `${models[1]}#low`,
        costUsd: 0.12,
        durationMs: 120,
        reportedAt: "2026-12-18T17:30:00.000Z",
      }),
    );
    const all = await request(
      handler,
      "GET",
      "/api/estimates?projectId=fixture",
    );
    expect(all.status).toBe(200);
    expect(all.body.projectId).toBe("fixture");
    expect(all.body.task).toBeNull();
    expect(all.body.spec).toBeNull();
    const observed = all.body.estimates.find(
      (entry: any) =>
        entry.task === "implement" && entry.spec === `${models[1]}#low`,
    );
    expect(observed).toMatchObject({
      projectId: "fixture",
      task: "implement",
      spec: `${models[1]}#low`,
      source: "history",
      sampleCount: 1,
      costUsd: 0.12,
      durationMs: 120,
    });
    expect(observed.history[0].runId).toBe("history-implement");
    const noHistory = all.body.estimates.find(
      (entry: any) =>
        entry.task === "explore" && entry.spec === `${models[0]}#low`,
    );
    expect(noHistory).toMatchObject({
      projectId: "fixture",
      task: "explore",
      spec: `${models[0]}#low`,
      source: "none",
      sampleCount: 0,
      costUsd: null,
      durationMs: null,
      tokens: null,
      history: [],
    });
    const tasks = [
      "explore",
      "decompose",
      "implement",
      "automated-review",
      "rework",
      "integration-validation",
      "retro",
      "ratchet",
      "qa",
      "dispatch",
    ];
    expect(
      all.body.estimates.map((entry: any) => [entry.task, entry.spec]),
    ).toEqual(
      tasks.flatMap((task) => [
        [task, `${models[0]}#low`],
        [task, `${models[1]}#low`],
      ]),
    );
  });

  test("exposes the recalibrated estimate and its history in selection and budget decisions", async () => {
    const { store, run, handler } = setup();
    store.seedUsage(
      usageRecord({
        runId: "history-1",
        attempt: 1,
        spec: `${models[0]}#low`,
        costUsd: 0.1,
        durationMs: 100,
        outcome: "failed",
        failureCause: "quota-exhausted",
        reportedAt: "2026-12-18T17:00:00.000Z",
      }),
    );
    store.seedUsage(
      usageRecord({
        runId: "history-2",
        attempt: 1,
        spec: `${models[0]}#low`,
        costUsd: 0.3,
        durationMs: 300,
        outcome: "succeeded",
        failureCause: null,
        reportedAt: "2026-12-18T17:10:00.000Z",
      }),
    );
    store.seedUsage(
      usageRecord({
        runId: "history-expensive",
        attempt: 1,
        spec: `${models[1]}#low`,
        costUsd: 0.5,
        durationMs: 500,
        reportedAt: "2026-12-18T17:20:00.000Z",
      }),
    );
    await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "fixture",
      limitUsd: 1,
    });
    const permit = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available: models,
        attempted: [],
      },
    );
    expect(permit.status).toBe(200);
    expect(permit.body.attempt).toBe(1);
    const decision = permit.body.selection as SelectionDecision;
    expect(decision.choice?.spec).toBe(`${models[0]}#low`);
    const expectedEstimate: SelectionEstimate = {
      costUsd: 0.2,
      durationMs: 200,
      source: "observed",
      sampleCount: 2,
      history: [
        {
          id: "history-2:1",
          runId: "history-2",
          attempt: 1,
          missionId: null,
          spec: `${models[0]}#low`,
          harness: "opencode",
          provider: "opencode-go",
          model: models[0].split("/")[1],
          effort: "low",
          costUsd: 0.3,
          durationMs: 300,
          outcome: "succeeded",
          failureCause: null,
          observedAt: "2026-12-18T17:10:00.000Z",
        },
        {
          id: "history-1:1",
          runId: "history-1",
          attempt: 1,
          missionId: null,
          spec: `${models[0]}#low`,
          harness: "opencode",
          provider: "opencode-go",
          model: models[0].split("/")[1],
          effort: "low",
          costUsd: 0.1,
          durationMs: 100,
          outcome: "failed",
          failureCause: "quota-exhausted",
          observedAt: "2026-12-18T17:00:00.000Z",
        },
      ],
    };
    expect(decision.choice?.estimate).toEqual(expectedEstimate);

    const detail = await request(handler, "GET", `/api/runs/${run.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.selectionDecision?.choice?.estimate).toEqual(
      expectedEstimate,
    );
    const selectionDetail = await request(
      handler,
      "GET",
      `/api/runs/${run.id}/selection`,
    );
    expect(selectionDetail.status).toBe(200);
    expect(selectionDetail.body.decision?.choice?.estimate).toEqual(
      expectedEstimate,
    );
    expect(selectionDetail.body.explanation.join("\n")).toContain(
      "histórico: run=history-2",
    );

    const selectionEvent = store.events.find(
      (event) => event.type === "selection.decided",
    );
    expect(
      (selectionEvent?.data as any)?.choice?.estimate,
    ).toEqual(expectedEstimate);
    for (const type of ["budget.checked", "budget.reserved"]) {
      const event = store.events.find((entry) => entry.type === type);
      expect(event).toBeDefined();
      expect((event?.data as any).amountUsd).toBe(0.2);
      expect((event?.data as any).estimate).toEqual(expectedEstimate);
    }
    const budget = await request(
      handler,
      "GET",
      "/api/budgets/project/fixture",
    );
    expect(budget.body.reservations[0].estimate).toEqual(expectedEstimate);
  });

  test("keeps recalibrated estimates inside policy and blocks over-budget attempts", async () => {
    const { store, run, handler } = setup();
    const project = store.projects.get("fixture")!;
    project.policy = {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`],
      maxAttempts: 2,
      maxAttemptCostUsd: 0.5,
    };
    store.seedUsage(
      usageRecord({
        runId: "history-allowed",
        attempt: 1,
        spec: `${models[0]}#low`,
        costUsd: 0.8,
        durationMs: 800,
        reportedAt: "2026-12-18T17:00:00.000Z",
      }),
    );
    store.seedUsage(
      usageRecord({
        runId: "history-forbidden",
        attempt: 1,
        spec: `${models[1]}#low`,
        costUsd: 0.01,
        durationMs: 10,
        reportedAt: "2026-12-18T17:10:00.000Z",
      }),
    );
    await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "fixture",
      limitUsd: 0.5,
    });
    const permit = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available: models,
        attempted: [],
      },
    );
    expect(permit.status).toBe(200);
    expect(permit.body.blocked).toBe(true);
    expect(permit.body.reason).toBe("budget-insufficient");
    expect(store.reservations).toHaveLength(0);
    expect(store.attempts.get(run.id) ?? []).toEqual([]);
    const decision = permit.body.selection as SelectionDecision;
    expect(decision.choice).toBeNull();
    expect(
      decision.rejected.some(
        (entry) =>
          entry.model === models[1].split("/")[1] &&
          entry.reason.includes("not in allowedModels"),
      ),
    ).toBe(true);
    expect(
      decision.rejected.some(
        (entry) =>
          entry.spec === `${models[0]}#low` &&
          entry.reason.includes("exceeds remaining budget"),
      ),
    ).toBe(true);
    const blocked = store.events.find((event) => event.type === "budget.blocked");
    expect(blocked).toBeDefined();
    expect((blocked?.data as any).estimate?.costUsd).toBe(0.8);
    expect((blocked?.data as any).estimate?.history?.[0]?.runId).toBe(
      "history-allowed",
    );
    const selectionEvent = store.events.find(
      (event) => event.type === "selection.decided",
    );
    const allowedRejected = (
      selectionEvent?.data as any
    )?.rejected?.find((entry: any) => entry.spec === `${models[0]}#low`);
    expect(allowedRejected?.estimate?.costUsd).toBe(0.8);
    expect(allowedRejected?.estimate?.history?.[0]?.runId).toBe(
      "history-allowed",
    );
  });

  test("uses recalibrated estimates in selection and budget reservation, reconciling real cost", async () => {
    const { store, run, handler } = setup();
    // Change policy so both models compete on observed cost.
    const project = store.projects.get("fixture")!;
    project.policy = {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`, `${models[1]}#low`],
      maxAttempts: 2,
      maxAttemptCostUsd: 0.5,
    };
    store.seedUsage(
      usageRecord({
        runId: "history-exp",
        attempt: 1,
        costUsd: 0.4,
        durationMs: 4000,
        spec: `${models[0]}#low`,
      }),
    );
    store.seedUsage(
      usageRecord({
        runId: "history-cheap",
        attempt: 1,
        costUsd: 0.05,
        durationMs: 200,
        spec: `${models[1]}#low`,
      }),
    );
    await request(handler, "POST", "/api/budgets", {
      scope: "project",
      scopeId: "fixture",
      limitUsd: 0.2,
    });
    const permit = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available: models,
        attempted: [],
      },
    );
    expect(permit.status).toBe(200);
    expect(permit.body.candidate).toMatchObject({
      provider: "opencode-go",
      model: models[1].split("/")[1],
      effort: "low",
    });
    expect(permit.body.attempt).toBe(1);
    const decision = permit.body.selection as SelectionDecision;
    expect(decision.choice?.estimate).toMatchObject({
      costUsd: 0.05,
      durationMs: 200,
      source: "observed",
      sampleCount: 1,
    });
    expect(
      decision.choice?.estimate.history.map((entry) => [
        entry.runId,
        entry.attempt,
        entry.costUsd,
      ]),
    ).toEqual([["history-cheap", 1, 0.05]]);
    expect(
      decision.rejected.some(
        (entry) =>
          entry.spec === `${models[0]}#low` &&
          entry.reason.includes("exceeds remaining budget"),
      ),
    ).toBe(true);
    const budgetAfterReserve = await request(
      handler,
      "GET",
      "/api/budgets/project/fixture",
    );
    expect(budgetAfterReserve.body.reservedUsd).toBe(0.05);
    expect(budgetAfterReserve.body.remainingUsd).toBe(0.15);
    expect(budgetAfterReserve.body.reservations[0].amountUsd).toBe(0.05);

    const usage = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/usage`,
      {
        runnerId: "runner-1",
        fencingToken: 2,
        usage: {
          attempt: 1,
          spec: `${models[1]}#low`,
          harness: "opencode",
          provider: "opencode-go",
          model: models[1].split("/")[1],
          effort: "low",
          tokens: { input: 10, output: 5 },
          costUsd: 0.04,
          durationMs: 180,
          outcome: "succeeded",
          reportedAt: "2026-12-18T18:20:00.000Z",
        },
      },
    );
    expect(usage.status).toBe(201);
    expect(usage.body.reconciliation).toMatchObject({
      reconciled: true,
      actualCostUsd: 0.04,
      settledUsd: 0.04,
      cappedUsd: 0,
      deltaUsd: -0.01,
    });
    const budgetAfterUsage = await request(
      handler,
      "GET",
      "/api/budgets/project/fixture",
    );
    expect(budgetAfterUsage.body.reservedUsd).toBe(0.04);
    expect(budgetAfterUsage.body.remainingUsd).toBe(0.16);
    expect(budgetAfterUsage.body.reservations[0]).toMatchObject({
      actualCostUsd: 0.04,
      settledUsd: 0.04,
      cappedUsd: 0,
      reconciliationStatus: "reconciled",
    });

    // The next attempt cannot exceed the reconciled limit: the expensive
    // observed alternative is rejected by the remaining budget and the cheap
    // attempted variant is already attempted.
    const second = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available: models,
        attempted: [`${models[1]}#low`],
      },
    );
    expect(second.status).toBe(200);
    expect(second.body.blocked).toBe(true);
    expect(second.body.reason).toBe("budget-insufficient");
    expect(store.reservations).toHaveLength(1);
    expect(store.attempts.get(run.id)).toEqual([`${models[1]}#low`]);
    const blockedRun = await store.getRun(run.id);
    expect(blockedRun?.status).toBe("blocked");
    expect(
      store.events.some(
        (event) =>
          event.type === "budget.reconciled" &&
          event.data.actualCostUsd === 0.04,
      ),
    ).toBe(true);
    expect(JSON.stringify(store.events)).not.toContain(
      "token-secret-12345",
    );
  });
});
