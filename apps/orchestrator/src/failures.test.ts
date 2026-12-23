import { describe, expect, test } from "bun:test";
import {
  FALLBACK_CAUSES,
  FALLBACK_RESTRICTIONS,
  FALLBACK_TAXONOMY_VERSION,
  classifyRunFailure,
  summarizeFailureMetrics,
  type CapacityReservation,
  type RunnerOffer,
  type RunFailureClassification,
  type RunRequirements,
  type RunStatus,
} from "@software-factory/core";
import type { FactoryStore, RunRecord } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const now = "2026-12-18T15:00:00.000Z";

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
    fencingToken: 1,
    createdAt: "2026-12-18T14:00:00.000Z",
    startedAt: "2026-12-18T14:00:01.000Z",
    finishedAt: null,
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

class FailureViewStore {
  runs: RunRecord[];
  events: Array<{ type: string; data: Record<string, unknown> }>;
  failureMetrics: ReturnType<typeof summarizeFailureMetrics>;
  capturedEvents: Array<{ type: string; data: Record<string, unknown> }> = [];

  constructor(runs: RunRecord[], events: Array<{ type: string; data: Record<string, unknown> }> = []) {
    this.runs = runs;
    this.events = events;
    const failures = runs
      .map((run) => (run.result as { failure?: RunFailureClassification } | null)?.failure)
      .filter((failure): failure is RunFailureClassification => !!failure);
    this.failureMetrics = summarizeFailureMetrics(failures);
  }

  async getRun(id: string) {
    const run = this.runs.find((entry) => entry.id === id);
    return run ? structuredClone(run) : null;
  }

  async listRuns() {
    return this.runs.map((run) => structuredClone(run));
  }

  async reconcileSharedResources() {
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
  }

  async listCapacityReservations(): Promise<CapacityReservation[]> {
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
    return this.events;
  }

  async confirmExecutionEventProgress(
    _runId: string,
    _runnerId: string,
    event: { type: string; data: Record<string, unknown> },
  ) {
    this.capturedEvents.push(structuredClone(event));
    return { status: "renewed", progressSeq: 2 };
  }

  async getRunReconciliation() {
    return null;
  }

  async getRunContextArtifact() {
    return null;
  }

  async getRunContextLifecycle() {
    return {
      packagedChecksum: null,
      finalizedChecksum: null,
      previousChecksum: null,
      finalized: false,
    };
  }

  async getStatusSummary() {
    return {
      runners: [],
      projects: [],
      runsByStatus: { failed: 1, blocked: 1 },
      capacityReservations: [],
      recentRuns: this.runs.map((run) => structuredClone(run)),
      offers: [],
      failureMetrics: this.failureMetrics,
      generatedAt: now,
    };
  }

  async listRunners() {
    return [];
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

describe("orchestrator failure classification API", () => {
  test("exposes the classification in run detail, run lists and failure metrics", async () => {
    const environmentFailure = classifyRunFailure({
      status: "failed",
      runnerStage: "pressure",
      now,
    });
    const functionalFailure = classifyRunFailure({
      status: "failed",
      now,
    });
    const environmentRun = makeRun({
      id: "22222222-2222-4222-8222-222222222222",
      status: "failed" as RunStatus,
      error: "agent text says functional regression",
      result: { failure: environmentFailure },
      finishedAt: now,
    });
    const functionalRun = makeRun({
      id: "33333333-3333-4333-8333-333333333333",
      status: "failed" as RunStatus,
      result: { failure: functionalFailure },
      finishedAt: now,
    });
    const store = new FailureViewStore(
      [environmentRun, functionalRun],
      [
        {
          type: "run.failure-classified",
          data: {
            runId: environmentRun.id,
            status: "failed",
            classification: environmentFailure,
          },
        },
      ],
    );
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const detail = await request(
      handler,
      "GET",
      `/api/runs/${environmentRun.id}`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body.failure).toEqual(environmentFailure);
    expect(detail.body.run.failure).toEqual(environmentFailure);
    expect(detail.body.run.result.failure.category).toBe("environment");
    expect(detail.body.events[0].data.classification.category).toBe(
      "environment",
    );

    const runs = await request(handler, "GET", "/api/runs");
    expect(runs.status).toBe(200);
    expect(
      runs.body.find((run: { id: string }) => run.id === environmentRun.id)
        .failure.category,
    ).toBe("environment");
    expect(
      runs.body.find((run: { id: string }) => run.id === functionalRun.id)
        .failure.category,
    ).toBe("functional");

    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.failureMetrics).toMatchObject({
      total: 2,
      environmentFailures: 1,
      functionalRegressions: 1,
      byCategory: { environment: 1, functional: 1 },
    });
    expect(status.body.recentRuns[0].failure).toEqual(environmentFailure);
    expect(detail.body.failure.fallbackTaxonomy).toMatchObject({
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      cause: "runner-saturation",
      allowedDimensions: ["runner"],
    });
    expect(detail.body.fallback).toEqual(
      environmentFailure.fallbackTaxonomy,
    );
  });

  test("exposes the public versioned fallback taxonomy", async () => {
    const store = new FailureViewStore([]);
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const taxonomy = await request(handler, "GET", "/api/fallback-taxonomy");
    expect(taxonomy.status).toBe(200);
    expect(taxonomy.body.version).toBe(FALLBACK_TAXONOMY_VERSION);
    expect(taxonomy.body.causes.map((entry: { cause: string }) => entry.cause))
      .toEqual([...FALLBACK_CAUSES]);
    for (const entry of taxonomy.body.causes) {
      expect(entry.restrictions).toEqual([...FALLBACK_RESTRICTIONS]);
      if (entry.cause === "invalid-authorization") {
        expect(entry.dimensions).toEqual([]);
        expect(entry.fallbackAllowed).toBe(false);
      }
    }
  });

  test("enriches runner model.failed events with audited cause, version and sanitized evidence", async () => {
    const run = makeRun({
      status: "running" as RunStatus,
      assignedRunner: "runner-1",
      fencingToken: 1,
    });
    const store = new FailureViewStore([run]);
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
        fencingToken: 1,
        type: "model.failed",
        data: {
          model: "provider/model#low",
          reason: "quota",
          agentText: "private chain of thought; sk-secret-token",
        },
      },
    );
    expect(response.status).toBe(201);
    expect(store.capturedEvents).toHaveLength(1);
    const data = store.capturedEvents[0]!.data;
    expect(data).toMatchObject({
      model: "provider/model#low",
      reason: "quota",
      fallbackCause: "quota-exhausted",
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      fallbackAllowed: true,
      allowedDimensions: ["provider", "model"],
      restrictions: [...FALLBACK_RESTRICTIONS],
    });
    expect(data.fallbackEvidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "model-event",
          code: "quota-exhausted",
        }),
      ]),
    );
    expect(typeof data.evidenceSummary).toBe("string");
    expect(String(data.evidenceSummary)).toContain("quota-exhausted");
    expect(JSON.stringify(data)).not.toContain("private chain of thought");
    expect(JSON.stringify(data)).not.toContain("sk-secret-token");
  });

  test("ignores client-claimed fallback causes without matching evidence and whitelists legacy reasons", async () => {
    const run = makeRun({
      status: "running" as RunStatus,
      assignedRunner: "runner-1",
      fencingToken: 1,
    });
    const store = new FailureViewStore([run]);
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const empty = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/events`,
      {
        runnerId: "runner-1",
        fencingToken: 1,
        type: "model.failed",
        data: {
          model: "provider/model#low",
          fallbackCause: "runner-saturation",
          fallbackEvidence: [],
          reason: "private reasoning with arbitrary text ".repeat(4),
        },
      },
    );
    expect(empty.status).toBe(201);
    const emptyData = store.capturedEvents[0]!.data;
    expect(emptyData.model).toBe("provider/model#low");
    expect(emptyData.fallbackCause).toBeUndefined();
    expect(emptyData.fallbackEvidence).toBeUndefined();
    expect(emptyData.reason).toBeUndefined();
    expect(JSON.stringify(emptyData)).not.toContain("private reasoning");

    const mismatch = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/events`,
      {
        runnerId: "runner-1",
        fencingToken: 1,
        type: "model.failed",
        data: {
          model: "provider/model#low",
          reason: "quota",
          fallbackCause: "temporary-limit",
          fallbackEvidence: [
            { source: "harness", code: "permission-denied", status: 403 },
          ],
        },
      },
    );
    expect(mismatch.status).toBe(201);
    expect(store.capturedEvents[1]!.data).toMatchObject({
      reason: "quota",
      fallbackCause: "invalid-authorization",
      fallbackAllowed: false,
      allowedDimensions: [],
    });
    expect(
      store.capturedEvents[1]!.data.fallbackEvidence,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "harness",
          code: "permission-denied",
          status: 403,
        }),
      ]),
    );
  });

  test("classifies Runner environment saturation facts without a harness error token", async () => {
    const run = makeRun({
      status: "running" as RunStatus,
      assignedRunner: "runner-1",
      fencingToken: 1,
    });
    const store = new FailureViewStore([run]);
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
        fencingToken: 1,
        type: "model.failed",
        data: {
          model: "provider/model#low",
          reason: "capacity",
          environment: { stage: "pressure" },
        },
      },
    );
    expect(response.status).toBe(201);
    expect(store.capturedEvents[0]!.data).toMatchObject({
      model: "provider/model#low",
      reason: "capacity",
      fallbackCause: "runner-saturation",
      allowedDimensions: ["runner"],
    });
    expect(store.capturedEvents[0]!.data.fallbackEvidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "environment",
          code: "resource-pressure",
          state: "pressure",
        }),
      ]),
    );
  });

  test("keeps audited invalid authorization without fallback in runner events", async () => {
    const run = makeRun({
      status: "running" as RunStatus,
      assignedRunner: "runner-1",
      fencingToken: 1,
    });
    const store = new FailureViewStore([run]);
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
        fencingToken: 1,
        type: "model.failed",
        data: {
          model: "provider/model#low",
          reason: "authorization",
          fallbackCause: "invalid-authorization",
          taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
          fallbackEvidence: [
            { source: "harness", code: "permission-denied", status: 403 },
          ],
          agentText: "private reasoning",
        },
      },
    );
    expect(response.status).toBe(201);
    const data = store.capturedEvents[0]!.data;
    expect(data).toMatchObject({
      fallbackCause: "invalid-authorization",
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      fallbackAllowed: false,
      allowedDimensions: [],
      restrictions: [...FALLBACK_RESTRICTIONS],
    });
    expect(data.fallbackEvidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "harness",
          code: "permission-denied",
          status: 403,
        }),
      ]),
    );
    expect(JSON.stringify(data)).not.toContain("private reasoning");
  });
});
