import { describe, expect, test } from "bun:test";
import {
  RUN_CONTEXT_KIND,
  buildRunContext,
  serializeRunContext,
  validateOperationAudit,
  runContextChecksum,
  type RunContextInput,
} from "@software-factory/core";
import type {
  ArtifactRecord,
  FactoryStore,
  HumanResponseAcceptance,
  HumanResponseTriggerInput,
  OperationRecord,
  ProjectRecord,
  RecordOperationInput,
  RunContextArtifactRecord,
  RunContextLifecycle,
  RunRecord,
  TriggerRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const SECRET = "pilot-human-secret-91";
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
    ticketRef: "TICKET-91",
    prompt: "implement the human decisions ticket",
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

class HumanDecisionsStore {
  projects = new Map<string, ProjectRecord>([["fixture", makeProject()]]);
  runs = new Map<string, RunRecord>([[blockedRunId, makeRun()]]);
  artifacts = new Map<string, RunContextArtifactRecord[]>();
  operations: OperationRecord[] = [];
  triggers: TriggerRecord[] = [];
  events: Array<{ runId: string | null; type: string; data: Record<string, unknown> }> = [];

  constructor() {
    this.seedContext(blockedRunId);
  }

  seedContext(runId: string): void {
    const run = this.runs.get(runId)!;
    const project = this.projects.get(run.projectId)!;
    const facts = contextFacts(run, project);
    if (run.previousRunId) {
      const previous = this.runs.get(run.previousRunId);
      const previousArtifact = this.artifacts
        .get(run.previousRunId)
        ?.find((entry) => entry.kind === RUN_CONTEXT_KIND);
      if (previous && previousArtifact?.checksum) {
        facts.previousRun = {
          runId: previous.id,
          lineageKind: run.lineageKind ?? "retry",
          status: previous.status,
          contextVersion: 1,
          contextChecksum: previousArtifact.checksum,
          baseCommit: null,
          deliveryState: "blocked",
          cleanupState: "unknown",
          artifactChecksums: [],
        };
      }
    }
    const content = serializeRunContext(buildRunContext(facts));
    const checksum = runContextChecksum(content);
    const artifact: RunContextArtifactRecord = {
      id: `context-${runId}`,
      runId,
      kind: RUN_CONTEXT_KIND,
      path: `/tmp/${runId}/run-context.json`,
      checksum,
      metadata: { version: 1, bytes: new TextEncoder().encode(content).length },
      createdAt: "2026-12-18T12:00:02.000Z",
      content,
    };
    this.artifacts.set(runId, [artifact]);
    this.events.push({
      runId,
      type: "context.packaged",
      data: { checksum, version: 1 },
    });
  }

  addRun(run: RunRecord): void {
    this.runs.set(run.id, structuredClone(run));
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

  async listArtifacts(runId: string): Promise<ArtifactRecord[]> {
    return (this.artifacts.get(runId) ?? []).map(
      ({ content: _content, ...artifact }) => structuredClone(artifact),
    );
  }

  async getEvents(runId: string) {
    return this.events
      .filter((event) => event.runId === runId)
      .map((event, index) => ({
        id: String(index + 1),
        runId,
        type: event.type,
        data: structuredClone(event.data),
        createdAt: "2026-12-18T12:00:02.000Z",
      }));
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
      )
        packagedChecksum = event.data.checksum;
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
    const facts = contextFacts(run, project);
    if (run.previousRunId) {
      const previous = this.runs.get(run.previousRunId);
      const previousArtifact = await this.getRunContextArtifact(run.previousRunId);
      if (previous && previousArtifact?.checksum) {
        const parsed = JSON.parse(previousArtifact.content ?? "{}") as Record<
          string,
          any
        >;
        facts.previousRun = {
          runId: previous.id,
          lineageKind: run.lineageKind ?? "retry",
          status: previous.status,
          contextVersion: parsed.version ?? 1,
          contextChecksum: previousArtifact.checksum,
          baseCommit: null,
          deliveryState: "blocked",
          cleanupState: "unknown",
          artifactChecksums: [],
        };
      }
    }
    return facts;
  }

  async persistRunContext(runId: string, input: { content: string; checksum: string; version: number }): Promise<void> {
    const artifact: RunContextArtifactRecord = {
      id: `context-${runId}`,
      runId,
      kind: RUN_CONTEXT_KIND,
      path: `/tmp/${runId}/run-context.json`,
      checksum: input.checksum,
      metadata: { version: input.version },
      createdAt: new Date().toISOString(),
      content: input.content,
    };
    this.artifacts.set(runId, [artifact]);
    this.events.push({
      runId,
      type: "context.packaged",
      data: { checksum: input.checksum, version: input.version },
    });
  }

  async recordOperation(input: RecordOperationInput): Promise<OperationRecord> {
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

  async applyImplementationPauseOperation(input: {
    projectId: string;
    kind: "pause-implementations" | "resume-implementations";
    mode: "paused" | "active";
    reason: string;
    operation: RecordOperationInput;
  }): Promise<{
    project: ProjectRecord;
    queueRegime: Record<string, unknown>;
    operation: OperationRecord;
    transitioned: boolean;
  }> {
    const project = this.projects.get(input.projectId);
    if (!project) throw new Error("project missing");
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
      updatedAt: "2026-12-18T12:00:02.000Z",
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
        implementationPaused: paused,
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

  async acceptHumanResponse(
    input: HumanResponseTriggerInput & {
      operation?: RecordOperationInput;
    },
  ): Promise<(HumanResponseAcceptance & { operation?: OperationRecord }) | null> {
    const previous = this.runs.get(input.previousRunId);
    if (
      !previous ||
      previous.projectId !== input.projectId ||
      previous.status !== "blocked"
    )
      return null;
    const existing = this.triggers.find(
      (trigger) => trigger.identity === input.identity,
    );
    if (existing) {
      let operation: OperationRecord | undefined;
      if (input.operation) {
        operation = await this.recordOperation({
          ...input.operation,
          triggerId: existing.id,
          runId: existing.runId,
          effectiveChoice: "deduplicate-human-response",
          result: {
            ...input.operation.result,
            status: "deduplicated",
            deduplicated: true,
            triggerId: existing.id,
            runId: existing.runId,
            previousRunId: input.previousRunId,
          },
        });
      }
      const run = existing.runId
        ? structuredClone(this.runs.get(existing.runId) ?? null)
        : null;
      return {
        status: "deduplicated",
        triggerId: existing.id,
        runId: existing.runId,
        run,
        ...(operation ? { operation } : {}),
      };
    }
    const triggerId = crypto.randomUUID();
    const trigger: TriggerRecord = {
      id: triggerId,
      projectId: input.projectId,
      repository: input.repository,
      issueNumber: input.issueNumber,
      issueId: input.issueId,
      issueAuthor: input.issueAuthor,
      eventType: "response",
      labelOrCommand: "human-response",
      task: previous.task,
      author: input.author,
      identity: input.identity,
      stateDigest: input.stateDigest,
      status: "accepted",
      runId: null,
      createdAt: new Date().toISOString(),
    };
    const runId = crypto.randomUUID();
    const run: RunRecord = {
      ...structuredClone(previous),
      id: runId,
      prompt: `${previous.prompt}\n\nHuman response:\n${input.response}`,
      status: "queued",
      assignedRunner: null,
      result: null,
      error: null,
      triggerId,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      previousRunId: previous.id,
      lineageKind: "human-response",
    };
    trigger.runId = runId;
    this.triggers.push(trigger);
    this.runs.set(runId, run);
    this.seedContext(runId);
    this.events.push({
      runId,
      type: "run.responded",
      data: { previousRunId: previous.id, kind: "human-response" },
    });
    let operation: OperationRecord | undefined;
    if (input.operation) {
      operation = await this.recordOperation({
        ...input.operation,
        triggerId,
        runId,
        result: {
          ...input.operation.result,
          status: "accepted",
          deduplicated: false,
          triggerId,
          runId,
          previousRunId: previous.id,
          lineageKind: "human-response",
        },
      });
    }
    return {
      status: "accepted",
      triggerId,
      runId,
      run: structuredClone(run),
      ...(operation ? { operation } : {}),
    };
  }

  async requeueBlockedRun(
    runId: string,
    options: { kind?: "retry" | "human-response"; response?: string; operation?: RecordOperationInput } = {},
  ): Promise<(RunRecord & { operation?: OperationRecord; deduplicated?: boolean }) | null> {
    const previous = this.runs.get(runId);
    if (!previous || previous.status !== "blocked") return null;
    const kind = options.kind === "human-response" ? "human-response" : "retry";
    const existing = [...this.runs.values()].find(
      (candidate) =>
        candidate.previousRunId === runId && candidate.lineageKind === kind,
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
            lineageKind: kind,
          },
        });
      }
      return {
        ...structuredClone(existing),
        ...(operation ? { operation } : {}),
        deduplicated: true,
      };
    }
    const runIdNew = crypto.randomUUID();
    const run: RunRecord = {
      ...structuredClone(previous),
      id: runIdNew,
      status: "queued",
      assignedRunner: null,
      result: null,
      error: null,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      previousRunId: previous.id,
      lineageKind: kind,
    };
    this.runs.set(runIdNew, run);
    this.seedContext(runIdNew);
    this.events.push({
      runId: runIdNew,
      type: "run.retry",
      data: { previousRunId: previous.id, kind },
    });
    let operation: OperationRecord | undefined;
    if (options.operation) {
      operation = await this.recordOperation({
        ...options.operation,
        runId: runIdNew,
        result: {
          ...options.operation.result,
          status: "accepted",
          deduplicated: false,
          runId: runIdNew,
          previousRunId: previous.id,
          lineageKind: kind,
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

  async listTriggers(): Promise<TriggerRecord[]> {
    return this.triggers.map((trigger) => structuredClone(trigger));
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

  async reconcile() {
    return { changed: false };
  }
}

function asStore(store: HumanDecisionsStore): FactoryStore {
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

describe("human decisions operations", () => {
  test("responds to a blocked run via API and central with reason, structured content, audit and deduplication", async () => {
    const store = new HumanDecisionsStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const blockedBefore = await request(handler, "GET", `/api/runs/${blockedRunId}`);
    const contextBefore = await request(
      handler,
      "GET",
      `/api/runs/${blockedRunId}/context`,
    );
    const runsBefore = store.runs.size;

    const missingReason = await request(
      handler,
      "POST",
      `/api/runs/${blockedRunId}/respond`,
      { content: { summary: "continue" } },
    );
    expect(missingReason.status).toBe(400);
    const freeText = await request(
      handler,
      "POST",
      `/api/runs/${blockedRunId}/respond`,
      { reason: "continue", content: "free text" },
    );
    expect(freeText.status).toBe(400);
    expect(store.runs.size).toBe(runsBefore);
    expect(store.triggers).toHaveLength(0);
    expect(store.operations).toHaveLength(2);
    expect(store.operations.every((op) => op.decision === "blocked")).toBe(true);
    expect(store.operations.every((op) => op.effectiveChoice === "blocked")).toBe(true);

    const reason = `operator reason ${SECRET}`;
    const content = {
      summary: `Continue using ${SECRET}`,
      checks: ["read report"],
      reasoning: "private chain of thought",
    };
    const created = await request(
      handler,
      "POST",
      `/api/runs/${blockedRunId}/respond`,
      { reason, content, author: "alice" },
    );
    expect(created.status).toBe(201);
    expect(created.body.id).not.toBe(blockedRunId);
    expect(created.body.previousRunId).toBe(blockedRunId);
    expect(created.body.lineageKind).toBe("human-response");
    expect(created.body.status).toBe("queued");
    expect(created.body.triggerId).toBeTruthy();
    expect(created.body.prompt).toContain("Human response:");
    expect(created.body.prompt).toContain("Continue using [redacted]");
    expect(created.body.prompt).toContain("operator reason [redacted]");
    expect(created.body.prompt).not.toContain(SECRET);
    expect(created.body.prompt).not.toContain("private chain of thought");
    expect(store.runs.size).toBe(runsBefore + 1);
    const successorContext = await request(
      handler,
      "GET",
      `/api/runs/${created.body.id}/context`,
    );
    expect(successorContext.status).toBe(200);
    expect(successorContext.body.available).toBe(true);
    expect(successorContext.body.context.previousRun.runId).toBe(blockedRunId);
    expect(successorContext.body.context.previousRun.lineageKind).toBe(
      "human-response",
    );
    expect(successorContext.body.context.previousRun.contextChecksum).toBe(
      contextBefore.body.checksum,
    );
    expect(store.triggers).toHaveLength(1);
    expect(store.triggers[0]).toMatchObject({
      eventType: "response",
      labelOrCommand: "human-response",
      task: "implement",
      author: "alice",
      runId: created.body.id,
    });

    const operation = store.operations[0]!;
    expect(operation.kind).toBe("respond-to-blocked");
    expect(operation.decision).toBe("accepted");
    expect(operation.actor).toEqual({ id: "alice", surface: "api" });
    expect(operation.input.runId).toBe(blockedRunId);
    expect(operation.input.reason).toBe("operator reason [redacted]");
    expect(operation.input.content).toMatchObject({
      summary: "Continue using [redacted]",
      checks: ["read report"],
    });
    expect(
      (operation.input.content as Record<string, unknown>).reasoning,
    ).toBeUndefined();
    expect(operation.effectiveChoice).toBe("respond-to-blocked");
    expect(operation.result).toMatchObject({
      status: "accepted",
      triggerId: created.body.triggerId,
      runId: created.body.id,
      previousRunId: blockedRunId,
      lineageKind: "human-response",
      deduplicated: false,
    });
    expect(validateOperationAudit(operation)).toEqual({ ok: true, errors: [] });
    expect(JSON.stringify(operation)).not.toContain(SECRET);
    expect(JSON.stringify(operation)).not.toContain("private chain of thought");

    const repeated = await request(
      handler,
      "POST",
      "/api/decisions-center/actions",
      {
        kind: "respond-to-blocked",
        input: { runId: blockedRunId, reason, content },
        actor: { id: "web-operator", surface: "web" },
      },
    );
    expect(repeated.status).toBe(200);
    expect(repeated.body.status).toBe("deduplicated");
    expect(repeated.body.runId).toBe(created.body.id);
    expect(repeated.body.triggerId).toBe(created.body.triggerId);
    expect(repeated.body.operation.effectiveChoice).toBe(
      "deduplicate-human-response",
    );
    expect(repeated.body.operation.actor).toEqual({
      id: "web-operator",
      surface: "web",
    });
    expect(repeated.body.operation.result).toMatchObject({
      status: "deduplicated",
      deduplicated: true,
      runId: created.body.id,
      previousRunId: blockedRunId,
    });
    expect(store.runs.size).toBe(runsBefore + 1);
    expect(store.triggers).toHaveLength(1);

    const blockedAfter = await request(handler, "GET", `/api/runs/${blockedRunId}`);
    expect(blockedAfter.body.run).toEqual(blockedBefore.body.run);
    expect(blockedAfter.body.artifacts).toEqual(blockedBefore.body.artifacts);
    expect(blockedAfter.body.events).toEqual(blockedBefore.body.events);
    expect(blockedAfter.body.run.status).toBe("blocked");
    const contextAfter = await request(
      handler,
      "GET",
      `/api/runs/${blockedRunId}/context`,
    );
    expect(contextAfter.body.checksum).toBe(contextBefore.body.checksum);
    expect(contextAfter.body.content).toBe(contextBefore.body.content);
  });

  test("retries a blocked run through the structured operation with lineage and deduplication", async () => {
    const store = new HumanDecisionsStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const blockedBefore = await request(handler, "GET", `/api/runs/${blockedRunId}`);
    const runsBefore = store.runs.size;

    const created = await request(handler, "POST", "/api/operations", {
      kind: "retry-blocked-run",
      input: { runId: blockedRunId, reason: `retry ${SECRET}` },
      actor: { id: "operator", surface: "api" },
    });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe("accepted");
    expect(created.body.run.id).not.toBe(blockedRunId);
    expect(created.body.run.previousRunId).toBe(blockedRunId);
    expect(created.body.run.lineageKind).toBe("retry");
    expect(created.body.run.prompt).toBe(blockedBefore.body.run.prompt);
    expect(store.runs.size).toBe(runsBefore + 1);
    const operation = store.operations[0]!;
    expect(operation.kind).toBe("retry-blocked-run");
    expect(operation.decision).toBe("accepted");
    expect(operation.effectiveChoice).toBe("retry-blocked-run");
    expect(operation.input).toMatchObject({
      runId: blockedRunId,
      reason: "retry [redacted]",
    });
    expect(operation.result).toMatchObject({
      status: "accepted",
      runId: created.body.run.id,
      previousRunId: blockedRunId,
      lineageKind: "retry",
      deduplicated: false,
    });
    expect(validateOperationAudit(operation)).toEqual({ ok: true, errors: [] });
    expect(JSON.stringify(operation)).not.toContain(SECRET);

    const repeated = await request(handler, "POST", "/api/operations", {
      kind: "retry-blocked-run",
      input: { runId: blockedRunId },
      actor: { id: "operator", surface: "api" },
    });
    expect(repeated.status).toBe(200);
    expect(repeated.body.status).toBe("deduplicated");
    expect(repeated.body.runId).toBe(created.body.run.id);
    expect(repeated.body.operation.effectiveChoice).toBe("deduplicate-retry");
    expect(repeated.body.operation.result).toMatchObject({
      status: "deduplicated",
      deduplicated: true,
      runId: created.body.run.id,
      previousRunId: blockedRunId,
    });
    expect(store.runs.size).toBe(runsBefore + 1);

    const blockedAfter = await request(handler, "GET", `/api/runs/${blockedRunId}`);
    expect(blockedAfter.body.run).toEqual(blockedBefore.body.run);
    expect(blockedAfter.body.artifacts).toEqual(blockedBefore.body.artifacts);
  });

  test("approves and rejects pending decisions with reason, effective choice distinct from recommendation and sanitized audit", async () => {
    const store = new HumanDecisionsStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const pending = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      input: { reason: `drain queue ${SECRET}`, reasoning: "private chain" },
      actor: { id: "operator", surface: "api" },
    });
    expect(pending.status).toBe(428);
    expect(pending.body.decision).toBe("requires-confirmation");
    const pendingId = pending.body.operation.id as string;
    expect(pending.body.operation.kind).toBe("pause-implementations");
    expect(pending.body.operation.decision).toBe("requires-confirmation");

    const recommendation = {
      source: "model/decisions#v1",
      choice: "rejected",
      rationale: `model disagrees with ${SECRET}`,
      reasoning: "hidden model reasoning",
    };
    const approved = await request(
      handler,
      "POST",
      "/api/decisions-center/actions",
      {
        kind: "approve-decision",
        input: {
          decisionId: `operation:${pendingId}`,
          reason: `operator approves ${SECRET}`,
          reasoning: "private chain",
        },
        actor: { id: "alice", surface: "web" },
        recommendation,
      },
    );
    expect(approved.status).toBe(201);
    expect(approved.body.decision).toBe("accepted");
    expect(approved.body.choice).toBe("approved");
    expect(approved.body.targetOperationId).toBe(pendingId);
    const approvalOperation = approved.body.operation as OperationRecord;
    expect(approvalOperation.kind).toBe("approve-decision");
    expect(approvalOperation.effectiveChoice).toBe("approve-decision");
    expect(approvalOperation.effectiveChoice).not.toBe(
      approvalOperation.recommendation?.choice,
    );
    expect(approvalOperation.recommendation).toEqual({
      source: "model/decisions#v1",
      choice: "rejected",
      rationale: "model disagrees with [redacted]",
    });
    expect(approvalOperation.input.reason).toBe("operator approves [redacted]");
    expect(approvalOperation.input.reasoning).toBeUndefined();
    expect(approvalOperation.result).toMatchObject({
      status: "accepted",
      choice: "approved",
      applied: true,
      decisionId: `operation:${pendingId}`,
      targetOperationId: pendingId,
    });
    expect(store.projects.get("fixture")?.policy).toMatchObject({
      implementationPauseMode: "paused",
      implementationPauseReason: "drain queue [redacted]",
    });
    expect(approved.body.targetOperation).toMatchObject({
      kind: "pause-implementations",
      decision: "accepted",
    });
    expect(validateOperationAudit(approvalOperation)).toEqual({
      ok: true,
      errors: [],
    });
    expect(JSON.stringify(approvalOperation)).not.toContain(SECRET);
    expect(JSON.stringify(approvalOperation)).not.toContain("private chain");
    expect(JSON.stringify(approvalOperation)).not.toContain(
      "hidden model reasoning",
    );

    const repeatedApprove = await request(handler, "POST", "/api/operations", {
      kind: "approve-decision",
      input: { decisionId: `operation:${pendingId}`, reason: "again" },
      actor: { id: "alice", surface: "api" },
    });
    expect(repeatedApprove.status).toBe(409);

    const centerAfterApprove = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(
      centerAfterApprove.body.pendingDecisions.some(
        (decision: any) =>
          decision.kind === "operation-confirmation" &&
          decision.operationId === pendingId,
      ),
    ).toBe(false);
    expect(
      centerAfterApprove.body.approvals.some(
        (approval: any) =>
          approval.kind === "approve-decision" &&
          approval.status === "approved" &&
          approval.effectiveChoice === "approve-decision" &&
          approval.reason === "operator approves [redacted]",
      ),
    ).toBe(true);

    const secondPending = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      input: { reason: "drain queue again" },
      actor: { id: "operator", surface: "api" },
    });
    expect(secondPending.status).toBe(428);
    const secondPendingId = secondPending.body.operation.id as string;
    const rejected = await request(handler, "POST", "/api/operations", {
      kind: "reject-decision",
      input: {
        decisionId: secondPendingId,
        reason: `operator rejects ${SECRET}`,
      },
      actor: { id: "alice", surface: "api" },
      recommendation: {
        source: "model/decisions#v1",
        choice: "accepted",
      },
    });
    expect(rejected.status).toBe(201);
    expect(rejected.body.choice).toBe("rejected");
    expect(rejected.body.operation.kind).toBe("reject-decision");
    expect(rejected.body.operation.effectiveChoice).toBe("reject-decision");
    expect(rejected.body.operation.effectiveChoice).not.toBe(
      rejected.body.operation.recommendation?.choice,
    );
    expect(rejected.body.operation.result).toMatchObject({
      status: "accepted",
      choice: "rejected",
      targetOperationId: secondPendingId,
    });
    expect(validateOperationAudit(rejected.body.operation)).toEqual({
      ok: true,
      errors: [],
    });
    expect(JSON.stringify(rejected.body.operation)).not.toContain(SECRET);

    const thirdPending = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      input: { reason: "drain queue third" },
      actor: { id: "operator", surface: "api" },
    });
    expect(thirdPending.status).toBe(428);
    const thirdPendingId = thirdPending.body.operation.id as string;
    store.projects.get("fixture")!.policy = { autonomy: 1 };
    const blockedPause = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      input: { reason: "drain queue low autonomy" },
      actor: { id: "operator", surface: "api" },
    });
    expect(blockedPause.status).toBe(403);
    const blockedApprove = await request(handler, "POST", "/api/operations", {
      kind: "approve-decision",
      input: {
        decisionId: `operation:${thirdPendingId}`,
        reason: "low autonomy",
      },
      actor: { id: "alice", surface: "api" },
    });
    expect(blockedApprove.status).toBe(403);
    expect(blockedApprove.body.decision).toBe("blocked");
    expect(blockedApprove.body.operation.effectiveChoice).toBe("blocked");
    expect(blockedApprove.body.operation.result).toMatchObject({
      status: "blocked",
      choice: null,
      applied: false,
      targetOperationId: thirdPendingId,
    });
  });

  test("cancels a pending operation only with reason and structured confirmation without applying its effect", async () => {
    const store = new HumanDecisionsStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const pending = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      input: { reason: `drain queue ${SECRET}` },
      actor: { id: "operator", surface: "api" },
    });
    expect(pending.status).toBe(428);
    const pendingId = pending.body.operation.id as string;

    const missingReason = await request(handler, "POST", "/api/operations", {
      kind: "cancel-operation",
      input: { operationId: pendingId },
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(missingReason.status).toBe(400);
    expect(
      store.operations[0]!.decision === "blocked" &&
        store.operations[0]!.kind === "cancel-operation",
    ).toBe(true);

    const unconfirmed = await request(handler, "POST", "/api/operations", {
      kind: "cancel-operation",
      input: { operationId: pendingId, reason: "no longer needed" },
      actor: { id: "alice", surface: "api" },
    });
    expect(unconfirmed.status).toBe(428);
    expect(unconfirmed.body.decision).toBe("requires-confirmation");
    expect(unconfirmed.body.operation.kind).toBe("cancel-operation");
    expect(unconfirmed.body.operation.result).toMatchObject({
      status: "requires-confirmation",
      cancelled: false,
      choice: null,
      targetOperationId: pendingId,
    });

    const centerStillPending = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(
      centerStillPending.body.pendingDecisions.some(
        (decision: any) => decision.operationId === pendingId,
      ),
    ).toBe(true);

    const cancelled = await request(
      handler,
      "POST",
      "/api/decisions-center/actions",
      {
        kind: "cancel-operation",
        input: {
          operationId: pendingId,
          reason: `cancelled by operator ${SECRET}`,
        },
        actor: { id: "alice", surface: "web" },
        confirmation: { confirmed: true, by: "alice" },
        recommendation: {
          source: "model/decisions#v1",
          choice: "accepted",
          rationale: `model recommends proceed ${SECRET}`,
        },
      },
    );
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.decision).toBe("accepted");
    expect(cancelled.body.choice).toBe("cancelled");
    const operation = cancelled.body.operation as OperationRecord;
    expect(operation.kind).toBe("cancel-operation");
    expect(operation.effectiveChoice).toBe("cancel-operation");
    expect(operation.effectiveChoice).not.toBe(operation.recommendation?.choice);
    expect(operation.input.reason).toBe("cancelled by operator [redacted]");
    expect(operation.result).toMatchObject({
      status: "accepted",
      cancelled: true,
      choice: "cancelled",
      targetOperationId: pendingId,
    });
    expect(validateOperationAudit(operation)).toEqual({ ok: true, errors: [] });
    expect(JSON.stringify(operation)).not.toContain(SECRET);

    const target = await request(handler, "GET", `/api/operations/${pendingId}`);
    expect(target.status).toBe(200);
    expect(target.body.decision).toBe("requires-confirmation");
    expect(target.body.result.status).toBe("requires-confirmation");

    const centerAfterCancel = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(
      centerAfterCancel.body.pendingDecisions.some(
        (decision: any) => decision.operationId === pendingId,
      ),
    ).toBe(false);
    expect(
      centerAfterCancel.body.approvals.some(
        (approval: any) =>
          approval.kind === "cancel-operation" &&
          approval.status === "cancelled" &&
          approval.effectiveChoice === "cancel-operation",
      ),
    ).toBe(true);

    const unknownTarget = await request(handler, "POST", "/api/operations", {
      kind: "cancel-operation",
      projectId: "fixture",
      input: { operationId: "missing-operation", reason: "nothing there" },
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(unknownTarget.status).toBe(404);
    const unknownAudit = store.operations.find(
      (entry) =>
        entry.kind === "cancel-operation" &&
        entry.input.operationId === "missing-operation",
    )!;
    expect(unknownAudit).toMatchObject({
      kind: "cancel-operation",
      decision: "blocked",
      effectiveChoice: "blocked",
    });
    expect(unknownAudit.result).toMatchObject({
      status: "blocked",
      cancelled: false,
      choice: null,
    });
  });

  test("handles malformed non-UUID run and operation ids without SQL errors", async () => {
    const store = new HumanDecisionsStore();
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

    const respond = await request(
      handler,
      "POST",
      "/api/runs/run-command-93/respond",
      {
        projectId: "fixture",
        reason: "continue",
        content: { summary: "continue" },
        actor: { id: "alice", surface: "api" },
      },
    );
    expect(respond.status).toBe(404);
    expect(respond.body.operation).toMatchObject({
      kind: "respond-to-blocked",
      decision: "blocked",
      effectiveChoice: "blocked",
      runId: null,
      input: { runId: "run-command-93" },
    });

    const retry = await request(handler, "POST", "/api/operations", {
      kind: "retry-blocked-run",
      projectId: "fixture",
      input: { runId: "run-93" },
      actor: { id: "alice", surface: "api" },
    });
    expect(retry.status).toBe(404);
    expect(retry.body.operation).toMatchObject({
      kind: "retry-blocked-run",
      decision: "blocked",
      effectiveChoice: "blocked",
      runId: null,
      input: { runId: "run-93" },
    });

    const approve = await request(handler, "POST", "/api/operations", {
      kind: "approve-decision",
      projectId: "fixture",
      input: { decisionId: "op-1", reason: "approve malformed target" },
      actor: { id: "alice", surface: "api" },
    });
    expect(approve.status).toBe(404);
    expect(approve.body.operation).toMatchObject({
      kind: "approve-decision",
      decision: "blocked",
      effectiveChoice: "blocked",
      result: {
        status: "blocked",
        choice: null,
        applied: false,
      },
    });

    const cancel = await request(handler, "POST", "/api/operations", {
      kind: "cancel-operation",
      projectId: "fixture",
      input: { operationId: "op-1", reason: "cancel malformed target" },
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(cancel.status).toBe(404);
    expect(cancel.body.operation).toMatchObject({
      kind: "cancel-operation",
      decision: "blocked",
      effectiveChoice: "blocked",
      result: {
        status: "blocked",
        cancelled: false,
        choice: null,
      },
    });
  });

  test("keeps the persisted run task authoritative on respond and retry", async () => {
    const store = new HumanDecisionsStore();
    store.projects.set(
      "fixture",
      makeProject({
        policy: {
          autonomy: 1,
          allowedModels: ["provider/model#low"],
          allowedChangeNatures: ["read"],
        },
      }),
    );
    store.seedContext(blockedRunId);
    const handler = createOrchestratorFetch(asStore(store), {});
    const runsBefore = store.runs.size;
    const respond = await request(
      handler,
      "POST",
      `/api/runs/${blockedRunId}/respond`,
      {
        reason: "continue",
        content: { summary: "continue" },
        task: "explore",
        actor: { id: "alice", surface: "api" },
      },
    );
    expect(respond.status).toBe(400);
    expect(respond.body.operation.decision).toBe("blocked");
    expect(respond.body.reasons.join("; ")).toContain(
      "task does not match persisted run task",
    );
    expect(store.runs.size).toBe(runsBefore);
    expect(store.triggers).toHaveLength(0);

    const retry = await request(handler, "POST", "/api/operations", {
      kind: "retry-blocked-run",
      input: { runId: blockedRunId, task: "explore" },
      actor: { id: "alice", surface: "api" },
    });
    expect(retry.status).toBe(400);
    expect(retry.body.decision).toBe("blocked");
    expect(retry.body.reasons.join("; ")).toContain(
      "task does not match persisted run task",
    );
    expect(store.runs.size).toBe(runsBefore);

    const untouched = await request(handler, "POST", "/api/operations", {
      kind: "retry-blocked-run",
      input: { runId: blockedRunId },
      actor: { id: "alice", surface: "api" },
    });
    expect(untouched.status).toBe(403);
    expect(untouched.body.operation.policies.find(
      (entry: { name: string }) => entry.name === "changeNature",
    )).toMatchObject({ ok: false });
  });

  test("audits known-project precondition, context and target failures without effects", async () => {
    const store = new HumanDecisionsStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const runningRunId = "44444444-4444-4444-8444-444444444444";
    store.addRun(makeRun({ id: runningRunId, status: "running" }));
    const notBlocked = await request(
      handler,
      "POST",
      `/api/runs/${runningRunId}/respond`,
      {
        reason: "continue",
        content: { summary: "ok" },
        actor: { id: "alice", surface: "api" },
      },
    );
    expect(notBlocked.status).toBe(409);
    expect(notBlocked.body.operation).toMatchObject({
      kind: "respond-to-blocked",
      decision: "blocked",
      effectiveChoice: "blocked",
    });
    expect(notBlocked.body.operation.result.status).toBe("blocked");
    expect(store.triggers).toHaveLength(0);

    const contextless = new HumanDecisionsStore();
    contextless.artifacts.delete(blockedRunId);
    const contextlessHandler = createOrchestratorFetch(
      asStore(contextless),
      {},
    );
    const missingContext = await request(
      contextlessHandler,
      "POST",
      `/api/runs/${blockedRunId}/respond`,
      {
        reason: "continue",
        content: { summary: "ok" },
        actor: { id: "alice", surface: "api" },
      },
    );
    expect(missingContext.status).toBe(409);
    expect(missingContext.body.reason).toBeTruthy();
    expect(contextless.operations[0]).toMatchObject({
      kind: "respond-to-blocked",
      decision: "blocked",
      effectiveChoice: "blocked",
    });
    expect(contextless.operations[0]?.result.status).toBe("blocked");

    const missingDecisionId = await request(
      handler,
      "POST",
      "/api/operations",
      {
        kind: "approve-decision",
        projectId: "fixture",
        input: { reason: "approve" },
        actor: { id: "alice", surface: "api" },
      },
    );
    expect(missingDecisionId.status).toBe(400);
    expect(store.operations[0]).toMatchObject({
      kind: "approve-decision",
      decision: "blocked",
      effectiveChoice: "blocked",
    });
    expect(store.operations[0]?.result.status).toBe("blocked");

    const pending = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      input: { reason: "pause" },
      actor: { id: "alice", surface: "api" },
    });
    expect(pending.status).toBe(428);
    const targetId = pending.body.operation.id as string;
    const notPending = await request(handler, "POST", "/api/operations", {
      kind: "reject-decision",
      input: { decisionId: targetId, reason: "nope" },
      actor: { id: "alice", surface: "api" },
    });
    expect(notPending.status).toBe(201);
    const resolvedAgain = await request(handler, "POST", "/api/operations", {
      kind: "approve-decision",
      input: { decisionId: targetId, reason: "again" },
      actor: { id: "alice", surface: "api" },
    });
    expect(resolvedAgain.status).toBe(409);
    const latest = store.operations[0]!;
    expect(latest).toMatchObject({
      kind: "approve-decision",
      decision: "blocked",
      effectiveChoice: "blocked",
    });
    expect(latest.result).toMatchObject({
      status: "blocked",
      choice: null,
      applied: false,
      resolution: {
        operationId: expect.any(String),
        kind: "reject-decision",
        effectiveChoice: "reject-decision",
      },
    });
  });

  test("structured retry and respond complete interrupted terminal context and still refuse executed runs without a package", async () => {
    const store = new HumanDecisionsStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const retryId = "55555555-5555-4555-8555-555555555555";
    const respondId = "66666666-6666-4666-8666-666666666666";
    const executedId = "77777777-7777-4777-8777-777777777777";
    store.addRun(
      makeRun({ id: retryId, result: { reason: "reservation-expired" } }),
    );
    store.addRun(
      makeRun({ id: respondId, result: { reason: "reservation-expired" } }),
    );

    for (const id of [retryId, respondId]) {
      const missing = await request(
        handler,
        "GET",
        `/api/runs/${id}/context`,
      );
      expect(missing.body.available).toBeFalse();
      expect(missing.body.reason).toBe("missing");
    }

    const retried = await request(handler, "POST", "/api/operations", {
      kind: "retry-blocked-run",
      input: { runId: retryId, reason: "retry after reservation loss" },
      actor: { id: "operator", surface: "api" },
    });
    expect(retried.status).toBe(201);
    expect(retried.body.status).toBe("accepted");
    expect(retried.body.run.previousRunId).toBe(retryId);

    const responded = await request(handler, "POST", "/api/operations", {
      kind: "respond-to-blocked",
      input: {
        runId: respondId,
        reason: "continue after reservation loss",
        content: { summary: "Continue the work." },
      },
      actor: { id: "operator", surface: "api" },
    });
    expect(responded.status).toBe(201);
    expect(responded.body.status).toBe("accepted");
    expect(responded.body.run.previousRunId).toBe(respondId);

    for (const id of [retryId, respondId]) {
      const packaged = await request(
        handler,
        "GET",
        `/api/runs/${id}/context`,
      );
      expect(packaged.body.available).toBeTrue();
      expect(packaged.body.context.delivery.state).toBe("blocked");
      expect(
        store.events.some(
          (event) => event.runId === id && event.type === "context.packaged",
        ),
      ).toBeTrue();
      expect(
        store.events.some(
          (event) =>
            event.runId === id && event.type === "context.packaging_failed",
        ),
      ).toBeFalse();
    }

    store.addRun(
      makeRun({
        id: executedId,
        result: { reason: "capacity", baseCommit: "a".repeat(40) },
      }),
    );
    const artifactsBefore = structuredClone(store.artifacts.get(executedId));
    const eventsBefore = structuredClone(
      store.events.filter((event) => event.runId === executedId),
    );
    for (const [kind, input] of [
      [
        "retry-blocked-run",
        { runId: executedId, reason: "retry executed run" },
      ],
      [
        "respond-to-blocked",
        {
          runId: executedId,
          reason: "respond executed run",
          content: { summary: "Continue." },
        },
      ],
    ] as const) {
      const refused = await request(handler, "POST", "/api/operations", {
        kind,
        input,
        actor: { id: "operator", surface: "api" },
      });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe("previous run context unavailable");
      expect(refused.body.reason).toBe("missing");
    }
    expect(store.artifacts.get(executedId)).toEqual(artifactsBefore);
    // A refusal is audited, and the audit is the only thing it may add.
    const eventsAfter = store.events.filter(
      (event) => event.runId === executedId,
    );
    expect(eventsAfter.slice(0, eventsBefore.length)).toEqual(eventsBefore);
    expect(
      eventsAfter
        .slice(eventsBefore.length)
        .map((event) => [event.type, event.data.decision]),
    ).toEqual([
      ["operation.recorded", "blocked"],
      ["operation.recorded", "blocked"],
    ]);
  });

  test("resolves decisions after more than 500 newer operations and prevents concurrent duplicate resolution", async () => {
    const store = new HumanDecisionsStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const pending = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      input: { reason: "pause for scale test" },
      actor: { id: "alice", surface: "api" },
    });
    expect(pending.status).toBe(428);
    const pendingId = pending.body.operation.id as string;
    const resolved = await request(handler, "POST", "/api/operations", {
      kind: "reject-decision",
      input: { decisionId: pendingId, reason: "not needed" },
      actor: { id: "alice", surface: "api" },
    });
    expect(resolved.status).toBe(201);

    for (let index = 0; index < 510; index += 1) {
      await store.recordOperation({
        id: `filler-${index}`,
        projectId: "fixture",
        kind: "create-trigger",
        actor: { id: "filler", surface: "api" },
        input: { task: "explore", ticketRef: `T-${index}` },
        decision: "blocked",
        policies: [],
        alternatives: [],
        recommendation: null,
        effectiveChoice: "blocked",
        result: { status: "blocked", reason: "filler" },
        cleanup: { required: false, status: "not-required", actions: [] },
        triggerId: null,
        runId: null,
        createdAt: new Date(Date.now() + index).toISOString(),
      });
    }
    expect(store.operations.length).toBeGreaterThan(500);
    const repeated = await request(handler, "POST", "/api/operations", {
      kind: "approve-decision",
      input: { decisionId: pendingId, reason: "approve old" },
      actor: { id: "alice", surface: "api" },
    });
    expect(repeated.status).toBe(409);
    expect(repeated.body.resolution).toMatchObject({
      kind: "reject-decision",
    });
    const center = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(
      center.body.pendingDecisions.some(
        (decision: { operationId?: string }) =>
          decision.operationId === pendingId,
      ),
    ).toBe(false);
    expect(
      center.body.approvals.some(
        (approval: { operationId?: string; status?: string }) =>
          approval.operationId === pendingId && approval.status === "rejected",
      ),
    ).toBe(true);

    const secondPending = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      input: { reason: "pause for concurrency test" },
      actor: { id: "alice", surface: "api" },
    });
    expect(secondPending.status).toBe(428);
    const secondId = secondPending.body.operation.id as string;
    const [first, second] = await Promise.all([
      request(handler, "POST", "/api/operations", {
        kind: "approve-decision",
        input: { decisionId: secondId, reason: "approve concurrent 1" },
        actor: { id: "alice", surface: "api" },
      }),
      request(handler, "POST", "/api/operations", {
        kind: "approve-decision",
        input: { decisionId: secondId, reason: "approve concurrent 2" },
        actor: { id: "bob", surface: "api" },
      }),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const acceptedResolutions = store.operations.filter(
      (operation) =>
        operation.kind === "approve-decision" &&
        operation.decision === "accepted" &&
        operation.result.targetOperationId === secondId,
    );
    expect(acceptedResolutions).toHaveLength(1);
    expect(store.projects.get("fixture")?.policy.implementationPauseMode).toBe(
      "paused",
    );
  });
});
