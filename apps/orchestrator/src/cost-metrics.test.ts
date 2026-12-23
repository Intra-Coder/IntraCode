import { describe, expect, test } from "bun:test";
import {
  COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1,
  computeCostPerAcceptedDeliveryMetrics,
  type CostPerAcceptedDeliveryInput,
  type CostPerAcceptedDeliveryMetricsResult,
} from "@software-factory/core";
import { StoreError } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const fixture: CostPerAcceptedDeliveryInput = {
  runs: [
    {
      runId: "run-accepted-fallback",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "implement",
      ticketRef: "T-1",
      status: "succeeded",
      createdAt: "2026-01-01T10:00:00.000Z",
      acceptanceState: "delivery-accepted",
    },
    {
      runId: "run-accepted",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "rework",
      ticketRef: "T-1",
      status: "succeeded",
      createdAt: "2026-01-01T11:00:00.000Z",
      acceptanceState: "delivery-published",
    },
    {
      runId: "run-rejected",
      projectId: "proj-a",
      missionId: "mission-1",
      task: "implement",
      ticketRef: "T-2",
      status: "failed",
      createdAt: "2026-01-01T12:00:00.000Z",
      acceptanceState: "run-closed",
    },
    {
      runId: "run-partial",
      projectId: "proj-a",
      missionId: null,
      task: "implement",
      ticketRef: "T-3",
      status: "succeeded",
      createdAt: "2026-01-01T13:00:00.000Z",
      acceptanceState: "delivery-integrated",
    },
    {
      runId: "run-accepted-b",
      projectId: "proj-b",
      missionId: "mission-2",
      task: "rework",
      ticketRef: "T-4",
      status: "succeeded",
      createdAt: "2026-01-01T14:00:00.000Z",
      acceptanceState: "delivery-accepted",
    },
  ],
  usage: [
    { runId: "run-accepted-fallback", attempt: 1, costUsd: 0.03 },
    { runId: "run-accepted-fallback", attempt: 2, costUsd: 0.07 },
    { runId: "run-accepted", attempt: 1, costUsd: 0.05 },
    { runId: "run-rejected", attempt: 1, costUsd: 0.04 },
    { runId: "run-partial", attempt: 1, costUsd: 0.02 },
    { runId: "run-accepted-b", attempt: 1, costUsd: 0.06 },
  ],
};

class MemoryCostMetricsStore {
  calls: Array<Record<string, unknown>> = [];
  flowMetricsOnStatus = false;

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

  async getCostPerAcceptedDeliveryMetrics(
    options: {
      definitionVersion?: number;
      runId?: string;
      projectId?: string;
      missionId?: string;
    } = {},
  ): Promise<CostPerAcceptedDeliveryMetricsResult> {
    this.calls.push({ ...options });
    if (
      options.definitionVersion !== undefined &&
      options.definitionVersion !== COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.version
    ) {
      throw new StoreError(
        "metric-definition-not-found",
        "cost metric definition not found",
      );
    }
    const runs = fixture.runs.filter((run) => {
      if (options.runId) return run.runId === options.runId;
      if (options.projectId) return run.projectId === options.projectId;
      if (options.missionId) return run.missionId === options.missionId;
      return true;
    });
    const runIds = new Set(runs.map((run) => run.runId));
    const usage = fixture.usage!.filter((entry) => runIds.has(entry.runId));
    const scope = options.runId
      ? { kind: "run" as const, id: options.runId }
      : options.projectId
        ? { kind: "project" as const, id: options.projectId }
        : options.missionId
          ? { kind: "mission" as const, id: options.missionId }
          : { kind: "global" as const, id: null };
    return computeCostPerAcceptedDeliveryMetrics(
      { runs, usage },
      { scope, now: "2026-01-02T00:00:00.000Z" },
    );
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
      ...(this.flowMetricsOnStatus ? { flowMetrics: {} } : {}),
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

  async listAttemptUsage() {
    return [];
  }
}

class StoreWithoutCostMetrics extends MemoryCostMetricsStore {
  override getCostPerAcceptedDeliveryMetrics = undefined as any;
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

describe("orchestrator cost per accepted delivery metric API", () => {
  test("exposes versioned cost per accepted delivery globally and aggregated by project and mission", async () => {
    const store = new MemoryCostMetricsStore();
    const handler = createOrchestratorFetch(store as any, {});

    const global = await request(
      handler,
      "GET",
      "/api/metrics/cost-per-accepted-delivery",
    );
    expect(global.status).toBe(200);
    expect(global.body.definition).toMatchObject({
      id: "cost-per-accepted-delivery",
      version: 1,
      hash: COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash,
    });
    expect(global.body.scope).toEqual({ kind: "global", id: null });
    expect(global.body.summary).toEqual({
      acceptedDeliveries: 3,
      runs: 5,
      runsWithoutAcceptedDelivery: 2,
      attempts: 6,
      totalCostUsd: 0.27,
      costPerAcceptedDeliveryUsd: 0.09,
    });
    expect(global.body.byProject).toEqual([
      {
        projectId: "proj-a",
        acceptedDeliveries: 2,
        runs: 4,
        runsWithoutAcceptedDelivery: 2,
        attempts: 5,
        totalCostUsd: 0.21,
        costPerAcceptedDeliveryUsd: 0.105,
      },
      {
        projectId: "proj-b",
        acceptedDeliveries: 1,
        runs: 1,
        runsWithoutAcceptedDelivery: 0,
        attempts: 1,
        totalCostUsd: 0.06,
        costPerAcceptedDeliveryUsd: 0.06,
      },
    ]);
    expect(global.body.byMission).toEqual([
      {
        missionId: "mission-1",
        projectId: "proj-a",
        acceptedDeliveries: 2,
        runs: 3,
        runsWithoutAcceptedDelivery: 1,
        attempts: 4,
        totalCostUsd: 0.19,
        costPerAcceptedDeliveryUsd: 0.095,
      },
      {
        missionId: "mission-2",
        projectId: "proj-b",
        acceptedDeliveries: 1,
        runs: 1,
        runsWithoutAcceptedDelivery: 0,
        attempts: 1,
        totalCostUsd: 0.06,
        costPerAcceptedDeliveryUsd: 0.06,
      },
    ]);
    expect(global.body.byRun).toHaveLength(5);
    expect(
      global.body.byRun.find(
        (run: Record<string, unknown>) => run.runId === "run-rejected",
      ),
    ).toMatchObject({
      accepted: false,
      acceptanceState: "run-closed",
      totalCostUsd: 0.04,
      costPerAcceptedDeliveryUsd: null,
    });

    const project = await request(
      handler,
      "GET",
      "/api/metrics/cost-per-accepted-delivery?projectId=proj-b",
    );
    expect(project.status).toBe(200);
    expect(project.body.scope).toEqual({ kind: "project", id: "proj-b" });
    expect(project.body.summary.costPerAcceptedDeliveryUsd).toBe(0.06);
    expect(store.calls.at(-1)).toMatchObject({ projectId: "proj-b" });

    const mission = await request(
      handler,
      "GET",
      "/api/metrics/cost-per-accepted-delivery?missionId=mission-1",
    );
    expect(mission.status).toBe(200);
    expect(mission.body.scope).toEqual({
      kind: "mission",
      id: "mission-1",
    });
    expect(mission.body.summary).toEqual({
      acceptedDeliveries: 2,
      runs: 3,
      runsWithoutAcceptedDelivery: 1,
      attempts: 4,
      totalCostUsd: 0.19,
      costPerAcceptedDeliveryUsd: 0.095,
    });

    const run = await request(
      handler,
      "GET",
      "/api/metrics/cost-per-accepted-delivery?runId=run-accepted-fallback",
    );
    expect(run.status).toBe(200);
    expect(run.body.scope).toEqual({
      kind: "run",
      id: "run-accepted-fallback",
    });
    expect(run.body.byRun).toHaveLength(1);
    expect(run.body.summary.totalCostUsd).toBe(0.1);
    expect(run.body.summary.costPerAcceptedDeliveryUsd).toBe(0.1);

    const pinned = await request(
      handler,
      "GET",
      "/api/metrics/cost-per-accepted-delivery?definitionVersion=1",
    );
    expect(pinned.status).toBe(200);
    expect(pinned.body.definition.version).toBe(1);

    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics/cost-per-accepted-delivery?runId=missing",
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics/cost-per-accepted-delivery?projectId=missing",
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics/cost-per-accepted-delivery?missionId=missing",
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics/cost-per-accepted-delivery?projectId=proj-a&runId=run-accepted",
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics/cost-per-accepted-delivery?definitionVersion=0",
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics/cost-per-accepted-delivery?definitionVersion=9",
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/metrics/cost-per-accepted-delivery?unknown=1",
        )
      ).status,
    ).toBe(200);
  });

  test("returns 501 when the store does not implement cost metrics", async () => {
    const store = new StoreWithoutCostMetrics();
    const handler = createOrchestratorFetch(store as any, {});
    const response = await request(
      handler,
      "GET",
      "/api/metrics/cost-per-accepted-delivery",
    );
    expect(response.status).toBe(501);
  });

  test("includes cost metrics in /api/status and omits prompts and secrets", async () => {
    const store = new MemoryCostMetricsStore();
    const handler = createOrchestratorFetch(store as any, {});
    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.costMetrics.definition).toMatchObject({
      id: "cost-per-accepted-delivery",
      version: 1,
      hash: COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash,
    });
    expect(status.body.costMetrics.summary).toEqual({
      acceptedDeliveries: 3,
      runs: 5,
      runsWithoutAcceptedDelivery: 2,
      attempts: 6,
      totalCostUsd: 0.27,
      costPerAcceptedDeliveryUsd: 0.09,
    });
    expect(status.body.costMetrics.byProject).toHaveLength(2);
    expect(status.body.costMetrics.byMission).toHaveLength(2);
    for (const run of status.body.costMetrics.byRun) {
      expect(run).not.toHaveProperty("prompt");
      expect(run).not.toHaveProperty("reasoning");
    }
    const serialized = JSON.stringify(status.body);
    expect(serialized).not.toContain("SECRET-PROMPT");

    const withoutCost = createOrchestratorFetch(
      new StoreWithoutCostMetrics() as any,
      {},
    );
    const plainStatus = await request(withoutCost, "GET", "/api/status");
    expect(plainStatus.status).toBe(200);
    expect(plainStatus.body.costMetrics).toBeUndefined();
  });
});
