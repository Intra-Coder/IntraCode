import { describe, expect, test } from "bun:test";
import type {
  FactoryStore,
  QueueRecord,
  QueueRegimeRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

function queueRecord(overrides: Partial<QueueRecord> = {}): QueueRecord {
  return {
    projectId: "fixture",
    task: "automated-review",
    status: "queued",
    count: 2,
    updatedAt: "2026-12-18T12:00:00.000Z",
    ...overrides,
  };
}

function queueRegime(
  overrides: Partial<QueueRegimeRecord> = {},
): QueueRegimeRecord {
  return {
    projectId: "fixture",
    regime: "paused",
    implementationPaused: true,
    threshold: 1,
    reviewQueueLength: 2,
    reviewQueueByTask: {
      "automated-review": 2,
      rework: 0,
      "integration-validation": 0,
    },
    pausedTasks: ["implement", "ratchet"],
    source: "threshold",
    reason: "review/integration queue 2 exceeds threshold 1",
    updatedAt: "2026-12-18T12:00:00.000Z",
    ...overrides,
  };
}

class QueueStore {
  project: Record<string, unknown> | null = null;
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
  }> = [];
  queues: QueueRecord[] = [queueRecord()];
  regimes: QueueRegimeRecord[] = [queueRegime()];
  syncCalls: Array<string | undefined> = [];

  async upsertProject(input: Record<string, unknown>) {
    this.project = {
      id: input.id,
      name: input.name,
      repoPath: input.repoPath,
      gitRemote: input.gitRemote,
      baseBranch: input.baseBranch,
      policy: input.policy,
      github: input.github ?? {},
      createdAt: "2026-12-18T12:00:00.000Z",
    };
    return this.project;
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
  ) {
    this.events.push({ runId, type, data });
  }

  async reconcile(_options?: { trigger?: string }) {
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
  }

  async getStatusSummary() {
    return {
      projects: [],
      runners: [],
      runsByStatus: {},
      recentRuns: [],
      recentTriggers: [],
      triggerEvents: [],
      failureMetrics: {},
      generatedAt: "2026-12-18T12:00:00.000Z",
    };
  }

  async listRunners() {
    return [];
  }

  async listCapacityReservations() {
    return [];
  }

  async listRunReviews() {
    return [];
  }

  async syncRunQueues(projectId?: string) {
    this.syncCalls.push(projectId);
  }

  async listRunQueues(options: { projectId?: string } = {}) {
    return this.queues.filter(
      (queue) => !options.projectId || queue.projectId === options.projectId,
    );
  }

  async listQueueRegimes(options: { projectId?: string } = {}) {
    return this.regimes.filter(
      (regime) => !options.projectId || regime.projectId === options.projectId,
    );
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

const validProject = {
  id: "fixture",
  name: "Fixture",
  repoPath: "/repo",
  gitRemote: "local",
  policy: {
    autonomy: 2,
    allowedModels: ["provider/model#low"],
    reviewQueueThreshold: 1,
    implementationPauseMode: "auto",
  },
};

describe("queue priority API", () => {
  test("validates review queue threshold and pause mode when registering a project", async () => {
    for (const [policy, token] of [
      [{ reviewQueueThreshold: -1 }, "reviewQueueThreshold"],
      [{ reviewQueueThreshold: 1.5 }, "reviewQueueThreshold"],
      [{ implementationPauseMode: "on" }, "implementationPauseMode"],
    ] as const) {
      const store = new QueueStore();
      const handler = createOrchestratorFetch(
        store as unknown as FactoryStore,
        {},
      );
      const response = await request(handler, "POST", "/api/projects", {
        ...validProject,
        policy: { ...validProject.policy, ...policy },
      });
      expect(response.status).toBe(400);
      expect(response.body.error).toContain(token);
      expect(store.project).toBeNull();
    }

    const store = new QueueStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const accepted = await request(handler, "POST", "/api/projects", validProject);
    expect(accepted.status).toBe(201);
    expect(store.project?.policy).toMatchObject({
      reviewQueueThreshold: 1,
      implementationPauseMode: "auto",
    });
    expect(
      store.events.some((event) => event.type === "project.upserted"),
    ).toBe(true);
  });

  test("exposes persisted queues and regime in status and the queues endpoint", async () => {
    const store = new QueueStore();
    store.queues.push(
      queueRecord({
        projectId: "other",
        task: "implement",
        status: "queued",
        count: 1,
      }),
    );
    store.regimes.push(
      queueRegime({
        projectId: "other",
        regime: "open",
        implementationPaused: false,
        threshold: 2,
        reviewQueueLength: 0,
        reviewQueueByTask: {
          "automated-review": 0,
          rework: 0,
          "integration-validation": 0,
        },
        pausedTasks: [],
        reason: "review/integration queue 0 at or below threshold 2",
      }),
    );
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );

    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.queues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId: "fixture",
          task: "automated-review",
          status: "queued",
          count: 2,
        }),
      ]),
    );
    expect(status.body.queueRegimes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId: "fixture",
          regime: "paused",
          implementationPaused: true,
          threshold: 1,
          reviewQueueLength: 2,
          pausedTasks: ["implement", "ratchet"],
        }),
      ]),
    );
    expect(store.syncCalls.at(-1)).toBeUndefined();

    const filtered = await request(
      handler,
      "GET",
      "/api/queues?projectId=fixture",
    );
    expect(filtered.status).toBe(200);
    expect(filtered.body.queues).toEqual([
      expect.objectContaining({ projectId: "fixture", count: 2 }),
    ]);
    expect(filtered.body.regimes).toEqual([
      expect.objectContaining({
        projectId: "fixture",
        regime: "paused",
        implementationPaused: true,
      }),
    ]);
    expect(store.syncCalls.at(-1)).toBe("fixture");

    const all = await request(handler, "GET", "/api/queues");
    expect(all.status).toBe(200);
    expect(all.body.queues.length).toBe(2);
    expect(all.body.regimes.length).toBe(2);
    expect(store.syncCalls.at(-1)).toBeUndefined();
  });
});
