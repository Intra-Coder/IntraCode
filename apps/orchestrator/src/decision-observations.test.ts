import { describe, expect, test } from "bun:test";
import {
  DecisionModelAdapterError,
  buildDecisionModelDefinition,
  createFixtureDecisionModelAdapter,
  planDecisionDefinitionVersion,
  type DecisionModelAdapter,
  type DecisionModelDefinition,
  type DecisionModelFailureReason,
  type DecisionModelOutputRejectionReason,
  type DecisionObservationConfig,
  type DecisionObservationRecord,
} from "@software-factory/core";
import {
  StoreError,
  type DecisionDefinitionRecord,
  type FactoryStore,
  type ProjectRecord,
  type RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const definitionPayload = {
  id: "effort-selection",
  title: "Escolha de esforço",
  description: "Define o esforço recomendado para um Run.",
  question: "Qual esforço é adequado para este ticket?",
  alternatives: [
    { id: "low", label: "Baixo", description: "Tarefa simples." },
    { id: "medium", label: "Médio" },
    { id: "high", label: "Alto" },
  ],
  thresholds: [
    {
      id: "min-confidence",
      metric: "confidence",
      operator: ">=",
      value: 0.6,
    },
  ],
};

function toModel(record: DecisionDefinitionRecord): DecisionModelDefinition {
  return {
    id: record.definitionId,
    version: record.version,
    hash: record.hash,
    title: record.title,
    description: record.description,
    question: record.question,
    alternatives: record.alternatives,
    thresholds: record.thresholds,
  };
}

class MemoryDecisionObservationStore {
  definitions: DecisionDefinitionRecord[] = [];
  projects = new Map<string, ProjectRecord>();
  runs = new Map<string, RunRecord>();
  observations = new Map<string, DecisionObservationRecord>();
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  private keys = new Set<string>();
  private counter = 0;

  seedProject(project: Partial<ProjectRecord> & { id: string }): ProjectRecord {
    const record: ProjectRecord = {
      id: project.id,
      name: project.name ?? project.id,
      repoPath: project.repoPath ?? "/tmp/repo",
      gitRemote: project.gitRemote ?? "local",
      baseBranch: project.baseBranch ?? "dev",
      policy: project.policy ?? { autonomy: 1, allowedModels: ["model#low"] },
      github: project.github ?? {},
      decisionObservation: project.decisionObservation ?? null,
      createdAt: "2026-12-18T00:00:00.000Z",
    };
    this.projects.set(record.id, record);
    return record;
  }

  async upsertProject(project: {
    id: string;
    name: string;
    repoPath: string;
    gitRemote: string;
    baseBranch: string;
    policy?: Record<string, unknown>;
    github?: Record<string, unknown>;
  }): Promise<ProjectRecord> {
    return structuredClone(
      this.seedProject({
        ...project,
        policy: project.policy ?? {},
        github: project.github ?? {},
      }),
    );
  }

  async getProject(id: string): Promise<ProjectRecord | null> {
    const project = this.projects.get(id);
    return project ? structuredClone(project) : null;
  }

  async listProjects(): Promise<ProjectRecord[]> {
    return [...this.projects.values()].map((project) =>
      structuredClone(project),
    );
  }

  async setProjectDecisionObservation(
    projectId: string,
    config: DecisionObservationConfig,
  ): Promise<ProjectRecord | null> {
    const project = this.projects.get(projectId);
    if (!project) return null;
    project.decisionObservation = { ...config };
    return structuredClone(project);
  }

  async clearProjectDecisionObservation(
    projectId: string,
  ): Promise<ProjectRecord | null> {
    const project = this.projects.get(projectId);
    if (!project) return null;
    project.decisionObservation = null;
    return structuredClone(project);
  }

  async createDecisionDefinition(input: {
    content: Parameters<typeof planDecisionDefinitionVersion>[0]["content"];
    requestedVersion?: number | null;
  }): Promise<{ definition: DecisionDefinitionRecord; created: boolean }> {
    const existing = this.definitions
      .filter((entry) => entry.definitionId === input.content.id)
      .map(toModel);
    const plan = planDecisionDefinitionVersion({
      content: input.content,
      existing,
      requestedVersion: input.requestedVersion ?? null,
    });
    if (!plan.ok) {
      throw new StoreError(
        plan.reason === "invalid-version"
          ? "decision-definition-invalid"
          : "decision-definition-conflict",
        plan.error,
      );
    }
    const existingRecord = this.definitions.find(
      (entry) =>
        entry.definitionId === plan.definition.id &&
        entry.version === plan.definition.version,
    );
    if (plan.action === "existing" && existingRecord) {
      return { definition: structuredClone(existingRecord), created: false };
    }
    this.counter += 1;
    const record: DecisionDefinitionRecord = {
      definitionId: plan.definition.id,
      version: plan.definition.version,
      hash: plan.definition.hash,
      title: plan.definition.title,
      description: plan.definition.description,
      question: plan.definition.question,
      alternatives: plan.definition.alternatives,
      thresholds: plan.definition.thresholds,
      usedAt: null,
      createdAt: `2026-12-18T00:00:0${this.counter}.000Z`,
    };
    this.definitions.push(record);
    return { definition: structuredClone(record), created: true };
  }

  async getDecisionDefinition(
    definitionId: string,
    version?: number,
  ): Promise<DecisionDefinitionRecord | null> {
    const matches = this.definitions
      .filter(
        (entry) =>
          entry.definitionId === definitionId &&
          (version === undefined || entry.version === version),
      )
      .sort((left, right) => right.version - left.version);
    return matches[0] ? structuredClone(matches[0]) : null;
  }

  async listDecisionDefinitions(
    options: {
      definitionId?: string;
      latest?: boolean;
      limit?: number;
    } = {},
  ): Promise<DecisionDefinitionRecord[]> {
    return this.definitions
      .filter(
        (entry) =>
          !options.definitionId || entry.definitionId === options.definitionId,
      )
      .map((entry) => structuredClone(entry));
  }

  async markDecisionDefinitionUsed(
    definitionId: string,
    version: number,
  ): Promise<DecisionDefinitionRecord | null> {
    const record = this.definitions.find(
      (entry) =>
        entry.definitionId === definitionId && entry.version === version,
    );
    if (!record) return null;
    if (!record.usedAt) record.usedAt = "2026-12-18T00:00:09.000Z";
    return structuredClone(record);
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<void> {
    if (idempotencyKey) {
      if (this.keys.has(idempotencyKey)) return;
      this.keys.add(idempotencyKey);
    }
    this.events.push({
      runId,
      type,
      data,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  async listEvents() {
    return structuredClone(this.events);
  }

  async getEvents(runId?: string) {
    return structuredClone(
      this.events.filter((event) => !runId || event.runId === runId),
    );
  }

  async createRun(input: {
    projectId: string;
    task: RunRecord["task"];
    ticketRef: string;
    prompt: string;
    priority?: number;
    requirements: RunRecord["requirements"];
    modelTier?: RunRecord["modelTier"];
    sliceId?: string | null;
    classification?: RunRecord["classification"];
  }): Promise<RunRecord> {
    const project = this.projects.get(input.projectId);
    if (!project) throw new StoreError("project-not-found", "project not found");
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
      classification: input.classification ?? null,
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
      createdAt: "2026-12-18T15:00:00.000Z",
      startedAt: null,
      finishedAt: null,
      previousRunId: null,
      lineageKind: null,
      projectSnapshot: {
        name: project.name,
        baseBranch: project.baseBranch,
        policy: structuredClone(project.policy),
      },
    };
    this.runs.set(id, run);
    await this.addEvent(id, "run.created", {
      task: input.task,
      ticketRef: input.ticketRef,
      requirements: input.requirements,
      modelTier: run.modelTier,
      classification: run.classification ?? null,
    });
    return structuredClone(run);
  }

  async getRun(id: string): Promise<RunRecord | null> {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }

  async listRuns(): Promise<RunRecord[]> {
    return [...this.runs.values()].map((run) => structuredClone(run));
  }

  async createDecisionObservation(input: {
    runId: string;
    projectId: string;
    definitionId: string;
    definitionVersion: number;
    definitionHash: string;
    model: DecisionObservationRecord["model"];
    input: DecisionObservationRecord["input"];
    inputChecksum: string;
    policy: DecisionObservationRecord["policy"];
    alternatives: DecisionObservationRecord["alternatives"];
    effectiveChoice: DecisionObservationRecord["effectiveChoice"];
  }): Promise<{ record: DecisionObservationRecord; created: boolean }> {
    const existing = this.observations.get(input.runId);
    if (existing) return { record: structuredClone(existing), created: false };
    this.counter += 1;
    const record: DecisionObservationRecord = {
      id: `10000000-0000-4000-8000-${String(this.counter).padStart(12, "0")}`,
      runId: input.runId,
      projectId: input.projectId,
      status: "pending",
      mode: "observation",
      definitionId: input.definitionId,
      definitionVersion: input.definitionVersion,
      definitionHash: input.definitionHash,
      model: input.model,
      input: input.input,
      inputChecksum: input.inputChecksum,
      policy: input.policy,
      alternatives: input.alternatives,
      recommendation: null,
      failure: null,
      effectiveChoice: input.effectiveChoice,
      outcome: null,
      cleanup: null,
      agreement: null,
      latencyMs: null,
      cost: null,
      createdAt: "2026-12-18T15:00:00.000Z",
      evaluatedAt: null,
      updatedAt: "2026-12-18T15:00:00.000Z",
    };
    this.observations.set(input.runId, record);
    return { record: structuredClone(record), created: true };
  }

  async getDecisionObservation(runId: string) {
    const record = this.observations.get(runId);
    return record ? structuredClone(record) : null;
  }

  async listDecisionObservations(
    options: {
      projectId?: string;
      runId?: string;
      definitionId?: string;
      modelId?: string;
      status?: string;
      limit?: number;
    } = {},
  ) {
    const records = [...this.observations.values()]
      .filter(
        (record) =>
          (!options.projectId || record.projectId === options.projectId) &&
          (!options.runId || record.runId === options.runId) &&
          (!options.definitionId ||
            record.definitionId === options.definitionId) &&
          (!options.modelId || record.model?.id === options.modelId) &&
          (!options.status || record.status === options.status),
      )
      .map((record) => structuredClone(record));
    return records.slice(0, options.limit ?? 500);
  }

  async recordDecisionObservationEvaluation(
    runId: string,
    input: {
      status: "recommended" | "fallback";
      model: DecisionObservationRecord["model"];
      recommendation: DecisionObservationRecord["recommendation"];
      failure: DecisionObservationRecord["failure"];
      latencyMs: number | null;
      cost: DecisionObservationRecord["cost"];
    },
  ) {
    const record = this.observations.get(runId);
    if (!record || record.status !== "pending") return null;
    record.status = input.status;
    record.model = input.model;
    record.recommendation = input.recommendation;
    record.failure = input.failure;
    record.latencyMs = input.latencyMs;
    record.cost = input.cost;
    record.evaluatedAt = "2026-12-18T15:00:01.000Z";
    record.updatedAt = "2026-12-18T15:00:01.000Z";
    return structuredClone(record);
  }

  async recordDecisionObservationOutcome(
    runId: string,
    input: {
      effectiveChoice: DecisionObservationRecord["effectiveChoice"];
      outcome: DecisionObservationRecord["outcome"];
      cleanup: DecisionObservationRecord["cleanup"];
      agreement: DecisionObservationRecord["agreement"];
    },
  ) {
    const record = this.observations.get(runId);
    if (!record) return null;
    record.effectiveChoice = input.effectiveChoice;
    record.outcome = input.outcome;
    record.cleanup = input.cleanup;
    record.agreement = input.agreement;
    record.updatedAt = "2026-12-18T15:00:02.000Z";
    return structuredClone(record);
  }

  async recordDecisionObservationAgreement(
    runId: string,
    agreement: DecisionObservationRecord["agreement"],
  ) {
    const record = this.observations.get(runId);
    if (!record) return null;
    record.agreement = agreement;
    record.updatedAt = "2026-12-18T15:00:02.000Z";
    return structuredClone(record);
  }
}

function asStore(store: MemoryDecisionObservationStore): FactoryStore {
  return store as unknown as FactoryStore;
}

const handler = (store: MemoryDecisionObservationStore) =>
  createOrchestratorFetch(asStore(store), {});

async function request(
  fetcher: (request: Request) => Promise<Response>,
  method: "GET" | "POST" | "DELETE",
  pathname: string,
  body?: unknown,
): Promise<{ status: number; body: any; text: string }> {
  const response = await fetcher(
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
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    text,
  };
}

async function setup() {
  const store = new MemoryDecisionObservationStore();
  store.seedProject({ id: "project-1" });
  const fetcher = handler(store);
  const created = await request(fetcher, "POST", "/api/decision-definitions", definitionPayload);
  expect(created.status).toBe(201);
  return { store, fetcher, definition: created.body };
}

describe("orchestrator decision observation configuration API", () => {
  test("configures, shows and disables a definition version in observation per project", async () => {
    const { store, fetcher, definition } = await setup();
    const configured = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    expect(configured.status).toBe(200);
    expect(configured.body).toEqual({
      projectId: "project-1",
      enabled: true,
      config: { definitionId: "effort-selection", definitionVersion: 1 },
      definition: {
        definitionId: "effort-selection",
        version: 1,
        hash: definition.hash,
      },
    });
    expect(store.projects.get("project-1")?.decisionObservation).toEqual({
      definitionId: "effort-selection",
      definitionVersion: 1,
    });
    expect(
      store.events.filter(
        (event) => event.type === "decision-observation.configured",
      ),
    ).toEqual([
      {
        runId: null,
        type: "decision-observation.configured",
        data: {
          projectId: "project-1",
          mode: "observation",
          definitionId: "effort-selection",
          definitionVersion: 1,
          definitionHash: definition.hash,
        },
        idempotencyKey:
          "decision-observation:project-1:effort-selection:1:configured",
      },
    ]);

    const shown = await request(
      fetcher,
      "GET",
      "/api/projects/project-1/decision-observation",
    );
    expect(shown.status).toBe(200);
    expect(shown.body).toEqual(configured.body);

    const disabled = await request(
      fetcher,
      "DELETE",
      "/api/projects/project-1/decision-observation",
    );
    expect(disabled.status).toBe(200);
    expect(disabled.body).toEqual({
      projectId: "project-1",
      enabled: false,
      config: null,
    });
    expect(store.projects.get("project-1")?.decisionObservation).toBeNull();
    expect(
      store.events.filter(
        (event) => event.type === "decision-observation.disabled",
      ),
    ).toHaveLength(1);

    const afterDisable = await request(
      fetcher,
      "GET",
      "/api/projects/project-1/decision-observation",
    );
    expect(afterDisable.body).toEqual({
      projectId: "project-1",
      enabled: false,
      config: null,
    });
  });

  test("rejects invalid, missing or secret-bearing observation configurations without side effects", async () => {
    const { store, fetcher } = await setup();
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    for (const body of [
      {},
      { definitionId: "effort-selection", definitionVersion: 0 },
      { definitionId: "bad id", definitionVersion: 1 },
      { definitionId: "effort-selection", definitionVersion: 1, extra: secret },
    ]) {
      const response = await request(
        fetcher,
        "POST",
        "/api/projects/project-1/decision-observation",
        body,
      );
      expect(response.status).toBe(400);
      expect(response.text).not.toContain(secret);
      expect(response.body.errors?.length ?? 0).toBeGreaterThan(0);
    }
    expect(store.projects.get("project-1")?.decisionObservation).toBeNull();

    const missingDefinition = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "unknown-definition", definitionVersion: 1 },
    );
    expect(missingDefinition.status).toBe(404);

    const missingVersion = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 9 },
    );
    expect(missingVersion.status).toBe(404);

    const policyKey = await request(fetcher, "POST", "/api/projects", {
      id: "project-2",
      name: "Projeto 2",
      repoPath: "/tmp/repo",
      gitRemote: "local",
      policy: {
        autonomy: 1,
        allowedModels: ["model#low"],
        decisionObservation: {
          definitionId: "effort-selection",
          definitionVersion: 1,
        },
      },
    });
    expect(policyKey.status).toBe(400);
    expect(policyKey.body.error).toContain(
      "/api/projects/:id/decision-observation",
    );
    expect(store.projects.has("project-2")).toBe(false);

    const missingProject = await request(
      fetcher,
      "POST",
      "/api/projects/unknown/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    expect(missingProject.status).toBe(404);
    expect(
      (
        await request(
          fetcher,
          "GET",
          "/api/projects/unknown/decision-observation",
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          fetcher,
          "DELETE",
          "/api/projects/unknown/decision-observation",
        )
      ).status,
    ).toBe(404);

    const definition = store.definitions[0]!;
    expect(definition.hash).toBe(
      buildDecisionModelDefinition(
        {
          id: definitionPayload.id,
          title: definitionPayload.title,
          description: definitionPayload.description,
          question: definitionPayload.question,
          alternatives: definitionPayload.alternatives,
          thresholds: definitionPayload.thresholds,
        },
        1,
      ).hash,
    );
  });
});

async function waitForObservation(
  store: MemoryDecisionObservationStore,
  runId: string,
  predicate: (record: DecisionObservationRecord) => boolean = () => true,
): Promise<DecisionObservationRecord> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const record = store.observations.get(runId);
    if (record && predicate(record)) return structuredClone(record);
    await Bun.sleep(5);
  }
  throw new Error(`observation for run ${runId} did not settle`);
}

describe("orchestrator decision observation mode API", () => {
  test("records a fixture recommendation in parallel without changing the deterministic Run", async () => {
    const { store, fetcher, definition } = await setup();
    const secret = "fixture-sensitive-value-abcdefghijklmnopqrstuvwxyz";
    const configured = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    expect(configured.status).toBe(200);
    const adapter = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "2.0.0" },
      cost: { amount: 0.02, currency: "USD" },
      select: () => ({
        recommendedAlternative: "high",
        confidence: 0.9,
        justification: "Recomendação de fixture.",
      }),
    });
    const observationFetcher = createOrchestratorFetch(
      asStore(store),
      { FACTORY_GITHUB_TOKEN: secret },
      { decisionModelAdapter: adapter },
    );
    const created = await request(
      observationFetcher,
      "POST",
      "/api/runs",
      {
        projectId: "project-1",
        task: "explore",
        ticketRef: "TICKET-62",
        prompt: `Corrigir texto do README\n\nAjuste simples com ${secret}`,
        requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
      },
    );
    expect(created.status).toBe(201);
    expect(created.body.modelTier).toBe("economy");
    expect(created.body.classification.recommendedEffort).toBe("low");
    const record = await waitForObservation(
      store,
      created.body.id,
      (entry) => entry.status === "recommended",
    );
    expect(record.status).toBe("recommended");
    expect(record.recommendation).toMatchObject({
      recommendedAlternative: "high",
      alternativeLabel: "Alto",
      confidence: 0.9,
      justification: "Recomendação de fixture.",
      advisoryOnly: true,
      authorizesEffect: false,
    });

    const detail = await request(
      observationFetcher,
      "GET",
      `/api/runs/${created.body.id}/decision-observation`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      runId: created.body.id,
      projectId: "project-1",
      status: "recommended",
      mode: "observation",
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: definition.hash,
      model: { id: "fixture-model", version: "2.0.0" },
      recommendation: {
        definitionId: "effort-selection",
        definitionVersion: 1,
        definitionHash: definition.hash,
        model: { id: "fixture-model", version: "2.0.0" },
        recommendedAlternative: "high",
        alternativeLabel: "Alto",
        confidence: 0.9,
        justification: "Recomendação de fixture.",
        advisoryOnly: true,
        authorizesEffect: false,
      },
      failure: null,
      outcome: null,
      cleanup: null,
      agreement: null,
      cost: { amount: 0.02, currency: "USD" },
      policy: {
        mode: "observation",
        observationOnly: true,
        authorizesEffect: false,
        influencesSelection: false,
        definitionId: "effort-selection",
        definitionVersion: 1,
        definitionHash: definition.hash,
        autonomy: 1,
        allowedModels: ["model#low"],
        maxAttempts: null,
      },
      effectiveChoice: {
        source: "deterministic",
        modelTier: "economy",
        effort: "low",
        selection: null,
      },
    });
    expect(detail.body.alternatives).toEqual([
      { id: "low", label: "Baixo", description: "Tarefa simples." },
      { id: "medium", label: "Médio", description: null },
      { id: "high", label: "Alto", description: null },
    ]);
    expect(detail.body.input).toMatchObject({
      version: 1,
      kind: "decision-input",
      ticket: { ref: "TICKET-62", title: "TICKET-62" },
      run: {
        id: created.body.id,
        task: "explore",
        status: "queued",
        modelTier: "economy",
      },
      project: { id: "project-1", name: "project-1", baseBranch: "dev" },
    });
    expect(detail.body.input.ticket.body).toContain("[redacted]");
    expect(detail.body.inputChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(detail.body.latencyMs).toBeGreaterThanOrEqual(0);
    expect(detail.body.createdAt).toBeString();
    expect(detail.body.evaluatedAt).toBeString();
    expect(detail.text).not.toContain(secret);
    expect(JSON.stringify(store.observations)).not.toContain(secret);

    // The deterministic Run stays untouched by the conflicting recommendation.
    const storedRun = store.runs.get(created.body.id)!;
    expect(storedRun.modelTier).toBe("economy");
    expect(storedRun.classification?.recommendedEffort).toBe("low");
    expect(store.definitions[0]?.usedAt).not.toBeNull();

    const list = await request(
      observationFetcher,
      "GET",
      `/api/decision-observations?runId=${created.body.id}`,
    );
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].id).toBe(detail.body.id);

    const filtered = await request(
      observationFetcher,
      "GET",
      "/api/decision-observations?projectId=project-1&definitionId=effort-selection&modelId=fixture-model",
    );
    expect(filtered.body).toHaveLength(1);
    const empty = await request(
      observationFetcher,
      "GET",
      "/api/decision-observations?projectId=unknown",
    );
    expect(empty.body).toEqual([]);

    const metrics = await request(
      observationFetcher,
      "GET",
      "/api/decision-observations/metrics?projectId=project-1",
    );
    expect(metrics.status).toBe(200);
    expect(metrics.body).toMatchObject({
      total: 1,
      pending: 0,
      recommended: 1,
      fallback: 0,
      failures: { total: 0, byReason: {} },
      agreement: { comparable: 0, agreed: 0, disagreed: 0, rate: null },
      latency: { samples: 1 },
      cost: { reported: 1, totalByCurrency: { USD: 0.02 } },
    });
    expect(metrics.body.latency.averageMs).toBeGreaterThanOrEqual(0);
    expect(metrics.body.byModel["fixture-model@2.0.0"]).toMatchObject({
      total: 1,
      recommended: 1,
      fallback: 0,
    });

    const recordedEvents = store.events.filter(
      (event) =>
        event.runId === created.body.id &&
        event.type.startsWith("decision-observation."),
    );
    expect(recordedEvents.map((event) => event.type)).toEqual([
      "decision-observation.recorded",
      "decision-observation.recommended",
    ]);
    const recordedEvent = recordedEvents[0]!;
    expect(recordedEvent).toMatchObject({
      runId: created.body.id,
      type: "decision-observation.recorded",
      data: {
        observationId: detail.body.id,
        runId: created.body.id,
        projectId: "project-1",
        mode: "observation",
        definitionId: "effort-selection",
        definitionVersion: 1,
        definitionHash: definition.hash,
        model: { id: "fixture-model", version: "2.0.0" },
        inputChecksum: detail.body.inputChecksum,
        status: "pending",
      },
    });
    const recommendedEvent = recordedEvents[1]!;
    expect(recommendedEvent.data).toMatchObject({
      observationId: detail.body.id,
      runId: created.body.id,
      recommendedAlternative: "high",
      alternativeLabel: "Alto",
      confidence: 0.9,
      advisoryOnly: true,
      authorizesEffect: false,
      latencyMs: detail.body.latencyMs,
      cost: { amount: 0.02, currency: "USD" },
    });
    expect(JSON.stringify(recordedEvents)).not.toContain(secret);
    expect(JSON.stringify(recordedEvents)).not.toContain(
      "Recomendação de fixture.",
    );
  });

  test("keeps operating deterministically without a configured decision model adapter", async () => {
    const { store, fetcher, definition } = await setup();
    await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    const created = await request(fetcher, "POST", "/api/runs", {
      projectId: "project-1",
      task: "explore",
      ticketRef: "TICKET-SEM-IA",
      prompt: "Corrigir texto do README",
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    expect(created.status).toBe(201);
    expect(created.body.modelTier).toBe("economy");
    expect(created.body.classification.recommendedEffort).toBe("low");
    const record = await waitForObservation(
      store,
      created.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(record).toMatchObject({
      status: "fallback",
      mode: "observation",
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: definition.hash,
      model: null,
      recommendation: null,
      failure: {
        reason: "unavailable",
        retryable: true,
        status: null,
        message: "decision model adapter is not configured",
        outputReasons: [],
      },
      cost: null,
      outcome: null,
      cleanup: null,
      agreement: null,
    });
    expect(record.latencyMs).toBeGreaterThanOrEqual(0);
    const fallbackEvent = store.events.find(
      (event) =>
        event.runId === created.body.id &&
        event.type === "decision-observation.fallback",
    );
    expect(fallbackEvent?.data).toMatchObject({
      failure: {
        reason: "unavailable",
        message: "decision model adapter is not configured",
      },
    });
    expect(fallbackEvent?.data.recommendedAlternative).toBeUndefined();
    const storedRun = store.runs.get(created.body.id)!;
    expect(storedRun.modelTier).toBe("economy");
    expect(storedRun.status).toBe("queued");
    const metrics = await request(
      fetcher,
      "GET",
      "/api/decision-observations/metrics?projectId=project-1",
    );
    expect(metrics.body).toMatchObject({
      total: 1,
      recommended: 0,
      fallback: 1,
      failures: { total: 1, byReason: { unavailable: 1 } },
    });
  });

  test("degrades timeout, unavailable, api-error and invalid responses to deterministic rules with recorded reasons", async () => {
    const scenarios: Array<{
      name: string;
      adapter: DecisionModelAdapter;
      expectedReason: DecisionModelFailureReason;
      expectedOutputReasons?: DecisionModelOutputRejectionReason[];
    }> = [
      {
        name: "timeout",
        adapter: {
          model: { id: "fixture-model", version: "1.0.0" },
          async recommend() {
            throw new DecisionModelAdapterError({
              reason: "timeout",
              message: "decision model request timed out",
              retryable: true,
            });
          },
        },
        expectedReason: "timeout",
      },
      {
        name: "unavailable",
        adapter: {
          model: { id: "fixture-model", version: "1.0.0" },
          async recommend() {
            throw new DecisionModelAdapterError({
              reason: "unavailable",
              message: "decision model provider is unavailable",
              retryable: true,
              status: 503,
            });
          },
        },
        expectedReason: "unavailable",
      },
      {
        name: "api-error",
        adapter: {
          model: { id: "fixture-model", version: "1.0.0" },
          async recommend() {
            throw new DecisionModelAdapterError({
              reason: "api-error",
              message: "decision model API error (422)",
              status: 422,
            });
          },
        },
        expectedReason: "api-error",
      },
      {
        name: "invalid-response",
        adapter: createFixtureDecisionModelAdapter({
          model: { id: "fixture-model", version: "1.0.0" },
          select: () => ({
            recommendedAlternative: "not-in-definition",
            confidence: 0.5,
            justification: "Resposta inválida.",
          }),
        }),
        expectedReason: "invalid-response",
        expectedOutputReasons: ["unknown-alternative"],
      },
    ];
    for (const scenario of scenarios) {
      const { store, fetcher } = await setup();
      await request(
        fetcher,
        "POST",
        "/api/projects/project-1/decision-observation",
        { definitionId: "effort-selection", definitionVersion: 1 },
      );
      const observationFetcher = createOrchestratorFetch(
        asStore(store),
        {},
        { decisionModelAdapter: scenario.adapter },
      );
      const created = await request(observationFetcher, "POST", "/api/runs", {
        projectId: "project-1",
        task: "explore",
        ticketRef: `TICKET-${scenario.name.toUpperCase()}`,
        prompt: "Ajuste simples",
        requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
      });
      expect(created.status).toBe(201);
      expect(created.body.modelTier).toBe("economy");
      const record = await waitForObservation(
        store,
        created.body.id,
        (entry) => entry.status === "fallback",
      );
      expect(record.failure?.reason).toBe(scenario.expectedReason);
      expect(record.recommendation).toBeNull();
      expect(record.model).toEqual({
        id: "fixture-model",
        version: "1.0.0",
      });
      if (scenario.expectedOutputReasons) {
        for (const reason of scenario.expectedOutputReasons) {
          expect(record.failure?.outputReasons).toContain(reason);
        }
      }
      expect(record.effectiveChoice).toMatchObject({
        source: "deterministic",
        modelTier: "economy",
        effort: "low",
      });
      expect(
        store.events.some(
          (event) =>
            event.runId === created.body.id &&
            event.type === "decision-observation.fallback",
        ),
      ).toBe(true);
    }
  });

  test("redacts secrets and rejects private reasoning in degraded observations", async () => {
    const { store, fetcher, definition } = await setup();
    const secret = "fixture-sensitive-value-abcdefghijklmnopqrstuvwxyz";
    await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    const adapter: DecisionModelAdapter = {
      model: { id: "fixture-model", version: "1.0.0" },
      async recommend() {
        return {
          definitionId: "effort-selection",
          definitionVersion: 1,
          definitionHash: definition.hash,
          model: { id: "fixture-model", version: "1.0.0" },
          recommendedAlternative: "medium",
          confidence: 0.9,
          justification: "ok",
          reasoning: `cadeia privada token=${secret}`,
        };
      },
    };
    const observationFetcher = createOrchestratorFetch(
      asStore(store),
      { FACTORY_GITHUB_TOKEN: secret },
      { decisionModelAdapter: adapter },
    );
    const created = await request(observationFetcher, "POST", "/api/runs", {
      projectId: "project-1",
      task: "explore",
      ticketRef: "TICKET-PRIVATE",
      prompt: `Ajuste com ${secret}`,
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    const record = await waitForObservation(
      store,
      created.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(record.failure?.reason).toBe("invalid-response");
    expect(record.failure?.outputReasons).toContain("forbidden-content");
    expect(JSON.stringify(record)).not.toContain(secret);
    expect(JSON.stringify(record)).not.toContain("cadeia privada");
    expect(
      JSON.stringify(
        store.events.filter((event) => event.runId === created.body.id),
      ),
    ).not.toContain(secret);
    expect(
      JSON.stringify(
        store.events.filter((event) => event.runId === created.body.id),
      ),
    ).not.toContain("cadeia privada");

    const throwingStore = new MemoryDecisionObservationStore();
    throwingStore.seedProject({ id: "project-2" });
    const definitionResponse = await request(
      handler(throwingStore),
      "POST",
      "/api/decision-definitions",
      definitionPayload,
    );
    expect(definitionResponse.status).toBe(201);
    await request(
      handler(throwingStore),
      "POST",
      "/api/projects/project-2/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    const throwingAdapter: DecisionModelAdapter = {
      model: { id: "fixture-model", version: "1.0.0" },
      async recommend() {
        throw new DecisionModelAdapterError({
          reason: "api-error",
          message: `provider error token=${secret}`,
          status: 500,
        });
      },
    };
    const throwingFetcher = createOrchestratorFetch(
      asStore(throwingStore),
      { FACTORY_GITHUB_TOKEN: secret },
      { decisionModelAdapter: throwingAdapter },
    );
    const second = await request(throwingFetcher, "POST", "/api/runs", {
      projectId: "project-2",
      task: "explore",
      ticketRef: "TICKET-API-ERROR",
      prompt: `Ajuste com ${secret}`,
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    const secondRecord = await waitForObservation(
      throwingStore,
      second.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(secondRecord.failure?.reason).toBe("api-error");
    expect(secondRecord.failure?.message).not.toContain(secret);
    expect(JSON.stringify(secondRecord)).not.toContain(secret);
    expect(JSON.stringify(throwingStore.events)).not.toContain(secret);
  });

  test("settles outcome, cleanup, effective selection and agreement from real Run results", async () => {
    const { store, fetcher, definition } = await setup();
    await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    const highAdapter = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "1.0.0" },
      select: () => ({
        recommendedAlternative: "high",
        confidence: 0.8,
        justification: "Alto esforço.",
      }),
    });
    const highFetcher = createOrchestratorFetch(
      asStore(store),
      {},
      { decisionModelAdapter: highAdapter },
    );
    const simple = await request(highFetcher, "POST", "/api/runs", {
      projectId: "project-1",
      task: "explore",
      ticketRef: "TICKET-SIMPLE",
      prompt: "Corrigir texto do README",
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    const complex = await request(highFetcher, "POST", "/api/runs", {
      projectId: "project-1",
      task: "explore",
      ticketRef: "TICKET-MIGRATION",
      prompt: "Migração de permissão de autorização\n\nAjustar contrato concorrente e validar banco",
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    await waitForObservation(
      store,
      simple.body.id,
      (entry) => entry.status === "recommended",
    );
    await waitForObservation(
      store,
      complex.body.id,
      (entry) => entry.status === "recommended",
    );
    const markTerminal = (
      runId: string,
      result: Record<string, unknown>,
      status: RunRecord["status"] = "succeeded",
    ) => {
      const run = store.runs.get(runId)!;
      run.status = status;
      run.result = result;
      run.finishedAt = "2026-12-18T16:30:00.000Z";
      run.selection = {
        selectedRunnerId: "runner-1",
        selectedRunnerName: "Runner 1",
        selectedProfile: "local",
        selectedFitRank: 0,
        selectedHeadroom: 42,
      };
    };
    markTerminal(simple.body.id, {
      cleanup: {
        outcome: "completed",
        reasons: ["delivery persisted; owned resources cleared"],
        worktreeRemoved: true,
        resourcesRemoved: ["temp-dir:run"],
        resourcesPreserved: [],
        recoveryReferences: [],
      },
    });
    markTerminal(complex.body.id, {
      cleanup: {
        outcome: "completed",
        reasons: ["delivery persisted; owned resources cleared"],
        worktreeRemoved: true,
        resourcesRemoved: [],
        resourcesPreserved: [],
        recoveryReferences: [],
      },
    });

    const simpleDetail = await request(
      highFetcher,
      "GET",
      `/api/runs/${simple.body.id}/decision-observation`,
    );
    expect(simpleDetail.status).toBe(200);
    expect(simpleDetail.body).toMatchObject({
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: definition.hash,
      outcome: {
        status: "succeeded",
        successful: true,
        finishedAt: "2026-12-18T16:30:00.000Z",
        error: null,
        failure: null,
      },
      cleanup: {
        state: "cleaned",
        worktreeRemoved: true,
        reasons: ["delivery persisted; owned resources cleared"],
        resourcesRemoved: ["temp-dir:run"],
        resourcesPreserved: [],
        recoveryReferences: [],
      },
      effectiveChoice: {
        source: "deterministic",
        modelTier: "economy",
        effort: "low",
        selection: {
          runnerId: "runner-1",
          runnerName: "Runner 1",
          profile: "local",
          fitRank: 0,
          headroom: 42,
        },
      },
      agreement: {
        comparable: true,
        agreed: false,
        basis: "outcome-tier",
        recommendedAlternative: "high",
        actualAlternative: "low",
      },
    });
    const complexDetail = await request(
      highFetcher,
      "GET",
      `/api/runs/${complex.body.id}/decision-observation`,
    );
    expect(complexDetail.body.effectiveChoice).toMatchObject({
      modelTier: "premium",
      effort: "high",
    });
    expect(complexDetail.body.agreement).toMatchObject({
      comparable: true,
      agreed: true,
      basis: "outcome-tier",
      recommendedAlternative: "high",
      actualAlternative: "high",
    });
    const outcomeEvent = store.events.find(
      (event) =>
        event.runId === simple.body.id &&
        event.type === "decision-observation.outcome",
    );
    expect(outcomeEvent?.data).toMatchObject({
      outcome: { status: "succeeded", successful: true },
      cleanup: { state: "cleaned", worktreeRemoved: true },
      agreement: { comparable: true, agreed: false },
    });

    const metrics = await request(
      highFetcher,
      "GET",
      "/api/decision-observations/metrics?projectId=project-1",
    );
    expect(metrics.body).toMatchObject({
      total: 2,
      recommended: 2,
      fallback: 0,
      agreement: { comparable: 2, agreed: 1, disagreed: 1, rate: 0.5 },
      cost: { reported: 0, totalByCurrency: {} },
    });
    expect(metrics.body.byDefinition["effort-selection@1"]).toMatchObject({
      total: 2,
      agreementRate: 0.5,
    });
    const fallbackOnly = await request(
      highFetcher,
      "GET",
      "/api/decision-observations?status=fallback",
    );
    expect(fallbackOnly.body).toEqual([]);
    const invalidStatus = await request(
      highFetcher,
      "GET",
      "/api/decision-observations?status=weird",
    );
    expect(invalidStatus.status).toBe(400);
  });
});

class CleanupOrderMemoryStore extends MemoryDecisionObservationStore {
  override async getEvents(runId?: string) {
    const events = await super.getEvents(runId);
    return events
      .map((event, index) => ({
        ...event,
        id: `event-${index + 1}`,
        createdAt: `2026-12-18T15:00:${String(index + 1).padStart(2, "0")}.000Z`,
      }))
      .sort(
        (left, right) =>
          String(right.createdAt).localeCompare(String(left.createdAt)) ||
          String(right.id).localeCompare(String(left.id)),
      );
  }
}

describe("decision observation review fixes", () => {
  test("prefers the newest cleanup event when result.cleanup is absent", async () => {
    const store = new CleanupOrderMemoryStore();
    store.seedProject({ id: "project-1" });
    const fetcher = createOrchestratorFetch(asStore(store), {});
    const definition = await request(
      fetcher,
      "POST",
      "/api/decision-definitions",
      definitionPayload,
    );
    expect(definition.status).toBe(201);
    await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    const adapter = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "1.0.0" },
      select: () => ({
        recommendedAlternative: "high",
        confidence: 0.9,
        justification: "Recomendação de fixture.",
      }),
    });
    const observationFetcher = createOrchestratorFetch(
      asStore(store),
      {},
      { decisionModelAdapter: adapter },
    );
    const created = await request(observationFetcher, "POST", "/api/runs", {
      projectId: "project-1",
      task: "explore",
      ticketRef: "TICKET-CLEANUP-ORDER",
      prompt: "Ajuste simples",
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    await waitForObservation(
      store,
      created.body.id,
      (entry) => entry.status === "recommended",
    );
    await store.addEvent(created.body.id, "cleanup.blocked", {
      cleanup: {
        outcome: "deferred",
        allowed: false,
        worktreeRemoved: false,
        reasons: ["old cleanup blocked"],
      },
    });
    await store.addEvent(created.body.id, "cleanup.completed", {
      cleanup: {
        outcome: "completed",
        allowed: true,
        worktreeRemoved: true,
        reasons: ["new cleanup completed"],
        resourcesRemoved: ["temp-dir:latest"],
        resourcesPreserved: [],
        recoveryReferences: [],
      },
    });
    const run = store.runs.get(created.body.id)!;
    run.status = "succeeded";
    run.finishedAt = "2026-12-18T16:30:00.000Z";
    run.result = {};
    const detail = await request(
      observationFetcher,
      "GET",
      `/api/runs/${created.body.id}/decision-observation`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body.cleanup).toMatchObject({
      state: "cleaned",
      worktreeRemoved: true,
      reasons: ["new cleanup completed"],
      resourcesRemoved: ["temp-dir:latest"],
    });
  });

  test("times out a hanging observation adapter deterministically and records the reason", async () => {
    const { store, fetcher, definition } = await setup();
    await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    const slowAdapter: DecisionModelAdapter = {
      model: { id: "fixture-model", version: "1.0.0" },
      async recommend() {
        await Bun.sleep(200);
        return {
          definitionId: "effort-selection",
          definitionVersion: 1,
          definitionHash: definition.hash,
          model: { id: "fixture-model", version: "1.0.0" },
          recommendedAlternative: "high",
          confidence: 0.9,
          justification: "slow",
        };
      },
    };
    const observationFetcher = createOrchestratorFetch(
      asStore(store),
      { FACTORY_DECISION_MODEL_OBSERVATION_TIMEOUT_MS: "10" },
      { decisionModelAdapter: slowAdapter },
    );
    const startedAt = performance.now();
    const created = await request(observationFetcher, "POST", "/api/runs", {
      projectId: "project-1",
      task: "explore",
      ticketRef: "TICKET-OBSERVATION-TIMEOUT",
      prompt: "Ajuste simples",
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    expect(created.status).toBe(201);
    expect(performance.now() - startedAt).toBeLessThan(150);
    const record = await waitForObservation(
      store,
      created.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(record.failure?.reason).toBe("timeout");
    expect(record.recommendation).toBeNull();
    expect(record.effectiveChoice).toMatchObject({
      source: "deterministic",
      modelTier: "economy",
      effort: "low",
    });
  });

  test("reports the configured per-call cost in observation mode", async () => {
    const { store, fetcher } = await setup();
    await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    const observationFetcher = createOrchestratorFetch(
      asStore(store),
      {
        FACTORY_DECISION_MODEL_PROVIDER: "fixture",
        FACTORY_DECISION_MODEL_ID: "fixture-model",
        FACTORY_DECISION_MODEL_VERSION: "1.0.0",
        FACTORY_DECISION_MODEL_COST_PER_CALL_USD: "0.004",
      },
    );
    const created = await request(observationFetcher, "POST", "/api/runs", {
      projectId: "project-1",
      task: "explore",
      ticketRef: "TICKET-COST",
      prompt: "Ajuste simples",
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    const record = await waitForObservation(
      store,
      created.body.id,
      (entry) => entry.status === "recommended",
    );
    expect(record.cost).toEqual({ amount: 0.004, currency: "USD" });
  });

  test("observes a real HTTP adapter using configured cost and no synthesized identity", async () => {
    const { store, fetcher, definition } = await setup();
    await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    const stub = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return Response.json({
          output_text: JSON.stringify({
            definitionId: definition.definitionId,
            definitionVersion: definition.version,
            definitionHash: definition.hash,
            model: { id: "stub-model", version: "1.0.0" },
            recommendedAlternative: "high",
            confidence: 0.9,
            justification: "Resposta do stub.",
          }),
        });
      },
    });
    try {
      const observationFetcher = createOrchestratorFetch(
        asStore(store),
        {
          FACTORY_DECISION_MODEL_PROVIDER: "openai-decisions",
          FACTORY_DECISION_MODEL_ID: "stub-model",
          FACTORY_DECISION_MODEL_VERSION: "1.0.0",
          FACTORY_DECISION_MODEL_API_KEY: "stub-api-key-value",
          FACTORY_DECISION_MODEL_BASE_URL: `http://127.0.0.1:${stub.port}/v1`,
          FACTORY_DECISION_MODEL_COST_PER_CALL_USD: "0.006",
        },
      );
      const created = await request(observationFetcher, "POST", "/api/runs", {
        projectId: "project-1",
        task: "explore",
        ticketRef: "TICKET-HTTP-OBSERVATION",
        prompt: "Ajuste simples",
        requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
      });
      const record = await waitForObservation(
        store,
        created.body.id,
        (entry) => entry.status !== "pending",
      );
      expect(record.failure).toBeNull();
      expect(record.status).toBe("recommended");
      expect(record.model).toEqual({ id: "stub-model", version: "1.0.0" });
      expect(record.cost).toEqual({ amount: 0.006, currency: "USD" });
      expect(JSON.stringify(record)).not.toContain("stub-api-key-value");
    } finally {
      stub.stop(true);
    }
  });

  test("propagates knownSecrets options to observation runtime", async () => {
    const { store, fetcher, definition } = await setup();
    await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    const secret = "github_pat_11OBSERVATION_abcdefghijklmnopqrstuvwxyz";
    const adapter: DecisionModelAdapter = {
      model: { id: "fixture-model", version: "1.0.0" },
      async recommend() {
        return {
          definitionId: "effort-selection",
          definitionVersion: 1,
          definitionHash: definition.hash,
          model: { id: "fixture-model", version: "1.0.0" },
          recommendedAlternative: "high",
          confidence: 0.9,
          justification: `Justificativa com ${secret}`,
        };
      },
    };
    const observationFetcher = createOrchestratorFetch(
      asStore(store),
      {},
      { decisionModelAdapter: adapter, knownSecrets: [secret] },
    );
    const created = await request(observationFetcher, "POST", "/api/runs", {
      projectId: "project-1",
      task: "explore",
      ticketRef: "TICKET-KNOWN-SECRET",
      prompt: `Ajuste com ${secret}`,
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    const record = await waitForObservation(
      store,
      created.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(record.failure?.reason).toBe("invalid-response");
    expect(record.failure?.outputReasons).toContain("forbidden-content");
    expect(JSON.stringify(record)).not.toContain(secret);
    expect(record.input.ticket.body).toContain("[redacted]");
    expect(JSON.stringify(store.events)).not.toContain(secret);
  });
});
