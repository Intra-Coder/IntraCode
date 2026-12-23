import { describe, expect, test } from "bun:test";
import {
  buildRetroProposal,
  validateOperationAudit,
  type RetroIntegratedDeliveryRecord,
  type RetroProposalDraft,
} from "@software-factory/core";
import {
  StoreError,
  type ApplyRetroProposalDecisionInput,
  type ApplyRetroProposalDecisionOutcome,
  type FactoryStore,
  type OperationRecord,
  type ProjectRecord,
  type RecordOperationInput,
  type RetroProposalRecord,
  type RunRecord,
  type TriggerRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const SECRET = "pilot-github-token";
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
      autonomy: 2,
      allowedModels: ["fixture/model-a#low"],
      maxConcurrentRuns: 1,
    },
    github: {},
    createdAt: now,
    ...overrides,
  };
}

function delivery(
  overrides: Partial<RetroIntegratedDeliveryRecord> = {},
): RetroIntegratedDeliveryRecord {
  return {
    runId: "11111111-1111-4111-8111-111111111111",
    projectId: "project-a",
    task: "implement",
    ticketRef: "T-56",
    status: "succeeded",
    createdAt: "2026-01-01T10:00:00.000Z",
    integratedAt: "2026-01-01T11:00:00.000Z",
    acceptedAt: "2026-01-01T11:30:00.000Z",
    acceptanceState: "delivery-accepted",
    publication: {
      repository: "acme/app",
      branch: "factory/run/11111111",
      commitSha: "a".repeat(40),
      prNumber: 56,
      prUrl: "https://github.example/acme/app/pull/56",
    },
    usage: {
      attempts: 2,
      succeeded: 1,
      failed: 1,
      costUsd: 0.1,
      durationMs: 1000,
      tokens: 120,
      failureCauses: ["quota-exhausted"],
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

function makeProposal(
  projectId: string,
  id: string,
  overrides: Partial<RetroProposalRecord> = {},
): RetroProposalRecord {
  const built = buildRetroProposal({
    projectId,
    trigger: { kind: "sample", sampleSize: 2 },
    generatedAt: now,
    deliveries: [
      delivery({ runId: "run-56-a", projectId }),
      delivery({
        runId: "run-56-b",
        projectId,
        integratedAt: "2026-01-02T11:00:00.000Z",
        acceptedAt: "2026-01-02T11:30:00.000Z",
      }),
    ],
  });
  if (!built.ok) throw new Error("failed to build proposal fixture");
  return {
    ...(structuredClone(built.proposal) as RetroProposalDraft),
    id,
    status: "pending",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

class RetroDecisionStore {
  projects = new Map<string, ProjectRecord>();
  proposals: RetroProposalRecord[] = [];
  deliveries: RetroIntegratedDeliveryRecord[] = [];
  operations: OperationRecord[] = [];
  triggers: TriggerRecord[] = [];
  runs: RunRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
  }> = [];

  constructor() {
    this.projects.set("project-a", makeProject("project-a"));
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

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    this.events.push({ runId, type, data: structuredClone(data) });
  }

  async getMaintenanceAdmission(input: { projectId: string; task: string }) {
    return {
      task: input.task,
      maintenance: true,
      projectId: input.projectId,
      allowed: true,
      reason: "allowed",
      message: null,
      budget: {
        configured: true,
        projectId: input.projectId,
        scope: "maintenance",
        scopeId: input.projectId,
        limitUsd: 10,
        reservedUsd: 0,
        remainingUsd: 10,
      },
      capacity: {
        configured: true,
        projectId: input.projectId,
        maxConcurrentRuns: 2,
        activeRuns: 0,
        remainingRuns: 2,
      },
    };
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
    const record: RetroProposalRecord = {
      ...structuredClone(input),
      id: input.id ?? crypto.randomUUID(),
      status: "pending",
      createdAt: now,
      updatedAt: now,
      decision: null,
    };
    this.proposals.push(record);
    await this.addEvent(null, "retro.proposal-recorded", {
      proposalId: record.id,
      projectId: record.projectId,
      status: "pending",
      requiresHumanDecision: true,
      authorizesEffect: false,
    });
    return structuredClone(record);
  }

  async listRetroProposals(
    options: {
      projectId?: string;
      status?: string;
      limit?: number;
    } = {},
  ): Promise<RetroProposalRecord[]> {
    return this.proposals
      .filter(
        (proposal) =>
          (!options.projectId || proposal.projectId === options.projectId) &&
          (!options.status || proposal.status === options.status),
      )
      .slice(0, options.limit ?? 100)
      .map((proposal) => structuredClone(proposal));
  }

  async getRetroProposal(id: string): Promise<RetroProposalRecord | null> {
    const proposal = this.proposals.find((entry) => entry.id === id);
    return proposal ? structuredClone(proposal) : null;
  }

  async recordOperation(
    input: RecordOperationInput,
  ): Promise<OperationRecord> {
    const record: OperationRecord = {
      ...structuredClone(input),
      triggerId: input.triggerId ?? null,
      runId: input.runId ?? null,
      createdAt: input.createdAt ?? now,
    };
    this.operations.unshift(record);
    this.events.push({
      runId: record.runId,
      type: "operation.recorded",
      data: structuredClone(record) as unknown as Record<string, unknown>,
    });
    return structuredClone(record);
  }

  async listOperations(
    options: {
      projectId?: string;
      kind?: string;
      limit?: number;
    } = {},
  ): Promise<OperationRecord[]> {
    return this.operations
      .filter(
        (operation) =>
          (!options.projectId || operation.projectId === options.projectId) &&
          (!options.kind || operation.kind === options.kind),
      )
      .slice(0, options.limit ?? 500)
      .map((operation) => structuredClone(operation));
  }

  async getOperation(id: string): Promise<OperationRecord | null> {
    const operation = this.operations.find((entry) => entry.id === id);
    return operation ? structuredClone(operation) : null;
  }

  async listOperationResolutions(): Promise<OperationRecord[]> {
    return [];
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

  async listRunReviews() {
    return [];
  }

  async listRunPublications() {
    return [];
  }

  async listRunQueues() {
    return [];
  }

  async listQueueRegimes() {
    return [];
  }

  async applyRetroProposalDecision(
    input: ApplyRetroProposalDecisionInput,
  ): Promise<ApplyRetroProposalDecisionOutcome> {
    const proposal = this.proposals.find(
      (entry) =>
        entry.id === input.proposalId && entry.projectId === input.projectId,
    );
    if (!proposal) {
      throw new StoreError(
        "retro-proposal-not-found",
        "retro proposal not found",
      );
    }
    if (proposal.status !== "pending") {
      throw new StoreError(
        "retro-proposal-not-pending",
        "retro proposal is not pending",
      );
    }
    const choice = input.decision.choice;
    let triggerId: string | null = null;
    let runId: string | null = null;
    let trigger: TriggerRecord | null = null;
    let run: RunRecord | null = null;
    if (choice === "accept") {
      if (!input.work) {
        throw new Error("accepted retro decision requires linked work");
      }
      triggerId = crypto.randomUUID();
      runId = crypto.randomUUID();
      trigger = {
        id: triggerId,
        projectId: input.projectId,
        repository: null,
        issueNumber: null,
        issueId: null,
        issueAuthor: null,
        eventType: "manual",
        labelOrCommand: input.work.labelOrCommand,
        task: input.work.task,
        author: input.decision.actor.id,
        identity: `retro-proposal:${proposal.id}`,
        stateDigest: "sha256-fixture",
        status: "accepted",
        runId,
        createdAt: input.decision.decidedAt,
        origin: {
          version: 1,
          kind: "human-decision",
          source: "retro-proposal-accepted",
          actorId: input.decision.actor.id,
          surface: input.decision.actor.surface,
          operationId: input.decision.operationId,
          decisionId: input.work.decisionId,
          sourceRunId: null,
          sourceTriggerId: null,
          repository: "local",
          task: input.work.task,
          selfMaintenance: false,
        },
      };
      run = {
        id: runId,
        projectId: input.projectId,
        task: input.work.task,
        ticketRef: input.work.ticketRef,
        prompt: input.work.prompt,
        status: "queued",
        priority: 50,
        requirements: { diskMb: 2048, memoryMb: 1024, cpuCores: 1 },
        modelTier: "standard",
        assignedRunner: null,
        result: null,
        error: null,
        selection: null,
        triggerId,
        issueNumber: null,
        issueId: null,
        issueRepository: null,
        issueAuthor: null,
        sliceId: null,
        progressSeq: 0,
        fencingToken: 0,
        createdAt: input.decision.decidedAt,
        startedAt: null,
        finishedAt: null,
        previousRunId: null,
        lineageKind: null,
      };
      this.triggers.push(trigger);
      this.runs.push(run);
    }
    const decision = {
      ...input.decision,
      triggerId,
      runId,
      materializedWork: choice === "accept",
    };
    proposal.status = decision.status;
    proposal.decidedAt = decision.decidedAt;
    proposal.decision = decision;
    proposal.updatedAt = decision.decidedAt;
    const operation = await this.recordOperation({
      ...input.operation,
      triggerId,
      runId,
      result: {
        ...input.operation.result,
        status: "accepted",
        proposalId: proposal.id,
        decision: choice,
        proposalStatus: decision.status,
        reason: decision.reason,
        triggerId,
        runId,
        materializedWork: decision.materializedWork,
      },
    });
    this.events.push({
      runId,
      type: "retro.proposal-decided",
      data: structuredClone({
        proposalId: proposal.id,
        projectId: proposal.projectId,
        decision: choice,
        status: decision.status,
        reason: decision.reason,
        actor: decision.actor,
        operationId: operation.id,
        triggerId,
        runId,
        materializedWork: decision.materializedWork,
      }),
    });
    return {
      proposal: structuredClone(proposal),
      operation,
      triggerId,
      runId,
      trigger: trigger ? structuredClone(trigger) : null,
      run: run ? structuredClone(run) : null,
    };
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

function fixture() {
  const store = new RetroDecisionStore();
  store.deliveries.push(
    delivery({ runId: "run-56-a", projectId: "project-a" }),
    delivery({
      runId: "run-56-b",
      projectId: "project-a",
      integratedAt: "2026-01-02T11:00:00.000Z",
      acceptedAt: "2026-01-02T11:30:00.000Z",
    }),
  );
  const handler = createOrchestratorFetch(
    store as unknown as FactoryStore,
    { FACTORY_GITHUB_TOKEN: SECRET },
  );
  return { store, handler };
}

describe("retro proposal human decision operation", () => {
  test("generating a pending proposal creates no Trigger or Run until explicit human acceptance", async () => {
    const { store, handler } = fixture();
    const trigger = { kind: "sample", sampleSize: 2 };
    const created = await request(
      handler,
      "POST",
      "/api/projects/project-a/retro",
      { trigger, requestedBy: "operator-56" },
    );
    expect(created.status).toBe(201);
    expect(created.body.status).toBe("pending");
    expect(created.body.requiresHumanDecision).toBe(true);
    expect(created.body.authorizesEffect).toBe(false);
    expect(store.triggers).toHaveLength(0);
    expect(store.runs).toHaveLength(0);

    const pending = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=project-a",
    );
    expect(pending.body.counts.pendingProposals).toBe(1);
    expect(pending.body.pendingDecisions).toHaveLength(1);
    expect(pending.body.pendingDecisions[0]).toMatchObject({
      kind: "retro-proposal",
      proposalId: created.body.id,
      status: "pending",
      actions: ["accept", "reject", "archive"],
    });
  });

  test("accepts a pending proposal through the single structured operation and materializes linked Trigger and Run", async () => {
    const { store, handler } = fixture();
    store.proposals.push(
      makeProposal("project-a", "55555555-5555-4555-8555-555555555555"),
    );
    const beforeTriggers = store.triggers.length;
    const beforeRuns = store.runs.length;
    const response = await request(handler, "POST", "/api/operations", {
      kind: "decide-retro-proposal",
      projectId: "project-a",
      actor: { id: "operator-56", surface: "api" },
      input: {
        proposalId: "55555555-5555-4555-8555-555555555555",
        decision: "accept",
        reason: `accept after review using ${SECRET}`,
        reasoning: "private chain of thought",
      },
      recommendation: {
        source: "model/decisions#v1",
        choice: "reject",
        rationale: `model said reject ${SECRET}`,
        reasoning: "hidden model reasoning",
      },
    });
    expect(response.status).toBe(201);
    expect(response.body.decision).toBe("accepted");
    expect(response.body.status).toBe("accepted");
    expect(response.body.proposalId).toBe(
      "55555555-5555-4555-8555-555555555555",
    );
    expect(response.body.triggerId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(response.body.runId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(response.body.proposal).toMatchObject({
      id: "55555555-5555-4555-8555-555555555555",
      status: "accepted",
      decision: {
        choice: "accept",
        status: "accepted",
        reason: "accept after review using [redacted]",
        actor: { id: "operator-56", surface: "api" },
        materializedWork: true,
        triggerId: response.body.triggerId,
        runId: response.body.runId,
      },
    });
    expect(response.body.operation).toMatchObject({
      kind: "decide-retro-proposal",
      projectId: "project-a",
      actor: { id: "operator-56", surface: "api" },
      decision: "accepted",
      effectiveChoice: "accept-retro-proposal",
      input: {
        proposalId: "55555555-5555-4555-8555-555555555555",
        decision: "accept",
        reason: "accept after review using [redacted]",
      },
      result: {
        status: "accepted",
        proposalId: "55555555-5555-4555-8555-555555555555",
        decision: "accept",
        proposalStatus: "accepted",
        reason: "accept after review using [redacted]",
        triggerId: response.body.triggerId,
        runId: response.body.runId,
        materializedWork: true,
      },
      triggerId: response.body.triggerId,
      runId: response.body.runId,
      recommendation: {
        source: "model/decisions#v1",
        choice: "reject",
        rationale: "model said reject [redacted]",
      },
    });
    expect(
      Array.isArray(response.body.operation.policies) &&
        response.body.operation.policies.some(
          (entry: any) => entry.name === "autonomy" && entry.ok === true,
        ),
    ).toBe(true);
    expect(
      validateOperationAudit(response.body.operation, {
        knownSecrets: [SECRET],
      }),
    ).toEqual({ ok: true, errors: [] });
    const serializedOperation = JSON.stringify(response.body.operation);
    expect(serializedOperation).not.toContain(SECRET);
    expect(serializedOperation).not.toContain("private chain of thought");
    expect(serializedOperation).not.toContain("hidden model reasoning");
    expect(serializedOperation).not.toContain('"reasoning"');

    expect(store.triggers).toHaveLength(beforeTriggers + 1);
    expect(store.runs).toHaveLength(beforeRuns + 1);
    const trigger = store.triggers.at(-1)!;
    expect(trigger).toMatchObject({
      projectId: "project-a",
      task: "implement",
      labelOrCommand: "retro-proposal-accepted",
      identity: "retro-proposal:55555555-5555-4555-8555-555555555555",
      status: "accepted",
      runId: response.body.runId,
    });
    expect(trigger.origin).toMatchObject({
      kind: "human-decision",
      source: "retro-proposal-accepted",
      actorId: "operator-56",
      surface: "api",
      operationId: response.body.operation.id,
      decisionId: "retro-proposal:55555555-5555-4555-8555-555555555555",
      task: "implement",
    });
    const run = store.runs.at(-1)!;
    expect(run).toMatchObject({
      projectId: "project-a",
      task: "implement",
      ticketRef: "retro-proposal:55555555-5555-4555-8555-555555555555",
      triggerId: response.body.triggerId,
      status: "queued",
    });
    expect(run.prompt).toContain("Problem: Retrabalho");
    expect(run.prompt).toContain("costPerAcceptedDeliveryUsd");
    expect(run.prompt).not.toContain(SECRET);

    const decidedEvent = store.events.find(
      (event) => event.type === "retro.proposal-decided",
    );
    expect(decidedEvent?.data).toMatchObject({
      proposalId: "55555555-5555-4555-8555-555555555555",
      projectId: "project-a",
      decision: "accept",
      status: "accepted",
      materializedWork: true,
      triggerId: response.body.triggerId,
      runId: response.body.runId,
    });
    expect(JSON.stringify(store.events)).not.toContain(SECRET);

    const detail = await request(
      handler,
      "GET",
      "/api/retro-proposals/55555555-5555-4555-8555-555555555555",
    );
    expect(detail.status).toBe(200);
    expect(detail.body.status).toBe("accepted");
    expect(detail.body.decision.reason).toBe(
      "accept after review using [redacted]",
    );
    const pendingList = await request(
      handler,
      "GET",
      "/api/retro-proposals?projectId=project-a&status=pending",
    );
    expect(pendingList.body).toHaveLength(0);
    const center = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=project-a",
    );
    expect(center.body.counts.pendingProposals).toBe(0);
    expect(center.body.pendingDecisions).toHaveLength(0);

    const repeated = await request(handler, "POST", "/api/operations", {
      kind: "decide-retro-proposal",
      projectId: "project-a",
      actor: { id: "operator-56", surface: "api" },
      input: {
        proposalId: "55555555-5555-4555-8555-555555555555",
        decision: "accept",
        reason: "duplicate acceptance",
      },
    });
    expect(repeated.status).toBe(409);
    expect(repeated.body.decision).toBe("blocked");
    expect(repeated.body.operation).toMatchObject({
      kind: "decide-retro-proposal",
      decision: "blocked",
      effectiveChoice: "blocked",
    });
    expect(store.triggers).toHaveLength(beforeTriggers + 1);
    expect(store.runs).toHaveLength(beforeRuns + 1);
  });

  test("rejects and archives with reason from central/API without creating work and removes from pending queue", async () => {
    const { store, handler } = fixture();
    const rejectId = "66666666-6666-4666-8666-666666666666";
    const archiveId = "77777777-7777-4777-8777-777777777777";
    store.proposals.push(
      makeProposal("project-a", rejectId),
      makeProposal("project-a", archiveId),
    );

    const rejected = await request(
      handler,
      "POST",
      "/api/decisions-center/actions",
      {
        kind: "decide-retro-proposal",
        projectId: "project-a",
        actor: { id: "operator-web", surface: "web" },
        input: {
          proposalId: rejectId,
          decision: "reject",
          reason: "fora do escopo atual",
        },
      },
    );
    expect(rejected.status).toBe(201);
    expect(rejected.body.decision).toBe("accepted");
    expect(rejected.body.proposal).toMatchObject({
      id: rejectId,
      status: "rejected",
      decision: {
        choice: "reject",
        status: "rejected",
        reason: "fora do escopo atual",
        materializedWork: false,
        triggerId: null,
        runId: null,
      },
    });
    expect(rejected.body.operation).toMatchObject({
      kind: "decide-retro-proposal",
      actor: { id: "operator-web", surface: "web" },
      decision: "accepted",
      effectiveChoice: "reject-retro-proposal",
      result: {
        proposalId: rejectId,
        decision: "reject",
        proposalStatus: "rejected",
        reason: "fora do escopo atual",
        triggerId: null,
        runId: null,
        materializedWork: false,
      },
    });

    const archived = await request(
      handler,
      "POST",
      `/api/retro-proposals/${archiveId}/decision`,
      {
        decision: "archive",
        reason: "proposta obsoleta",
        actor: { id: "operator-api", surface: "api" },
      },
    );
    expect(archived.status).toBe(201);
    expect(archived.body.proposal).toMatchObject({
      id: archiveId,
      status: "archived",
      decision: {
        choice: "archive",
        status: "archived",
        reason: "proposta obsoleta",
        materializedWork: false,
      },
    });
    expect(archived.body.operation).toMatchObject({
      kind: "decide-retro-proposal",
      decision: "accepted",
      effectiveChoice: "archive-retro-proposal",
      result: { decision: "archive", proposalStatus: "archived" },
    });

    expect(store.triggers).toHaveLength(0);
    expect(store.runs).toHaveLength(0);
    const pending = await request(
      handler,
      "GET",
      "/api/retro-proposals?projectId=project-a&status=pending",
    );
    expect(pending.body).toHaveLength(0);
    const resolved = await request(
      handler,
      "GET",
      "/api/retro-proposals?projectId=project-a",
    );
    expect(resolved.body.map((entry: any) => entry.status).sort()).toEqual([
      "archived",
      "rejected",
    ]);
    const center = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=project-a",
    );
    expect(center.body.counts.pendingProposals).toBe(0);
    expect(center.body.pendingDecisions).toHaveLength(0);
    const status = await request(handler, "GET", "/api/status");
    expect(status.body.retroProposals).toHaveLength(0);
  });

  test("blocks low autonomy, invalid input and recommendation-driven attempts without effects", async () => {
    const { store, handler } = fixture();
    const proposalId = "88888888-8888-4888-8888-888888888888";
    store.proposals.push(makeProposal("project-a", proposalId));

    store.projects.set(
      "project-a",
      makeProject("project-a", {
        policy: { autonomy: 1, allowedModels: ["fixture/model-a#low"] },
      }),
    );
    const blocked = await request(handler, "POST", "/api/operations", {
      kind: "decide-retro-proposal",
      projectId: "project-a",
      actor: { id: "operator-low", surface: "api" },
      input: {
        proposalId,
        decision: "accept",
        reason: "trying accept with low autonomy",
      },
      recommendation: {
        source: "model/decisions#v1",
        choice: "accept",
        rationale: `recommendation must not authorize ${SECRET}`,
      },
    });
    expect(blocked.status).toBe(403);
    expect(blocked.body.decision).toBe("blocked");
    expect(blocked.body.operation).toMatchObject({
      kind: "decide-retro-proposal",
      decision: "blocked",
      effectiveChoice: "blocked",
      recommendation: {
        source: "model/decisions#v1",
        choice: "accept",
        rationale: "recommendation must not authorize [redacted]",
      },
    });
    expect(blocked.body.operation.policies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "autonomy",
          ok: false,
        }),
      ]),
    );
    expect(store.triggers).toHaveLength(0);
    expect(store.runs).toHaveLength(0);
    expect((await store.getRetroProposal(proposalId))?.status).toBe("pending");

    store.projects.set("project-a", makeProject("project-a"));
    const invalidDecision = await request(handler, "POST", "/api/operations", {
      kind: "decide-retro-proposal",
      projectId: "project-a",
      actor: { id: "operator-api", surface: "api" },
      input: { proposalId, decision: "approve", reason: "invalid choice" },
    });
    expect(invalidDecision.status).toBe(400);
    expect(invalidDecision.body.decision).toBe("blocked");
    expect(store.triggers).toHaveLength(0);
    expect(store.runs).toHaveLength(0);

    const missingReason = await request(handler, "POST", "/api/operations", {
      kind: "decide-retro-proposal",
      projectId: "project-a",
      actor: { id: "operator-api", surface: "api" },
      input: { proposalId, decision: "reject", reason: "" },
    });
    expect(missingReason.status).toBe(400);
    expect(store.triggers).toHaveLength(0);

    const missingProposal = await request(handler, "POST", "/api/operations", {
      kind: "decide-retro-proposal",
      projectId: "project-a",
      actor: { id: "operator-api", surface: "api" },
      input: {
        proposalId: "99999999-9999-4999-8999-999999999999",
        decision: "accept",
        reason: "missing proposal",
      },
    });
    expect(missingProposal.status).toBe(404);
    expect(store.triggers).toHaveLength(0);
    expect((await store.getRetroProposal(proposalId))?.status).toBe("pending");
  });

  test("redacts non-regex provider secrets in retro decisions and audit events", async () => {
    const store = new RetroDecisionStore();
    store.projects.set("project-a", makeProject("project-a"));
    store.deliveries.push(
      delivery({ runId: "run-secret-a", projectId: "project-a" }),
    );
    const providerSecret = "AIzaSyRetroDecisionProviderSecret123456789";
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {
        FACTORY_GITHUB_TOKEN: SECRET,
        FACTORY_GEMINI_API_KEY: providerSecret,
      },
      { knownSecrets: [providerSecret] },
    );
    const proposalId = "66666666-6666-4666-8666-666666666666";
    store.proposals.push(makeProposal("project-a", proposalId));
    const rejected = await request(handler, "POST", "/api/operations", {
      kind: "decide-retro-proposal",
      projectId: "project-a",
      actor: { id: "operator-api", surface: "api" },
      input: {
        proposalId,
        decision: "reject",
        reason: `out of scope with ${providerSecret}`,
      },
    });
    expect(rejected.status).toBe(201);
    expect(rejected.body.choice).toBe("reject");
    expect(JSON.stringify(rejected.body)).not.toContain(providerSecret);
    expect(JSON.stringify(store.operations)).not.toContain(providerSecret);
    expect(JSON.stringify(store.events)).not.toContain(providerSecret);
    expect(JSON.stringify(store.proposals)).not.toContain(providerSecret);
  });
});
