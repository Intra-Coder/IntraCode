import { describe, expect, test } from "bun:test";
import {
  DELIVERY_FLOW_DEFINITION_CONTENT_V1,
  DELIVERY_FLOW_DEFINITION_V1,
  buildDeliveryFlowMetricDefinition,
  computeDeliveryFlowMetrics,
  planDeliveryFlowMetricDefinitionVersion,
  type DeliveryFlowInput,
  type DeliveryFlowMetricDefinition,
  type DeliveryFlowMetricDefinitionContent,
  type DeliveryFlowMetricsResult,
} from "@software-factory/core";
import {
  StoreError,
  type MetricDefinitionRecord,
  type MetricSnapshotRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const fixture: DeliveryFlowInput = {
  runs: [
    {
      runId: "11111111-1111-4111-8111-111111111111",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "implement",
      ticketRef: "T-1",
      status: "succeeded",
      createdAt: "2026-01-01T10:00:00.000Z",
      finishedAt: "2026-01-01T10:10:00.000Z",
      attempts: 2,
      acceptanceState: "delivery-accepted",
      acceptedAt: "2026-01-01T10:20:00.000Z",
      integratedAt: "2026-01-01T11:00:00.000Z",
      reviews: [
        {
          reviewId: "rev-a-1",
          reviewedRunId: "11111111-1111-4111-8111-111111111111",
          verdict: "findings",
          at: "2026-01-01T10:15:00.000Z",
        },
        {
          reviewId: "rev-a-2",
          reviewedRunId: "11111111-1111-4111-8111-111111111111",
          verdict: "approved",
          at: "2026-01-01T10:18:00.000Z",
        },
      ],
    },
    {
      runId: "22222222-2222-4222-8222-222222222222",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "rework",
      ticketRef: "T-1",
      status: "succeeded",
      createdAt: "2026-01-01T11:30:00.000Z",
      finishedAt: "2026-01-01T11:40:00.000Z",
      attempts: 1,
      acceptanceState: "delivery-accepted",
      acceptedAt: "2026-01-01T11:45:00.000Z",
      integratedAt: "2026-01-01T12:00:00.000Z",
      reviews: [
        {
          reviewId: "rev-b-1",
          reviewedRunId: "22222222-2222-4222-8222-222222222222",
          verdict: "approved",
          at: "2026-01-01T11:42:00.000Z",
        },
      ],
    },
    {
      runId: "33333333-3333-4333-8333-333333333333",
      projectId: "proj-b",
      missionId: "mission-2",
      task: "rework",
      ticketRef: "T-2",
      status: "succeeded",
      createdAt: "2026-01-01T12:30:00.000Z",
      finishedAt: "2026-01-01T12:40:00.000Z",
      attempts: 3,
      acceptanceState: "delivery-accepted",
      acceptedAt: "2026-01-01T12:50:00.000Z",
      reviews: [
        {
          reviewId: "rev-c-1",
          reviewedRunId: "33333333-3333-4333-8333-333333333333",
          verdict: "approved",
          at: "2026-01-01T12:45:00.000Z",
        },
      ],
    },
  ],
};

class MemoryMetricsStore {
  definitions: MetricDefinitionRecord[] = [];
  snapshots: MetricSnapshotRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  private sequence = 0;

  private ensureBuiltin(): void {
    if (this.definitions.length > 0) return;
    this.definitions.push({
      ...DELIVERY_FLOW_DEFINITION_V1,
      usedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
  }

  async getRun(id: string) {
    const run = fixture.runs.find((entry) => entry.runId === id);
    return run ? ({ id: run.runId } as any) : null;
  }

  async getProject(id: string) {
    if (!["proj-a", "proj-b"].includes(id)) return null;
    return { id } as any;
  }

  async getMission(id: string) {
    if (!["mission-1", "mission-2"].includes(id)) return null;
    return { id } as any;
  }

  async listMetricDefinitions() {
    this.ensureBuiltin();
    return structuredClone(this.definitions);
  }

  async getMetricDefinition(version?: number) {
    this.ensureBuiltin();
    const definition =
      version === undefined
        ? this.definitions[this.definitions.length - 1]
        : this.definitions.find((entry) => entry.version === version);
    return definition ? structuredClone(definition) : null;
  }

  async createMetricDefinition(input: {
    content: DeliveryFlowMetricDefinitionContent;
    requestedVersion?: number | null;
  }) {
    this.ensureBuiltin();
    const plan = planDeliveryFlowMetricDefinitionVersion({
      content: input.content,
      existing: this.definitions.filter(
        (entry): entry is MetricDefinitionRecord &
          DeliveryFlowMetricDefinition => entry.id === "delivery-flow",
      ),
      requestedVersion: input.requestedVersion ?? null,
    });
    if (!plan.ok) {
      throw new StoreError(
        plan.reason === "invalid-version"
          ? "metric-definition-invalid"
          : "metric-definition-conflict",
        plan.error,
      );
    }
    if (plan.action === "existing") {
      const existing = this.definitions.find(
        (entry) => entry.version === plan.definition.version,
      )!;
      return { definition: structuredClone(existing), created: false };
    }
    const record: MetricDefinitionRecord = {
      ...plan.definition,
      usedAt: null,
      createdAt: "2026-01-02T00:00:00.000Z",
    };
    this.definitions.push(record);
    return { definition: structuredClone(record), created: true };
  }

  async getDeliveryFlowMetrics(
    options: {
      definitionVersion?: number;
      runId?: string;
      projectId?: string;
      missionId?: string;
    } = {},
  ): Promise<DeliveryFlowMetricsResult> {
    this.ensureBuiltin();
    const record =
      options.definitionVersion === undefined
        ? this.definitions[this.definitions.length - 1]!
        : this.definitions.find(
            (entry) => entry.version === options.definitionVersion,
          );
    if (!record) {
      throw new StoreError(
        "metric-definition-not-found",
        "metric definition not found",
      );
    }
    const filtered: DeliveryFlowInput = {
      runs: fixture.runs.filter(
        (run) =>
          (!options.runId || run.runId === options.runId) &&
          (!options.projectId || run.projectId === options.projectId) &&
          (!options.missionId || run.missionId === options.missionId),
      ),
    };
    const scope = options.runId
      ? ({ kind: "run", id: options.runId } as const)
      : options.missionId
        ? ({ kind: "mission", id: options.missionId } as const)
        : options.projectId
          ? ({ kind: "project", id: options.projectId } as const)
          : ({ kind: "global", id: null } as const);
    return computeDeliveryFlowMetrics(filtered, {
      definition: record as DeliveryFlowMetricDefinition,
      scope,
      now: "2026-01-02T00:00:00.000Z",
    });
  }

  async recordMetricSnapshot(
    options: {
      definitionVersion?: number;
      runId?: string;
      projectId?: string;
      missionId?: string;
    } = {},
  ): Promise<MetricSnapshotRecord> {
    const result = await this.getDeliveryFlowMetrics(options);
    const snapshot: MetricSnapshotRecord = {
      id: `00000000-0000-4000-8000-${String(++this.sequence).padStart(12, "0")}`,
      definition: {
        id: result.definition.id,
        version: result.definition.version,
        hash: result.definition.hash,
      },
      scope: result.scope,
      generatedAt: result.generatedAt,
      inputChecksum: result.inputChecksum,
      summary: result.summary,
      result,
      createdAt: "2026-01-02T00:00:00.000Z",
    };
    this.snapshots.push(snapshot);
    return structuredClone(snapshot);
  }

  async listMetricSnapshots(
    options: {
      definitionVersion?: number;
      runId?: string;
      projectId?: string;
      missionId?: string;
    } = {},
  ) {
    return structuredClone(
      this.snapshots.filter(
        (snapshot) =>
          (options.definitionVersion === undefined ||
            snapshot.definition.version === options.definitionVersion) &&
          (!options.runId ||
            (snapshot.scope.kind === "run" &&
              snapshot.scope.id === options.runId)) &&
          (!options.projectId ||
            (snapshot.scope.kind === "project" &&
              snapshot.scope.id === options.projectId)) &&
          (!options.missionId ||
            (snapshot.scope.kind === "mission" &&
              snapshot.scope.id === options.missionId)),
      ),
    );
  }

  async getMetricSnapshot(id: string) {
    const snapshot = this.snapshots.find((entry) => entry.id === id);
    return snapshot ? structuredClone(snapshot) : null;
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ) {
    this.events.push({ runId, type, data, idempotencyKey });
  }

  async getStatusSummary() {
    return {
      runners: [],
      projects: [],
      runsByStatus: {},
      recentRuns: [],
      capacityReservations: [],
      offers: [],
      recentTriggers: [],
      triggerEvents: [],
      flowMetrics: await this.getDeliveryFlowMetrics(),
      generatedAt: "2026-01-02T00:00:00.000Z",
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

describe("orchestrator versioned delivery and flow metrics API", () => {
  test("exposes versioned metrics globally and aggregated by run, project and mission", async () => {
    const store = new MemoryMetricsStore();
    const handler = createOrchestratorFetch(store as any, {});
    const global = await request(handler, "GET", "/api/metrics");
    expect(global.status).toBe(200);
    expect(global.body.definition).toMatchObject({
      id: "delivery-flow",
      version: 1,
      hash: DELIVERY_FLOW_DEFINITION_V1.hash,
    });
    expect(global.body.scope).toEqual({ kind: "global", id: null });
    expect(global.body.summary).toEqual({
      acceptedDeliveries: 3,
      runs: 3,
      attempts: 6,
      timeToIntegrationMs: 2_700_000,
      timeToIntegrationSamples: 2,
      firstReviewApprovalRate: 0.6667,
      firstReviewApproved: 2,
      firstReviewReviewed: 3,
      runsPerAcceptedDelivery: 1,
      timeInReviewAndIntegrationMs: 1_600_000,
      timeInReviewAndIntegrationSamples: 3,
    });
    expect(global.body.byProject.map((entry: any) => entry.projectId)).toEqual([
      "proj-a",
      "proj-b",
    ]);
    expect(global.body.byMission.map((entry: any) => entry.missionId)).toEqual([
      "mission-1",
      "mission-2",
    ]);
    expect(global.body.byRun).toHaveLength(3);

    const byProject = await request(
      handler,
      "GET",
      "/api/metrics?projectId=proj-a",
    );
    expect(byProject.status).toBe(200);
    expect(byProject.body.scope).toEqual({ kind: "project", id: "proj-a" });
    expect(byProject.body.summary.acceptedDeliveries).toBe(2);
    expect(byProject.body.summary.runs).toBe(2);
    expect(byProject.body.summary.timeToIntegrationMs).toBe(2_700_000);

    const byMission = await request(
      handler,
      "GET",
      "/api/metrics?missionId=mission-2",
    );
    expect(byMission.status).toBe(200);
    expect(byMission.body.scope).toEqual({
      kind: "mission",
      id: "mission-2",
    });
    expect(byMission.body.summary).toMatchObject({
      acceptedDeliveries: 1,
      runs: 1,
      attempts: 3,
      timeToIntegrationMs: null,
      firstReviewApprovalRate: 1,
      runsPerAcceptedDelivery: 1,
      timeInReviewAndIntegrationMs: 600_000,
    });

    const byRun = await request(
      handler,
      "GET",
      "/api/metrics?runId=11111111-1111-4111-8111-111111111111",
    );
    expect(byRun.status).toBe(200);
    expect(byRun.body.scope).toEqual({
      kind: "run",
      id: "11111111-1111-4111-8111-111111111111",
    });
    expect(byRun.body.summary).toMatchObject({
      acceptedDeliveries: 1,
      firstReviewApprovalRate: 0,
      timeToIntegrationMs: 3_600_000,
      timeInReviewAndIntegrationMs: 3_000_000,
    });

    expect(
      (await request(handler, "GET", "/api/metrics?runId=missing-run")).status,
    ).toBe(404);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics?projectId=proj-a&missionId=mission-1",
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics?definitionVersion=abc",
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics?definitionVersion=9",
        )
      ).status,
    ).toBe(404);
  });

  test("registers new definition versions without rewriting existing snapshots and uses the latest by default", async () => {
    const store = new MemoryMetricsStore();
    const handler = createOrchestratorFetch(store as any, {});
    const firstSnapshot = await request(handler, "POST", "/api/metrics/snapshots", {
      projectId: "proj-a",
    });
    expect(firstSnapshot.status).toBe(201);
    expect(firstSnapshot.body.definition).toMatchObject({
      id: "delivery-flow",
      version: 1,
      hash: DELIVERY_FLOW_DEFINITION_V1.hash,
    });
    expect(firstSnapshot.body.summary.timeInReviewAndIntegrationMs).toBe(
      2_100_000,
    );
    expect(firstSnapshot.body.result.summary).toEqual(
      firstSnapshot.body.summary,
    );

    const v2Content: DeliveryFlowMetricDefinitionContent = {
      ...DELIVERY_FLOW_DEFINITION_CONTENT_V1,
      parameters: {
        ...DELIVERY_FLOW_DEFINITION_CONTENT_V1.parameters,
        durationAggregate: "median",
        ratioRoundingDigits: 2,
      },
    };
    const registered = await request(
      handler,
      "POST",
      "/api/metric-definitions",
      v2Content,
    );
    expect(registered.status).toBe(201);
    expect(registered.body).toMatchObject({
      id: "delivery-flow",
      version: 2,
      parameters: { durationAggregate: "median", ratioRoundingDigits: 2 },
    });
    expect(registered.body.hash).toBe(
      buildDeliveryFlowMetricDefinition(v2Content, 2).hash,
    );
    const repeated = await request(
      handler,
      "POST",
      "/api/metric-definitions",
      v2Content,
    );
    expect(repeated.status).toBe(200);
    expect(repeated.body.version).toBe(2);
    const conflict = await request(handler, "POST", "/api/metric-definitions", {
      ...v2Content,
      version: 1,
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.reasons).toContain("version-conflict");
    const invalid = await request(handler, "POST", "/api/metric-definitions", {
      ...v2Content,
      parameters: { ...v2Content.parameters, acceptedStates: [] },
    });
    expect(invalid.status).toBe(400);
    expect(store.events.some((event) => event.type === "metric-definition.recorded")).toBe(
      true,
    );

    const latest = await request(handler, "GET", "/api/metrics");
    expect(latest.status).toBe(200);
    expect(latest.body.definition.version).toBe(2);
    expect(latest.body.summary.timeInReviewAndIntegrationMs).toBe(1_200_000);
    expect(latest.body.summary.firstReviewApprovalRate).toBe(0.67);
    const pinned = await request(
      handler,
      "GET",
      "/api/metrics?projectId=proj-a&definitionVersion=1",
    );
    expect(pinned.status).toBe(200);
    expect(pinned.body.definition.version).toBe(1);
    expect(pinned.body.summary.timeInReviewAndIntegrationMs).toBe(2_100_000);

    const definitions = await request(
      handler,
      "GET",
      "/api/metric-definitions",
    );
    expect(definitions.status).toBe(200);
    expect(definitions.body.map((entry: any) => entry.version)).toEqual([1, 2]);

    const secondSnapshot = await request(
      handler,
      "POST",
      "/api/metrics/snapshots",
      { projectId: "proj-a" },
    );
    expect(secondSnapshot.status).toBe(201);
    expect(secondSnapshot.body.definition.version).toBe(2);
    expect(secondSnapshot.body.definition.hash).not.toBe(
      DELIVERY_FLOW_DEFINITION_V1.hash,
    );
    // The project has two duration samples, so mean and median coincide; the
    // version/hash identity and parity of the historical snapshot still differ.
    expect(secondSnapshot.body.summary.timeInReviewAndIntegrationMs).toBe(
      2_100_000,
    );

    const snapshots = await request(
      handler,
      "GET",
      "/api/metrics/snapshots?projectId=proj-a",
    );
    expect(snapshots.status).toBe(200);
    expect(snapshots.body).toHaveLength(2);
    const storedFirst = snapshots.body.find(
      (entry: any) => entry.id === firstSnapshot.body.id,
    );
    expect(storedFirst.definition.version).toBe(1);
    expect(storedFirst.definition.hash).toBe(DELIVERY_FLOW_DEFINITION_V1.hash);
    expect(storedFirst.summary.timeInReviewAndIntegrationMs).toBe(2_100_000);
    expect(storedFirst.result.definition.version).toBe(1);

    const fetched = await request(
      handler,
      "GET",
      `/api/metrics/snapshots/${firstSnapshot.body.id}`,
    );
    expect(fetched.status).toBe(200);
    expect(fetched.body).toEqual(storedFirst);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics/snapshots/99999999-9999-4999-8999-999999999999",
        )
      ).status,
    ).toBe(404);
  });

  test("status summary exposes flow metrics with definition version", async () => {
    const store = new MemoryMetricsStore();
    const handler = createOrchestratorFetch(store as any, {});
    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.flowMetrics.definition).toMatchObject({
      id: "delivery-flow",
      version: 1,
    });
    expect(status.body.flowMetrics.summary.acceptedDeliveries).toBe(3);
  });
});
