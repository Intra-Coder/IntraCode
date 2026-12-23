import { describe, expect, test } from "bun:test";
import { validateOperationAudit } from "@software-factory/core";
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
import { createOrchestratorFetch } from "@software-factory/orchestrator";
import { createMcpHandler, type McpFetch } from "./index";

const SECRET = "pilot-github-token";
const BASE_COMMIT = "a".repeat(40);
const EVALUATED_COMMIT = "b".repeat(40);

function makeProject(
  id: string,
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id,
    name: id,
    repoPath: "/repo",
    gitRemote: "local",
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
    id: "run-blocked-1",
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-99",
    prompt: "implement fixture",
    status: "blocked",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: null,
    result: null,
    error: "waiting",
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
    startedAt: null,
    finishedAt: null,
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

class ParityStore {
  projects = new Map<string, ProjectRecord>();
  runs = new Map<string, RunRecord>();
  triggers: TriggerRecord[] = [];
  operations: OperationRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
  }> = [];
  applies: PauseApplyInput[] = [];
  regimes = new Map<string, Record<string, unknown>>();
  integrations: Array<Record<string, unknown>> = [];

  constructor(projectIds: string[] = ["fixture"]) {
    for (const id of projectIds) this.projects.set(id, makeProject(id));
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

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    this.events.push({ runId, type, data });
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
      runId: record.runId,
      type: "operation.recorded",
      data: { ...record },
    });
    return record;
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
      .slice(0, options.limit ?? 500);
  }

  async getOperation(id: string): Promise<OperationRecord | null> {
    return this.operations.find((operation) => operation.id === id) ?? null;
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
      updatedAt: "2026-12-18T12:00:02.000Z",
    };
    const updated = { ...project, policy };
    this.projects.set(project.id, updated);
    this.regimes.set(project.id, regime);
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
        run: this.runs.get(existing.runId ?? "") ?? null,
        triggerId: existing.id,
        runId: existing.runId,
        operation,
      };
    }
    const triggerId = `trigger-${this.triggers.length + 1}`;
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
    };
    this.triggers.push(trigger);
    const run = makeRun({
      id: runId,
      projectId: input.projectId,
      task: input.task,
      ticketRef: input.ticketRef,
      prompt: input.prompt,
      status: "queued",
      priority: input.priority,
      requirements: input.requirements,
      modelTier: input.modelTier,
      triggerId,
    });
    this.runs.set(runId, run);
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
}

function bridge(store: ParityStore) {
  const orchestrator = createOrchestratorFetch(
    store as unknown as FactoryStore,
    { FACTORY_GITHUB_TOKEN: SECRET },
  );
  const apiRequest = async (
    method: "GET" | "POST",
    pathname: string,
    body?: unknown,
  ) => {
    const response = await orchestrator(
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
    return { status: response.status, body: (await response.json()) as any };
  };
  const fetchImpl: McpFetch = async (url, init) => {
    const headers: Record<string, string> = {};
    if (init?.headers) {
      for (const [key, value] of Object.entries(
        init.headers as Record<string, string>,
      ))
        headers[key.toLowerCase()] = value;
    }
    return orchestrator(
      new Request(url, {
        method: init?.method,
        headers,
        ...(init?.body === undefined
          ? {}
          : { body: init.body as string }),
      }),
    );
  };
  const mcp = createMcpHandler({
    baseUrl: "http://127.0.0.1:4310",
    fetchImpl,
  });
  let nextMcpId = 1;
  const callTool = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    isError: boolean;
    payload: Record<string, any>;
  }> => {
    const response = await mcp({
      jsonrpc: "2.0",
      id: nextMcpId++,
      method: "tools/call",
      params: { name, arguments: args },
    });
    if (!response || "error" in response) {
      throw new Error(
        `MCP protocol error: ${JSON.stringify(response)}`,
      );
    }
    const result = response.result as {
      isError: boolean;
      structuredContent: Record<string, any>;
    };
    return { isError: result.isError, payload: result.structuredContent };
  };
  return { orchestrator, apiRequest, mcp, callTool };
}

function normalizedAudit(
  operation: Record<string, any>,
  projectId: string,
): Record<string, unknown> {
  const {
    id: _id,
    createdAt: _createdAt,
    actor,
    ...rest
  } = operation;
  const normalized = {
    ...rest,
    projectId,
    actor: { id: actor.id },
    policies: (operation.policies ?? []).map((policy: any) => ({
      name: policy.name,
      ok: policy.ok,
      reason: policy.reason,
    })),
  };
  const serialized = JSON.stringify(normalized)
    .replaceAll("fixture-api", "fixture")
    .replaceAll("fixture-mcp", "fixture")
    .replace(/\b(run|trigger)-\d+\b/g, "$1-x");
  return JSON.parse(serialized) as Record<string, unknown>;
}

describe("API/MCP parity and policy boundaries", () => {
  test("same pause and resume operations produce identical state, policy decision and sanitized audit", async () => {
    const store = new ParityStore(["fixture-api", "fixture-mcp"]);
    const { apiRequest, callTool } = bridge(store);

    const apiPaused = await apiRequest("POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture-api",
      actor: { id: "operator", surface: "api" },
      input: { reason: `drain review queue ${SECRET}` },
      confirmation: { confirmed: true, by: "operator" },
    });
    expect(apiPaused.status).toBe(200);
    const mcpPaused = await callTool("pause_implementations", {
      projectId: "fixture-mcp",
      actor: { id: "operator", surface: "api" },
      input: { reason: `drain review queue ${SECRET}` },
      confirmation: { confirmed: true, by: "operator" },
    });
    expect(mcpPaused.isError).toBe(false);

    expect(store.projects.get("fixture-api")?.policy).toEqual(
      store.projects.get("fixture-mcp")?.policy,
    );
    expect(store.projects.get("fixture-mcp")?.policy).toMatchObject({
      implementationPauseMode: "paused",
      implementationPauseReason: "drain review queue [redacted]",
    });
    const stripIds = (regime: Record<string, unknown> | undefined) => ({
      ...regime,
      projectId: "fixture",
    });
    expect(stripIds(store.regimes.get("fixture-api"))).toEqual(
      stripIds(store.regimes.get("fixture-mcp")),
    );
    const apiOperation = apiPaused.body.operation as Record<string, any>;
    const mcpOperation = mcpPaused.payload.operation as Record<string, any>;
    expect(mcpOperation.actor).toEqual({
      id: "operator",
      surface: "mcp",
    });
    expect(apiOperation.actor).toEqual({
      id: "operator",
      surface: "api",
    });
    expect(
      normalizedAudit(mcpOperation, "fixture"),
    ).toEqual(normalizedAudit(apiOperation, "fixture"));
    expect(validateOperationAudit(mcpOperation as any)).toEqual({
      ok: true,
      errors: [],
    });
    expect(JSON.stringify(mcpOperation)).not.toContain(SECRET);

    const apiResumed = await apiRequest("POST", "/api/operations", {
      kind: "resume-implementations",
      projectId: "fixture-api",
      actor: { id: "operator", surface: "api" },
      input: { reason: "queue drained" },
      confirmation: { confirmed: true, by: "operator" },
    });
    expect(apiResumed.status).toBe(200);
    const mcpResumed = await callTool("resume_implementations", {
      projectId: "fixture-mcp",
      actor: { id: "operator", surface: "api" },
      input: { reason: "queue drained" },
      confirmation: { confirmed: true, by: "operator" },
    });
    expect(mcpResumed.isError).toBe(false);
    expect(store.projects.get("fixture-api")?.policy).toEqual(
      store.projects.get("fixture-mcp")?.policy,
    );
    expect(store.projects.get("fixture-mcp")?.policy.implementationPauseMode).toBe(
      "active",
    );
    expect(
      normalizedAudit(
        mcpResumed.payload.operation as Record<string, any>,
        "fixture",
      ),
    ).toEqual(
      normalizedAudit(
        apiResumed.body.operation as Record<string, any>,
        "fixture",
      ),
    );
  });

  test("same create-trigger operation produces identical state and audit shape through API and MCP", async () => {
    const store = new ParityStore(["fixture-api", "fixture-mcp"]);
    const { apiRequest, callTool } = bridge(store);
    const operationInput = {
      task: "explore",
      ticketRef: "PARITY-1",
      prompt: `inspect safely ${SECRET}`,
      priority: 10,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
      identity: "parity-trigger",
    };
    const apiCreated = await apiRequest("POST", "/api/operations", {
      kind: "create-trigger",
      projectId: "fixture-api",
      actor: { id: "operator", surface: "api" },
      input: operationInput,
      recommendation: {
        source: "model/decisions#v1",
        choice: "accepted",
        rationale: `looks safe ${SECRET}`,
        reasoning: "private chain of thought",
      },
    });
    expect(apiCreated.status).toBe(201);
    const mcpCreated = await callTool("create_trigger", {
      projectId: "fixture-mcp",
      actor: { id: "operator", surface: "web" },
      input: operationInput,
      recommendation: {
        source: "model/decisions#v1",
        choice: "accepted",
        rationale: `looks safe ${SECRET}`,
        reasoning: "private chain of thought",
      },
    });
    expect(mcpCreated.isError).toBe(false);
    expect(mcpCreated.payload.decision).toBe("accepted");
    expect(mcpCreated.payload.trigger.projectId).toBe("fixture-mcp");
    expect(mcpCreated.payload.run.status).toBe("queued");
    const apiOperation = apiCreated.body.operation as Record<string, any>;
    const mcpOperation = mcpCreated.payload.operation as Record<string, any>;
    expect(mcpOperation.actor).toEqual({ id: "operator", surface: "mcp" });
    expect(mcpOperation.input.prompt).toBe("inspect safely [redacted]");
    expect(mcpOperation.recommendation.rationale).toBe("looks safe [redacted]");
    expect(mcpOperation.recommendation.reasoning).toBeUndefined();
    expect(JSON.stringify(mcpOperation)).not.toContain(SECRET);
    expect(JSON.stringify(mcpOperation)).not.toContain(
      "private chain of thought",
    );
    expect(
      normalizedAudit(mcpOperation, "fixture"),
    ).toEqual(normalizedAudit(apiOperation, "fixture"));
    expect(validateOperationAudit(mcpOperation as any)).toEqual({
      ok: true,
      errors: [],
    });
  });

  test("natural-language commands through MCP use the same confirmation policy and audit", async () => {
    const store = new ParityStore(["fixture"]);
    const { callTool } = bridge(store);
    const unconfirmed = await callTool("natural_language_command", {
      projectId: "fixture",
      command: `Pausar implementações porque drenar fila usando ${SECRET}`,
      actor: { id: "operator", surface: "web" },
      recommendation: {
        source: "model/decisions#v1",
        choice: "accepted",
        reasoning: "private chain of thought",
      },
    });
    expect(unconfirmed.isError).toBe(true);
    expect(unconfirmed.payload.decision).toBe("requires-confirmation");
    expect(unconfirmed.payload.proposal.kind).toBe("pause-implementations");
    expect(store.applies).toHaveLength(0);
    expect(store.projects.get("fixture")?.policy.implementationPauseMode).toBe(
      "auto",
    );
    const pendingOperation = unconfirmed.payload.operation as Record<
      string,
      any
    >;
    expect(pendingOperation.actor).toEqual({
      id: "operator",
      surface: "mcp",
    });
    expect(pendingOperation.input.reason).toBe("drenar fila usando [redacted]");
    expect(pendingOperation.recommendation.reasoning).toBeUndefined();
    expect(
      validateOperationAudit(pendingOperation as any),
    ).toEqual({ ok: true, errors: [] });
    expect(JSON.stringify(unconfirmed.payload)).not.toContain(SECRET);

    const confirmed = await callTool("natural_language_command", {
      projectId: "fixture",
      command: `Pausar implementações porque drenar fila usando ${SECRET}`,
      actor: { id: "operator", surface: "web" },
      confirmation: { confirmed: true, by: "operator" },
    });
    expect(confirmed.isError).toBe(false);
    expect(confirmed.payload.decision).toBe("accepted");
    expect(store.projects.get("fixture")?.policy).toMatchObject({
      implementationPauseMode: "paused",
      implementationPauseReason: "drenar fila usando [redacted]",
    });
    expect(
      validateOperationAudit(confirmed.payload.operation as any),
    ).toEqual({ ok: true, errors: [] });
  });

  test("MCP cannot bypass autonomy, confirmation, integration validation or dev-to-main refusal", async () => {
    const store = new ParityStore(["fixture"]);
    const { callTool } = bridge(store);
    const unconfirmed = await callTool("pause_implementations", {
      projectId: "fixture",
      actor: { id: "operator", surface: "api" },
      input: { reason: "pause without confirmation" },
    });
    expect(unconfirmed.isError).toBe(true);
    expect(unconfirmed.payload.decision).toBe("requires-confirmation");
    expect(store.applies).toHaveLength(0);
    expect(store.projects.get("fixture")?.policy.implementationPauseMode).toBe(
      "auto",
    );

    store.projects.set(
      "fixture",
      makeProject("fixture", {
        policy: {
          autonomy: 1,
          allowedModels: ["provider/model#low"],
          implementationPauseMode: "auto",
        },
      }),
    );
    const blockedPause = await callTool("pause_implementations", {
      projectId: "fixture",
      actor: { id: "operator", surface: "api" },
      input: { reason: "pause below autonomy" },
      confirmation: { confirmed: true, by: "operator" },
      recommendation: {
        source: "model/decisions#v1",
        choice: "accepted",
      },
    });
    expect(blockedPause.isError).toBe(true);
    expect(blockedPause.payload.decision).toBe("blocked");
    expect(blockedPause.payload.operation.effectiveChoice).toBe("blocked");
    expect(blockedPause.payload.operation.recommendation.choice).toBe(
      "accepted",
    );
    expect(blockedPause.payload.operation.policies).toContainEqual(
      expect.objectContaining({ name: "autonomy", ok: false }),
    );
    expect(store.projects.get("fixture")?.policy.implementationPauseMode).toBe(
      "auto",
    );
    expect(store.applies).toHaveLength(0);

    store.projects.set(
      "fixture",
      makeProject("fixture", {
        policy: {
          autonomy: 4,
          allowedModels: ["provider/model#low"],
          allowedBranches: ["dev"],
          allowedEnvironments: ["staging"],
        },
        baseSnapshot: {
          ref: "refs/remotes/origin/dev",
          commit: BASE_COMMIT,
          observedAt: "2026-12-18T12:00:00.000Z",
        },
      }),
    );
    store.runs.set(
      "run-integration",
      makeRun({
        id: "run-integration",
        projectId: "fixture",
        status: "succeeded",
        result: { codeDelivery: { commitSha: EVALUATED_COMMIT } },
      }),
    );
    const integration = await callTool("authorize_integration", {
      actor: { id: "operator", surface: "api" },
      input: { runId: "run-integration", reason: "integrate now" },
      confirmation: { confirmed: true, by: "operator" },
      recommendation: {
        source: "model/decisions#v1",
        choice: "accepted",
      },
    });
    expect(integration.isError).toBe(true);
    expect(integration.payload.decision).toBe("blocked");
    expect(integration.payload.integrated).toBe(false);
    expect(integration.payload.operation.kind).toBe("authorize-integration");
    expect(integration.payload.operation.decision).toBe("blocked");
    expect(integration.payload.operation.actor).toEqual({
      id: "operator",
      surface: "mcp",
    });
    expect(integration.payload.operation.policies).toContainEqual(
      expect.objectContaining({ name: "evidence", ok: false }),
    );
    expect(integration.payload.operation.result.integrated).toBe(false);
    expect(store.integrations).toHaveLength(0);
    expect(JSON.stringify(integration.payload)).not.toContain(SECRET);

    const promotion = await callTool("promote_dev_to_main", {
      projectId: "fixture",
      actor: { id: "operator", surface: "api" },
      input: { reason: "promote dev to main" },
      confirmation: { confirmed: true, by: "operator" },
    });
    expect(promotion.isError).toBe(true);
    expect(promotion.payload.decision).toBe("blocked");
    expect(promotion.payload.operation.kind).toBe("promote-dev-to-main");
    expect(promotion.payload.operation.decision).toBe("blocked");
    expect(promotion.payload.reasons.join("; ")).toContain(
      "dev-to-main promotion is never automated",
    );
  });

  test("orchestrator keeps rejecting non-loopback clients and cross-origin JSON posts", async () => {
    const store = new ParityStore(["fixture"]);
    const { orchestrator } = bridge(store);
    const remote = await orchestrator(
      new Request("http://example.com/api/operations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(remote.status).toBe(403);
    expect(await remote.json()).toEqual({
      error: "local JSON clients only",
    });
    const ipv6Loopback = await orchestrator(
      new Request("http://[::1]:4310/api/operations", { method: "GET" }),
    );
    expect(ipv6Loopback.status).toBe(200);
    const crossOrigin = await orchestrator(
      new Request("http://127.0.0.1:4310/api/operations", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://attacker.example",
        },
        body: JSON.stringify({}),
      }),
    );
    expect(crossOrigin.status).toBe(403);
    const nonJson = await orchestrator(
      new Request("http://127.0.0.1:4310/api/operations", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "{}",
      }),
    );
    expect(nonJson.status).toBe(403);
  });
});
