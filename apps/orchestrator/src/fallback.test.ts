import { describe, expect, test } from "bun:test";
import {
  FALLBACK_TAXONOMY_VERSION,
  classifyTicket,
  type CapacityReservation,
  type RunnerOffer,
  type SelectionDecision,
} from "@software-factory/core";
import type {
  FactoryStore,
  ProjectRecord,
  RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const now = "2026-12-18T18:00:00.000Z";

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
        "alpha/model-one#low",
        "beta/model-one#low",
        "alpha/model-two#low",
      ],
      maxAttempts: 3,
    },
    github: {},
    createdAt: now,
    ...overrides,
  };
}

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    projectId: "fixture",
    task: "explore",
    ticketRef: "TICKET-FALLBACK",
    prompt: "fallback prompt secret-value-xyz",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.5 },
    modelTier: "economy",
    classification: classifyTicket({
      title: "TICKET-FALLBACK",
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

class FallbackMemoryStore {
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

  async getRun(id: string): Promise<RunRecord | null> {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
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
      error?: string;
      result?: Record<string, unknown>;
    } = {},
  ): Promise<RunRecord | null> {
    const run = this.runs.get(runId);
    if (!run) return null;
    run.status = status;
    if (options.error !== undefined) run.error = options.error;
    if (options.result !== undefined) run.result = structuredClone(options.result);
    if (["failed", "blocked", "cancelled", "expired", "succeeded"].includes(status))
      run.finishedAt = now;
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
    this.events.push({
      runId,
      type,
      data: structuredClone(data),
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  async getEvents(runId: string) {
    return this.events
      .filter((event) => event.runId === runId)
      .map((event) => ({ ...event, createdAt: now }));
  }

  async listQuotas() {
    return [];
  }

  async listApplicableBudgets() {
    return [];
  }

  async listSharedResourceReservations() {
    return [];
  }

  async reconcileSharedResources() {
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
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

describe("orchestrator fallback by classified cause", () => {
  test("quota exhausted fallback chooses another authorized provider and audits cause, alternatives and effective choice", async () => {
    const store = new FallbackMemoryStore();
    store.seedProject(makeProject());
    const run = makeRun();
    store.seedRun(run);
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const available = [
      "alpha/model-one",
      "beta/model-one",
      "alpha/model-two",
    ];
    const first = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      { runnerId: "runner-1", available, attempted: [] },
    );
    expect(first.status).toBe(200);
    expect(first.body.candidate).toMatchObject({
      provider: "alpha",
      model: "model-one",
      effort: "low",
    });
    const previousSpec = first.body.selection.choice.spec as string;
    const failed = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/events`,
      {
        runnerId: "runner-1",
        type: "model.failed",
        data: {
          model: previousSpec,
          reason: "quota",
          fallbackEvidence: [
            { source: "harness", code: "quota-exhausted", status: 429 },
          ],
          agentText: "private reasoning secret-value-xyz",
        },
      },
    );
    expect(failed.status).toBe(201);
    const second = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      { runnerId: "runner-1", available, attempted: [previousSpec] },
    );
    expect(second.status).toBe(200);
    expect(second.body.blocked).toBeUndefined();
    expect(second.body.candidate.provider).toBe("beta");
    expect(
      (second.body.selection as SelectionDecision).fallback,
    ).toMatchObject({
      cause: "quota-exhausted",
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      fallbackAllowed: true,
      allowedDimensions: ["provider", "model"],
      outcome: "selected",
      blockedReason: null,
    });
    expect(
      (second.body.selection as SelectionDecision).fallback?.changedDimensions,
    ).toContain("provider");
    expect(store.attempts.get(run.id)).toHaveLength(2);
    const decided = store.events.filter(
      (event) => event.type === "selection.decided",
    );
    expect(decided.at(-1)?.data).toMatchObject({
      outcome: "selected",
      fallback: {
        cause: "quota-exhausted",
        outcome: "selected",
      },
      choice: { provider: "beta" },
    });
    const detail = await request(handler, "GET", `/api/runs/${run.id}`);
    expect(detail.body.selectionDecision).toEqual(second.body.selection);
    expect(detail.body.selectionDecision.fallback.cause).toBe(
      "quota-exhausted",
    );
    expect(JSON.stringify(store.events)).not.toContain("secret-value-xyz");
  });

  test("invalid authorization closes without fallback and never reserves a new attempt", async () => {
    const store = new FallbackMemoryStore();
    store.seedProject(makeProject());
    const run = makeRun();
    store.seedRun(run);
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const available = [
      "alpha/model-one",
      "beta/model-one",
      "alpha/model-two",
    ];
    const first = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      { runnerId: "runner-1", available, attempted: [] },
    );
    const previousSpec = first.body.selection.choice.spec as string;
    await request(handler, "POST", `/api/runs/${run.id}/events`, {
      runnerId: "runner-1",
      type: "model.failed",
      data: {
        model: previousSpec,
        reason: "authorization",
        fallbackEvidence: [
          { source: "harness", code: "permission-denied", status: 403 },
        ],
      },
    });
    const blocked = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      { runnerId: "runner-1", available, attempted: [previousSpec] },
    );
    expect(blocked.status).toBe(200);
    expect(blocked.body.blocked).toBe(true);
    expect(blocked.body.reason).toBe("invalid-authorization");
    expect(blocked.body.selection.choice).toBeNull();
    expect(blocked.body.selection.fallback).toMatchObject({
      cause: "invalid-authorization",
      fallbackAllowed: false,
      outcome: "blocked",
      blockedReason: "invalid-authorization does not allow fallback",
    });
    expect(store.attempts.get(run.id)).toHaveLength(1);
    const current = await store.getRun(run.id);
    expect(current?.status).toBe("blocked");
    expect(current?.result?.reason).toBe("invalid-authorization");
    expect(
      (current?.result?.fallback as Record<string, unknown>).cause,
    ).toBe("invalid-authorization");
    expect(
      store.events.filter(
        (event) =>
          event.type === "model.attempt" &&
          event.data.model !== previousSpec,
      ),
    ).toHaveLength(0);
    expect(
      store.events.some(
        (event) =>
          event.type === "fallback.blocked" &&
          event.data.cause === "invalid-authorization",
      ),
    ).toBe(true);
    expect(JSON.stringify(store.events)).not.toContain("secret-value-xyz");
  });

  test("blocks with registered impediment and no new attempt when no alternative satisfies the cause", async () => {
    const store = new FallbackMemoryStore();
    store.seedProject(
      makeProject({
        policy: {
          autonomy: 0,
          allowedModels: [
            "alpha/model-one#low",
            "alpha/model-two#low",
          ],
          forbiddenModels: ["alpha/model-two"],
          maxAttempts: 3,
        },
      }),
    );
    const run = makeRun();
    store.seedRun(run);
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const available = ["alpha/model-one", "alpha/model-two"];
    const first = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      { runnerId: "runner-1", available, attempted: [] },
    );
    const previousSpec = first.body.selection.choice.spec as string;
    await request(handler, "POST", `/api/runs/${run.id}/events`, {
      runnerId: "runner-1",
      type: "model.failed",
      data: {
        model: previousSpec,
        reason: "unavailable",
        fallbackCause: "model-unavailable",
        fallbackEvidence: [
          { source: "harness", code: "model-not-found", status: 404 },
        ],
      },
    });
    const blocked = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      { runnerId: "runner-1", available, attempted: [previousSpec] },
    );
    expect(blocked.status).toBe(200);
    expect(blocked.body.blocked).toBe(true);
    expect(blocked.body.reason).toBe("fallback-blocked");
    expect(blocked.body.selection.choice).toBeNull();
    expect(blocked.body.selection.fallback).toMatchObject({
      cause: "model-unavailable",
      outcome: "blocked",
      blockedReason: "no-eligible-alternative",
    });
    expect(blocked.body.selection.reasons.join(" ")).toContain(
      "model-unavailable",
    );
    expect(store.attempts.get(run.id)).toHaveLength(1);
    const current = await store.getRun(run.id);
    expect(current?.status).toBe("blocked");
    expect(current?.result?.reason).toBe("fallback-blocked");
    expect(current?.error).toContain("model-unavailable");
    expect(current?.error).not.toContain("secret-value-xyz");
    const event = store.events.find(
      (entry) => entry.type === "fallback.blocked",
    );
    expect(event?.data).toMatchObject({
      reason: "fallback-blocked",
      cause: "model-unavailable",
      allowedDimensions: ["model"],
    });
    expect(JSON.stringify(event?.data)).not.toContain("secret-value-xyz");
    expect(
      store.events.filter(
        (entry) =>
          entry.type === "model.attempt" &&
          entry.data.model !== previousSpec,
      ),
    ).toHaveLength(0);
  });
});
