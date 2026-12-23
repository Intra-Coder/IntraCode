import { describe, expect, test } from "bun:test";
import {
  codeRestorationChecksum,
  evaluateCodeRestoration,
  evaluateTaskAuthorization,
  type CodeRestorationProof,
} from "@software-factory/core";
import type { FactoryStore, ProjectRecord, RunRecord } from "@software-factory/store";
import {
  authorizationRefusedEvent,
  restorationProofFromRunResult,
  writeRefusedEvent,
} from "./authorization";

const baseCommit = "a".repeat(40);
const checksum = "8ed3f6ad685b959ead7022518e1af76cd816f8e8ec7ccdda1ed4018e8f2223f8";
const files = [{ path: "a.txt", checksum, bytes: 5 }];
const aggregate = codeRestorationChecksum(files);

function verifiedProof(): CodeRestorationProof {
  return evaluateCodeRestoration({
    expectedBaseCommit: baseCommit,
    reference: { baseCommit, checksum: aggregate, files },
    observation: {
      present: true,
      baseCommit,
      files,
      checksum: aggregate,
    },
  });
}

const writePolicy = {
  autonomy: 4,
  allowedModels: ["opencode-go/deepseek-v4.1-flash-fast#low"],
};

function makeRun(
  id: string,
  status: RunRecord["status"],
  overrides: Partial<RunRecord> = {},
): RunRecord {
  return {
    id,
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-1",
    prompt: "TOP_SECRET_SEEDED_WRITE",
    status,
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 1 },
    modelTier: "economy",
    assignedRunner: status === "queued" ? null : "runner-1",
    result: null,
    error: null,
    createdAt: "2026-12-17T00:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    previousRunId: null,
    lineageKind: null,
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    selection: null,
    progressSeq: 0,
    fencingToken: 0,
    ...overrides,
  };
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/repo",
    gitRemote: "local",
    baseBranch: "dev",
    policy: writePolicy,
    github: {},
    createdAt: "2026-12-17T00:00:00.000Z",
    ...overrides,
  };
}

function makeStore(
  run: RunRecord,
  options: {
    project?: ProjectRecord;
    reservations?: Array<Record<string, unknown>>;
  } = {},
) {
  const project = options.project ?? makeProject();
  const events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  let reserved = 0;
  const store = {
    async claimNextRun() {
      if (run.status !== "queued") return null;
      run.status = "assigned";
      run.assignedRunner = "runner-1";
      return structuredClone(run);
    },
    async getProject() {
      return structuredClone(project);
    },
    async updateRunStatus(
      runId: string,
      status: RunRecord["status"],
      options: { result?: Record<string, unknown>; error?: string } = {},
    ) {
      if (runId !== run.id) return null;
      run.status = status;
      if (options.result !== undefined) run.result = options.result;
      if (options.error !== undefined) run.error = options.error;
      events.push({ runId, type: `run.${status}`, data: {} });
      return structuredClone(run);
    },
    async addEvent(
      runId: string | null,
      type: string,
      data: Record<string, unknown>,
      idempotencyKey?: string,
    ) {
      if (
        idempotencyKey &&
        events.some((event) => event.idempotencyKey === idempotencyKey)
      )
        return;
      events.push({ runId, type, data, idempotencyKey });
    },
    async getRun() {
      return structuredClone(run);
    },
    async listSharedResourceReservations() {
      return structuredClone(options.reservations ?? []);
    },
    async reserveAttempt() {
      reserved += 1;
      return true;
    },
    async getRunContextArtifact() {
      return null;
    },
    async getRunContextLifecycle() {
      return {
        packagedChecksum: null,
        finalizedChecksum: null,
        previousChecksum: null,
        finalized: false,
      };
    },
    async getRunContextFacts() {
      throw new Error("context unavailable");
    },
    async getSlice() {
      return null;
    },
  };
  return { store, events, reserved: () => reserved };
}

describe("orchestrator write authorization events", () => {
  test("records a write refusal with separate checks and safe proof summary", () => {
    const authorization = evaluateTaskAuthorization({
      task: "implement",
      policy: writePolicy,
      base: "dev",
    });
    const event = writeRefusedEvent("run-1", authorization);
    expect(event).not.toBeNull();
    expect(event!.type).toBe("write.refused");
    expect(event!.idempotencyKey).toContain("run-1");
    expect(event!.data).toMatchObject({
      task: "implement",
      changeNature: "write",
      pilotVersion: "0.2.0",
    });
    expect(event!.data.reasons).toContain("code restoration proof missing");
    expect(event!.data.checks).toEqual({
      policy: { ok: true, reason: null },
      branch: { ok: true, reason: null },
      changeNature: { ok: true, reason: null },
      restoration: {
        ok: false,
        reason: "code restoration proof missing",
        required: true,
        proof: null,
      },
      resources: {
        ok: true,
        reason: null,
        required: false,
        requiredKeys: [],
        missing: [],
      },
    });
  });

  test("authorized writes produce no refusal; missing reservations record a safe refusal", () => {
    const proof = verifiedProof();
    const authorized = evaluateTaskAuthorization({
      task: "implement",
      policy: writePolicy,
      base: "dev",
      restoration: proof,
    });
    expect(authorized.authorized).toBe(true);
    expect(writeRefusedEvent("run-1", authorized)).toBeNull();

    const key = "project:fixture/migration:1";
    const denied = evaluateTaskAuthorization({
      task: "implement",
      policy: writePolicy,
      base: "dev",
      restoration: proof,
      sharedResources: [key],
      reservations: [],
      runId: "run-1",
    });
    const event = writeRefusedEvent("run-1", denied);
    expect(event).not.toBeNull();
    expect(event!.data.reasons).toEqual([
      `shared resource reservation missing: ${key}`,
    ]);
    expect(event!.data.checks).toMatchObject({
      policy: { ok: true, reason: null },
      branch: { ok: true, reason: null },
      changeNature: { ok: true, reason: null },
      restoration: {
        ok: true,
        reason: null,
        required: true,
        proof: {
          status: "verified",
          verified: true,
          reasons: [],
          expectedBaseCommit: baseCommit,
          fileCount: 1,
        },
      },
      resources: {
        ok: false,
        reason: `shared resource reservation missing: ${key}`,
        required: true,
        requiredKeys: [key],
        missing: [key],
      },
    });
    expect(JSON.stringify(event!.data)).not.toContain("a.txt");
  });

  test("records a general authorization refusal for non-write tasks without secrets", () => {
    const authorization = evaluateTaskAuthorization({
      task: "explore",
      policy: { autonomy: 0, allowedModels: ["provider/model#low"] },
      base: "main",
    });
    expect(authorization.authorized).toBe(false);
    expect(authorizationRefusedEvent("run-1", authorization)).toEqual({
      type: "authorization.refused",
      idempotencyKey:
        "authorization-refused:run-1:local pilot only permits dev",
      data: {
        task: "explore",
        changeNature: "read",
        reasons: ["local pilot only permits dev"],
        checks: {
          policy: { ok: true, reason: null },
          branch: { ok: false, reason: "local pilot only permits dev" },
          changeNature: { ok: true, reason: null },
          restoration: { ok: true, reason: null, required: false },
        },
      },
    });
    expect(authorizationRefusedEvent("run-1", evaluateTaskAuthorization({
      task: "explore",
      policy: { autonomy: 0, allowedModels: ["provider/model#low"] },
      base: "dev",
    }))).toBeNull();
  });

  test("read authorizations do not produce write refusal events", () => {
    const authorization = evaluateTaskAuthorization({
      task: "explore",
      policy: { autonomy: 0, allowedModels: ["provider/model#low"] },
      base: "dev",
    });
    expect(authorization.authorized).toBe(true);
    expect(writeRefusedEvent("run-1", authorization)).toBeNull();
  });

  test("rehydrates and re-evaluates a persisted restoration proof instead of trusting flags", () => {
    const proof = verifiedProof();
    expect(
      restorationProofFromRunResult({ restoration: proof })?.verified,
    ).toBe(true);
    const tampered = {
      ...proof,
      observation: {
        ...proof.observation!,
        checksum: "f".repeat(64),
      },
    };
    const rehydrated = restorationProofFromRunResult({ restoration: tampered });
    expect(rehydrated?.verified).toBe(false);
    expect(rehydrated?.reasons).toContain("corrupt");
    expect(restorationProofFromRunResult({})).toBeNull();
  });

  test("claim authorizes a write Task with verified restoration proof and no missing reservations", async () => {
    const proof = verifiedProof();
    const run = makeRun(
      "22222222-2222-4222-8222-222222222222",
      "queued",
      { result: { restoration: proof } },
    );
    const state = makeStore(run);
    const { createOrchestratorFetch } = await import("./index");
    const handler = createOrchestratorFetch(
      state.store as unknown as FactoryStore,
      {},
    );
    const response = await handler(
      new Request("http://127.0.0.1/api/runs/claim", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runnerId: "runner-1" }),
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as RunRecord | null;
    expect(body?.id).toBe(run.id);
    expect(run.status).toBe("assigned");
    expect(state.events.filter((event) => event.type === "write.refused")).toHaveLength(0);
    expect(state.reserved()).toBe(0);
  });

  test("claim blocks a write Task without verified restoration proof and records write.refused", async () => {
    const secretPrompt = "TOP_SECRET_WRITE_PROMPT_MARKER";
    const run = makeRun(
      "11111111-1111-4111-8111-111111111111",
      "queued",
      { prompt: secretPrompt },
    );
    const state = makeStore(run);
    const { createOrchestratorFetch } = await import("./index");
    const handler = createOrchestratorFetch(
      state.store as unknown as FactoryStore,
      {},
    );
    const response = await handler(
      new Request("http://127.0.0.1/api/runs/claim", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runnerId: "runner-1" }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
    expect(run.status).toBe("blocked");
    const refused = state.events.filter((event) => event.type === "write.refused");
    expect(refused).toHaveLength(1);
    expect(refused[0]!.data).toMatchObject({
      task: "implement",
      changeNature: "write",
    });
    expect(refused[0]!.data.checks).toMatchObject({
      policy: { ok: true },
      branch: { ok: true },
      changeNature: { ok: true },
      restoration: { ok: false, required: true },
      resources: { ok: true, required: false },
    });
    expect(JSON.stringify(state.events)).not.toContain(secretPrompt);
    expect(state.reserved()).toBe(0);
  });

  test("claim blocks a write Task when declared shared resources have no active reservation", async () => {
    const proof = verifiedProof();
    const key = "project:fixture/migration:1";
    const run = makeRun(
      "44444444-4444-4444-8444-444444444444",
      "queued",
      {
        result: { restoration: proof },
        requirements: {
          diskMb: 1,
          memoryMb: 1,
          cpuCores: 1,
          sharedResources: [key],
        },
      },
    );
    const state = makeStore(run, { reservations: [] });
    const { createOrchestratorFetch } = await import("./index");
    const handler = createOrchestratorFetch(
      state.store as unknown as FactoryStore,
      {},
    );
    const response = await handler(
      new Request("http://127.0.0.1/api/runs/claim", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runnerId: "runner-1" }),
      }),
    );
    expect(await response.json()).toBeNull();
    expect(run.status).toBe("blocked");
    const refused = state.events.filter((event) => event.type === "write.refused");
    expect(refused).toHaveLength(1);
    expect(refused[0]!.data.checks).toMatchObject({
      restoration: { ok: true, required: true },
      resources: {
        ok: false,
        required: true,
        requiredKeys: [key],
        missing: [key],
      },
    });
    expect(state.reserved()).toBe(0);
  });

  test("permit refuses and authorizes write Tasks consistently with the gate", async () => {
    const proof = verifiedProof();
    const deniedRun = makeRun(
      "33333333-3333-4333-8333-333333333333",
      "assigned",
    );
    const deniedState = makeStore(deniedRun);
    const { createOrchestratorFetch } = await import("./index");
    const deniedHandler = createOrchestratorFetch(
      deniedState.store as unknown as FactoryStore,
      {},
    );
    const deniedResponse = await deniedHandler(
      new Request(`http://127.0.0.1/api/runs/${deniedRun.id}/permit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runnerId: "runner-1",
          available: ["opencode-go/deepseek-v4.1-flash-fast"],
          attempted: [],
        }),
      }),
    );
    expect(deniedResponse.status).toBe(200);
    expect(await deniedResponse.json()).toBeNull();
    expect(deniedRun.status).toBe("assigned");
    const deniedRefused = deniedState.events.filter(
      (event) => event.type === "write.refused",
    );
    expect(deniedRefused).toHaveLength(1);
    expect(deniedRefused[0]!.data.checks).toMatchObject({
      restoration: { ok: false, required: true },
      changeNature: { ok: true },
      resources: { ok: true },
    });
    expect(deniedState.reserved()).toBe(0);

    const allowedRun = makeRun(
      "55555555-5555-4555-8555-555555555555",
      "assigned",
      { result: { restoration: proof } },
    );
    const allowedState = makeStore(allowedRun);
    const allowedHandler = createOrchestratorFetch(
      allowedState.store as unknown as FactoryStore,
      {},
    );
    const allowedResponse = await allowedHandler(
      new Request(`http://127.0.0.1/api/runs/${allowedRun.id}/permit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runnerId: "runner-1",
          available: ["opencode-go/deepseek-v4.1-flash-fast"],
          attempted: [],
        }),
      }),
    );
    expect(allowedResponse.status).toBe(200);
    const allowedBody = (await allowedResponse.json()) as {
      candidate?: unknown;
    } | null;
    expect(allowedBody?.candidate).toBeDefined();
    expect(allowedState.reserved()).toBe(1);
    expect(
      allowedState.events.filter((event) => event.type === "write.refused"),
    ).toHaveLength(0);
  });
});
