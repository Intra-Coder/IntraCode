import { describe, expect, test } from "bun:test";
import {
  COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1,
  computeCostPerAcceptedDeliveryMetrics,
  evaluateMaintenanceAdmission,
  type MaintenanceAdmissionDecision,
  type RetroIntegratedDeliveryRecord,
  type RetroProposalDraft,
  type RetroTriggerConfig,
} from "@software-factory/core";
import type {
  ProjectRecord,
  RetroProposalRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const now = "2026-01-04T00:00:00.000Z";

function makeProject(
  id: string,
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id,
    name: id,
    repoPath: `/tmp/${id}`,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 0,
      allowedModels: ["fixture/model-a#low"],
      maxAttempts: 2,
      maxAttemptCostUsd: 0.25,
      maxConcurrentRuns: 1,
    },
    github: {},
    createdAt: now,
    ...overrides,
  };
}

function delivery(
  overrides: Partial<RetroIntegratedDeliveryRecord> & Record<string, unknown> = {},
): RetroIntegratedDeliveryRecord & Record<string, unknown> {
  return {
    runId: "11111111-1111-4111-8111-111111111111",
    projectId: "project-a",
    task: "implement",
    ticketRef: "T-1",
    status: "succeeded",
    createdAt: "2026-01-01T10:00:00.000Z",
    integratedAt: "2026-01-01T11:00:00.000Z",
    acceptedAt: "2026-01-01T11:30:00.000Z",
    acceptanceState: "delivery-accepted",
    publication: {
      repository: "acme/app",
      branch: "factory/run/11111111",
      commitSha: "a".repeat(40),
      prNumber: 11,
      prUrl: "https://github.example/acme/app/pull/11",
    },
    usage: {
      attempts: 1,
      succeeded: 1,
      failed: 0,
      costUsd: 0.1,
      durationMs: 1000,
      tokens: 100,
      failureCauses: [],
    },
    proofs: [
      {
        kind: "delivery",
        validity: "current",
        evaluatedCommit: "a".repeat(40),
        evidence: [{ kind: "code-delivery", checksum: "b".repeat(64) }],
      },
    ],
    artifacts: [{ kind: "run-summary", checksum: "c".repeat(64) }],
    ...overrides,
  };
}

class MemoryRetroStore {
  projects = new Map<string, ProjectRecord>();
  deliveries: Array<RetroIntegratedDeliveryRecord> = [];
  proposals: RetroProposalRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
    createdAt: string;
  }> = [];
  budgets = new Map<
    string,
    { limitUsd: number; reservedUsd: number }
  >();
  capacities = new Map<string, { maxConcurrentRuns: number }>();
  activeMaintenanceRuns = new Map<string, number>();
  runs: unknown[] = [];
  triggers: unknown[] = [];
  createRunCalls = 0;
  createTriggerCalls = 0;
  admissionCalls: Array<SearchParamsLike> = [];
  private keys = new Set<string>();
  private sequence = 0;

  seedProject(project: ProjectRecord): void {
    this.projects.set(project.id, structuredClone(project));
  }

  seedDeliveries(deliveries: RetroIntegratedDeliveryRecord[]): void {
    this.deliveries.push(...deliveries.map((entry) => structuredClone(entry)));
  }

  seedMaintenance(
    projectId: string,
    input: { budgetUsd?: number; reservedUsd?: number; maxConcurrentRuns?: number; activeRuns?: number },
  ): void {
    if (input.budgetUsd !== undefined) {
      this.budgets.set(`maintenance:${projectId}`, {
        limitUsd: input.budgetUsd,
        reservedUsd: input.reservedUsd ?? 0,
      });
    }
    if (input.maxConcurrentRuns !== undefined) {
      this.capacities.set(projectId, {
        maxConcurrentRuns: input.maxConcurrentRuns,
      });
    }
    if (input.activeRuns !== undefined) {
      this.activeMaintenanceRuns.set(projectId, input.activeRuns);
    }
  }

  async getProject(id: string): Promise<ProjectRecord | null> {
    const value = this.projects.get(id);
    return value ? structuredClone(value) : null;
  }

  async listProjects(): Promise<ProjectRecord[]> {
    return [...this.projects.values()]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((value) => structuredClone(value));
  }

  async setProjectRetroConfig(
    projectId: string,
    config: RetroTriggerConfig,
  ): Promise<ProjectRecord | null> {
    const project = this.projects.get(projectId);
    if (!project) return null;
    project.retroConfig = structuredClone(config);
    return structuredClone(project);
  }

  async clearProjectRetroConfig(
    projectId: string,
  ): Promise<ProjectRecord | null> {
    const project = this.projects.get(projectId);
    if (!project) return null;
    project.retroConfig = null;
    return structuredClone(project);
  }

  async listRetroIntegratedDeliveries(
    projectId: string,
  ): Promise<RetroIntegratedDeliveryRecord[]> {
    return this.deliveries
      .filter((entry) => entry.projectId === projectId)
      .map((entry) => structuredClone(entry));
  }

  async createRetroProposal(
    input: RetroProposalDraft & { id?: string },
  ): Promise<RetroProposalRecord> {
    const id = input.id ?? crypto.randomUUID();
    const record: RetroProposalRecord = {
      ...structuredClone(input),
      id,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };
    this.proposals.push(record);
    await this.addEvent(
      null,
      "retro.proposal-recorded",
      {
        proposalId: id,
        projectId: record.projectId,
        status: record.status,
        contractVersion: record.contractVersion,
        trigger: record.trigger,
        inputChecksum: record.inputChecksum,
        selectedRunIds: record.origin.selectedRunIds,
        selectedPrs: record.origin.selectedPrs,
        metricRefs: record.origin.metricRefs,
        artifacts: record.artifacts,
        requiresHumanDecision: true,
        authorizesEffect: false,
      },
      `retro:proposal:${id}`,
    );
    return structuredClone(record);
  }

  async listRetroProposals(
    options: {
      projectId?: string;
      status?: string;
      limit?: number;
    } = {},
  ): Promise<RetroProposalRecord[]> {
    const limit = options.limit ?? 100;
    return this.proposals
      .filter(
        (proposal) =>
          (!options.projectId || proposal.projectId === options.projectId) &&
          (!options.status || proposal.status === options.status),
      )
      .sort((left, right) => {
        const created = right.createdAt.localeCompare(left.createdAt);
        if (created !== 0) return created;
        return right.id.localeCompare(left.id);
      })
      .slice(0, limit)
      .map((proposal) => structuredClone(proposal));
  }

  async getRetroProposal(id: string): Promise<RetroProposalRecord | null> {
    const proposal = this.proposals.find((entry) => entry.id === id);
    return proposal ? structuredClone(proposal) : null;
  }

  async getMaintenanceAdmission(input: {
    projectId: string;
    task: string;
  }): Promise<MaintenanceAdmissionDecision> {
    this.admissionCalls.push({ ...input } as SearchParamsLike);
    const budget = this.budgets.get(`maintenance:${input.projectId}`);
    const capacity = this.capacities.get(input.projectId);
    return evaluateMaintenanceAdmission({
      projectId: input.projectId,
      task: input.task as never,
      budget: budget
        ? { limitUsd: budget.limitUsd, reservedUsd: budget.reservedUsd }
        : null,
      capacity: capacity
        ? { maxConcurrentRuns: capacity.maxConcurrentRuns }
        : null,
      activeMaintenanceRuns:
        this.activeMaintenanceRuns.get(input.projectId) ?? 0,
    });
  }

  async getCostPerAcceptedDeliveryMetrics(
    options: {
      projectId?: string;
      runId?: string;
      missionId?: string;
    } = {},
  ) {
    const deliveries = this.deliveries.filter(
      (entry) =>
        !options.projectId || entry.projectId === options.projectId,
    );
    const runs = deliveries.map((entry) => ({
      runId: entry.runId,
      projectId: entry.projectId,
      missionId: null,
      task: entry.task,
      ticketRef: entry.ticketRef,
      status: entry.status,
      createdAt: entry.createdAt ?? entry.integratedAt,
      acceptanceState: entry.acceptanceState,
    }));
    const usage = deliveries.flatMap((entry) =>
      entry.usage
        ? [{ runId: entry.runId, attempt: 1, costUsd: entry.usage.costUsd }]
        : [],
    );
    return computeCostPerAcceptedDeliveryMetrics(
      { runs, usage },
      {
        definition: COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1,
        scope: options.projectId
          ? { kind: "project", id: options.projectId }
          : { kind: "global", id: null },
        now,
      },
    );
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
      createdAt: now,
    });
  }

  async listEvents(
    options: { types?: string[]; runId?: string; limit?: number } = {},
  ) {
    return this.events
      .filter(
        (event) =>
          (!options.types?.length || options.types.includes(event.type)) &&
          (!options.runId || event.runId === options.runId),
      )
      .slice(0, options.limit ?? 100)
      .map((event) => ({ ...structuredClone(event), id: ++this.sequence }));
  }

  async getStatusSummary() {
    return {
      projects: await this.listProjects(),
      runners: [],
      runsByStatus: {},
      recentRuns: [],
      capacityReservations: [],
      offers: [],
      recentTriggers: [],
      triggerEvents: [],
      failureMetrics: {},
      flowMetrics: null,
      reliabilityMetrics: null,
      generatedAt: now,
    };
  }

  async listRunners() {
    return [];
  }

  async listCapacityReservations() {
    return [];
  }

  async getReconciliationState() {
    return null;
  }

  async listAttemptUsage() {
    return [];
  }

  async createRun() {
    this.createRunCalls += 1;
    throw new Error("retro proposal must not create a Run");
  }

  async createTrigger() {
    this.createTriggerCalls += 1;
    throw new Error("retro proposal must not create a Trigger");
  }
}

type SearchParamsLike = Record<string, unknown>;

async function request(
  handler: (request: Request) => Promise<Response>,
  method: "GET" | "POST" | "DELETE" | "PUT",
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

function fixtureStore(): {
  store: MemoryRetroStore;
  handler: (request: Request) => Promise<Response>;
} {
  const store = new MemoryRetroStore();
  store.seedProject(makeProject("project-a"));
  store.seedProject(makeProject("project-b"));
  store.seedProject(makeProject("project-c"));
  store.seedProject(makeProject("project-empty"));
  store.seedMaintenance("project-a", {
    budgetUsd: 1,
    maxConcurrentRuns: 2,
    activeRuns: 0,
  });
  store.seedMaintenance("project-c", {
    budgetUsd: 0.5,
    reservedUsd: 0.5,
    maxConcurrentRuns: 1,
    activeRuns: 0,
  });
  store.seedMaintenance("project-empty", {
    budgetUsd: 1,
    maxConcurrentRuns: 1,
    activeRuns: 0,
  });
  const promptSecret = "PROMPT-SECRET-55";
  const errorSecret = "ERROR-SECRET-55";
  const reasoning = "private reasoning chain 55";
  store.seedDeliveries([
    delivery({
      runId: "a1",
      projectId: "project-a",
      integratedAt: "2026-01-01T11:00:00.000Z",
      acceptedAt: "2026-01-01T11:30:00.000Z",
      ticketRef: "T-A1",
      usage: {
        attempts: 1,
        succeeded: 1,
        failed: 0,
        costUsd: 0.1,
        durationMs: 1000,
        tokens: 100,
        failureCauses: [],
      },
    }),
    delivery({
      runId: "a2",
      projectId: "project-a",
      ticketRef: "T-A2 known-secret-55 ghp_abcdefghijklmnopqrstuvwxyz012345",
      integratedAt: "2026-01-02T11:00:00.000Z",
      acceptedAt: "2026-01-02T11:30:00.000Z",
      usage: {
        attempts: 2,
        succeeded: 1,
        failed: 1,
        costUsd: 0.1,
        durationMs: 2000,
        tokens: 200,
        failureCauses: ["quota-exhausted"],
      },
      publication: {
        repository: "acme/app",
        branch: "factory/run/a2",
        commitSha: "d".repeat(40),
        prNumber: 12,
        prUrl: "https://github.example/acme/app/pull/12",
      },
      prompt: promptSecret,
      error: errorSecret,
      reasoning,
    }),
    delivery({
      runId: "a3",
      projectId: "project-a",
      ticketRef: "T-A3",
      integratedAt: "2026-01-03T11:00:00.000Z",
      acceptedAt: "2026-01-03T11:30:00.000Z",
      usage: {
        attempts: 1,
        succeeded: 1,
        failed: 0,
        costUsd: 0.3,
        durationMs: 1000,
        tokens: 300,
        failureCauses: [],
      },
      publication: {
        repository: "acme/app",
        branch: "factory/run/a3",
        commitSha: "e".repeat(40),
        prNumber: 13,
        prUrl: "https://github.example/acme/app/pull/13",
      },
    }),
    delivery({
      runId: "x1",
      projectId: "project-x",
      integratedAt: "2026-01-03T11:00:00.000Z",
      ticketRef: "T-X1",
    }),
  ]);
  return {
    store,
    handler: createOrchestratorFetch(store as any, {}, {
      knownSecrets: ["known-secret-55"],
    }),
  };
}

describe("orchestrator retro proposal contract", () => {
  test("configures sample and period triggers and validates input", async () => {
    const { store, handler } = fixtureStore();

    const initial = await request(
      handler,
      "GET",
      "/api/projects/project-a/retro-config",
    );
    expect(initial.status).toBe(200);
    expect(initial.body).toEqual({
      projectId: "project-a",
      configured: false,
      trigger: null,
    });

    const configured = await request(
      handler,
      "POST",
      "/api/projects/project-a/retro-config",
      { trigger: { kind: "sample", sampleSize: 2 } },
    );
    expect(configured.status).toBe(201);
    expect(configured.body).toMatchObject({
      projectId: "project-a",
      configured: true,
      trigger: { kind: "sample", sampleSize: 2 },
    });
    expect((await store.getProject("project-a"))?.retroConfig).toEqual({
      kind: "sample",
      sampleSize: 2,
    });
    const configuredEvent = store.events.find(
      (event) => event.type === "retro.configured",
    );
    expect(configuredEvent?.data).toEqual({
      projectId: "project-a",
      trigger: { kind: "sample", sampleSize: 2 },
    });

    const period = await request(
      handler,
      "POST",
      "/api/projects/project-a/retro-config",
      {
        trigger: {
          kind: "period",
          since: "2026-01-02T00:00:00.000Z",
          until: "2026-01-04T00:00:00.000Z",
        },
      },
    );
    expect(period.status).toBe(201);
    expect(period.body.trigger).toEqual({
      kind: "period",
      since: "2026-01-02T00:00:00.000Z",
      until: "2026-01-04T00:00:00.000Z",
    });

    const invalid = await request(
      handler,
      "POST",
      "/api/projects/project-a/retro-config",
      { trigger: { kind: "sample", sampleSize: 0 } },
    );
    expect(invalid.status).toBe(400);
    const secret = await request(
      handler,
      "POST",
      "/api/projects/project-a/retro-config",
      {
        trigger: {
          kind: "period",
          since: "known-secret-55",
          until: "2026-01-01T00:00:00.000Z",
        },
      },
    );
    expect(secret.status).toBe(400);
    const missingProject = await request(
      handler,
      "POST",
      "/api/projects/missing/retro-config",
      { trigger: { kind: "sample", sampleSize: 1 } },
    );
    expect(missingProject.status).toBe(404);
    const deleted = await request(
      handler,
      "DELETE",
      "/api/projects/project-a/retro-config",
    );
    expect(deleted.status).toBe(200);
    const clearedEvent = store.events.find(
      (event) =>
        event.type === "retro.config-cleared" &&
        event.data.projectId === "project-a",
    );
    expect(clearedEvent?.data).toMatchObject({
      projectId: "project-a",
      previousTrigger: {
        kind: "period",
        since: "2026-01-02T00:00:00.000Z",
        until: "2026-01-04T00:00:00.000Z",
      },
    });
  });

  test("sample of integrated PRs produces a sanitized pending proposal without creating Run or Trigger", async () => {
    const { store, handler } = fixtureStore();
    await request(
      handler,
      "POST",
      "/api/projects/project-a/retro-config",
      { trigger: { kind: "sample", sampleSize: 2 } },
    );
    const beforeRuns = store.runs.length;
    const beforeTriggers = store.triggers.length;
    const beforeProposals = store.proposals.length;

    const created = await request(
      handler,
      "POST",
      "/api/projects/project-a/retro",
      { requestedBy: "operator-55" },
    );
    expect(created.status).toBe(201);
    const proposal = created.body;
    expect(proposal.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(proposal.projectId).toBe("project-a");
    expect(proposal.status).toBe("pending");
    expect(proposal.requiresHumanDecision).toBe(true);
    expect(proposal.authorizesEffect).toBe(false);
    expect(proposal.contractVersion).toBe(1);
    expect(proposal.trigger).toEqual({ kind: "sample", sampleSize: 2 });
    expect(proposal.problem).toContain("1 de 3");
    expect(proposal.hypothesis.length).toBeGreaterThan(10);
    expect(proposal.expectedMetric).toMatchObject({
      definitionId: "cost-per-accepted-delivery",
      definitionVersion: 1,
      definitionHash: COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash,
      metric: "costPerAcceptedDeliveryUsd",
      baseline: 0.166667,
      target: 0.15,
      unit: "usd",
    });
    expect(proposal.estimatedCostUsd).toBe(0.2);
    expect(proposal.suggestedScope).toMatchObject({
      tasks: ["implement"],
      maxRuns: 1,
      estimatedDeliveries: 1,
    });
    expect(proposal.origin).toMatchObject({
      source: "task-retro",
      contractVersion: 1,
      projectId: "project-a",
      requestedBy: "operator-55",
      trigger: { kind: "sample", sampleSize: 2 },
      selectedRunIds: ["a2", "a3"],
      maintenance: {
        allowed: true,
        reason: "allowed",
      },
    });
    expect(proposal.origin.selectedPrs).toEqual([
      {
        runId: "a2",
        repository: "acme/app",
        prNumber: 12,
        prUrl: "https://github.example/acme/app/pull/12",
        commitSha: "d".repeat(40),
      },
      {
        runId: "a3",
        repository: "acme/app",
        prNumber: 13,
        prUrl: "https://github.example/acme/app/pull/13",
        commitSha: "e".repeat(40),
      },
    ]);
    expect(proposal.metrics).toEqual([
      {
        definitionId: "cost-per-accepted-delivery",
        version: 1,
        hash: COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash,
        scope: "project",
        values: {
          acceptedDeliveries: 3,
          runs: 3,
          runsWithoutAcceptedDelivery: 0,
          attempts: 3,
          totalCostUsd: 0.5,
          costPerAcceptedDeliveryUsd: 0.166667,
        },
      },
    ]);
    expect(proposal.evidence.some((entry: any) => entry.kind === "integrated-delivery")).toBe(true);
    expect(proposal.artifacts.map((entry: any) => entry.kind)).toEqual([
      "proposal",
      "evidence",
      "metrics",
    ]);
    expect(proposal.inputChecksum).toMatch(/^[0-9a-f]{64}$/);

    const serialized = JSON.stringify(proposal);
    for (const secret of [
      "PROMPT-SECRET-55",
      "ERROR-SECRET-55",
      "private reasoning chain 55",
      "known-secret-55",
      "ghp_abcdefghijklmnopqrstuvwxyz012345",
    ]) {
      expect(serialized).not.toContain(secret);
    }

    expect(store.runs.length).toBe(beforeRuns);
    expect(store.triggers.length).toBe(beforeTriggers);
    expect(store.createRunCalls).toBe(0);
    expect(store.createTriggerCalls).toBe(0);
    expect(store.proposals.length).toBe(beforeProposals + 1);
    expect(store.admissionCalls.at(-1)).toEqual({
      projectId: "project-a",
      task: "retro",
    });

    const recordedEvents = store.events.filter(
      (event) => event.type === "retro.proposal-recorded",
    );
    expect(recordedEvents).toHaveLength(1);
    expect(recordedEvents[0]!.data).toMatchObject({
      proposalId: proposal.id,
      projectId: "project-a",
      status: "pending",
      contractVersion: 1,
      trigger: { kind: "sample", sampleSize: 2 },
      selectedRunIds: ["a2", "a3"],
      requiresHumanDecision: true,
      authorizesEffect: false,
    });
    const eventText = JSON.stringify(store.events);
    for (const secret of [
      "PROMPT-SECRET-55",
      "ERROR-SECRET-55",
      "private reasoning chain 55",
      "known-secret-55",
      "ghp_abcdefghijklmnopqrstuvwxyz012345",
    ]) {
      expect(eventText).not.toContain(secret);
    }

    const list = await request(
      handler,
      "GET",
      "/api/retro-proposals?projectId=project-a&status=pending",
    );
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].id).toBe(proposal.id);

    const detail = await request(
      handler,
      "GET",
      `/api/retro-proposals/${proposal.id}`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body).toEqual(proposal);
    expect(
      (await request(handler, "GET", "/api/retro-proposals/missing")).status,
    ).toBe(404);

    const center = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=project-a",
    );
    expect(center.status).toBe(200);
    expect(center.body).toMatchObject({
      projectId: "project-a",
      counts: { pendingProposals: 1, pendingDecisions: 1 },
      retroProposals: [{ id: proposal.id, status: "pending" }],
      pendingDecisions: [
        {
          id: proposal.id,
          kind: "retro-proposal",
          source: "retro",
          projectId: "project-a",
          proposalId: proposal.id,
          runId: null,
          status: "pending",
        },
      ],
    });
    expect(center.body.pendingDecisions[0].title).toBe(proposal.problem);

    const decisionsAlias = await request(
      handler,
      "GET",
      "/api/decisions?projectId=project-a",
    );
    expect(decisionsAlias.status).toBe(200);
    expect(decisionsAlias.body.retroProposals).toHaveLength(1);

    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.retroProposals).toHaveLength(1);
    expect(status.body.retroProposals[0].id).toBe(proposal.id);
    expect(JSON.stringify(status.body.retroProposals)).not.toContain(
      "PROMPT-SECRET-55",
    );
  });

  test("period trigger and per-request trigger selection respect configured sample and period windows", async () => {
    const { store, handler } = fixtureStore();
    await request(
      handler,
      "POST",
      "/api/projects/project-a/retro-config",
      {
        trigger: {
          kind: "period",
          since: "2026-01-02T12:00:00.000Z",
          until: "2026-01-03T12:00:00.000Z",
        },
      },
    );
    const period = await request(handler, "POST", "/api/projects/project-a/retro", {});
    expect(period.status).toBe(201);
    expect(period.body.trigger).toEqual({
      kind: "period",
      since: "2026-01-02T12:00:00.000Z",
      until: "2026-01-03T12:00:00.000Z",
    });
    expect(period.body.origin.selectedRunIds).toEqual(["a3"]);

    const override = await request(
      handler,
      "POST",
      "/api/projects/project-a/retro",
      { trigger: { kind: "sample", sampleSize: 1 } },
    );
    expect(override.status).toBe(201);
    expect(override.body.trigger).toEqual({ kind: "sample", sampleSize: 1 });
    expect(override.body.origin.selectedRunIds).toEqual(["a3"]);
    expect(store.proposals).toHaveLength(2);
  });

  test("respects dedicated maintenance budget and capacity limits without creating proposals, Runs or Triggers", async () => {
    const { store, handler } = fixtureStore();

    const unconfigured = await request(
      handler,
      "POST",
      "/api/projects/project-b/retro",
      {},
    );
    expect(unconfigured.status).toBe(400);
    expect(unconfigured.body.error).toContain("trigger");

    // project-b has no maintenance limits configured; configure a trigger and
    // verify maintenance limits are checked before samples are read.
    await request(handler, "POST", "/api/projects/project-b/retro-config", {
      trigger: { kind: "sample", sampleSize: 1 },
    });
    const blockedUnconfigured = await request(
      handler,
      "POST",
      "/api/projects/project-b/retro",
      {},
    );
    expect(blockedUnconfigured.status).toBe(409);
    expect(blockedUnconfigured.body).toMatchObject({
      blocked: true,
      reason: "maintenance-budget-unconfigured",
    });
    expect(store.proposals).toHaveLength(0);
    expect(store.runs).toHaveLength(0);
    expect(store.triggers).toHaveLength(0);
    expect(
      store.events.find((event) => event.type === "retro.blocked")?.data,
    ).toMatchObject({
      projectId: "project-b",
      task: "retro",
      reason: "maintenance-budget-unconfigured",
    });

    const exhaustedBudget = await request(
      handler,
      "POST",
      "/api/projects/project-c/retro-config",
      { trigger: { kind: "sample", sampleSize: 1 } },
    );
    expect(exhaustedBudget.status).toBe(201);
    const blockedBudget = await request(
      handler,
      "POST",
      "/api/projects/project-c/retro",
      {},
    );
    expect(blockedBudget.status).toBe(409);
    expect(blockedBudget.body).toMatchObject({
      blocked: true,
      reason: "maintenance-budget-exhausted",
    });

    store.seedMaintenance("project-a", { activeRuns: 2 });
    await request(handler, "POST", "/api/projects/project-a/retro-config", {
      trigger: { kind: "sample", sampleSize: 1 },
    });
    const blockedCapacity = await request(
      handler,
      "POST",
      "/api/projects/project-a/retro",
      {},
    );
    expect(blockedCapacity.status).toBe(409);
    expect(blockedCapacity.body).toMatchObject({
      blocked: true,
      reason: "maintenance-capacity-exhausted",
    });
    expect(store.proposals).toHaveLength(0);
    expect(store.createRunCalls).toBe(0);
    expect(store.createTriggerCalls).toBe(0);

    const noSamples = await request(
      handler,
      "POST",
      "/api/projects/project-empty/retro",
      { trigger: { kind: "sample", sampleSize: 1 } },
    );
    expect(noSamples.status).toBe(409);
    expect(noSamples.body.error).toContain("no integrated");
    expect(store.proposals).toHaveLength(0);
  });

  test("rejects secrets in requestedBy and validates trigger payloads", async () => {
    const { store, handler } = fixtureStore();
    await request(handler, "POST", "/api/projects/project-a/retro-config", {
      trigger: { kind: "sample", sampleSize: 1 },
    });
    const secretRequest = await request(
      handler,
      "POST",
      "/api/projects/project-a/retro",
      { requestedBy: "known-secret-55" },
    );
    expect(secretRequest.status).toBe(400);
    expect(JSON.stringify(secretRequest.body)).not.toContain("known-secret-55");

    const badTrigger = await request(
      handler,
      "POST",
      "/api/projects/project-a/retro",
      { trigger: { kind: "sample", sampleSize: 999 } },
    );
    expect(badTrigger.status).toBe(400);
    expect(store.proposals).toHaveLength(0);

    const clear = await request(
      handler,
      "DELETE",
      "/api/projects/project-a/retro-config",
    );
    expect(clear.status).toBe(200);
    expect(clear.body).toEqual({
      projectId: "project-a",
      configured: false,
      trigger: null,
    });
  });
});
