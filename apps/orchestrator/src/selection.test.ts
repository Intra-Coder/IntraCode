import { describe, expect, test } from "bun:test";
import {
  classifyTicket,
  type CapacityReservation,
  type RunnerOffer,
  type SelectionDecision,
} from "@software-factory/core";
import type { FactoryStore, ProjectRecord, RunRecord } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const now = "2026-12-18T17:00:00.000Z";

function makeProject(
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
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
        "opencode-go/deepseek-v4.1-flash#high",
      ],
      maxAttempts: 2,
    },
    github: {},
    createdAt: now,
    ...overrides,
  };
}

function makeRun(
  overrides: Partial<RunRecord> = {},
): RunRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    projectId: "fixture",
    task: "explore",
    ticketRef: "TICKET-SELECTION",
    prompt: "Ajuste simples de redação",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.5 },
    modelTier: "economy",
    classification: classifyTicket({
      title: "TICKET-SELECTION",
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
        {
          runnerId: "runner-2",
          runnerName: "Runner 2",
          profile: "standard",
          eligible: false,
          selected: false,
          reasons: ["heartbeat stale"],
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

class SelectionMemoryStore {
  projects = new Map<string, ProjectRecord>();
  runs = new Map<string, RunRecord>();
  attempts = new Map<string, string[]>();
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  selectionUpdates: Array<{
    runId: string;
    selection: Record<string, unknown>;
    options?: unknown;
  }> = [];
  private keys = new Set<string>();

  seedProject(project: ProjectRecord): void {
    this.projects.set(project.id, structuredClone(project));
  }

  seedRun(run: RunRecord): void {
    this.runs.set(run.id, structuredClone(run));
  }

  async getProject(id: string): Promise<ProjectRecord | null> {
    const project = this.projects.get(id);
    return project ? structuredClone(project) : null;
  }

  async listProjects(): Promise<ProjectRecord[]> {
    return [...this.projects.values()].map((project) =>
      structuredClone(project),
    );
  }

  async upsertProject(input: {
    id: string;
    name: string;
    repoPath: string;
    gitRemote: string;
    baseBranch?: string;
    policy?: Record<string, unknown>;
    github?: Record<string, unknown>;
  }): Promise<ProjectRecord> {
    const project = makeProject({
      id: input.id,
      name: input.name,
      repoPath: input.repoPath,
      gitRemote: input.gitRemote,
      baseBranch: input.baseBranch ?? "dev",
      policy: input.policy ?? {},
      github: input.github ?? {},
    });
    this.projects.set(project.id, structuredClone(project));
    return project;
  }

  async getRun(id: string): Promise<RunRecord | null> {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }

  async listRuns(): Promise<RunRecord[]> {
    return [...this.runs.values()].map((run) => structuredClone(run));
  }

  async updateRunSelection(
    runId: string,
    selection: Record<string, unknown>,
    options?: unknown,
  ): Promise<RunRecord | null> {
    const run = this.runs.get(runId);
    if (!run) return null;
    run.selection = structuredClone(selection);
    this.selectionUpdates.push({
      runId,
      selection: structuredClone(selection),
      options,
    });
    return structuredClone(run);
  }

  async reserveAttempt(
    id: string,
    runner: string,
    prior: string[],
    spec: string,
    _policy: Record<string, unknown>,
    _fencingToken: number,
    options: {
      selection?: Record<string, unknown>;
      selectionEvent?: {
        type: string;
        data: Record<string, unknown>;
        idempotencyKey?: string;
      };
    } = {},
  ): Promise<boolean> {
    const run = this.runs.get(id);
    if (!run || run.assignedRunner !== runner) return false;
    const current = this.attempts.get(id) ?? [];
    if (
      current.length !== prior.length ||
      current.some((entry, index) => entry !== prior[index])
    )
      return false;
    current.push(spec);
    this.attempts.set(id, current);
    if (options.selection) {
      run.selection = structuredClone(options.selection);
      this.selectionUpdates.push({
        runId: id,
        selection: structuredClone(options.selection),
        options: { runnerId: runner, fencingToken: _fencingToken },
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
    return true;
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
    this.events.push({ runId, type, data: structuredClone(data), idempotencyKey });
  }

  async getEvents(runId: string) {
    return this.events
      .filter((event) => event.runId === runId)
      .map((event) => ({ ...event, createdAt: now }));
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

  async getMission() {
    return null;
  }

  async listProofs() {
    return [];
  }

  async getRunPublication() {
    return null;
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

describe("orchestrator deterministic selection in permit", () => {
  test("applies the selection decision, filters forbidden catalog entries and persists the explanation", async () => {
    const store = new SelectionMemoryStore();
    store.seedProject(
      makeProject({
        policy: {
          autonomy: 0,
          allowedModels: [
            "opencode-go/deepseek-v4.1-flash-fast#low",
            "opencode-go/deepseek-v4.1-flash-fast#high",
            "opencode-go/deepseek-v4.1-flash#low",
            "opencode-go/deepseek-v4.1-flash#high",
          ],
          forbiddenModels: [
            "opencode-go/deepseek-v4.1-flash-fast",
          ],
          forbiddenProviders: ["forbidden-provider"],
          maxAttempts: 2,
        },
      }),
    );
    const risky = classifyTicket({
      title: "Migração de permissão de autorização",
      body: "Ajustar contrato concorrente e validar banco",
    });
    const run = makeRun({
      modelTier: "premium",
      classification: risky,
    });
    store.seedRun(run);
    const handler = createOrchestratorFetch(store as unknown as FactoryStore, {});

    const permit = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available: [
          "opencode-go/deepseek-v4.1-flash-fast",
          "opencode-go/deepseek-v4.1-flash",
          "forbidden-provider/model-x",
        ],
        attempted: [],
      },
    );
    expect(permit.status).toBe(200);
    expect(permit.body.candidate).toEqual({
      harness: "opencode",
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      effort: "high",
    });
    expect(permit.body.selection).toBeDefined();
    const decision = permit.body.selection as SelectionDecision;
    expect(decision.choice?.spec).toBe(
      "opencode-go/deepseek-v4.1-flash#high",
    );
    expect(decision.choice?.runnerId).toBe("runner-1");
    expect(decision.alternatives.map((entry) => entry.spec)).toContain(
      "opencode-go/deepseek-v4.1-flash#low",
    );
    expect(decision.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "forbidden by policy",
    );
    expect(store.selectionUpdates).toHaveLength(1);
    expect(store.selectionUpdates[0]?.runId).toBe(run.id);
    expect(store.attempts.get(run.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash#high",
    ]);
    const selectedEvent = store.events.find(
      (event) => event.type === "selection.decided",
    );
    expect(selectedEvent?.data.choice).toMatchObject({
      spec: "opencode-go/deepseek-v4.1-flash#high",
      effort: "high",
      runnerId: "runner-1",
    });
    expect(selectedEvent?.data.alternatives).toBeDefined();
    expect(selectedEvent?.data.rejected).toBeDefined();
    expect(JSON.stringify(store.events)).not.toContain("TOP_SECRET");

    const detail = await request(handler, "GET", `/api/runs/${run.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.selectionDecision).toEqual(decision);
    expect(detail.body.run.selection?.decision).toEqual(decision);
    const explanation = await request(
      handler,
      "GET",
      `/api/runs/${run.id}/selection`,
    );
    expect(explanation.status).toBe(200);
    expect(explanation.body.decision).toEqual(decision);
    expect(explanation.body.explanation.join("\n")).toContain(
      "opencode-go/deepseek-v4.1-flash#high",
    );
    expect(explanation.body.explanation.join("\n")).toContain("Rejeitadas");
  });

  test("rejects untrusted available/attempted entries without echoing them", async () => {
    const store = new SelectionMemoryStore();
    store.seedProject(makeProject());
    const run = makeRun();
    store.seedRun(run);
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    for (const body of [
      {
        runnerId: "runner-1",
        available: ["provider/model with private text"],
        attempted: [],
      },
      {
        runnerId: "runner-1",
        available: ["provider/model"],
        attempted: ["x".repeat(300)],
      },
      {
        runnerId: "runner-1",
        available: Array.from(
          { length: 257 },
          () => "provider/model",
        ),
        attempted: [],
      },
    ]) {
      const response = await request(
        handler,
        "POST",
        `/api/runs/${run.id}/permit`,
        body,
      );
      expect(response.status).toBe(400);
      const serialized = JSON.stringify(response.body);
      expect(serialized).not.toContain("private text");
      expect(serialized).not.toContain("x".repeat(300));
      expect(response.body.error).toContain("provider/model");
      expect(serialized.length).toBeLessThan(600);
    }
    expect(store.attempts.get(run.id)).toBeUndefined();
  });

  test("does not emit selection.decided when fenced selection persistence is refused", async () => {
    const store = new SelectionMemoryStore();
    store.seedProject(
      makeProject({
        policy: {
          autonomy: 0,
          allowedModels: ["opencode-go/deepseek-v4.1-flash#low"],
          forbiddenProviders: ["opencode-go"],
        },
      }),
    );
    const run = makeRun();
    store.seedRun(run);
    (
      store as unknown as {
        updateRunSelection: () => Promise<null>;
      }
    ).updateRunSelection = async () => null;
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available: ["opencode-go/deepseek-v4.1-flash"],
        attempted: [],
      },
    );
    expect(response.status).toBe(409);
    expect(response.body.error).toBe("inactive assignment");
    expect(
      store.events.some((event) => event.type === "selection.decided"),
    ).toBe(false);
    expect(store.selectionUpdates).toHaveLength(0);
  });

  test("returns no candidate without reserving an attempt when selection has no eligible alternative", async () => {
    const store = new SelectionMemoryStore();
    store.seedProject(
      makeProject({
        policy: {
          autonomy: 0,
          allowedModels: ["opencode-go/deepseek-v4.1-flash#low"],
          forbiddenProviders: ["opencode-go"],
        },
      }),
    );
    const run = makeRun();
    store.seedRun(run);
    const handler = createOrchestratorFetch(store as unknown as FactoryStore, {});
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
    expect(permit.body).toBeNull();
    expect(store.attempts.get(run.id)).toBeUndefined();
    expect(store.selectionUpdates).toHaveLength(1);
    const decision = store.selectionUpdates[0]!.selection
      .decision as SelectionDecision;
    expect(decision.choice).toBeNull();
    expect(decision.reasons.join(" ")).toContain(
      "provider opencode-go forbidden by policy",
    );
    const rejectedEvent = store.events.find(
      (event) => event.type === "selection.decided",
    );
    expect(rejectedEvent?.data.outcome).toBe("rejected");
    expect(
      store.events.filter((event) => event.type === "model.attempt"),
    ).toHaveLength(0);
    const detail = await request(handler, "GET", `/api/runs/${run.id}`);
    expect(detail.body.selectionDecision.choice).toBeNull();
    expect(detail.body.selectionDecision.reasons.join(" ")).toContain(
      "forbidden by policy",
    );
  });

  test("walks ordered alternatives across attempts and enforces maxAttempts", async () => {
    const store = new SelectionMemoryStore();
    store.seedProject(
      makeProject({
        policy: {
          autonomy: 0,
          allowedModels: [
            "opencode-go/deepseek-v4.1-flash-fast#low",
            "opencode-go/deepseek-v4.1-flash#low",
          ],
          maxAttempts: 2,
        },
      }),
    );
    const run = makeRun();
    store.seedRun(run);
    const handler = createOrchestratorFetch(store as unknown as FactoryStore, {});
    const available = [
      "opencode-go/deepseek-v4.1-flash-fast",
      "opencode-go/deepseek-v4.1-flash",
    ];
    const first = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      { runnerId: "runner-1", available, attempted: [] },
    );
    expect(first.body.candidate).toMatchObject({
      model: "deepseek-v4.1-flash-fast",
      effort: "low",
    });
    const second = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available,
        attempted: ["opencode-go/deepseek-v4.1-flash-fast#low"],
      },
    );
    expect(second.body.candidate).toMatchObject({
      model: "deepseek-v4.1-flash",
      effort: "low",
    });
    const third = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available,
        attempted: [
          "opencode-go/deepseek-v4.1-flash-fast#low",
          "opencode-go/deepseek-v4.1-flash#low",
        ],
      },
    );
    expect(third.body).toBeNull();
    expect(store.attempts.get(run.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash-fast#low",
      "opencode-go/deepseek-v4.1-flash#low",
    ]);
  });

  test("validates the new selection policy fields on project registration", async () => {
    const store = new SelectionMemoryStore();
    const handler = createOrchestratorFetch(store as unknown as FactoryStore, {});
    const invalid = await request(handler, "POST", "/api/projects", {
      id: "invalid-policy",
      name: "Invalid",
      repoPath: "/tmp/repo",
      gitRemote: "local",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
        forbiddenProviders: [""],
        privacy: "secret",
        minQuality: "ultra",
        allowedEfforts: ["extreme"],
        maxAttemptCostUsd: -1,
      },
    });
    expect(invalid.status).toBe(400);
    const message = String(invalid.body.error);
    for (const key of [
      "forbiddenProviders",
      "privacy",
      "minQuality",
      "allowedEfforts",
      "maxAttemptCostUsd",
    ]) {
      expect(message).toContain(key);
    }
    expect(store.projects.has("invalid-policy")).toBe(false);

    const valid = await request(handler, "POST", "/api/projects", {
      id: "valid-policy",
      name: "Valid",
      repoPath: "/tmp/repo",
      gitRemote: "local",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
        forbiddenProviders: ["bad-provider"],
        privacy: "restricted",
        minQuality: "medium",
        allowedEfforts: ["low", "medium"],
        maxAttemptCostUsd: 0.1,
      },
    });
    expect(valid.status).toBe(201);
    expect(store.projects.has("valid-policy")).toBe(true);
  });
});
