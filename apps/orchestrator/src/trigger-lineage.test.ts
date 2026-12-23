import { describe, expect, test } from "bun:test";
import {
  TRIGGER_LINEAGE_VERSION,
  TRIGGER_RECURSION_REASON,
  buildRunLineage,
  validateOperationAudit,
  type TriggerLineage,
  type TriggerOrigin,
} from "@software-factory/core";
import type {
  FactoryStore,
  OperationRecord,
  ProjectRecord,
  RecordOperationInput,
  RunRecord,
  StructuredTriggerAcceptance,
  StructuredTriggerInput,
  TriggerRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const SECRET = "pilot-github-token-54";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const deliveredCommit = "b".repeat(40);
const factoryRunId = "11111111-1111-4111-8111-111111111111";
const factoryBlockedRunId = "22222222-2222-4222-8222-222222222222";
const consumerRunId = "33333333-3333-4333-8333-333333333333";
const factoryTriggerId = "44444444-4444-4444-8444-444444444444";
const consumerTriggerId = "55555555-5555-4555-8555-555555555555";

function makeProject(
  id: string,
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id,
    name: id === "factory" ? "software-factory" : "Exemplo",
    repoPath: id === "factory" ? "/repo-factory" : "/repo-consumer",
    gitRemote:
      id === "factory"
        ? "https://github.com/Intra-Coder/IntraCode.git"
        : "git@github.com:acme/exemplo.git",
    baseBranch: "dev",
    policy: {
      autonomy: 4,
      allowedModels: ["provider/model#low"],
      ...(id === "factory" ? { selfMaintenance: { enabled: true } } : {}),
    },
    github: {},
    baseSnapshot: { ref: baseRef, commit: baseCommit, observedAt: "2026-12-18T12:00:00.000Z" },
    createdAt: "2026-12-18T12:00:00.000Z",
    ...overrides,
  };
}

function makeTrigger(
  id: string,
  projectId: string,
  task: TriggerRecord["task"],
  selfMaintenance: boolean,
): TriggerRecord {
  const origin: TriggerOrigin = {
    version: 1,
    kind: "manual",
    source: "manual-create",
    actorId: "alice",
    surface: "api",
    operationId: null,
    decisionId: null,
    sourceRunId: null,
    sourceTriggerId: null,
    repository: null,
    task,
    selfMaintenance: false,
  };
  const lineage: TriggerLineage = {
    version: TRIGGER_LINEAGE_VERSION,
    lineageKind: "trigger",
    rootTriggerId: id,
    rootRunId: null,
    parentTriggerId: null,
    parentRunId: null,
    sourceRunId: null,
    sourceTriggerId: null,
    depth: 0,
    selfMaintenance,
    selfMaintenanceRunIds: [],
    steps: [
      {
        kind: "trigger",
        id,
        task,
        originKind: "manual",
        selfMaintenance,
      },
    ],
  };
  return {
    id,
    projectId,
    repository: null,
    issueNumber: null,
    issueId: null,
    issueAuthor: null,
    eventType: "manual",
    labelOrCommand: "manual-trigger",
    task,
    author: "alice",
    identity: `manual:${projectId}:${id}`,
    stateDigest: "d".repeat(64),
    status: "accepted",
    runId: null,
    createdAt: "2026-12-18T12:00:00.000Z",
    origin,
    lineage,
  };
}

function makeRun(
  id: string,
  projectId: string,
  overrides: Partial<RunRecord> = {},
): RunRecord {
  return {
    id,
    projectId,
    task: "implement",
    ticketRef: "TICKET-54",
    prompt: "change the factory itself",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "runner-1",
    result: {
      baseRef,
      baseCommit,
      codeDelivery: { commitSha: deliveredCommit },
    },
    error: null,
    selection: null,
    triggerId: projectId === "factory" ? factoryTriggerId : consumerTriggerId,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    progressSeq: 0,
    fencingToken: 1,
    createdAt: "2026-12-18T12:00:01.000Z",
    startedAt: "2026-12-18T12:00:02.000Z",
    finishedAt: "2026-12-18T12:00:03.000Z",
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

class TriggerLineageStore {
  projects = new Map<string, ProjectRecord>([
    ["factory", makeProject("factory")],
    ["consumer", makeProject("consumer")],
  ]);
  runs = new Map<string, RunRecord>([
    [factoryRunId, makeRun(factoryRunId, "factory")],
    [
      factoryBlockedRunId,
      makeRun(factoryBlockedRunId, "factory", {
        status: "blocked",
        error: "human decision required",
        result: { reason: "human-decision-required" },
      }),
    ],
    [consumerRunId, makeRun(consumerRunId, "consumer")],
  ]);
  triggers = new Map<string, TriggerRecord>([
    [factoryTriggerId, makeTrigger(factoryTriggerId, "factory", "implement", true)],
    [consumerTriggerId, makeTrigger(consumerTriggerId, "consumer", "implement", false)],
  ]);
  operations: OperationRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];

  async getProject(id: string): Promise<ProjectRecord | null> {
    return this.projects.get(id) ?? null;
  }

  async listProjects(): Promise<ProjectRecord[]> {
    return [...this.projects.values()];
  }

  async getRun(id: string): Promise<RunRecord | null> {
    return this.runs.get(id) ?? null;
  }

  async listRuns(): Promise<RunRecord[]> {
    return [...this.runs.values()];
  }

  async getTrigger(id: string): Promise<TriggerRecord | null> {
    return this.triggers.get(id) ?? null;
  }

  async listTriggers(): Promise<TriggerRecord[]> {
    return [...this.triggers.values()];
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<void> {
    if (
      idempotencyKey &&
      this.events.some((event) => event.idempotencyKey === idempotencyKey)
    )
      return;
    this.events.push({ runId, type, data, idempotencyKey });
  }

  async recordOperation(
    input: RecordOperationInput,
  ): Promise<OperationRecord> {
    const record: OperationRecord = {
      ...input,
      triggerId: input.triggerId ?? null,
      runId: input.runId ?? null,
      createdAt: input.createdAt ?? "2026-12-18T12:00:05.000Z",
    };
    this.operations.unshift(record);
    this.events.push({
      runId: record.runId,
      type: "operation.recorded",
      data: { ...record },
    });
    return record;
  }

  async listOperations(
    options: { projectId?: string; kind?: string; limit?: number } = {},
  ): Promise<OperationRecord[]> {
    return this.operations.filter(
      (operation) =>
        (!options.projectId || operation.projectId === options.projectId) &&
        (!options.kind || operation.kind === options.kind),
    );
  }

  async getOperation(id: string): Promise<OperationRecord | null> {
    return this.operations.find((operation) => operation.id === id) ?? null;
  }

  async acceptStructuredTrigger(
    input: StructuredTriggerInput,
  ): Promise<StructuredTriggerAcceptance> {
    const triggerId = input.triggerId ?? `trigger-${this.triggers.size + 1}`;
    const runId = `run-${this.runs.size + 1}`;
    const trigger: TriggerRecord = {
      id: triggerId,
      projectId: input.projectId,
      repository: null,
      issueNumber: null,
      issueId: null,
      issueAuthor: null,
      eventType: "manual",
      labelOrCommand: input.labelOrCommand ?? "manual-trigger",
      task: input.task,
      author: input.author,
      identity: input.identity,
      stateDigest: input.stateDigest,
      status: "accepted",
      runId,
      createdAt: "2026-12-18T12:00:01.000Z",
      origin: input.origin ?? null,
      lineage: input.lineage ?? null,
    };
    this.triggers.set(triggerId, trigger);
    const project = this.projects.get(input.projectId);
    const runLineage = input.origin
      ? buildRunLineage({
          runId,
          task: input.task,
          origin: input.origin,
          lineageKind: "trigger",
          project: project
            ? {
                id: project.id,
                name: project.name,
                repoPath: project.repoPath,
                gitRemote: project.gitRemote,
                policy: project.policy,
              }
            : { id: input.projectId },
          triggerId,
          triggerLineage: input.lineage ?? null,
        })
      : null;
    const run = makeRun(runId, input.projectId, {
      status: "queued",
      ticketRef: input.ticketRef,
      prompt: input.prompt,
      triggerId,
      origin: input.origin ?? null,
      lineage: runLineage,
      startedAt: null,
      finishedAt: null,
      result: null,
    });
    this.runs.set(runId, run);
    await this.addEvent(runId, "trigger.accepted", {
      triggerId,
      runId,
      projectId: input.projectId,
      task: input.task,
      origin: input.origin ?? null,
      lineage: input.lineage ?? null,
    });
    const operation = await this.recordOperation({
      ...input.operation,
      triggerId,
      runId,
      result: {
        ...input.operation.result,
        status: "accepted",
        triggerId,
        runId,
        origin: input.origin ?? null,
        lineage: input.lineage ?? null,
      },
    });
    return {
      status: "accepted",
      trigger,
      run,
      triggerId,
      runId,
      operation,
    };
  }
}

function asStore(store: TriggerLineageStore): FactoryStore {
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

function createTriggerBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    projectId: "factory",
    task: "implement",
    ticketRef: "FACTORY-54",
    prompt: "implement the IntraCode ticket",
    author: "orchestrator",
    actor: { id: "orchestrator", surface: "api" },
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    ...overrides,
  };
}

describe("recursive self-maintenance trigger prohibition API", () => {
  test("rejects a self-maintenance trigger derived from a IntraCode change run without creating Run or runtime", async () => {
    const store = new TriggerLineageStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const triggersBefore = store.triggers.size;
    const runsBefore = store.runs.size;

    const response = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({
        originKind: "automation",
        sourceRunId: factoryRunId,
        sourceTriggerId: factoryTriggerId,
        reason: `automatic follow-up ${SECRET}`,
        prompt: `follow-up prompt ${SECRET}`,
        reasoning: "private chain of thought",
      }),
    );

    expect(response.status).toBe(403);
    expect(response.body.decision).toBe("blocked");
    expect(response.body.reasons).toContain(TRIGGER_RECURSION_REASON);
    expect(response.body.reason).toBe(TRIGGER_RECURSION_REASON);
    expect(response.body.origin).toMatchObject({
      kind: "automation",
      sourceRunId: factoryRunId,
      sourceTriggerId: factoryTriggerId,
    });
    expect(response.body.lineage.parentRunId).toBe(factoryRunId);
    expect(response.body.lineage.selfMaintenanceRunIds).toContain(factoryRunId);
    expect(store.triggers.size).toBe(triggersBefore);
    expect(store.runs.size).toBe(runsBefore);

    const operation = response.body.operation as OperationRecord;
    expect(operation.decision).toBe("blocked");
    expect(operation.effectiveChoice).toBe("blocked");
    expect(operation.result).toMatchObject({
      status: "blocked",
      reason: TRIGGER_RECURSION_REASON,
    });
    expect(operation.result.origin).toMatchObject({
      sourceRunId: factoryRunId,
    });
    expect(operation.result.lineage).toMatchObject({
      parentRunId: factoryRunId,
    });
    const prohibition = operation.policies.find(
      (entry) => entry.name === "prohibition",
    );
    expect(prohibition).toMatchObject({
      ok: false,
      reason: TRIGGER_RECURSION_REASON,
    });
    expect(prohibition?.details).toMatchObject({
      origin: expect.objectContaining({ sourceRunId: factoryRunId }),
      lineage: expect.objectContaining({ parentRunId: factoryRunId }),
    });
    expect(validateOperationAudit(operation, { knownSecrets: [SECRET] })).toEqual({
      ok: true,
      errors: [],
    });
    expect(JSON.stringify(operation)).not.toContain(SECRET);
    expect(JSON.stringify(operation)).not.toContain("private chain of thought");

    const rejection = store.events.find(
      (event) => event.type === "trigger.rejected",
    );
    expect(rejection).toBeTruthy();
    expect(rejection?.runId).toBe(factoryRunId);
    expect(rejection?.data).toMatchObject({
      projectId: "factory",
      task: "implement",
      reason: TRIGGER_RECURSION_REASON,
      decision: "blocked",
      origin: expect.objectContaining({ sourceRunId: factoryRunId }),
      lineage: expect.objectContaining({ parentRunId: factoryRunId }),
    });
    expect(JSON.stringify(rejection?.data)).not.toContain(SECRET);

    const listed = await request(handler, "GET", "/api/triggers");
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(triggersBefore);
  });

  test("records origin and lineage for allowed manual and automation triggers and their runs", async () => {
    const store = new TriggerLineageStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });

    const manual = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({
        ticketRef: "FACTORY-54-FRESH",
        prompt: `fresh self-maintenance work ${SECRET}`,
      }),
    );
    expect(manual.status).toBe(201);
    expect(manual.body.trigger.origin).toMatchObject({
      version: 1,
      kind: "manual",
      source: "manual-create",
      actorId: "orchestrator",
    });
    expect(manual.body.trigger.lineage).toMatchObject({
      version: 1,
      rootTriggerId: manual.body.triggerId,
      parentTriggerId: null,
      depth: 0,
      selfMaintenance: true,
      selfMaintenanceRunIds: [],
    });
    expect(manual.body.run.origin).toMatchObject({ kind: "manual" });
    expect(manual.body.run.lineage).toMatchObject({
      rootTriggerId: manual.body.triggerId,
      parentTriggerId: manual.body.triggerId,
      selfMaintenance: true,
    });
    expect(manual.body.run.lineage.steps.map((step: any) => step.kind)).toEqual([
      "trigger",
      "run",
    ]);
    const acceptedEvent = store.events.find(
      (event) =>
        event.type === "trigger.accepted" &&
        event.data.triggerId === manual.body.triggerId,
    );
    expect(acceptedEvent?.data.origin).toMatchObject({ kind: "manual" });
    expect(acceptedEvent?.data.lineage).toMatchObject({
      rootTriggerId: manual.body.triggerId,
    });
    expect(
      JSON.stringify({
        trigger: manual.body.trigger,
        origin: manual.body.origin,
        lineage: manual.body.lineage,
        operation: manual.body.operation,
      }),
    ).not.toContain(SECRET);
    expect(manual.body.operation.input.prompt).toContain("[redacted]");

    const automated = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({
        projectId: "consumer",
        ticketRef: "EXEMPLO-54",
        originKind: "automation",
        sourceRunId: consumerRunId,
        sourceTriggerId: consumerTriggerId,
        decisionId: "decision-54",
      }),
    );
    expect(automated.status).toBe(201);
    expect(automated.body.trigger.origin).toMatchObject({
      kind: "automation",
      sourceRunId: consumerRunId,
      sourceTriggerId: consumerTriggerId,
      decisionId: "decision-54",
      selfMaintenance: false,
    });
    expect(automated.body.trigger.lineage).toMatchObject({
      parentRunId: consumerRunId,
      parentTriggerId: consumerTriggerId,
      depth: 2,
      selfMaintenance: false,
    });
    expect(automated.body.run.lineage.selfMaintenance).toBe(false);
    expect(
      automated.body.run.lineage.steps.map((step: any) => step.kind),
    ).toEqual(["trigger", "run", "trigger", "run"]);
  });

  test("rejects recursive human responses and retries derived from a IntraCode change run", async () => {
    const store = new TriggerLineageStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const runsBefore = store.runs.size;
    const triggersBefore = store.triggers.size;

    const response = await request(
      handler,
      "POST",
      `/api/runs/${factoryBlockedRunId}/respond`,
      { response: `continue with ${SECRET}`, author: "alice" },
    );
    expect(response.status).toBe(409);
    expect(response.body.reason).toBe(TRIGGER_RECURSION_REASON);
    expect(response.body.origin).toMatchObject({
      kind: "human-decision",
      source: "blocked-run-response",
      sourceRunId: factoryBlockedRunId,
      actorId: "alice",
      surface: "api",
    });
    expect(response.body.lineage.parentRunId).toBe(factoryBlockedRunId);
    expect(JSON.stringify(response.body)).not.toContain(SECRET);
    expect(store.runs.size).toBe(runsBefore);
    expect(store.triggers.size).toBe(triggersBefore);
    const rejectedResponse = store.events.find(
      (event) =>
        event.type === "trigger.rejected" &&
        event.runId === factoryBlockedRunId &&
        event.data.source === "response",
    );
    expect(rejectedResponse?.data).toMatchObject({
      reason: TRIGGER_RECURSION_REASON,
      origin: expect.objectContaining({
        kind: "human-decision",
        sourceRunId: factoryBlockedRunId,
      }),
    });
    expect(JSON.stringify(rejectedResponse?.data)).not.toContain(SECRET);
    const responseOperation = response.body.operation as OperationRecord;
    expect(responseOperation).toMatchObject({
      kind: "respond-to-blocked",
      decision: "blocked",
      effectiveChoice: "blocked",
      runId: factoryBlockedRunId,
      result: {
        status: "blocked",
        reason: TRIGGER_RECURSION_REASON,
        runId: null,
        runtimeCreated: false,
      },
    });
    expect(
      responseOperation.policies.find((entry) => entry.name === "prohibition"),
    ).toMatchObject({
      ok: false,
      reason: TRIGGER_RECURSION_REASON,
    });
    expect(
      store.operations.some(
        (operation) =>
          operation.id === responseOperation.id &&
          operation.projectId === "factory",
      ),
    ).toBe(true);
    expect(
      store.events.some(
        (event) =>
          event.type === "operation.recorded" &&
          event.data.id === responseOperation.id,
      ),
    ).toBe(true);
    expect(JSON.stringify(responseOperation)).not.toContain(SECRET);

    const retry = await request(
      handler,
      "POST",
      `/api/runs/${factoryBlockedRunId}/requeue`,
      {},
    );
    expect(retry.status).toBe(409);
    expect(retry.body.reason).toBe(TRIGGER_RECURSION_REASON);
    expect(retry.body.origin).toMatchObject({
      kind: "human-decision",
      source: "retry-blocked-run",
      sourceRunId: factoryBlockedRunId,
    });
    expect(store.runs.size).toBe(runsBefore);
    expect(store.triggers.size).toBe(triggersBefore);
    const rejectedRetry = store.events.find(
      (event) =>
        event.type === "trigger.rejected" &&
        event.runId === factoryBlockedRunId &&
        event.data.source === "retry",
    );
    expect(rejectedRetry?.data).toMatchObject({
      reason: TRIGGER_RECURSION_REASON,
      origin: expect.objectContaining({ source: "retry-blocked-run" }),
    });
    const retryOperation = retry.body.operation as OperationRecord;
    expect(retryOperation).toMatchObject({
      kind: "retry-blocked-run",
      decision: "blocked",
      effectiveChoice: "blocked",
      runId: factoryBlockedRunId,
      result: {
        status: "blocked",
        reason: TRIGGER_RECURSION_REASON,
        runId: null,
        runtimeCreated: false,
      },
    });
    expect(
      retryOperation.policies.find((entry) => entry.name === "prohibition"),
    ).toMatchObject({
      ok: false,
      reason: TRIGGER_RECURSION_REASON,
    });
    expect(
      store.events.some(
        (event) =>
          event.type === "operation.recorded" &&
          event.data.id === retryOperation.id,
      ),
    ).toBe(true);
  });

  test("rejects cross-project source Run or Trigger lineage with 400", async () => {
    const store = new TriggerLineageStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const runsBefore = store.runs.size;
    const triggersBefore = store.triggers.size;

    const crossRun = await request(
      handler,
      "POST",
      "/api/triggers",
      {
        projectId: "factory",
        task: "explore",
        ticketRef: "CROSS-RUN",
        prompt: "cross project source run",
        originKind: "automation",
        sourceRunId: consumerRunId,
      },
    );
    expect(crossRun.status).toBe(400);
    expect(String(crossRun.body.error)).toContain("another project");

    const crossTrigger = await request(
      handler,
      "POST",
      "/api/triggers",
      {
        projectId: "factory",
        task: "explore",
        ticketRef: "CROSS-TRIGGER",
        prompt: "cross project source trigger",
        originKind: "automation",
        sourceTriggerId: consumerTriggerId,
      },
    );
    expect(crossTrigger.status).toBe(400);
    expect(String(crossTrigger.body.error)).toContain("another project");
    expect(store.runs.size).toBe(runsBefore);
    expect(store.triggers.size).toBe(triggersBefore);
  });
});
