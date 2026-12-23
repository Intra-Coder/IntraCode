import { describe, expect, test } from "bun:test";
import {
  CLASSIFICATION_DIMENSIONS,
  type CapacityReservation,
  type RunnerOffer,
  type TicketClassification,
} from "@software-factory/core";
import type { FactoryStore, RunRecord } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const now = "2026-12-18T16:00:00.000Z";

interface CreateRunInput {
  projectId: string;
  task: RunRecord["task"];
  ticketRef: string;
  prompt: string;
  priority?: number;
  requirements: RunRecord["requirements"];
  modelTier?: RunRecord["modelTier"];
  sliceId?: string | null;
  classification?: TicketClassification;
}

class ClassificationStore {
  runs = new Map<string, RunRecord>();
  events = new Map<
    string,
    Array<{ type: string; data: Record<string, unknown> }>
  >();
  createInputs: CreateRunInput[] = [];

  async createRun(input: CreateRunInput): Promise<RunRecord> {
    this.createInputs.push(structuredClone(input));
    const id = `00000000-0000-4000-8000-${String(this.runs.size + 1).padStart(12, "0")}`;
    const run: RunRecord = {
      id,
      projectId: input.projectId,
      task: input.task,
      ticketRef: input.ticketRef,
      prompt: input.prompt,
      status: "queued",
      priority: input.priority ?? 50,
      requirements: input.requirements,
      modelTier: input.modelTier ?? "standard",
      assignedRunner: null,
      result: null,
      error: null,
      selection: null,
      triggerId: null,
      issueNumber: null,
      issueId: null,
      issueRepository: null,
      issueAuthor: null,
      sliceId: input.sliceId ?? null,
      progressSeq: 0,
      fencingToken: 1,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      previousRunId: null,
      lineageKind: null,
      classification: input.classification ?? null,
    };
    this.runs.set(id, run);
    this.events.set(id, [
      {
        type: "run.created",
        data: {
          task: input.task,
          ticketRef: input.ticketRef,
          requirements: input.requirements,
          modelTier: run.modelTier,
          ...(input.classification
            ? { classification: input.classification }
            : {}),
        },
      },
    ]);
    return structuredClone(run);
  }

  async getRun(id: string) {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }

  async listRuns() {
    return [...this.runs.values()].map((run) => structuredClone(run));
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

  async getEvents(runId: string) {
    return this.events.get(runId) ?? [];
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
      runsByStatus: { queued: this.runs.size },
      capacityReservations: [],
      recentRuns: await this.listRuns(),
      offers: [],
      failureMetrics: {
        total: 0,
        environmentFailures: 0,
        functionalRegressions: 0,
        byCategory: {},
      },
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

const riskyTicket = {
  projectId: "fixture",
  task: "implement",
  ticketRef: "TICKET-59",
  prompt:
    "Migração de permissão de autorização\n\nAjustar contrato concorrente e validar banco",
  requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
};

describe("orchestrator deterministic ticket classification API", () => {
  test("classifies the ticket on creation and uses the deterministic tier recommendation", async () => {
    const store = new ClassificationStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );

    const created = await request(handler, "POST", "/api/runs", riskyTicket);
    expect(created.status).toBe(201);
    const classification = created.body.classification as TicketClassification;
    expect(classification).toBeDefined();
    expect(Object.keys(classification.dimensions).sort()).toEqual(
      [...CLASSIFICATION_DIMENSIONS].sort(),
    );
    expect(classification.recommendedModelTier).toBe("premium");
    expect(classification.recommendedEffort).toBe("high");
    expect(classification.recommendation.source).toBe("deterministic");
    expect(created.body.modelTier).toBe("premium");
    expect(created.body.modelTier).toBe(classification.recommendedModelTier);
    expect(store.createInputs).toHaveLength(1);
    expect(store.createInputs[0]!.classification).toEqual(classification);
    expect(store.createInputs[0]!.modelTier).toBe("premium");

    const detail = await request(
      handler,
      "GET",
      `/api/runs/${created.body.id}`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body.classification).toEqual(classification);
    expect(detail.body.run.classification).toEqual(classification);
    expect(detail.body.classification.dimensions.risk.level).toBe("high");
    expect(
      detail.body.classification.dimensions.risk.reasons.join(" "),
    ).toMatch(/Risco alto/);
    expect(detail.body.classification.dimensions.risk.reasons.join(" ")).not.toContain(
      "TICKET-59",
    );

    const list = await request(handler, "GET", "/api/runs");
    expect(list.status).toBe(200);
    expect(list.body[0].classification).toEqual(classification);

    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    expect(status.body.recentRuns[0].classification).toEqual(classification);
  });

  test("keeps an explicit model tier override while still recording the classification", async () => {
    const store = new ClassificationStore();
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const created = await request(handler, "POST", "/api/runs", {
      ...riskyTicket,
      modelTier: "economy",
    });
    expect(created.status).toBe(201);
    expect(created.body.modelTier).toBe("economy");
    expect(created.body.classification.recommendedModelTier).toBe("premium");
    expect(store.createInputs[0]!.modelTier).toBe("economy");
    expect(store.createInputs[0]!.classification?.recommendedEffort).toBe(
      "high",
    );
  });
});
