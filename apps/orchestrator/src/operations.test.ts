import { describe, expect, test } from "bun:test";
import { validateOperationAudit } from "@software-factory/core";
import type {
  FactoryStore,
  OperationRecord,
  ProjectRecord,
  RecordOperationInput,
  StructuredTriggerAcceptance,
  StructuredTriggerInput,
  TriggerRecord,
  RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

function makeProject(
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/repo",
    gitRemote: "/remote.git",
    baseBranch: "dev",
    policy: {
      autonomy: 1,
      allowedModels: ["provider/model#low"],
    },
    github: {},
    baseSnapshot: null,
    createdAt: "2026-12-18T12:00:00.000Z",
    ...overrides,
  };
}

class OperationsStore {
  project: ProjectRecord | null = makeProject();
  operations: OperationRecord[] = [];
  triggers: TriggerRecord[] = [];
  runs: RunRecord[] = [];
  events: Array<Record<string, unknown>> = [];

  async getProject(id: string): Promise<ProjectRecord | null> {
    return this.project && this.project.id === id ? this.project : null;
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
  ) {
    this.events.push({ runId, type, data });
  }

  async upsertProject(input: Record<string, unknown>): Promise<ProjectRecord> {
    this.project = {
      id: String(input.id),
      name: String(input.name),
      repoPath: String(input.repoPath),
      gitRemote: String(input.gitRemote),
      baseBranch: String(input.baseBranch ?? "dev"),
      policy:
        typeof input.policy === "object" && input.policy !== null
          ? (input.policy as Record<string, unknown>)
          : {},
      github: {},
      baseSnapshot: null,
      createdAt: "2026-12-18T12:00:00.000Z",
    };
    return this.project;
  }

  async recordOperation(
    input: RecordOperationInput,
  ): Promise<OperationRecord> {
    const record: OperationRecord = {
      ...input,
      triggerId: input.triggerId ?? null,
      runId: input.runId ?? null,
      createdAt: input.createdAt ?? "2026-12-18T12:00:01.000Z",
    };
    this.operations.unshift(record);
    this.events.push({
      type: "operation.recorded",
      runId: record.runId,
      data: { ...record },
    });
    return record;
  }

  async acceptStructuredTrigger(
    input: StructuredTriggerInput,
  ): Promise<StructuredTriggerAcceptance> {
    const existing = this.triggers.find(
      (trigger) => trigger.identity === input.identity,
    );
    if (existing) {
      const operation = await this.recordOperation({
        ...input.operation,
        triggerId: existing.id,
        runId: existing.runId,
        effectiveChoice: "deduplicate-trigger",
        result: {
          ...input.operation.result,
          status: "deduplicated",
          triggerId: existing.id,
          runId: existing.runId,
          triggerIdentity: input.identity,
          deduplicated: true,
        },
      });
      return {
        status: "deduplicated",
        trigger: existing,
        run:
          this.runs.find((run) => run.id === existing.runId) ?? null,
        triggerId: existing.id,
        runId: existing.runId,
        operation,
      };
    }
    const triggerId = `trigger-${this.triggers.length + 1}`;
    const runId = `run-${this.runs.length + 1}`;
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
    };
    this.triggers.push(trigger);
    const run: RunRecord = {
      id: runId,
      projectId: input.projectId,
      task: input.task,
      ticketRef: input.ticketRef,
      prompt: input.prompt,
      status: "queued",
      priority: input.priority,
      requirements: input.requirements,
      modelTier: input.modelTier,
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
      createdAt: "2026-12-18T12:00:01.000Z",
      startedAt: null,
      finishedAt: null,
      previousRunId: null,
      lineageKind: null,
    };
    this.runs.push(run);
    const operation = await this.recordOperation({
      ...input.operation,
      triggerId,
      runId,
      result: {
        ...input.operation.result,
        status: "accepted",
        triggerId,
        runId,
        triggerIdentity: input.identity,
        deduplicated: false,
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

  async listOperations(
    options: { projectId?: string; limit?: number } = {},
  ): Promise<OperationRecord[]> {
    return this.operations.filter(
      (operation) =>
        !options.projectId || operation.projectId === options.projectId,
    );
  }

  async getOperation(id: string): Promise<OperationRecord | null> {
    return this.operations.find((operation) => operation.id === id) ?? null;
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

function createTriggerBody(overrides: Record<string, unknown> = {}) {
  return {
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-89",
    prompt: "implement the ticket",
    author: "alice",
    actor: { id: "alice", surface: "api" },
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    ...overrides,
  };
}

describe("structured operations API", () => {
  test("creates a Trigger through the single operations layer with sanitized audit", async () => {
    const store = new OperationsStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      { FACTORY_GITHUB_TOKEN: "pilot-github-token" },
    );
    const response = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({
        prompt: "implement using pilot-github-token",
        reasoning: "private chain of thought",
      }),
    );
    expect(response.status).toBe(201);
    expect(response.body.status).toBe("accepted");
    expect(response.body.decision).toBe("accepted");
    expect(response.body.triggerId).toBe("trigger-1");
    expect(response.body.runId).toBe("run-1");
    expect(response.body.trigger).toMatchObject({
      eventType: "manual",
      task: "implement",
      author: "alice",
      projectId: "fixture",
    });
    expect(response.body.run).toMatchObject({
      id: "run-1",
      task: "implement",
      ticketRef: "TICKET-89",
      status: "queued",
    });
    const operation = response.body.operation as OperationRecord;
    expect(operation.kind).toBe("create-trigger");
    expect(operation.decision).toBe("accepted");
    expect(operation.actor).toEqual({ id: "alice", surface: "api" });
    expect(operation.input).toMatchObject({
      task: "implement",
      ticketRef: "TICKET-89",
      prompt: "implement using [redacted]",
    });
    expect(operation.input.reasoning).toBeUndefined();
    expect(operation.policies.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(["autonomy", "branch", "changeNature", "input"]),
    );
    expect(operation.alternatives.length).toBe(3);
    expect(operation.recommendation).toBeNull();
    expect(operation.effectiveChoice).toBe("create-trigger");
    expect(operation.result).toMatchObject({
      status: "accepted",
      triggerId: "trigger-1",
      runId: "run-1",
      triggerIdentity: expect.any(String),
      deduplicated: false,
    });
    expect(operation.cleanup).toEqual({
      required: false,
      status: "not-required",
      actions: [],
    });
    expect(typeof operation.createdAt).toBe("string");
    expect(JSON.stringify(operation)).not.toContain("pilot-github-token");
    expect(JSON.stringify(operation)).not.toContain("private chain of thought");
    expect(validateOperationAudit(operation)).toEqual({ ok: true, errors: [] });
    expect(store.operations.length).toBe(1);

    const listed = await request(handler, "GET", "/api/operations?projectId=fixture");
    expect(listed.status).toBe(200);
    expect(listed.body.length).toBe(1);
    expect(listed.body[0].id).toBe(operation.id);
    const shown = await request(
      handler,
      "GET",
      `/api/operations/${operation.id}`,
    );
    expect(shown.status).toBe(200);
    expect(shown.body.id).toBe(operation.id);
    const missing = await request(handler, "GET", "/api/operations/missing");
    expect(missing.status).toBe(404);
  });

  test("blocks policy violations before creating a Trigger and audits the refusal", async () => {
    const store = new OperationsStore();
    store.project = makeProject({
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
      },
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const recommendation = {
      source: "model/decisions#v1",
      choice: "accepted",
      rationale: "model says yes",
    };
    const response = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({ recommendation }),
    );
    expect(response.status).toBe(403);
    expect(response.body.decision).toBe("blocked");
    expect(response.body.reasons.join("; ")).toContain("insufficient autonomy");
    expect(store.triggers.length).toBe(0);
    expect(store.runs.length).toBe(0);
    expect(store.operations.length).toBe(1);
    const operation = store.operations[0]!;
    expect(operation.kind).toBe("create-trigger");
    expect(operation.decision).toBe("blocked");
    expect(operation.effectiveChoice).toBe("blocked");
    expect(operation.recommendation).toEqual(recommendation);
    expect(operation.recommendation?.choice).not.toBe(
      operation.effectiveChoice,
    );
    expect(operation.result.status).toBe("blocked");
    expect(operation.policies.find((entry) => entry.name === "autonomy")).toMatchObject({
      ok: false,
    });
    expect(validateOperationAudit(operation)).toEqual({ ok: true, errors: [] });
  });

  test("rejects malformed input without side effects", async () => {
    const store = new OperationsStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const missingTicket = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({ ticketRef: "" }),
    );
    expect(missingTicket.status).toBe(400);
    expect(store.triggers.length).toBe(0);
    expect(store.operations[0]?.decision).toBe("blocked");
    expect(
      store.operations[0]?.policies.find((entry) => entry.name === "input")
        ?.ok,
    ).toBe(false);

    const unknownProject = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({ projectId: "missing" }),
    );
    expect(unknownProject.status).toBe(404);

    const invalidTask = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({ task: "not-a-task" }),
    );
    expect(invalidTask.status).toBe(400);
    expect(store.triggers.length).toBe(0);
  });

  test("deduplicates repeated triggers by identity and audits the deduplication", async () => {
    const store = new OperationsStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const body = createTriggerBody({ identity: "same-request" });
    const first = await request(handler, "POST", "/api/triggers", body);
    expect(first.status).toBe(201);
    const second = await request(handler, "POST", "/api/triggers", body);
    expect(second.status).toBe(200);
    expect(second.body.status).toBe("deduplicated");
    expect(second.body.triggerId).toBe(first.body.triggerId);
    expect(second.body.runId).toBe(first.body.runId);
    expect(second.body.operation.effectiveChoice).toBe(
      "deduplicate-trigger",
    );
    expect(second.body.operation.result).toMatchObject({
      status: "deduplicated",
      deduplicated: true,
    });
    expect(store.triggers.length).toBe(1);
    expect(store.runs.length).toBe(1);
    expect(store.operations.length).toBe(2);
  });

  test("redacts secrets from create-trigger prompt, ticketRef, run, events and audit", async () => {
    const store = new OperationsStore();
    const token = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      { FACTORY_GITHUB_TOKEN: "pilot-github-token" },
    );
    const response = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({
        prompt: "implement using pilot-github-token and ghp_0123456789abcdefghijklmnopqrstuvwxyz",
        ticketRef: "TICKET-pilot-github-token-ghp_0123456789abcdefghijklmnopqrstuvwxyz",
      }),
    );
    expect(response.status).toBe(201);
    expect(store.runs[0]?.prompt).toContain("[redacted]");
    expect(store.runs[0]?.ticketRef).toContain("[redacted]");
    expect(JSON.stringify({
      triggers: store.triggers,
      runs: store.runs,
      operations: store.operations,
      events: store.events,
      response: response.body,
    })).not.toContain("pilot-github-token");
    expect(JSON.stringify({
      triggers: store.triggers,
      runs: store.runs,
      operations: store.operations,
      events: store.events,
      response: response.body,
    })).not.toContain(token);
    expect(validateOperationAudit(response.body.operation as OperationRecord)).toEqual({
      ok: true,
      errors: [],
    });
  });

  test("uses the authoritative project branch and rejects branch hints that try to bypass branch autonomy", async () => {
    const store = new OperationsStore();
    store.project = makeProject({
      policy: {
        autonomy: 2,
        allowedModels: ["provider/model#low"],
        allowedBranches: ["*"],
        autonomyByBranch: { dev: 0 },
      },
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const hinted = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({
        task: "implement",
        ticketRef: "TICKET-BRANCH",
        branch: "release",
      }),
    );
    expect(hinted.status).toBe(400);
    expect(hinted.body.error).toContain("branch does not match");
    expect(store.runs).toHaveLength(0);
    expect(store.operations[0]).toMatchObject({
      kind: "create-trigger",
      decision: "blocked",
      effectiveChoice: "blocked",
    });

    const authoritative = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({
        task: "implement",
        ticketRef: "TICKET-BRANCH-2",
      }),
    );
    expect(authoritative.status).toBe(403);
    const autonomy = (
      authoritative.body.operation.policies as Array<Record<string, any>>
    ).find((entry) => entry.name === "autonomy");
    expect(autonomy?.details).toMatchObject({
      branch: "dev",
      effective: 0,
      required: 1,
    });
  });

  test("audits malformed create-trigger parameters for a known project", async () => {
    const store = new OperationsStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const malformed = [
      { prompt: 42 },
      { priority: 1.5 },
      { requirements: { diskMb: -1 } },
      { modelTier: "ultra" },
      { identity: "   " },
    ];
    for (const overrides of malformed) {
      const before = store.operations.length;
      const response = await request(
        handler,
        "POST",
        "/api/triggers",
        createTriggerBody(overrides),
      );
      expect(response.status).toBe(400);
      expect(store.operations.length).toBe(before + 1);
      expect(store.operations[0]).toMatchObject({
        kind: "create-trigger",
        decision: "blocked",
        effectiveChoice: "blocked",
      });
      expect(store.operations[0]?.result.status).toBe("blocked");
    }
    expect(store.runs).toHaveLength(0);
    expect(store.triggers).toHaveLength(0);
  });

  test("routes legacy POST /api/runs through the operations layer with autonomy and audit", async () => {
    const store = new OperationsStore();
    store.project = makeProject({
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model#low"],
      },
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const blocked = await request(handler, "POST", "/api/runs", {
      projectId: "fixture",
      task: "implement",
      ticketRef: "LEGACY-1",
      prompt: "implement",
      author: "alice",
    });
    expect(blocked.status).toBe(403);
    expect(blocked.body.decision).toBe("blocked");
    expect(store.runs).toHaveLength(0);
    expect(store.operations[0]).toMatchObject({
      kind: "create-trigger",
      decision: "blocked",
      effectiveChoice: "blocked",
      actor: { id: "alice", surface: "api" },
    });

    store.project = makeProject({
      policy: {
        autonomy: 1,
        allowedModels: ["provider/model#low"],
      },
    });
    const accepted = await request(handler, "POST", "/api/runs", {
      projectId: "fixture",
      task: "explore",
      ticketRef: "LEGACY-2",
      prompt: "inspect",
      author: "alice",
    });
    expect(accepted.status).toBe(201);
    expect(accepted.body.id).toBe("run-1");
    expect(accepted.body.operation).toMatchObject({
      kind: "create-trigger",
      decision: "accepted",
      effectiveChoice: "create-trigger",
    });
    expect(store.runs).toHaveLength(1);
  });

  test("rejects ratchet tasks created outside the ratchet schedule through runs, triggers and CLI paths", async () => {
    const store = new OperationsStore();
    store.project = makeProject({
      policy: { autonomy: 4, allowedModels: ["provider/model#low"] },
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    for (const [path, body] of [
      [
        "/api/runs",
        {
          projectId: "fixture",
          task: "ratchet",
          ticketRef: "RATCHET-BYPASS-1",
          prompt: "bypass selection",
          author: "alice",
        },
      ],
      [
        "/api/triggers",
        createTriggerBody({
          task: "ratchet",
          ticketRef: "RATCHET-BYPASS-2",
          prompt: "bypass selection",
        }),
      ],
    ] as const) {
      const response = await request(handler, "POST", path, body);
      expect(response.status).toBe(400);
      expect(response.body.decision).toBe("blocked");
      expect(String(response.body.error)).toContain("ratchet schedule");
      expect(response.body.operation).toMatchObject({
        kind: "create-trigger",
        decision: "blocked",
        effectiveChoice: "blocked",
        input: { task: "ratchet" },
      });
    }
    expect(store.runs).toHaveLength(0);
    expect(store.triggers).toHaveLength(0);
  });

  test("validates and applies autonomy per project, branch and change nature", async () => {
    const store = new OperationsStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const baseProject = {
      id: "fixture",
      name: "Fixture",
      repoPath: "/repo",
      gitRemote: "local",
      policy: {
        autonomy: 2,
        allowedModels: ["provider/model#low"],
      },
    };
    const invalid = await request(handler, "POST", "/api/projects", {
      ...baseProject,
      policy: {
        ...baseProject.policy,
        autonomyByChangeNature: { write: 5 },
      },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toContain("autonomyByChangeNature");

    const accepted = await request(handler, "POST", "/api/projects", {
      ...baseProject,
      policy: {
        ...baseProject.policy,
        autonomyByBranch: { dev: 2, main: 0 },
        autonomyByChangeNature: { read: 0, write: 0 },
      },
    });
    expect(accepted.status).toBe(201);

    // Explore (read, level 0) is accepted; Implement (write, level 1) is
    // blocked by the change-nature ceiling on dev.
    const explore = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({
        task: "explore",
        ticketRef: "TICKET-READ",
      }),
    );
    expect(explore.status).toBe(201);
    const implement = await request(
      handler,
      "POST",
      "/api/triggers",
      createTriggerBody({
        task: "implement",
        ticketRef: "TICKET-WRITE",
      }),
    );
    expect(implement.status).toBe(403);
    const autonomyPolicy = (
      implement.body.operation.policies as Array<Record<string, any>>
    ).find((entry) => entry.name === "autonomy");
    expect(autonomyPolicy?.details.effective).toBe(0);
    expect(autonomyPolicy?.details.required).toBe(1);
  });
});
