import { describe, expect, test } from "bun:test";
import { validateOperationAudit } from "@software-factory/core";
import type {
  FactoryStore,
  OperationRecord,
  ProjectRecord,
  RecordOperationInput,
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

interface PauseApplyInput {
  projectId: string;
  kind: "pause-implementations" | "resume-implementations";
  mode: "paused" | "active";
  reason: string;
  operation: RecordOperationInput;
}

class PauseStore {
  project: ProjectRecord | null = makeProject();
  operations: OperationRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
  }> = [];
  applies: PauseApplyInput[] = [];

  async getProject(id: string): Promise<ProjectRecord | null> {
    return this.project && this.project.id === id ? this.project : null;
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

  async applyImplementationPauseOperation(
    input: PauseApplyInput,
  ): Promise<{
    project: ProjectRecord;
    queueRegime: Record<string, unknown>;
    operation: OperationRecord;
    transitioned: boolean;
  }> {
    if (!this.project) throw new Error("project missing");
    this.applies.push(input);
    const policy = { ...this.project.policy };
    policy.implementationPauseMode = input.mode;
    if (input.mode === "paused") {
      policy.implementationPauseReason = input.reason;
    } else {
      delete policy.implementationPauseReason;
    }
    const paused = input.mode === "paused";
    const regime = {
      projectId: this.project.id,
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
    this.project = {
      ...this.project,
      policy,
    };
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
      project: this.project,
      queueRegime: regime,
      operation,
      transitioned: true,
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

describe("implementation pause operations API", () => {
  test("requires structured confirmation before pausing and audits the attempt without effects", async () => {
    const store = new PauseStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      actor: { id: "alice", surface: "api" },
      input: { reason: "drain review queue" },
    });
    expect(response.status).toBe(428);
    expect(response.body.decision).toBe("requires-confirmation");
    expect(response.body.error).toContain("confirmation required");
    expect(response.body.reasons).toContain("confirmation required");
    expect(store.applies).toEqual([]);
    expect(store.project?.policy.implementationPauseMode).toBe("auto");
    expect(store.operations).toHaveLength(1);
    const operation = store.operations[0]!;
    expect(operation.kind).toBe("pause-implementations");
    expect(operation.decision).toBe("requires-confirmation");
    expect(operation.effectiveChoice).toBe("requires-confirmation");
    expect(operation.actor).toEqual({ id: "alice", surface: "api" });
    expect(operation.input).toMatchObject({ reason: "drain review queue" });
    expect(operation.recommendation).toBeNull();
    expect(operation.cleanup).toEqual({
      required: false,
      status: "not-required",
      actions: [],
    });
    expect(validateOperationAudit(operation)).toEqual({ ok: true, errors: [] });
  });

  test("rejects boolean or unattributed confirmation and requires an explicit actor", async () => {
    const store = new PauseStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const booleanConfirmation = await request(
      handler,
      "POST",
      "/api/operations",
      {
        kind: "pause-implementations",
        projectId: "fixture",
        actor: { id: "alice", surface: "api" },
        input: { reason: "drain review queue" },
        confirmation: true,
      },
    );
    expect(booleanConfirmation.status).toBe(428);
    expect(booleanConfirmation.body.decision).toBe("requires-confirmation");
    expect(
      booleanConfirmation.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "confirmation",
      ),
    ).toMatchObject({
      ok: false,
      confirmed: false,
      confirmedBy: null,
    });
    expect(store.applies).toHaveLength(0);

    const missingBy = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      actor: { id: "alice", surface: "api" },
      input: { reason: "drain review queue" },
      confirmation: { confirmed: true },
    });
    expect(missingBy.status).toBe(428);
    expect(missingBy.body.decision).toBe("requires-confirmation");
    expect(store.applies).toHaveLength(0);

    const missingActor = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      input: { reason: "drain review queue" },
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(missingActor.status).toBe(400);
    expect(missingActor.body.decision).toBe("blocked");
    expect(
      missingActor.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "actor",
      ),
    ).toMatchObject({ ok: false });
    expect(store.applies).toHaveLength(0);

    store.project = makeProject({
      policy: {
        autonomy: 2,
        allowedModels: ["provider/model#low"],
        allowedBranches: ["*"],
        autonomyByBranch: { dev: 0 },
        reviewQueueThreshold: 10,
        implementationPauseMode: "auto",
      },
    });
    const branchBypass = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      actor: { id: "alice", surface: "api" },
      input: { reason: "drain review queue" },
      branch: "release",
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(branchBypass.status).toBe(400);
    expect(branchBypass.body.operation).toMatchObject({
      kind: "pause-implementations",
      decision: "blocked",
      effectiveChoice: "blocked",
    });
    expect(store.applies).toHaveLength(0);
  });

  test("pauses implementations with confirmation, persists audit and returns the new regime", async () => {
    const store = new PauseStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      actor: { id: "alice", surface: "api" },
      input: { reason: "drain review queue" },
      confirmation: { confirmed: true, by: "reviewer" },
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("accepted");
    expect(response.body.decision).toBe("accepted");
    expect(response.body.projectId).toBe("fixture");
    expect(response.body.regime).toBe("paused");
    expect(response.body.queueRegime).toMatchObject({
      projectId: "fixture",
      regime: "paused",
      implementationPaused: true,
      source: "policy",
      pausedTasks: ["implement", "ratchet"],
    });
    expect(response.body.project.policy).toMatchObject({
      implementationPauseMode: "paused",
      implementationPauseReason: "drain review queue",
    });
    expect(store.applies).toHaveLength(1);
    expect(store.applies[0]).toMatchObject({
      projectId: "fixture",
      kind: "pause-implementations",
      mode: "paused",
      reason: "drain review queue",
    });
    expect(store.operations).toHaveLength(1);
    const operation = response.body.operation as OperationRecord;
    expect(operation.kind).toBe("pause-implementations");
    expect(operation.decision).toBe("accepted");
    expect(operation.effectiveChoice).toBe("pause-implementations");
    expect(
      operation.policies.find(
        (entry) => entry.name === "confirmation",
      ),
    ).toMatchObject({
      ok: true,
      confirmed: true,
      confirmedBy: "reviewer",
      details: { confirmedBy: "reviewer" },
    });
    expect(operation.result).toMatchObject({
      status: "accepted",
      projectId: "fixture",
      regime: "paused",
      implementationPaused: true,
      mode: "paused",
      source: "policy",
    });
    expect(store.events.some((event) => event.type === "operation.recorded"))
      .toBe(true);
    expect(validateOperationAudit(operation)).toEqual({ ok: true, errors: [] });
  });

  test("blocks pause below the required autonomy even with confirmation and an accepted recommendation", async () => {
    const secret = "pilot-github-token";
    const store = new PauseStore();
    store.project = makeProject({
      policy: {
        autonomy: 1,
        allowedModels: ["provider/model#low"],
        reviewQueueThreshold: 10,
        implementationPauseMode: "auto",
      },
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      { FACTORY_GITHUB_TOKEN: secret },
    );
    const recommendation = {
      source: "model/decisions#v1",
      choice: "accepted",
      rationale: `model recommends pausing with ${secret}`,
      reasoning: "hidden model reasoning",
    };
    const response = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      actor: { id: "alice", surface: "api" },
      input: {
        reason: `drain review queue using ${secret}`,
        reasoning: "private chain of thought",
      },
      confirmation: { confirmed: true, by: "alice" },
      recommendation,
    });
    expect(response.status).toBe(403);
    expect(response.body.decision).toBe("blocked");
    expect(response.body.reasons.join("; ")).toContain("insufficient autonomy");
    expect(store.applies).toEqual([]);
    expect(store.project?.policy.implementationPauseMode).toBe("auto");
    expect(store.operations).toHaveLength(1);
    const operation = store.operations[0]!;
    expect(operation.kind).toBe("pause-implementations");
    expect(operation.decision).toBe("blocked");
    expect(operation.effectiveChoice).toBe("blocked");
    expect(operation.input).toMatchObject({
      reason: "drain review queue using [redacted]",
    });
    expect(operation.input.reasoning).toBeUndefined();
    expect(operation.recommendation).toMatchObject({
      source: "model/decisions#v1",
      choice: "accepted",
      rationale: "model recommends pausing with [redacted]",
    });
    expect(operation.recommendation?.reasoning).toBeUndefined();
    expect(operation.recommendation?.choice).not.toBe(
      operation.effectiveChoice,
    );
    expect(JSON.stringify(operation)).not.toContain(secret);
    expect(JSON.stringify(operation)).not.toContain("private chain of thought");
    expect(JSON.stringify(operation)).not.toContain("hidden model reasoning");
    expect(
      validateOperationAudit(operation, { knownSecrets: [secret] }),
    ).toEqual({ ok: true, errors: [] });
  });

  test("rejects invalid pause input and unknown projects without effects", async () => {
    const store = new PauseStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const missingReason = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "fixture",
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
      input: {},
    });
    expect(missingReason.status).toBe(400);
    expect(missingReason.body.decision).toBe("blocked");
    expect(missingReason.body.error).toContain("reason");
    expect(store.applies).toEqual([]);
    expect(store.operations).toHaveLength(1);
    expect(store.operations[0]?.decision).toBe("blocked");

    const missingProject = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
      input: { reason: "drain review queue" },
    });
    expect(missingProject.status).toBe(400);
    expect(missingProject.body.error).toContain("projectId");

    const unknownProject = await request(handler, "POST", "/api/operations", {
      kind: "pause-implementations",
      projectId: "missing",
      actor: { id: "alice", surface: "api" },
      confirmation: { confirmed: true, by: "alice" },
      input: { reason: "drain review queue" },
    });
    expect(unknownProject.status).toBe(404);

    const unsupportedKind = await request(handler, "POST", "/api/operations", {
      kind: "unsupported-operation",
      projectId: "fixture",
      actor: { id: "alice", surface: "api" },
      input: { reason: "publish" },
    });
    expect(unsupportedKind.status).toBe(400);
    expect(unsupportedKind.body.error).toContain("pause-implementations");
  });

  test("accepts the operation-kind path alias and flat input envelope", async () => {
    const store = new PauseStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(
      handler,
      "POST",
      "/api/operations/pause-implementations",
      {
        projectId: "fixture",
        reason: "drain review queue",
        author: "cli-operator",
        confirmation: { confirmed: true, by: "cli-operator" },
      },
    );
    expect(response.status).toBe(200);
    expect(response.body.regime).toBe("paused");
    expect(response.body.operation.actor).toEqual({
      id: "cli-operator",
      surface: "api",
    });
    expect(response.body.operation.input.reason).toBe("drain review queue");
    expect(store.applies).toHaveLength(1);
    expect(store.applies[0]).toMatchObject({
      projectId: "fixture",
      kind: "pause-implementations",
      mode: "paused",
      reason: "drain review queue",
    });
  });

  test("supports project-scoped pause aliases through the same operation", async () => {
    const store = new PauseStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(
      handler,
      "POST",
      "/api/projects/fixture/implementations/pause",
      {
        reason: "drain review queue",
        author: "alice",
        confirmation: { confirmed: true, by: "alice" },
      },
    );
    expect(response.status).toBe(200);
    expect(response.body.regime).toBe("paused");
    expect(response.body.operation.kind).toBe("pause-implementations");
    expect(store.applies).toHaveLength(1);
    expect(store.applies[0]).toMatchObject({
      projectId: "fixture",
      mode: "paused",
      reason: "drain review queue",
    });

    const resume = await request(
      handler,
      "POST",
      "/api/projects/fixture/resume-implementations",
      {
        reason: "queue drained",
        actor: { id: "alice", surface: "web" },
        confirmation: { confirmed: true, by: "alice" },
      },
    );
    expect(resume.status).toBe(200);
    expect(resume.body.regime).toBe("open");
    expect(resume.body.operation.kind).toBe("resume-implementations");
    expect(resume.body.operation.actor).toEqual({
      id: "alice",
      surface: "web",
    });
    expect(store.applies).toHaveLength(2);
    expect(store.applies[1]).toMatchObject({
      projectId: "fixture",
      mode: "active",
    });
  });

  test("resumes implementations with confirmation and restores the open regime", async () => {
    const store = new PauseStore();
    store.project = makeProject({
      policy: {
        autonomy: 2,
        allowedModels: ["provider/model#low"],
        reviewQueueThreshold: 10,
        implementationPauseMode: "paused",
        implementationPauseReason: "drain review queue",
      },
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(handler, "POST", "/api/operations", {
      kind: "resume-implementations",
      projectId: "fixture",
      actor: { id: "alice", surface: "api" },
      input: { reason: "queue drained" },
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("accepted");
    expect(response.body.regime).toBe("open");
    expect(response.body.queueRegime).toMatchObject({
      regime: "open",
      implementationPaused: false,
      pausedTasks: [],
    });
    expect(store.project?.policy.implementationPauseMode).toBe("active");
    expect(store.project?.policy.implementationPauseReason).toBeUndefined();
    const operation = response.body.operation as OperationRecord;
    expect(operation.kind).toBe("resume-implementations");
    expect(operation.effectiveChoice).toBe("resume-implementations");
    expect(operation.result).toMatchObject({
      status: "accepted",
      projectId: "fixture",
      regime: "open",
      implementationPaused: false,
    });
    expect(validateOperationAudit(operation)).toEqual({ ok: true, errors: [] });
  });
});
