import { describe, expect, test } from "bun:test";
import {
  DELIVERY_FLOW_DEFINITION_V1,
  RELIABILITY_DEFINITION_CONTENT_V1,
  RELIABILITY_DEFINITION_V1,
  computeDeliveryFlowMetrics,
  computeReliabilityMetrics,
  planMetricDefinitionVersion,
  type AnyMetricDefinition,
  type AnyMetricDefinitionContent,
  type AnyMetricsResult,
  type DeliveryFlowMetricDefinition,
  type ReliabilityInput,
  type ReliabilityMetricsResult,
} from "@software-factory/core";
import {
  StoreError,
  type MetricDefinitionRecord,
  type MetricSnapshotRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const fixture: ReliabilityInput = {
  runs: [
    {
      runId: "11111111-1111-4111-8111-111111111111",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "implement",
      ticketRef: "T-1",
      status: "failed",
      createdAt: "2026-01-01T10:00:00.000Z",
      failure: {
        category: "environment",
        cause: "resource-pressure",
        functionalRegression: false,
      },
    },
    {
      runId: "22222222-2222-4222-8222-222222222222",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "rework",
      ticketRef: "T-1",
      status: "failed",
      createdAt: "2026-01-01T11:00:00.000Z",
      failure: {
        category: "functional",
        cause: "verification",
        functionalRegression: true,
      },
    },
    {
      runId: "33333333-3333-4333-8333-333333333333",
      projectId: "proj-b",
      missionId: "mission-2",
      task: "explore",
      ticketRef: "T-2",
      status: "failed",
      createdAt: "2026-01-01T12:00:00.000Z",
      failure: { category: "environment", cause: "network" },
    },
  ],
};

class MemoryReliabilityStore {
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
    this.definitions.push({
      ...RELIABILITY_DEFINITION_V1,
      usedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
  }

  async getRun(id: string) {
    const run = fixture.runs.find((entry) => entry.runId === id);
    return run ? { id: run.runId } : null;
  }

  async getProject(id: string) {
    return ["proj-a", "proj-b"].includes(id) ? { id } : null;
  }

  async getMission(id: string) {
    return ["mission-1", "mission-2"].includes(id) ? { id } : null;
  }

  async listMetricDefinitions(options: { definitionId?: string } = {}) {
    this.ensureBuiltin();
    return structuredClone(
      options.definitionId
        ? this.definitions.filter(
            (entry) => entry.id === options.definitionId,
          )
        : this.definitions,
    );
  }

  async getMetricDefinition(version?: number, definitionId = "delivery-flow") {
    this.ensureBuiltin();
    const matching = this.definitions.filter(
      (entry) => entry.id === definitionId,
    );
    const definition =
      version === undefined
        ? matching[matching.length - 1]
        : matching.find((entry) => entry.version === version);
    return definition ? structuredClone(definition) : null;
  }

  async createMetricDefinition(input: {
    content: AnyMetricDefinitionContent;
    requestedVersion?: number | null;
  }) {
    this.ensureBuiltin();
    const plan = planMetricDefinitionVersion({
      content: input.content,
      existing: this.definitions,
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
        (entry) =>
          entry.id === plan.definition.id &&
          entry.version === plan.definition.version,
      )!;
      return { definition: structuredClone(existing), created: false };
    }
    const record: MetricDefinitionRecord = {
      ...(plan.definition as AnyMetricDefinition),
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
  ) {
    this.ensureBuiltin();
    const definition = await this.getMetricDefinition(
      options.definitionVersion,
      "delivery-flow",
    );
    if (!definition) {
      throw new StoreError(
        "metric-definition-not-found",
        "metric definition not found",
      );
    }
    const scope = options.runId
      ? ({ kind: "run", id: options.runId } as const)
      : options.missionId
        ? ({ kind: "mission", id: options.missionId } as const)
        : options.projectId
          ? ({ kind: "project", id: options.projectId } as const)
          : ({ kind: "global", id: null } as const);
    return computeDeliveryFlowMetrics(
      { runs: [] },
      {
        definition: definition as DeliveryFlowMetricDefinition,
        scope,
        now: "2026-01-02T00:00:00.000Z",
      },
    );
  }

  async getReliabilityMetrics(
    options: {
      definitionVersion?: number;
      runId?: string;
      projectId?: string;
      missionId?: string;
    } = {},
  ): Promise<ReliabilityMetricsResult> {
    this.ensureBuiltin();
    const record = await this.getMetricDefinition(
      options.definitionVersion,
      "reliability",
    );
    if (!record) {
      throw new StoreError(
        "metric-definition-not-found",
        "metric definition not found",
      );
    }
    const filtered: ReliabilityInput = {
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
    return computeReliabilityMetrics(filtered, {
      definition: record as ReliabilityMetricsResult["definition"],
      scope,
      now: "2026-01-02T00:00:00.000Z",
    });
  }

  async recordMetricSnapshot(
    options: {
      definitionId?: "delivery-flow" | "reliability";
      definitionVersion?: number;
      runId?: string;
      projectId?: string;
      missionId?: string;
    } = {},
  ): Promise<MetricSnapshotRecord> {
    const result: AnyMetricsResult =
      options.definitionId === "reliability"
        ? await this.getReliabilityMetrics(options)
        : await this.getDeliveryFlowMetrics(options);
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
      definitionId?: string;
      definitionVersion?: number;
      runId?: string;
      projectId?: string;
      missionId?: string;
    } = {},
  ) {
    return structuredClone(
      this.snapshots.filter(
        (snapshot) =>
          (!options.definitionId ||
            snapshot.definition.id === options.definitionId) &&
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
      reliabilityMetrics: await this.getReliabilityMetrics(),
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

describe("orchestrator versioned reliability metrics API", () => {
  test("exposes regressions and infrastructure incidents separately by Run, project and Mission", async () => {
    const store = new MemoryReliabilityStore();
    const handler = createOrchestratorFetch(store as any, {});

    const global = await request(
      handler,
      "GET",
      "/api/metrics?definitionId=reliability",
    );
    expect(global.status).toBe(200);
    expect(global.body.definition).toMatchObject({
      id: "reliability",
      version: 1,
      hash: RELIABILITY_DEFINITION_V1.hash,
    });
    expect(global.body.scope).toEqual({ kind: "global", id: null });
    expect(global.body.summary).toMatchObject({
      runs: 3,
      failures: 3,
      functionalRegressions: 1,
      infrastructureIncidents: 2,
      otherFailures: 0,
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
      "/api/metrics?definitionId=reliability&projectId=proj-a",
    );
    expect(byProject.status).toBe(200);
    expect(byProject.body.scope).toEqual({ kind: "project", id: "proj-a" });
    expect(byProject.body.summary).toMatchObject({
      functionalRegressions: 1,
      infrastructureIncidents: 1,
    });

    const byMission = await request(
      handler,
      "GET",
      "/api/metrics?definitionId=reliability&missionId=mission-2",
    );
    expect(byMission.status).toBe(200);
    expect(byMission.body.scope).toEqual({
      kind: "mission",
      id: "mission-2",
    });
    expect(byMission.body.summary).toMatchObject({
      functionalRegressions: 0,
      infrastructureIncidents: 1,
    });

    const byRun = await request(
      handler,
      "GET",
      "/api/metrics?definitionId=reliability&runId=11111111-1111-4111-8111-111111111111",
    );
    expect(byRun.status).toBe(200);
    expect(byRun.body.byRun[0]).toMatchObject({
      failureCategory: "environment",
      failureCause: "resource-pressure",
      functionalRegressions: 0,
      infrastructureIncidents: 1,
    });

    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics?definitionId=reliability&runId=missing-run",
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics?definitionId=unknown",
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics?definitionId=reliability&projectId=proj-a&missionId=mission-1",
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics?definitionId=reliability&definitionVersion=9",
        )
      ).status,
    ).toBe(404);
  });

  test("status summary exposes versioned reliability metrics with separate values", async () => {
    const store = new MemoryReliabilityStore();
    const handler = createOrchestratorFetch(store as any, {});
    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.reliabilityMetrics.definition).toMatchObject({
      id: "reliability",
      version: 1,
      hash: RELIABILITY_DEFINITION_V1.hash,
    });
    expect(status.body.reliabilityMetrics.summary).toMatchObject({
      functionalRegressions: 1,
      infrastructureIncidents: 2,
    });
  });

  test("registers new reliability definition versions and preserves snapshots", async () => {
    const store = new MemoryReliabilityStore();
    const handler = createOrchestratorFetch(store as any, {});

    const firstSnapshot = await request(
      handler,
      "POST",
      "/api/metrics/snapshots",
      { projectId: "proj-a", definitionId: "reliability" },
    );
    expect(firstSnapshot.status).toBe(201);
    expect(firstSnapshot.body.definition).toMatchObject({
      id: "reliability",
      version: 1,
      hash: RELIABILITY_DEFINITION_V1.hash,
    });
    expect(firstSnapshot.body.summary).toMatchObject({
      functionalRegressions: 1,
      infrastructureIncidents: 1,
    });
    expect(firstSnapshot.body.result.summary).toEqual(
      firstSnapshot.body.summary,
    );

    const v2Content = {
      ...RELIABILITY_DEFINITION_CONTENT_V1,
      title: "Métricas de regressões e incidentes (v2)",
      parameters: {
        functionalCategories: ["functional"],
        infrastructureCategories: ["environment", "harness"],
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
      id: "reliability",
      version: 2,
      parameters: {
        infrastructureCategories: ["environment", "harness"],
      },
    });
    expect(registered.body.hash).not.toBe(RELIABILITY_DEFINITION_V1.hash);
    const repeated = await request(
      handler,
      "POST",
      "/api/metric-definitions",
      v2Content,
    );
    expect(repeated.status).toBe(200);
    expect(repeated.body.version).toBe(2);
    const conflict = await request(
      handler,
      "POST",
      "/api/metric-definitions",
      { ...v2Content, version: 1 },
    );
    expect(conflict.status).toBe(409);
    expect(conflict.body.reasons).toContain("version-conflict");
    const invalid = await request(
      handler,
      "POST",
      "/api/metric-definitions",
      {
        ...v2Content,
        parameters: {
          functionalCategories: ["functional", "environment"],
          infrastructureCategories: ["environment"],
        },
      },
    );
    expect(invalid.status).toBe(400);
    expect(
      store.events.some(
        (event) =>
          event.type === "metric-definition.recorded" &&
          event.data.definitionId === "reliability" &&
          event.data.version === 2,
      ),
    ).toBe(true);

    const definitions = await request(
      handler,
      "GET",
      "/api/metric-definitions?definitionId=reliability",
    );
    expect(definitions.status).toBe(200);
    expect(definitions.body.map((entry: any) => entry.version)).toEqual([1, 2]);

    const latest = await request(
      handler,
      "GET",
      "/api/metrics?definitionId=reliability&projectId=proj-a",
    );
    expect(latest.status).toBe(200);
    expect(latest.body.definition.version).toBe(2);
    const pinned = await request(
      handler,
      "GET",
      "/api/metrics?definitionId=reliability&projectId=proj-a&definitionVersion=1",
    );
    expect(pinned.status).toBe(200);
    expect(pinned.body.definition.version).toBe(1);
    expect(pinned.body.definition.hash).toBe(RELIABILITY_DEFINITION_V1.hash);
    expect(pinned.body.summary).toEqual(
      firstSnapshot.body.result.summary,
    );

    const secondSnapshot = await request(
      handler,
      "POST",
      "/api/metrics/snapshots",
      { projectId: "proj-a", definitionId: "reliability" },
    );
    expect(secondSnapshot.status).toBe(201);
    expect(secondSnapshot.body.definition.version).toBe(2);
    expect(secondSnapshot.body.definition.hash).toBe(registered.body.hash);

    const snapshots = await request(
      handler,
      "GET",
      "/api/metrics/snapshots?definitionId=reliability&projectId=proj-a",
    );
    expect(snapshots.status).toBe(200);
    expect(snapshots.body).toHaveLength(2);
    const storedFirst = snapshots.body.find(
      (entry: any) => entry.id === firstSnapshot.body.id,
    );
    expect(storedFirst.definition.version).toBe(1);
    expect(storedFirst.definition.hash).toBe(RELIABILITY_DEFINITION_V1.hash);
    expect(storedFirst.summary).toEqual(firstSnapshot.body.summary);
    expect(
      (
        await request(
          handler,
          "POST",
          "/api/metrics/snapshots",
          { definitionId: "unknown" },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics/snapshots?definitionId=unknown",
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metric-definitions?definitionId=unknown",
        )
      ).status,
    ).toBe(400);
  });
});
