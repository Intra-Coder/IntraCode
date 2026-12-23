import { describe, expect, test } from "bun:test";
import {
  RUN_CONTEXT_KIND,
  buildRunContext,
  runContextChecksum,
  serializeRunContext,
  validateOperationAudit,
  type RunContextInput,
} from "@software-factory/core";
import type {
  FactoryStore,
  OperationRecord,
  ProjectRecord,
  RecordOperationInput,
  RunContextArtifactRecord,
  RunContextLifecycle,
  RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const SECRET = "pilot-command-secret";
const blockedRunId = "11111111-1111-4111-8111-111111111111";

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/repo",
    gitRemote: "/remote.git",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: ["provider/model#low"],
      reviewQueueThreshold: 10,
      implementationPauseMode: "auto",
    },
    github: {},
    baseSnapshot: null,
    createdAt: "2026-12-18T12:00:00.000Z",
    ...overrides,
  };
}

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: blockedRunId,
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-93",
    prompt: "implement the command fixture",
    status: "blocked",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: null,
    result: { reason: "human-decision-required" },
    error: "waiting for a human decision",
    selection: null,
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    progressSeq: 0,
    fencingToken: 0,
    createdAt: "2026-12-18T12:00:00.000Z",
    startedAt: "2026-12-18T12:00:01.000Z",
    finishedAt: "2026-12-18T12:00:02.000Z",
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

interface PauseApplyInput {
  projectId: string;
  kind: "pause-implementations" | "resume-implementations";
  mode: "paused" | "active";
  reason: string;
  operation: RecordOperationInput;
}

function contextFacts(run: RunRecord, project: ProjectRecord): RunContextInput {
  return {
    run: {
      id: run.id,
      task: run.task,
      ticketRef: run.ticketRef,
      prompt: run.prompt,
      createdAt: run.createdAt,
    },
    project: {
      id: project.id,
      name: project.name,
      baseBranch: project.baseBranch,
      policy: project.policy,
    },
    base: { ref: "refs/remotes/origin/dev", commit: null },
    requirements: run.requirements,
    attempts: [],
    artifacts: [],
    delivery: { state: "blocked", proof: null },
    cleanup: { state: "unknown", worktreeRemoved: null, reasons: [] },
  };
}

class NaturalLanguageStore {
  projects = new Map<string, ProjectRecord>([["fixture", makeProject()]]);
  runs = new Map<string, RunRecord>([[blockedRunId, makeRun()]]);
  artifacts = new Map<string, RunContextArtifactRecord[]>();
  operations: OperationRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
  }> = [];
  applies: PauseApplyInput[] = [];

  constructor() {
    this.seedContext(blockedRunId);
  }

  seedContext(runId: string): void {
    const run = this.runs.get(runId)!;
    const project = this.projects.get(run.projectId)!;
    const content = serializeRunContext(
      buildRunContext(contextFacts(run, project)),
    );
    const checksum = runContextChecksum(content);
    this.artifacts.set(runId, [
      {
        id: `context-${runId}`,
        runId,
        kind: RUN_CONTEXT_KIND,
        path: `/tmp/${runId}/run-context.json`,
        checksum,
        metadata: {
          version: 1,
          bytes: new TextEncoder().encode(content).length,
        },
        createdAt: "2026-12-18T12:00:02.000Z",
        content,
      },
    ]);
    this.events.push({
      runId,
      type: "context.packaged",
      data: { checksum, version: 1 },
    });
  }

  async getRunContextArtifact(
    runId: string,
  ): Promise<RunContextArtifactRecord | null> {
    const artifact = this.artifacts
      .get(runId)
      ?.find((entry) => entry.kind === RUN_CONTEXT_KIND);
    return artifact ? structuredClone(artifact) : null;
  }

  async getRunContextLifecycle(runId: string): Promise<RunContextLifecycle> {
    let packagedChecksum: string | null = null;
    let finalizedChecksum: string | null = null;
    let previousChecksum: string | null = null;
    for (const event of this.events) {
      if (event.runId !== runId) continue;
      if (
        event.type === "context.packaged" &&
        typeof event.data.checksum === "string"
      ) {
        packagedChecksum = event.data.checksum;
      }
      if (
        event.type === "context.finalized" &&
        typeof event.data.checksum === "string"
      ) {
        finalizedChecksum = event.data.checksum;
        previousChecksum =
          typeof event.data.previousChecksum === "string"
            ? event.data.previousChecksum
            : null;
      }
    }
    return {
      packagedChecksum,
      finalizedChecksum,
      previousChecksum,
      finalized: finalizedChecksum !== null,
    };
  }

  async getRunContextFacts(runId: string): Promise<RunContextInput> {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`missing run ${runId}`);
    const project = this.projects.get(run.projectId);
    if (!project) throw new Error(`missing project ${run.projectId}`);
    return contextFacts(run, project);
  }

  async getProject(id: string): Promise<ProjectRecord | null> {
    return this.projects.get(id) ?? null;
  }

  async listProjects(): Promise<ProjectRecord[]> {
    return [...this.projects.values()];
  }

  async getRun(id: string): Promise<RunRecord | null> {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }

  async listRuns(limit = 500): Promise<RunRecord[]> {
    return [...this.runs.values()]
      .slice(-limit)
      .reverse()
      .map((run) => structuredClone(run));
  }

  async recordOperation(
    input: RecordOperationInput,
  ): Promise<OperationRecord> {
    const record: OperationRecord = {
      ...input,
      triggerId: input.triggerId ?? null,
      runId: input.runId ?? null,
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    this.operations.unshift(record);
    this.events.push({
      runId: record.runId,
      type: "operation.recorded",
      data: { ...record },
    });
    return structuredClone(record);
  }

  async listOperations(
    options: { projectId?: string; kind?: string; limit?: number } = {},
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

  async applyImplementationPauseOperation(input: PauseApplyInput): Promise<{
    project: ProjectRecord;
    queueRegime: Record<string, unknown>;
    operation: OperationRecord;
    transitioned: boolean;
  }> {
    const project = this.projects.get(input.projectId);
    if (!project) throw new Error("project missing");
    this.applies.push(input);
    const policy = { ...project.policy };
    policy.implementationPauseMode = input.mode;
    if (input.mode === "paused") {
      policy.implementationPauseReason = input.reason;
    } else {
      delete policy.implementationPauseReason;
    }
    const paused = input.mode === "paused";
    const regime = {
      projectId: project.id,
      regime: paused ? "paused" : "open",
      implementationPaused: paused,
      threshold: 10,
      reviewQueueLength: 0,
      reviewQueueByTask: {
        "automated-review": 0,
        rework: 0,
        "integration-validation": 0,
      },
      pausedTasks: paused ? ["implement", "ratchet"] : [],
      source: "policy",
      reason: paused
        ? `implementation pause explicitly enabled by policy: ${input.reason}`
        : "implementation pause explicitly disabled by policy",
      updatedAt: new Date().toISOString(),
    };
    const updated = { ...project, policy };
    this.projects.set(project.id, updated);
    const operation = await this.recordOperation({
      ...input.operation,
      effectiveChoice: input.kind,
      result: {
        ...input.operation.result,
        status: "accepted",
        projectId: input.projectId,
        regime: regime.regime,
        implementationPaused: regime.implementationPaused,
        mode: input.mode,
        source: regime.source,
        reason: regime.reason,
      },
    });
    return {
      project: updated,
      queueRegime: regime,
      operation,
      transitioned: true,
    };
  }

  async requeueBlockedRun(
    runId: string,
    options: { kind?: "retry" | "human-response"; operation?: RecordOperationInput } = {},
  ): Promise<(RunRecord & { operation?: OperationRecord; deduplicated?: boolean }) | null> {
    const previous = this.runs.get(runId);
    if (!previous || previous.status !== "blocked") return null;
    const existing = [...this.runs.values()].find(
      (candidate) =>
        candidate.previousRunId === runId &&
        candidate.lineageKind === (options.kind ?? "retry"),
    );
    if (existing) {
      let operation: OperationRecord | undefined;
      if (options.operation) {
        operation = await this.recordOperation({
          ...options.operation,
          effectiveChoice: "deduplicate-retry",
          result: {
            ...options.operation.result,
            status: "deduplicated",
            deduplicated: true,
            runId: existing.id,
            previousRunId: previous.id,
            lineageKind: "retry",
          },
        });
      }
      return {
        ...structuredClone(existing),
        ...(operation ? { operation } : {}),
        deduplicated: true,
      };
    }
    const newId = crypto.randomUUID();
    const run: RunRecord = {
      ...structuredClone(previous),
      id: newId,
      status: "queued",
      assignedRunner: null,
      result: null,
      error: null,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      previousRunId: previous.id,
      lineageKind: "retry",
    };
    this.runs.set(newId, run);
    this.seedContext(newId);
    this.events.push({
      runId: newId,
      type: "run.retry",
      data: { previousRunId: previous.id, kind: "retry" },
    });
    let operation: OperationRecord | undefined;
    if (options.operation) {
      operation = await this.recordOperation({
        ...options.operation,
        runId: newId,
        result: {
          ...options.operation.result,
          status: "accepted",
          deduplicated: false,
          runId: newId,
          previousRunId: previous.id,
          lineageKind: "retry",
        },
      });
    }
    return {
      ...structuredClone(run),
      ...(operation ? { operation } : {}),
      deduplicated: false,
    };
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    this.events.push({ runId, type, data: structuredClone(data) });
  }

  async listRunReviews(): Promise<[]> {
    return [];
  }

  async listRunPublications(): Promise<[]> {
    return [];
  }

  async listRunQueues(): Promise<[]> {
    return [];
  }

  async listQueueRegimes(): Promise<[]> {
    return [];
  }

  async listProofs(): Promise<[]> {
    return [];
  }

  async syncRunQueues(): Promise<void> {}

  async reconcile(): Promise<{ changed: boolean }> {
    return { changed: false };
  }
}

function asStore(store: NaturalLanguageStore): FactoryStore {
  return store as unknown as FactoryStore;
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

describe("natural language command operations", () => {
  test("proposes and audits a command requiring confirmation without applying effects", async () => {
    const store = new NaturalLanguageStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const response = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Pausar implementações porque drenar a fila de revisão",
      actor: { id: "alice", surface: "api" },
    });
    expect(response.status).toBe(428);
    expect(response.body.recognized).toBe(true);
    expect(response.body.decision).toBe("requires-confirmation");
    expect(response.body.proposal).toMatchObject({
      kind: "pause-implementations",
      input: { reason: "drenar a fila de revisão" },
    });
    expect(store.applies).toHaveLength(0);
    expect(store.projects.get("fixture")!.policy.implementationPauseMode).toBe(
      "auto",
    );
    expect(store.operations).toHaveLength(1);
    const operation = store.operations[0]!;
    expect(operation.kind).toBe("pause-implementations");
    expect(operation.decision).toBe("requires-confirmation");
    expect(operation.actor).toEqual({ id: "alice", surface: "api" });
    expect(operation.input).toMatchObject({
      reason: "drenar a fila de revisão",
      command: "Pausar implementações porque drenar a fila de revisão",
    });
    expect(operation.effectiveChoice).toBe("requires-confirmation");
    expect(operation.recommendation).toBeNull();
    expect(validateOperationAudit(operation)).toEqual({ ok: true, errors: [] });

    const center = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(center.status).toBe(200);
    expect(
      center.body.pendingDecisions.some(
        (decision: any) =>
          decision.kind === "operation-confirmation" &&
          decision.operationId === operation.id &&
          decision.operationKind === "pause-implementations",
      ),
    ).toBe(true);
  });

  test("uses the same contract through the decisions center and executes a confirmed command with recommendation separated", async () => {
    const store = new NaturalLanguageStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const recommendation = {
      source: "model/decisions#v1",
      choice: "rejected",
      rationale: `model prefers waiting with ${SECRET}`,
      reasoning: "private chain of thought",
    };
    const response = await request(
      handler,
      "POST",
      "/api/decisions-center/actions",
      {
        projectId: "fixture",
        command: `Pausar implementações porque drenar fila usando ${SECRET}`,
        actor: { id: "web-operator", surface: "web" },
        confirmation: { confirmed: true, by: "web-operator" },
        recommendation,
      },
    );
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("accepted");
    expect(response.body.decision).toBe("accepted");
    expect(response.body.regime).toBe("paused");
    expect(response.body.proposal).toMatchObject({
      kind: "pause-implementations",
    });
    expect(store.applies).toHaveLength(1);
    expect(store.applies[0]).toMatchObject({
      projectId: "fixture",
      kind: "pause-implementations",
      mode: "paused",
      reason: "drenar fila usando [redacted]",
    });
    expect(store.projects.get("fixture")!.policy).toMatchObject({
      implementationPauseMode: "paused",
      implementationPauseReason: "drenar fila usando [redacted]",
    });
    const operation = response.body.operation as OperationRecord;
    expect(operation.kind).toBe("pause-implementations");
    expect(operation.decision).toBe("accepted");
    expect(operation.actor).toEqual({ id: "web-operator", surface: "web" });
    expect(operation.input.reason).toBe("drenar fila usando [redacted]");
    expect(operation.input.command).toBe(
      "Pausar implementações porque drenar fila usando [redacted]",
    );
    expect(operation.recommendation).toEqual({
      source: "model/decisions#v1",
      choice: "rejected",
      rationale: "model prefers waiting with [redacted]",
    });
    expect(operation.effectiveChoice).toBe("pause-implementations");
    expect(operation.effectiveChoice).not.toBe(
      operation.recommendation?.choice,
    );
    expect(operation.input.reasoning).toBeUndefined();
    expect(
      validateOperationAudit(operation, { knownSecrets: [SECRET] }),
    ).toEqual({ ok: true, errors: [] });
    expect(JSON.stringify(response.body)).not.toContain(SECRET);
    expect(JSON.stringify(operation)).not.toContain("private chain of thought");
  });

  test("blocks commands outside policy even with an accepted recommendation and audits without effects", async () => {
    const store = new NaturalLanguageStore();
    store.projects.set(
      "fixture",
      makeProject({
        policy: {
          autonomy: 1,
          allowedModels: ["provider/model#low"],
          reviewQueueThreshold: 10,
          implementationPauseMode: "auto",
        },
      }),
    );
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const recommendation = {
      source: "classifier/model#v1",
      choice: "accepted",
      rationale: `model approves using ${SECRET}`,
      reasoning: "hidden chain of thought",
    };
    const integration = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Autorizar integração do run run-93 em dev porque validação atual",
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
      recommendation,
    });
    expect(integration.status).toBe(403);
    expect(integration.body.decision).toBe("blocked");
    expect(integration.body.reasons.join("; ")).toContain(
      "insufficient autonomy",
    );
    expect(integration.body.proposal).toMatchObject({
      kind: "authorize-integration",
      input: {
        runId: "run-93",
        branch: "dev",
        reason: "validação atual",
      },
    });
    expect(store.applies).toHaveLength(0);
    expect(store.projects.get("fixture")!.policy.implementationPauseMode).toBe(
      "auto",
    );
    expect(store.runs.size).toBe(1);
    expect(store.operations).toHaveLength(1);
    const blocked = store.operations[0]!;
    expect(blocked.kind).toBe("authorize-integration");
    expect(blocked.decision).toBe("blocked");
    expect(blocked.effectiveChoice).toBe("blocked");
    expect(blocked.recommendation).toEqual({
      source: "classifier/model#v1",
      choice: "accepted",
      rationale: "model approves using [redacted]",
    });
    expect(blocked.recommendation?.choice).not.toBe(blocked.effectiveChoice);
    expect(
      blocked.policies.find((entry) => entry.name === "autonomy"),
    ).toMatchObject({ ok: false });
    expect(blocked.alternatives).toHaveLength(3);
    expect(
      blocked.alternatives.find((entry) => entry.selected)?.option,
    ).toBe("blocked");
    expect(blocked.result.status).toBe("blocked");
    expect(blocked.input.command).toBe(
      "Autorizar integração do run run-93 em dev porque validação atual",
    );
    expect(
      validateOperationAudit(blocked, { knownSecrets: [SECRET] }),
    ).toEqual({ ok: true, errors: [] });
    expect(JSON.stringify(blocked)).not.toContain(SECRET);
    expect(JSON.stringify(blocked)).not.toContain("hidden chain of thought");

    const promotion = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Promover dev para main porque release aprovada",
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
      recommendation,
    });
    expect(promotion.status).toBe(403);
    expect(promotion.body.decision).toBe("blocked");
    expect(promotion.body.reasons.join("; ")).toContain("never automated");
    expect(store.operations).toHaveLength(2);
    expect(store.operations[0]!.kind).toBe("promote-dev-to-main");
    expect(store.operations[0]!.decision).toBe("blocked");

    const publication = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Publicar o run run-93 no ambiente production porque entrega aceita",
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(publication.status).toBe(403);
    expect(publication.body.reasons.join("; ")).toContain(
      "insufficient autonomy",
    );
    expect(publication.body.proposal).toMatchObject({
      kind: "authorize-publication",
      input: {
        runId: "run-93",
        environment: "production",
        reason: "entrega aceita",
      },
    });
    expect(store.operations).toHaveLength(3);
    expect(store.applies).toHaveLength(0);
  });

  test("rejects and cancels pending proposals with reason and without changing operational state", async () => {
    const store = new NaturalLanguageStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const pendingReject = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Pausar implementações porque aguardar revisão",
      actor: { id: "alice", surface: "api" },
    });
    expect(pendingReject.status).toBe(428);
    const pendingRejectId = pendingReject.body.operation.id as string;
    const rejected = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: `Rejeitar a decisão operation:${pendingRejectId} porque não é o momento`,
      actor: { id: "alice", surface: "api" },
    });
    expect(rejected.status).toBe(201);
    expect(rejected.body.choice).toBe("rejected");
    expect(rejected.body.targetOperationId).toBe(pendingRejectId);
    const rejection = rejected.body.operation as OperationRecord;
    expect(rejection.kind).toBe("reject-decision");
    expect(rejection.decision).toBe("accepted");
    expect(rejection.effectiveChoice).toBe("reject-decision");
    expect(rejection.input.command).toBe(
      `Rejeitar a decisão operation:${pendingRejectId} porque não é o momento`,
    );
    expect(rejection.input.reason).toBe("não é o momento");
    expect(rejection.result).toMatchObject({
      choice: "rejected",
      reason: "não é o momento",
      targetOperationId: pendingRejectId,
    });
    expect(validateOperationAudit(rejection)).toEqual({ ok: true, errors: [] });
    expect(store.applies).toHaveLength(0);
    expect(store.projects.get("fixture")!.policy.implementationPauseMode).toBe(
      "auto",
    );
    const targetAfterReject = await request(
      handler,
      "GET",
      `/api/operations/${pendingRejectId}`,
    );
    expect(targetAfterReject.body.decision).toBe("requires-confirmation");
    expect(targetAfterReject.body.result.status).toBe("requires-confirmation");

    const pendingCancel = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Pausar implementações porque aguardar decisão",
      actor: { id: "alice", surface: "api" },
    });
    expect(pendingCancel.status).toBe(428);
    const pendingCancelId = pendingCancel.body.operation.id as string;
    const cancelled = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: `Cancelar a operação operation:${pendingCancelId} porque proposta descartada`,
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.choice).toBe("cancelled");
    expect(cancelled.body.cancelled).toBe(true);
    expect(cancelled.body.targetOperationId).toBe(pendingCancelId);
    const cancellation = cancelled.body.operation as OperationRecord;
    expect(cancellation.kind).toBe("cancel-operation");
    expect(cancellation.effectiveChoice).toBe("cancel-operation");
    expect(cancellation.input.reason).toBe("proposta descartada");
    expect(cancellation.result).toMatchObject({
      choice: "cancelled",
      cancelled: true,
      reason: "proposta descartada",
      targetOperationId: pendingCancelId,
    });
    expect(validateOperationAudit(cancellation)).toEqual({
      ok: true,
      errors: [],
    });
    expect(store.applies).toHaveLength(0);
    const targetAfterCancel = await request(
      handler,
      "GET",
      `/api/operations/${pendingCancelId}`,
    );
    expect(targetAfterCancel.body.decision).toBe("requires-confirmation");

    const center = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    for (const resolved of [pendingRejectId, pendingCancelId]) {
      expect(
        center.body.pendingDecisions.some(
          (decision: any) => decision.operationId === resolved,
        ),
      ).toBe(false);
    }
    expect(
      center.body.approvals.some(
        (approval: any) =>
          approval.kind === "reject-decision" &&
          approval.status === "rejected" &&
          approval.effectiveChoice === "reject-decision",
      ),
    ).toBe(true);
    expect(
      center.body.approvals.some(
        (approval: any) =>
          approval.kind === "cancel-operation" &&
          approval.status === "cancelled" &&
          approval.effectiveChoice === "cancel-operation",
      ),
    ).toBe(true);
  });

  test("executes an accepted command through the single operations layer with audit and lineage", async () => {
    const store = new NaturalLanguageStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const recommendation = {
      source: "model/decisions#v1",
      choice: "rejected",
      rationale: "model prefers to hold",
    };
    const response = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: `Repetir o run ${blockedRunId} porque falhou por ambiente`,
      actor: { id: "alice", surface: "api" },
      recommendation,
    });
    expect(response.status).toBe(201);
    expect(response.body.status).toBe("accepted");
    expect(response.body.decision).toBe("accepted");
    expect(response.body.previousRunId).toBe(blockedRunId);
    expect(response.body.lineageKind).toBe("retry");
    const newRunId = response.body.runId as string;
    expect(newRunId).not.toBe(blockedRunId);
    expect(store.runs.get(newRunId)).toMatchObject({
      previousRunId: blockedRunId,
      lineageKind: "retry",
      status: "queued",
    });
    expect(store.runs.get(blockedRunId)!.status).toBe("blocked");
    const operation = response.body.operation as OperationRecord;
    expect(operation.kind).toBe("retry-blocked-run");
    expect(operation.decision).toBe("accepted");
    expect(operation.effectiveChoice).toBe("retry-blocked-run");
    expect(operation.recommendation).toEqual(recommendation);
    expect(operation.effectiveChoice).not.toBe(operation.recommendation?.choice);
    expect(operation.input).toMatchObject({
      runId: blockedRunId,
      reason: "falhou por ambiente",
      command: `Repetir o run ${blockedRunId} porque falhou por ambiente`,
    });
    expect(operation.result).toMatchObject({
      status: "accepted",
      runId: newRunId,
      previousRunId: blockedRunId,
      lineageKind: "retry",
    });
    expect(validateOperationAudit(operation)).toEqual({ ok: true, errors: [] });
    expect(JSON.stringify(operation)).not.toContain(SECRET);
  });

  test("requires structured confirmation for irreversible or integration/publication commands", async () => {
    const store = new NaturalLanguageStore();
    store.projects.set(
      "fixture",
      makeProject({
        policy: {
          autonomy: 4,
          allowedModels: ["provider/model#low"],
          reviewQueueThreshold: 10,
          implementationPauseMode: "auto",
        },
      }),
    );
    const handler = createOrchestratorFetch(asStore(store), {});
    const integration = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Autorizar integração do run run-93 em dev",
      actor: { id: "alice", surface: "api" },
    });
    expect(integration.status).toBe(428);
    expect(integration.body.decision).toBe("requires-confirmation");
    expect(integration.body.proposal.kind).toBe("authorize-integration");
    expect(integration.body.operation.decision).toBe("requires-confirmation");
    const publication = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Publicar o run run-93 no ambiente staging",
      actor: { id: "alice", surface: "api" },
    });
    expect(publication.status).toBe(428);
    expect(publication.body.decision).toBe("requires-confirmation");
    expect(publication.body.proposal).toMatchObject({
      kind: "authorize-publication",
      input: { runId: "run-93", environment: "staging" },
    });
    const confirmed = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Autorizar integração do run run-93 em dev",
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(confirmed.status).toBe(404);
    expect(confirmed.body.decision).toBe("blocked");
    expect(confirmed.body.reasons).toContain("run not found");
    expect(confirmed.body.operation.decision).toBe("blocked");
    expect(confirmed.body.operation.effectiveChoice).toBe("blocked");
    expect(confirmed.body.operation.result.status).not.toBe("not-implemented");
    expect(store.operations).toHaveLength(3);
    expect(
      store.operations.every(
        (operation) =>
          operation.kind === "authorize-integration" ||
          operation.kind === "authorize-publication",
      ),
    ).toBe(true);
  });

  test("does not invent motives when commands omit an explicit reason", async () => {
    const store = new NaturalLanguageStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const pause = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Pausar implementações",
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(pause.status).toBe(400);
    expect(pause.body.decision).toBe("blocked");
    expect(pause.body.operation.input.reason).toBeUndefined();
    expect(pause.body.operation.decision).toBe("blocked");
    expect(store.applies).toHaveLength(0);
    expect(store.projects.get("fixture")?.policy.implementationPauseMode).toBe(
      "auto",
    );

    const pending = await store.recordOperation({
      id: "op-1",
      projectId: "fixture",
      kind: "pause-implementations",
      actor: { id: "operator", surface: "api" },
      input: { reason: "pause" },
      decision: "requires-confirmation",
      policies: [],
      alternatives: [],
      recommendation: null,
      effectiveChoice: "requires-confirmation",
      result: { status: "requires-confirmation", reason: "confirmation required" },
      cleanup: { required: false, status: "not-required", actions: [] },
      triggerId: null,
      runId: null,
    });
    expect(pending.kind).toBe("pause-implementations");
    const approve = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Aprovar a decisão operation:op-1",
      actor: { id: "alice", surface: "api" },
    });
    expect(approve.status).toBe(400);
    expect(approve.body.decision).toBe("blocked");
    expect(approve.body.operation.input.reason).toBeUndefined();
    expect(approve.body.operation.kind).toBe("approve-decision");
  });

  test("handles invalid non-UUID run identifiers without database errors and audits policy refusals", async () => {
    const store = new NaturalLanguageStore();
    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const invalidUuid = (id: string) => {
      const error = new Error(
        `invalid input syntax for type uuid: "${id}"`,
      ) as Error & { code: string };
      error.code = "22P02";
      return error;
    };
    const originalGetRun = store.getRun.bind(store);
    const originalGetOperation = store.getOperation.bind(store);
    store.getRun = async (id: string) => {
      if (!uuidPattern.test(id)) throw invalidUuid(id);
      return originalGetRun(id);
    };
    store.getOperation = async (id: string) => {
      if (!uuidPattern.test(id)) throw invalidUuid(id);
      return originalGetOperation(id);
    };
    const handler = createOrchestratorFetch(asStore(store), {});
    const command =
      "Autorizar integração do run run-command-93 em dev porque validação atual";
    const integration = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command,
      actor: { id: "operator-api", surface: "api" },
      confirmation: { confirmed: true, by: "operator-api" },
    });
    expect(integration.status).toBe(403);
    expect(integration.body.decision).toBe("blocked");
    expect(integration.body.reasons.join("; ")).toContain(
      "insufficient autonomy",
    );
    expect(integration.body.operation).toMatchObject({
      kind: "authorize-integration",
      decision: "blocked",
      effectiveChoice: "blocked",
      input: {
        runId: "run-command-93",
        command,
      },
    });
    expect(integration.body.operation.input.branch).toBe("dev");

    const directIntegration = await request(handler, "POST", "/api/operations", {
      kind: "authorize-integration",
      projectId: "fixture",
      actor: { id: "operator-api", surface: "api" },
      input: { runId: "run-93", reason: "integrate missing run" },
      confirmation: { confirmed: true, by: "operator-api" },
    });
    expect(directIntegration.status).toBe(403);
    expect(directIntegration.body.operation).toMatchObject({
      kind: "authorize-integration",
      decision: "blocked",
      effectiveChoice: "blocked",
      input: { runId: "run-93" },
    });

    const runPath = await request(
      handler,
      "POST",
      "/api/runs/run-command-93/integration",
      {
        projectId: "fixture",
        actor: { id: "operator-api", surface: "api" },
        reason: "integrate malformed run id",
        confirmation: { confirmed: true, by: "operator-api" },
      },
    );
    expect(runPath.status).toBe(403);
    expect(runPath.body.operation).toMatchObject({
      kind: "authorize-integration",
      decision: "blocked",
      input: { runId: "run-command-93" },
    });

    const promotion = await request(handler, "POST", "/api/operations", {
      kind: "promote-dev-to-main",
      projectId: "fixture",
      actor: { id: "release", surface: "api" },
      input: { runId: "run-93", reason: "promote missing run" },
      confirmation: { confirmed: true, by: "release" },
    });
    expect(promotion.status).toBe(403);
    expect(promotion.body.operation).toMatchObject({
      kind: "promote-dev-to-main",
      decision: "blocked",
      effectiveChoice: "blocked",
      input: { runId: "run-93" },
    });

    const promotionPath = await request(
      handler,
      "POST",
      "/api/runs/run-command-93/promotion",
      {
        projectId: "fixture",
        actor: { id: "release", surface: "api" },
        reason: "promote malformed run id",
        confirmation: { confirmed: true, by: "release" },
      },
    );
    expect(promotionPath.status).toBe(403);
    expect(promotionPath.body.operation).toMatchObject({
      kind: "promote-dev-to-main",
      decision: "blocked",
      input: { runId: "run-command-93" },
    });

    const publication = await request(handler, "POST", "/api/operations", {
      kind: "authorize-publication",
      projectId: "fixture",
      actor: { id: "release", surface: "api" },
      input: {
        runId: "run-93",
        environment: "staging",
        reason: "publish missing run",
      },
      confirmation: { confirmed: true, by: "release" },
    });
    expect(publication.status).toBe(403);
    expect(publication.body.operation).toMatchObject({
      kind: "authorize-publication",
      decision: "blocked",
      effectiveChoice: "blocked",
      input: { runId: "run-93" },
    });

    for (const operation of store.operations) {
      expect(operation.runId).toBeNull();
    }
  });

  test("rejects malformed or unrecognized commands without side effects or secrets", async () => {
    const store = new NaturalLanguageStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const unknown = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: "Organizar a reunião semanal",
      actor: { id: "alice", surface: "api" },
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.recognized).toBe(false);
    expect(unknown.body.decision).toBe("blocked");
    expect(unknown.body.proposal).toBeNull();
    expect(unknown.body.reasons.length).toBeGreaterThan(0);
    expect(store.operations).toHaveLength(0);
    expect(store.applies).toHaveLength(0);

    const missingCommand = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      actor: { id: "alice", surface: "api" },
    });
    expect(missingCommand.status).toBe(400);
    const missingProject = await request(handler, "POST", "/api/commands", {
      command: "Pausar implementações",
      actor: { id: "alice", surface: "api" },
    });
    expect(missingProject.status).toBe(400);
    expect(missingProject.body.error).toContain("projectId");
    const unknownProject = await request(handler, "POST", "/api/commands", {
      projectId: "missing",
      command: "Pausar implementações",
      actor: { id: "alice", surface: "api" },
    });
    expect(unknownProject.status).toBe(404);
    const secretCommand = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: `Converter texto ${SECRET} em comando`,
      actor: { id: "alice", surface: "api" },
    });
    expect(secretCommand.status).toBe(400);
    expect(JSON.stringify(secretCommand.body)).not.toContain(SECRET);
  });
});
