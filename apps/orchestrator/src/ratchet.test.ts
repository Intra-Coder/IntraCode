import { describe, expect, test } from "bun:test";
import {
  DEFAULT_RATCHET_MAX_CHANGED_LINES,
  DEFAULT_RATCHET_MAX_FILES,
  classifyTicket,
  codeDeliveryDiffChecksum,
  computeRatchetDiffStats,
  createCodeDeliveryContract,
  createRatchetSelectionDocument,
  roundBudgetUsd,
  validateRatchetConfigInput,
  validateRatchetDebtItemInput,
  type MaintenanceAdmissionDecision,
  type RatchetConfigView,
  type RatchetDebtItemDraft,
  type RatchetDebtItemView,
  type RatchetScope,
  type TaskKind,
} from "@software-factory/core";
import {
  StoreError,
  type BudgetRecord,
  type FactoryStore,
  type ProjectRecord,
  type RunPublicationRecord,
  type RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";
import { evaluateRatchetPublicationScope } from "./ratchet";

const now = "2026-12-18T19:00:00.000Z";

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/tmp/repo",
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: ["opencode-go/deepseek-v4.1-flash#low"],
      maxAttempts: 2,
      maxAttemptCostUsd: 0.25,
      maxConcurrentRuns: 1,
    },
    github: { repository: "acme/app" },
    createdAt: now,
    ...overrides,
  };
}

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    projectId: "fixture",
    task: "ratchet",
    ticketRef: "ratchet:cleanup-retry-waits",
    prompt: "reduce debt",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.5 },
    modelTier: "economy",
    classification: classifyTicket({
      title: "Reduce duplicated retry waits",
      body: "Centralize retry waits in a small helper.",
    }),
    assignedRunner: "runner-1",
    result: null,
    error: null,
    selection: null,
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

function makeConfig(
  overrides: Partial<RatchetConfigView> = {},
): RatchetConfigView {
  return {
    projectId: "fixture",
    enabled: true,
    intervalSeconds: 600,
    maxFiles: DEFAULT_RATCHET_MAX_FILES,
    maxChangedLines: DEFAULT_RATCHET_MAX_CHANGED_LINES,
    lastTriggeredAt: null,
    lastDecision: null,
    nextDueAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeSelection(
  overrides: Record<string, unknown> = {},
): Record<string, any> {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    projectId: "fixture",
    runId: "11111111-1111-4111-8111-111111111111",
    debtItemId: "44444444-4444-4444-8444-444444444444",
    debtItemKey: "cleanup-retry-waits",
    title: "Reduce duplicated retry waits",
    status: "selected",
    reason: null,
    triggerSource: "clock",
    triggerAt: now,
    scope: {
      area: "runner",
      paths: ["apps/runner/src"],
      maxFiles: 2,
      maxChangedLines: 10,
    },
    evidence: ["incident:INC-15"],
    limits: { maxFiles: 2, maxChangedLines: 10 },
    admission: { allowed: true, reason: "allowed" },
    createdAt: now,
    updatedAt: now,
    run: {
      id: "11111111-1111-4111-8111-111111111111",
      status: "succeeded",
      task: "ratchet",
      ticketRef: "ratchet:cleanup-retry-waits",
      error: null,
      createdAt: now,
      finishedAt: now,
    },
    publication: null,
    ...overrides,
  };
}

class RatchetMemoryStore {
  projects = new Map<string, ProjectRecord>();
  runs = new Map<string, RunRecord>();
  configs = new Map<string, RatchetConfigView>();
  debtItems = new Map<string, RatchetDebtItemView>();
  selections: Array<Record<string, any>> = [];
  publications = new Map<string, RunPublicationRecord>();
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  artifacts = new Map<string, string>();
  triggerCalls: Array<{ projectId: string; source: string; now?: string }> = [];
  triggerResult: Record<string, any> | null = null;
  private keys = new Set<string>();

  seedProject(project: ProjectRecord): void {
    this.projects.set(project.id, structuredClone(project));
  }

  seedRun(run: RunRecord): void {
    this.runs.set(run.id, structuredClone(run));
  }

  seedConfig(config: RatchetConfigView): void {
    this.configs.set(config.projectId, structuredClone(config));
  }

  seedSelection(selection: Record<string, any>): void {
    this.selections.push(structuredClone(selection));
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

  async listRunners() {
    return [];
  }

  async listCapacityReservations() {
    return [];
  }

  async listAttemptUsage() {
    return [];
  }

  async listArtifacts() {
    return [];
  }

  async getTrigger() {
    return null;
  }

  async getSlice() {
    return null;
  }

  async listSlices() {
    return [];
  }

  async getConsumptionObservation() {
    return null;
  }

  async listOffers() {
    return [];
  }

  async getRunReconciliation() {
    return null;
  }

  async getMission() {
    return null;
  }

  async listProofs() {
    return [];
  }

  async listRunProofs() {
    return [];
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

  async getReconciliationState() {
    return null;
  }

  async listRunPublications() {
    return [...this.publications.values()].map((value) =>
      structuredClone(value),
    );
  }

  async getRunPublication(runId: string) {
    const value = this.publications.get(runId);
    return value ? structuredClone(value) : null;
  }

  async saveRunPublication(input: any) {
    const existing = this.publications.get(input.runId);
    const record: RunPublicationRecord = {
      runId: input.runId,
      projectId: input.projectId ?? "fixture",
      repository: input.repository ?? "acme/app",
      branch: input.branch,
      branchOwnerRunId: input.branchOwnerRunId ?? input.runId,
      baseBranch: input.baseBranch,
      baseSha: input.baseSha,
      commitSha: input.commitSha,
      status: input.status,
      remoteCommitSha: input.remoteCommitSha ?? existing?.remoteCommitSha ?? null,
      prNumber: input.prNumber ?? existing?.prNumber ?? null,
      prUrl: input.prUrl ?? existing?.prUrl ?? null,
      forcePush: input.forcePush ?? false,
      reason: input.reason ?? null,
      error: input.error ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.publications.set(input.runId, record);
    return structuredClone(record);
  }

  async recover(runId: string, kind: string) {
    const content = this.artifacts.get(`${runId}:${kind}`);
    if (!content) return null;
    return {
      content,
      checksum: "e".repeat(64),
      kind,
      path: `${kind}.json`,
    };
  }

  async getMaintenanceOverview() {
    return { limits: [], blockedRuns: [], generatedAt: now };
  }

  async upsertRatchetConfig(input: unknown): Promise<RatchetConfigView> {
    const validation = validateRatchetConfigInput(input);
    if (!validation.ok) {
      throw new StoreError("ratchet-invalid", validation.errors.join("; "));
    }
    const draft = validation.value;
    if (!this.projects.has(draft.projectId)) {
      throw new StoreError(
        "ratchet-project-not-found",
        "project not found",
      );
    }
    const existing = this.configs.get(draft.projectId);
    const next = makeConfig({
      projectId: draft.projectId,
      ...(existing ?? {}),
      ...(draft.enabled !== undefined ? { enabled: draft.enabled } : {}),
      ...(draft.intervalSeconds !== undefined
        ? { intervalSeconds: draft.intervalSeconds }
        : {}),
      ...(draft.maxFiles !== undefined ? { maxFiles: draft.maxFiles } : {}),
      ...(draft.maxChangedLines !== undefined
        ? { maxChangedLines: draft.maxChangedLines }
        : {}),
    });
    this.configs.set(draft.projectId, next);
    await this.addEvent(null, "ratchet.configured", {
      projectId: draft.projectId,
      enabled: next.enabled,
      intervalSeconds: next.intervalSeconds,
      maxFiles: next.maxFiles,
      maxChangedLines: next.maxChangedLines,
    });
    return structuredClone(next);
  }

  async getRatchetConfig(projectId: string): Promise<RatchetConfigView | null> {
    const value = this.configs.get(projectId);
    return value ? structuredClone(value) : null;
  }

  async listRatchetConfigs(
    options: { projectId?: string } = {},
  ): Promise<RatchetConfigView[]> {
    return [...this.configs.values()]
      .filter((config) => !options.projectId || config.projectId === options.projectId)
      .map((config) => structuredClone(config));
  }

  async addRatchetDebtItem(input: unknown): Promise<RatchetDebtItemView> {
    const validation = validateRatchetDebtItemInput(input);
    if (!validation.ok) {
      throw new StoreError("ratchet-invalid", validation.errors.join("; "));
    }
    const draft = validation.value;
    if (!this.projects.has(draft.projectId)) {
      throw new StoreError(
        "ratchet-project-not-found",
        "project not found",
      );
    }
    for (const existing of this.debtItems.values()) {
      if (
        existing.projectId === draft.projectId &&
        existing.key === draft.key
      ) {
        throw new StoreError(
          "ratchet-item-exists",
          "ratchet debt item already exists",
        );
      }
    }
    const item: RatchetDebtItemView = {
      ...draft,
      id: crypto.randomUUID(),
      status: "open",
      maxFiles: draft.maxFiles ?? DEFAULT_RATCHET_MAX_FILES,
      maxChangedLines:
        draft.maxChangedLines ?? DEFAULT_RATCHET_MAX_CHANGED_LINES,
      selectedAt: null,
      selectedRunId: null,
      createdAt: now,
      updatedAt: now,
    };
    this.debtItems.set(item.id, item);
    await this.addEvent(null, "ratchet.debt-registered", {
      projectId: item.projectId,
      debtItemId: item.id,
      key: item.key,
    });
    return structuredClone(item);
  }

  async listRatchetDebtItems(
    options: { projectId?: string; status?: string } = {},
  ): Promise<RatchetDebtItemView[]> {
    return [...this.debtItems.values()]
      .filter(
        (item) =>
          (!options.projectId || item.projectId === options.projectId) &&
          (!options.status || item.status === options.status),
      )
      .map((item) => structuredClone(item));
  }

  async getRatchetOverview(
    options: { projectId?: string; limit?: number } = {},
  ) {
    const configs = [...this.configs.values()]
      .filter((config) => !options.projectId || config.projectId === options.projectId)
      .map((config) => structuredClone(config));
    const debtItems = await this.listRatchetDebtItems({
      projectId: options.projectId,
    });
    const selections = this.selections
      .filter(
        (selection) =>
          !options.projectId || selection.projectId === options.projectId,
      )
      .slice(0, options.limit ?? 200)
      .map((selection) => structuredClone(selection));
    return {
      configs,
      debtItems,
      selections,
      generatedAt: now,
    };
  }

  async getRatchetSelectionForRun(runId: string) {
    const value = this.selections.find(
      (selection) => selection.runId === runId,
    );
    return value ? structuredClone(value) : null;
  }

  async triggerRatchet(input: {
    projectId: string;
    source?: "clock" | "policy";
    now?: string | Date;
  }) {
    const source = input.source ?? "policy";
    this.triggerCalls.push({
      projectId: input.projectId,
      source,
      ...(typeof input.now === "string" ? { now: input.now } : {}),
    });
    if (this.triggerResult) return structuredClone(this.triggerResult);
    return {
      status: "selected",
      reason: null,
      selection: makeSelection({
        triggerSource: source,
        triggerAt: typeof input.now === "string" ? input.now : now,
      }),
      run: makeRun({ status: "queued", assignedRunner: null }),
      decision: {
        allowed: true,
        reason: "allowed",
        message: null,
        budget: null,
        capacity: null,
      },
      artifact: {
        kind: "ratchet-selection",
        path: "ratchet-selection.json",
        checksum: "f".repeat(64),
      },
    };
  }

  async getStatusSummary() {
    return {
      runners: [],
      projects: [...this.projects.values()],
      runsByStatus: {},
      recentRuns: await this.listRuns(),
      recentTriggers: [],
      triggerEvents: [],
      generatedAt: now,
    };
  }

  async reconcileSharedResources() {
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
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
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  async getEvents(runId: string | null) {
    return this.events.filter((event) =>
      runId === null ? true : event.runId === runId,
    );
  }
}

async function request(
  handler: (request: Request) => Promise<Response>,
  method: "GET" | "POST",
  pathname: string,
  body?: unknown,
): Promise<{ status: number; body: any; text: string }> {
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
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    text,
  };
}

function setup(env: Record<string, string> = {}) {
  const store = new RatchetMemoryStore();
  store.seedProject(makeProject());
  const handler = createOrchestratorFetch(store as unknown as FactoryStore, env);
  return { store, handler };
}

describe("orchestrator ratchet clock task API", () => {
  test("configures ratchet clock, registers debt items and exposes overview in maintenance and status", async () => {
    const { store, handler } = setup({
      FACTORY_GITHUB_TOKEN: "fixture-secret-token",
    });
    const config = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/config",
      {
        projectId: "fixture",
        intervalSeconds: 600,
        maxFiles: 3,
        maxChangedLines: 60,
      },
    );
    expect(config.status).toBe(201);
    expect(config.body).toMatchObject({
      projectId: "fixture",
      enabled: true,
      intervalSeconds: 600,
      maxFiles: 3,
      maxChangedLines: 60,
    });

    const updated = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/config",
      { projectId: "fixture", enabled: false },
    );
    expect(updated.status).toBe(201);
    expect(updated.body).toMatchObject({
      projectId: "fixture",
      enabled: false,
      intervalSeconds: 600,
      maxFiles: 3,
      maxChangedLines: 60,
    });

    const invalid = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/config",
      { projectId: "fixture", intervalSeconds: 0 },
    );
    expect(invalid.status).toBe(400);
    const missingProject = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/config",
      { projectId: "unknown", intervalSeconds: 60 },
    );
    expect(missingProject.status).toBe(404);

    const item = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/debt-items",
      {
        projectId: "fixture",
        key: "cleanup-retry-waits",
        title: "Reduce duplicated retry waits",
        description: "Centralize retry waits in a small helper.",
        area: "runner",
        paths: ["apps/runner/src"],
        evidence: ["incident:INC-15"],
        priority: 80,
        maxFiles: 2,
        maxChangedLines: 40,
      },
    );
    expect(item.status).toBe(201);
    expect(item.body).toMatchObject({
      projectId: "fixture",
      key: "cleanup-retry-waits",
      status: "open",
      maxFiles: 2,
      maxChangedLines: 40,
    });
    const duplicate = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/debt-items",
      {
        projectId: "fixture",
        key: "cleanup-retry-waits",
        title: "Duplicate",
        description: "Duplicate item",
        area: "runner",
        evidence: ["issue:#1"],
      },
    );
    expect(duplicate.status).toBe(409);
    const secret = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/debt-items",
      {
        projectId: "fixture",
        key: "secret-item",
        title: "Token fixture-secret-token",
        description: "Bounded work",
        area: "runner",
        evidence: ["issue:#1"],
      },
    );
    expect(secret.status).toBe(400);

    const items = await request(
      handler,
      "GET",
      "/api/maintenance/ratchet/debt-items?projectId=fixture&status=open",
    );
    expect(items.status).toBe(200);
    expect(items.body).toHaveLength(1);
    expect(items.body[0].key).toBe("cleanup-retry-waits");

    store.seedSelection(makeSelection());
    const overview = await request(
      handler,
      "GET",
      "/api/maintenance/ratchet?projectId=fixture",
    );
    expect(overview.status).toBe(200);
    expect(overview.body.configs[0]).toMatchObject({
      projectId: "fixture",
      maxFiles: 3,
    });
    expect(overview.body.debtItems[0].key).toBe("cleanup-retry-waits");
    expect(overview.body.selections[0]).toMatchObject({
      status: "selected",
      debtItemKey: "cleanup-retry-waits",
    });

    const maintenance = await request(handler, "GET", "/api/maintenance");
    expect(maintenance.status).toBe(200);
    expect(maintenance.body.ratchet.configs[0].projectId).toBe("fixture");
    expect(maintenance.body.ratchet.selections).toHaveLength(1);

    const singleMaintenance = await request(
      handler,
      "GET",
      "/api/maintenance/limits/fixture",
    );
    expect(singleMaintenance.status).toBe(200);
    expect(singleMaintenance.body.ratchet.configs[0].projectId).toBe("fixture");

    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.maintenance.ratchet.selections[0].debtItemKey).toBe(
      "cleanup-retry-waits",
    );
    expect(
      store.events.some(
        (event) =>
          event.type === "ratchet.configured" &&
          event.data.projectId === "fixture",
      ),
    ).toBe(true);
    expect(
      store.events.some((event) => event.type === "ratchet.debt-registered"),
    ).toBe(true);
  });

  test("triggers ratchet by policy and clock only when due and respects dedicated admission result", async () => {
    const { store, handler } = setup();
    store.seedConfig(makeConfig({ projectId: "fixture", lastTriggeredAt: null }));
    store.seedConfig(
      makeConfig({
        projectId: "not-due",
        lastTriggeredAt: "2026-12-18T18:59:00.000Z",
        intervalSeconds: 600,
      }),
    );
    store.seedProject(makeProject({ id: "not-due", name: "Not due" }));

    const policy = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/trigger",
      { projectId: "fixture", source: "policy" },
    );
    expect(policy.status).toBe(201);
    expect(policy.body.status).toBe("selected");
    expect(policy.body.run.id).toBe("11111111-1111-4111-8111-111111111111");
    expect(policy.body.selection.triggerSource).toBe("policy");
    expect(store.triggerCalls.at(-1)).toMatchObject({
      projectId: "fixture",
      source: "policy",
    });

    store.triggerCalls = [];
    const tick = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/tick",
      { now: "2026-12-18T19:00:00.000Z" },
    );
    expect(tick.status).toBe(200);
    expect(tick.body.evaluatedAt).toBe("2026-12-18T19:00:00.000Z");
    expect(tick.body.outcomes).toHaveLength(2);
    expect(
      tick.body.outcomes.find((entry: any) => entry.projectId === "not-due"),
    ).toMatchObject({
      status: "skipped",
      reason: "ratchet-not-due",
    });
    expect(
      store.triggerCalls.filter((call) => call.projectId === "fixture"),
    ).toHaveLength(1);

    store.triggerResult = {
      status: "blocked",
      reason: "maintenance-budget-exhausted",
      selection: makeSelection({
        status: "blocked",
        reason: "maintenance-budget-exhausted",
        runId: null,
        run: null,
      }),
      run: null,
      decision: {
        allowed: false,
        reason: "maintenance-budget-exhausted",
        message: "maintenance budget exhausted",
        budget: null,
        capacity: null,
      },
      artifact: null,
    };
    const blocked = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/trigger",
      { projectId: "fixture", source: "policy" },
    );
    expect(blocked.status).toBe(200);
    expect(blocked.body).toMatchObject({
      status: "blocked",
      reason: "maintenance-budget-exhausted",
      run: null,
    });
    expect(blocked.body.selection.status).toBe("blocked");

    const invalidSource = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/trigger",
      { projectId: "fixture", source: "manual" },
    );
    expect(invalidSource.status).toBe(400);
  });

  test("enforces small PR scope when a ratchet Run publishes code and exposes selection in Run detail", async () => {
    const { store, handler } = setup();
    const run = makeRun({
      status: "running",
      assignedRunner: "runner-1",
      baseSnapshot: { ref: "refs/remotes/origin/dev", commit: "a".repeat(40) },
    });
    store.seedRun(run);
    const selection = makeSelection({
      runId: run.id,
      scope: {
        area: "runner",
        paths: ["apps/runner/src"],
        maxFiles: 1,
        maxChangedLines: 2,
      },
      limits: { maxFiles: 1, maxChangedLines: 2 },
    });
    store.seedSelection(selection);

    const buildDelivery = (diff: string, commitSha: string) => {
      const contract = createCodeDeliveryContract({
        runId: run.id,
        task: "ratchet",
        baseSha: "a".repeat(40),
        commitSha,
        diff,
        checks: [
          {
            name: "diff-check",
            command: "git diff --check",
            source: "runner",
            status: "passed",
            exitCode: 0,
            timedOut: false,
            outputChecksum: "b".repeat(64),
            durationMs: 1,
          },
        ],
        evidence: [
          { kind: "diff", checksum: codeDeliveryDiffChecksum(diff), bytes: diff.length },
          { kind: "report", checksum: "c".repeat(64), bytes: 1 },
          { kind: "run-summary", checksum: "d".repeat(64), bytes: 1 },
        ],
      });
      return JSON.stringify(contract);
    };
    const baseBody = {
      runnerId: "runner-1",
      repository: "acme/app",
      branch: `factory/run/${run.id}`,
      baseBranch: "dev",
      baseSha: "a".repeat(40),
      status: "prepared",
      forcePush: false,
    };

    const oversizedDiff = [
      "diff --git a/apps/runner/src/one.ts b/apps/runner/src/one.ts",
      "--- a/apps/runner/src/one.ts",
      "+++ b/apps/runner/src/one.ts",
      "@@ -1 +1,4 @@",
      "+1",
      "+2",
      "+3",
      "+4",
      "",
    ].join("\n");
    store.artifacts.set(
      `${run.id}:code-delivery`,
      buildDelivery(oversizedDiff, "b".repeat(40)),
    );
    const rejected = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      { ...baseBody, commitSha: "b".repeat(40) },
    );
    expect(rejected.status).toBe(409);
    expect(rejected.body.error).toContain("ratchet");
    expect(rejected.body.error).toContain("too-many-lines");
    expect(store.publications.size).toBe(0);

    const outsideDiff = [
      "diff --git a/docs/out.md b/docs/out.md",
      "--- a/docs/out.md",
      "+++ b/docs/out.md",
      "@@ -1 +1,2 @@",
      "+ok",
      "",
    ].join("\n");
    store.artifacts.set(
      `${run.id}:code-delivery`,
      buildDelivery(outsideDiff, "c".repeat(40)),
    );
    const outside = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      { ...baseBody, commitSha: "c".repeat(40) },
    );
    expect(outside.status).toBe(409);
    expect(outside.body.error).toContain("outside-scope");

    const smallDiff = [
      "diff --git a/apps/runner/src/one.ts b/apps/runner/src/one.ts",
      "--- a/apps/runner/src/one.ts",
      "+++ b/apps/runner/src/one.ts",
      "@@ -1 +1,2 @@",
      "+ok",
      "",
    ].join("\n");
    expect(computeRatchetDiffStats(smallDiff).changedLines).toBe(1);
    store.artifacts.set(
      `${run.id}:code-delivery`,
      buildDelivery(smallDiff, "d".repeat(40)),
    );
    const accepted = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      { ...baseBody, commitSha: "d".repeat(40) },
    );
    expect(accepted.status).toBe(200);
    expect(accepted.body.status).toBe("prepared");

    const detail = await request(handler, "GET", `/api/runs/${run.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.ratchet).toMatchObject({
      debtItemKey: "cleanup-retry-waits",
      status: "selected",
      scope: { maxFiles: 1, maxChangedLines: 2 },
    });
    const runRatchet = await request(
      handler,
      "GET",
      `/api/runs/${run.id}/ratchet`,
    );
    expect(runRatchet.status).toBe(200);
    expect(runRatchet.body.ratchet.debtItemKey).toBe("cleanup-retry-waits");
  });

  test("fails closed on missing ratchet scope and redacts non-regex known secrets", async () => {
    const { store, handler: defaultHandler } = setup();
    const missingScope = await evaluateRatchetPublicationScope(
      store as unknown as FactoryStore,
      makeRun({ status: "succeeded" }),
      "diff --git a/apps/runner/src/a.ts b/apps/runner/src/a.ts\n+ok\n",
    );
    expect(missingScope).not.toBeNull();
    expect(missingScope?.ok).toBe(false);
    expect(missingScope?.reasons).toContain("missing-scope");

    const knownSecret = "AIzaSyFixtureKnownSecret1234567890";
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {
        FACTORY_GITHUB_TOKEN: "fixture-github-token",
        FACTORY_GEMINI_API_KEY: knownSecret,
      },
      { knownSecrets: [knownSecret] },
    );
    const rejectedDebt = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/debt-items",
      {
        projectId: "fixture",
        key: "secret-fixture",
        title: `cleanup ${knownSecret}`,
        description: "bounded work",
        area: "runner",
        evidence: ["incident:INC-1"],
      },
    );
    expect(rejectedDebt.status).toBe(400);
    expect(rejectedDebt.text).not.toContain(knownSecret);

    const config = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/config",
      { projectId: "fixture", intervalSeconds: 600 },
    );
    expect(config.status).toBe(201);
    const debt = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/debt-items",
      {
        projectId: "fixture",
        key: "safe-item",
        title: "Safe cleanup",
        description: "bounded work",
        area: "runner",
        evidence: ["incident:INC-2"],
      },
    );
    expect(debt.status).toBe(201);
    const triggered = await request(
      handler,
      "POST",
      "/api/maintenance/ratchet/trigger",
      { projectId: "fixture", source: "policy" },
    );
    expect(triggered.status).toBe(201);
    expect(store.triggerCalls.at(-1)).toMatchObject({
      projectId: "fixture",
      source: "policy",
    });
    // Default handler still behaves as before for non-secret configuration.
    const stillHealthy = await request(
      defaultHandler,
      "GET",
      "/api/maintenance/ratchet?projectId=fixture",
    );
    expect(stillHealthy.status).toBe(200);
  });
});
