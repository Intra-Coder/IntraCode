import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  type CapacityReservation,
  type RunnerOffer,
  type RunRequirements,
} from "@software-factory/core";
import type {
  FactoryStore,
  RunnerRecord,
  RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    projectId: "fixture",
    task: "explore",
    ticketRef: "TICKET-1",
    prompt: "read",
    status: "running",
    priority: 50,
    requirements: {
      diskMb: 1,
      memoryMb: 1,
      cpuCores: 0.1,
    } satisfies RunRequirements,
    modelTier: "economy",
    assignedRunner: "runner-1",
    result: { baseCommit: "a".repeat(40), baseRef: "refs/remotes/origin/dev" },
    error: null,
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
    finishedAt: null,
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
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

class RunDetailStore {
  run: RunRecord;
  blockOnList: boolean;

  constructor(run: RunRecord, blockOnList: boolean) {
    this.run = run;
    this.blockOnList = blockOnList;
  }

  private reconcile() {
    this.run.status = "blocked";
    this.run.error = "capacity reservation expired; run reconciled preserving work";
    this.run.result = {
      reason: "capacity-reservation-expired",
      reconciled: true,
    };
  }

  async getRun(id: string) {
    return id === this.run.id ? structuredClone(this.run) : null;
  }

  async expireOffers() {
    return [];
  }

  async reconcileSharedResources() {
    if (!this.blockOnList) this.reconcile();
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
  }

  async listCapacityReservations() {
    if (this.blockOnList) this.reconcile();
    return [];
  }

  async listOffers(): Promise<RunnerOffer[]> {
    return [];
  }

  async getConsumptionObservation() {
    return null;
  }

  async listArtifacts() {
    return [];
  }

  async getEvents() {
    return [];
  }

  async getRunContextArtifact() {
    return null;
  }
}

describe("GET /api/runs/:id after on-demand reconciliation", () => {
  test("returns the post-reconciliation Run closed by reservation expiry", async () => {
    const run = makeRun();
    const store = new RunDetailStore(run, false);
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(handler, "GET", `/api/runs/${run.id}`);
    expect(response.status).toBe(200);
    expect(response.body.run.status).toBe("blocked");
    expect(response.body.run.result.reason).toBe(
      "capacity-reservation-expired",
    );
  });

  test("re-reads the Run after listCapacityReservations triggers reconciliation", async () => {
    const run = makeRun();
    const store = new RunDetailStore(run, true);
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(handler, "GET", `/api/runs/${run.id}`);
    expect(response.status).toBe(200);
    expect(response.body.run.status).toBe("blocked");
    expect(response.body.run.error).toContain("reconciled");
  });
});

class EventStore {
  run: RunRecord;
  outcome: any;
  addedEvents: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  confirmCalls: Array<{
    runId: string;
    runnerId: string;
    event:
      | {
          type: string;
          data: Record<string, unknown>;
          idempotencyKey?: string;
        }
      | undefined;
  }> = [];

  constructor(run: RunRecord, outcome: any) {
    this.run = run;
    this.outcome = outcome;
  }

  async getRun(id: string) {
    return id === this.run.id ? structuredClone(this.run) : null;
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ) {
    this.addedEvents.push({ runId, type, data, idempotencyKey });
  }

  async confirmExecutionEventProgress(
    runId: string,
    runnerId: string,
    event?: {
      type: string;
      data: Record<string, unknown>;
      idempotencyKey?: string;
    },
  ) {
    this.confirmCalls.push({ runId, runnerId, event });
    return this.outcome;
  }
}

describe("execution progress events authority", () => {
  test("rejects execution events on an active Run without runnerId and persists nothing", async () => {
    const run = makeRun();
    const store = new EventStore(run, {
      status: "renewed",
      renewed: [],
      progressSeq: 3,
      capacityReservation: null,
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/events`,
      {
        type: "model.failed",
        data: { model: "fixture/model#low", reason: "timeout" },
      },
    );
    expect(response.status).toBe(400);
    expect(store.confirmCalls).toHaveLength(0);
    expect(store.addedEvents).toHaveLength(0);
  });

  test("returns 409 without persisting the event when renewal loses authority or is inactive", async () => {
    for (const outcome of [
      {
        status: "lost",
        reason: "capacity-reservation-expired",
        keys: [],
        renewed: [],
        error: "capacity reservation expired; run reconciled preserving work",
      },
      { status: "inactive", renewed: [] },
      { status: "stale-progress", renewed: [], progressSeq: 1 },
    ]) {
      const run = makeRun();
      const store = new EventStore(run, outcome);
      const handler = createOrchestratorFetch(
        store as unknown as FactoryStore,
        {},
      );
      const response = await request(
        handler,
        "POST",
        `/api/runs/${run.id}/events`,
        {
          runnerId: "runner-1",
          type: "model.failed",
          data: { model: "fixture/model#low", reason: "timeout" },
          idempotencyKey: "event-1",
        },
      );
      expect(response.status).toBe(409);
      expect(store.confirmCalls).toHaveLength(1);
      expect(store.confirmCalls[0]).toMatchObject({
        runId: run.id,
        runnerId: "runner-1",
        event: {
          type: "model.failed",
          idempotencyKey: "event-1",
        },
      });
      expect(store.addedEvents).toHaveLength(0);
    }
  });

  test("persists the event atomically and returns progressSeq when authority is renewed", async () => {
    const run = makeRun();
    const store = new EventStore(run, {
      status: "renewed",
      renewed: [],
      progressSeq: 3,
      capacityReservation: null,
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/events`,
      {
        runnerId: "runner-1",
        type: "model.failed",
        data: { model: "fixture/model#low", reason: "timeout" },
      },
    );
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ ok: true, progressSeq: 3 });
    expect(store.addedEvents).toHaveLength(0);
    expect(store.confirmCalls[0]?.event).toMatchObject({
      type: "model.failed",
      data: { model: "fixture/model#low", reason: "timeout" },
    });
  });

  test("keeps accepting idempotent cleanup events for terminal Runs without identity renewal", async () => {
    const run = makeRun({
      status: "succeeded",
      progressSeq: 2,
      finishedAt: "2026-12-18T12:01:00.000Z",
    });
    const store = new EventStore(run, {
      status: "inactive",
      renewed: [],
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/events`,
      {
        type: "cleanup.completed",
        runnerId: "runner-1",
        data: { outcome: "completed", reasons: [] },
        idempotencyKey: "terminal-dedupe",
      },
    );
    expect(response.status).toBe(201);
    expect(store.addedEvents).toHaveLength(1);
    expect(store.confirmCalls).toHaveLength(0);
  });
});

class HeartbeatStore {
  reservations: CapacityReservation[];

  constructor(reservations: CapacityReservation[]) {
    this.reservations = reservations;
  }

  async heartbeatRunner(measurement: {
    id: string;
    name: string;
    kind: string;
    host: string;
    workspaceRoot: string;
    activeRuns: number;
    measuredAt: string;
    [key: string]: unknown;
  }): Promise<RunnerRecord> {
    return {
      id: measurement.id,
      name: measurement.name,
      kind: measurement.kind as RunnerRecord["kind"],
      profile: "fixture",
      host: measurement.host,
      workspaceRoot: measurement.workspaceRoot,
      capabilities: { tasks: ["explore"] },
      measurementLimits: [],
      margins: { ...DEFAULT_CAPACITY_POLICY },
      metrics: measurement as RunnerRecord["metrics"],
      lastSeen: new Date().toISOString(),
      reconciliationRequired: false,
      reconciledAt: null,
      stage: "normal",
      stageUpdatedAt: null,
      recoveryVerifiedAt: null,
      stageReasons: [],
      stageValues: null,
    };
  }

  async listOutstandingCapacityReservations() {
    return this.reservations;
  }
}

function capacityRow(
  overrides: Partial<CapacityReservation>,
): CapacityReservation {
  return {
    id: "cap-1",
    runId: "run-1",
    runnerId: "fixture",
    projectId: "fixture",
    task: "explore",
    diskMb: 1,
    memoryMb: 1,
    cpuCores: 0.1,
    state: "active",
    acquiredAt: new Date(Date.now() - 1_000).toISOString(),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    version: 1,
    ttlMs: 60_000,
    fencingToken: 1,
    expiredAt: null,
    releasedAt: null,
    ...overrides,
  };
}

describe("heartbeat outstanding capacity reservations", () => {
  test("reports and counts only valid pending/active reservations", async () => {
    const store = new HeartbeatStore([
      capacityRow({
        id: "released",
        state: "released",
        releasedAt: "2026-12-18T12:00:10.000Z",
      }),
      capacityRow({ id: "expired-state", state: "expired" }),
      capacityRow({
        id: "expired-time",
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
      capacityRow({ id: "pending", state: "pending" }),
      capacityRow({ id: "active", state: "active" }),
    ]);
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(handler, "POST", "/api/runners/heartbeat", {
      id: "fixture",
      name: "Fixture",
      kind: "temporary",
      host: "host-1",
      workspaceRoot: "/tmp/fixture",
      activeRuns: 0,
      measuredAt: new Date().toISOString(),
    });
    expect(response.status).toBe(200);
    expect(
      response.body.capacityReservations.map((row: any) => row.id).sort(),
    ).toEqual(["active", "pending"]);
    expect(response.body.pendingCapacityReservations).toBe(2);
  });
});


class PermitStore {
  run: RunRecord;
  project: any;
  reserved: Array<{ spec: string; fencingToken: number }> = [];

  constructor(run: RunRecord, policy: Record<string, unknown>) {
    this.run = run;
    this.project = {
      id: run.projectId,
      name: "Fixture",
      repoPath: "/repo",
      gitRemote: "local",
      baseBranch: "dev",
      policy,
      github: {},
      baseSnapshot: null,
      createdAt: "2026-12-18T12:00:00.000Z",
    };
  }

  async reconcile() {
    return { changed: false };
  }

  async getRun() {
    return structuredClone(this.run);
  }

  async getProject() {
    return structuredClone(this.project);
  }

  async listSharedResourceReservations() {
    return [];
  }

  async reserveAttempt(
    _runId: string,
    _runnerId: string,
    _attempted: string[],
    spec: string,
    _policy: Record<string, unknown>,
    fencingToken: number,
  ) {
    this.reserved.push({ spec, fencingToken });
    return true;
  }
}

describe("model permit policy compatibility", () => {
  test("permits a retention and allowForcePush configured project", async () => {
    const run = makeRun({ status: "running", fencingToken: 1 });
    const store = new PermitStore(run, {
      autonomy: 0,
      allowedModels: ["opencode-go/deepseek-v4.1-flash-fast#low"],
      retention: { ttlSeconds: { artifact: 120, "recovery-copy": 10 } },
      allowForcePush: true,
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        available: ["opencode-go/deepseek-v4.1-flash-fast"],
        attempted: [],
      },
    );
    expect(response.status).toBe(200);
    expect(response.body.candidate).toMatchObject({
      provider: "opencode-go",
      model: "deepseek-v4.1-flash-fast",
    });
    expect(store.reserved[0]?.spec).toBe(
      "opencode-go/deepseek-v4.1-flash-fast#low",
    );
  });
});

class StatusResultStore {
  run: RunRecord;
  captured: Array<{ result?: Record<string, unknown> }> = [];

  constructor(run: RunRecord) {
    this.run = run;
  }

  async getRun(id: string) {
    return id === this.run.id ? structuredClone(this.run) : null;
  }

  async reconcileSharedResources() {
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
  }

  async updateRunStatus(
    _id: string,
    _status: string,
    options: { result?: Record<string, unknown> },
  ) {
    this.captured.push(options);
    return structuredClone({
      ...this.run,
      result: options.result ?? this.run.result,
    });
  }
}

describe("runner-supplied failure result is not trusted", () => {
  test("strips result.failure from status input before persistence", async () => {
    const run = makeRun({ status: "running", fencingToken: 1 });
    const store = new StatusResultStore(run);
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/status`,
      {
        runnerId: "runner-1",
        fencingToken: 1,
        status: "running",
        result: {
          ok: true,
          failure: {
            category: "environment",
            cause: "resource-pressure",
            functionalRegression: false,
            retryable: true,
            fallback: null,
            evidence: [
              { source: "capacity-stage", type: "capacity-stage", value: "pressure" },
            ],
            classifiedAt: "2026-12-18T12:00:00.000Z",
          },
        },
      },
    );
    expect([200, 422]).toContain(response.status);
    expect(store.captured.length).toBeGreaterThanOrEqual(1);
    expect(store.captured[0]?.result).toEqual({ ok: true });
  });
});

class FencingRaceStore {
  run: RunRecord;
  verifyCalls = 0;
  reconciled = false;
  assignedAfter: string;
  tokenAfter: number;
  constructor(
    run: RunRecord,
    options: { assignedAfter: string; tokenAfter: number },
  ) {
    this.run = run;
    this.assignedAfter = options.assignedAfter;
    this.tokenAfter = options.tokenAfter;
  }

  async reconcileSharedResources() {
    if (!this.reconciled) {
      this.reconciled = true;
      this.run = {
        ...this.run,
        assignedRunner: this.assignedAfter,
        fencingToken: this.tokenAfter,
      };
    }
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
  }

  async verifyFencingToken(
    _runId: string,
    _token: unknown,
    options: { operation: string; runnerId?: string | null },
  ) {
    this.verifyCalls += 1;
    if (this.verifyCalls === 1)
      return { ok: true, run: this.run, fencingToken: this.run.fencingToken };
    return {
      ok: false,
      status: 409,
      error: "stale fencing token; write rejected",
      reason: "stale-token",
      currentFencingToken: this.tokenAfter,
      currentRunnerId: this.assignedAfter,
    };
  }

  async getRun() {
    return structuredClone(this.run);
  }

  async getProject() {
    return {
      id: "fixture",
      name: "Fixture",
      repoPath: "/repo",
      gitRemote: "local",
      baseBranch: "dev",
      policy: { autonomy: 0, allowedModels: [] },
      github: {},
      baseSnapshot: null,
      createdAt: "2026-12-18T12:00:00.000Z",
    };
  }

  async listSharedResourceReservations() {
    return [];
  }
}

describe("post-reconcile fencing audit", () => {
  test("re-checks fencing and audits a status race lost to reassignment", async () => {
    const run = makeRun({ status: "running", fencingToken: 1 });
    const store = new FencingRaceStore(run, {
      assignedAfter: "runner-2",
      tokenAfter: 2,
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/status`,
      {
        runnerId: "runner-1",
        fencingToken: 1,
        status: "failed",
        error: "boom",
      },
    );
    expect(response.status).toBe(409);
    expect(response.body.fencing).toEqual({
      reason: "stale-token",
      currentFencingToken: 2,
      currentRunnerId: "runner-2",
    });
    expect(store.verifyCalls).toBe(2);
  });

  test("re-checks fencing and audits a permit race lost to reassignment", async () => {
    const run = makeRun({ status: "running", fencingToken: 1 });
    const store = new FencingRaceStore(run, {
      assignedAfter: "runner-2",
      tokenAfter: 2,
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const response = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-1",
        fencingToken: 1,
        available: [],
        attempted: [],
      },
    );
    expect(response.status).toBe(409);
    expect(response.body.fencing?.reason).toBe("stale-token");
    expect(store.verifyCalls).toBe(2);
  });
});

describe("offer confirmation fencing response", () => {
  test("returns structured fencing details when the offer token is stale", async () => {
    const store = {
      async confirmOffer() {
        return {
          status: "inactive",
          error: "offer fencing token is stale",
          reason: "stale-token",
          currentFencingToken: 2,
          currentRunnerId: "runner-2",
        };
      },
    } as unknown as FactoryStore;
    const handler = createOrchestratorFetch(store, {});
    const response = await request(
      handler,
      "POST",
      "/api/offers/11111111-1111-4111-8111-111111111111/confirm",
      { runnerId: "runner-1" },
    );
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      status: "inactive",
      fencing: {
        reason: "stale-token",
        currentFencingToken: 2,
        currentRunnerId: "runner-2",
      },
    });
  });
});
