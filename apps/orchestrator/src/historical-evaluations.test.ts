import { describe, expect, test } from "bun:test";
import {
  createFixtureDecisionModelAdapter,
  planDecisionDefinitionVersion,
  planHistoricalCaseSetVersion,
  type DecisionModelAdapter,
  type DecisionModelDefinition,
} from "@software-factory/core";
import {
  StoreError,
  type DecisionDefinitionRecord,
  type DecisionEvaluationRecord,
  type FactoryStore,
  type HistoricalCaseSetRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const runA = "11111111-1111-4111-8111-111111111111";
const runB = "22222222-2222-4222-8222-222222222222";
const runC = "33333333-3333-4333-8333-333333333333";
const runningRun = "44444444-4444-4444-8444-444444444444";
const promptSecret = "ghp_abcdefghijklmnopqrstuvwxyz123456";

const definitionPayload = {
  id: "expected-outcome",
  title: "Desfecho esperado",
  description: "Qual desfecho é esperado para este Run?",
  question: "Qual desfecho é esperado para este Run?",
  alternatives: [
    { id: "succeeded", label: "Sucesso" },
    { id: "failed", label: "Falha" },
    { id: "blocked", label: "Bloqueado" },
  ],
  thresholds: [
    { id: "min-confidence", metric: "confidence", operator: ">=", value: 0.6 },
  ],
};

function runRecord(overrides: Record<string, unknown>) {
  return {
    projectId: "exemplo",
    task: "implement",
    ticketRef: "exemplo#42",
    prompt: "Implementar login",
    status: "succeeded",
    priority: 70,
    requirements: { diskMb: 4096, memoryMb: 2048, cpuCores: 2 },
    modelTier: "premium",
    assignedRunner: null,
    result: {
      baseRef: "refs/remotes/origin/dev",
      baseCommit: "a".repeat(40),
    },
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
    createdAt: "2026-12-18T00:00:00.000Z",
    startedAt: "2026-12-18T00:00:01.000Z",
    finishedAt: "2026-12-18T00:00:02.000Z",
    previousRunId: null,
    lineageKind: null,
    projectSnapshot: {
      name: "Exemplo",
      baseBranch: "dev",
      policy: { autonomy: 2, allowedModels: ["m1#low"], maxAttempts: 3 },
    },
    baseSnapshot: { ref: "refs/remotes/origin/dev", commit: "a".repeat(40) },
    ...overrides,
  };
}

const runs = [
  runRecord({
    id: runA,
    prompt: `Implementar login\n\nDetalhe do ticket token=${promptSecret} e conversa`,
    result: {
      baseRef: "refs/remotes/origin/dev",
      baseCommit: "a".repeat(40),
      conversation: "conversa completa proibida",
      secrets: { token: promptSecret },
    },
  }),
  runRecord({
    id: runB,
    ticketRef: "exemplo#43",
    prompt: "Corrigir migração",
    status: "failed",
    modelTier: "standard",
    result: {
      reason: "texto de erro sensível",
      failure: {
        category: "environment",
        cause: "resource-pressure",
        functionalRegression: false,
        retryable: true,
        fallback: null,
        evidence: [
          { source: "capacity-stage", type: "stage", value: "pressure" },
        ],
        classifiedAt: "2026-12-18T00:00:00.000Z",
      },
    },
  }),
  runRecord({
    id: runC,
    ticketRef: "exemplo#44",
    prompt: "Aguardar capacidade",
    status: "blocked",
    modelTier: "economy",
    result: { reason: "capacity-reservation-expired" },
  }),
  runRecord({
    id: runningRun,
    ticketRef: "exemplo#45",
    prompt: "Em execução",
    status: "running",
    finishedAt: null,
  }),
];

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

class MemoryEvaluationStore {
  runs: Array<Record<string, any>> = structuredClone(runs);
  projects: Array<Record<string, any>> = [
    {
      id: "exemplo",
      name: "Exemplo",
      repoPath: "/tmp/exemplo",
      gitRemote: "origin",
      baseBranch: "dev",
      policy: { autonomy: 2, allowedModels: ["m1#low"], maxAttempts: 3 },
      github: {},
      createdAt: "2026-12-18T00:00:00.000Z",
    },
  ];
  definitions: DecisionDefinitionRecord[] = [];
  caseSets: HistoricalCaseSetRecord[] = [];
  evaluations: DecisionEvaluationRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  private keys = new Set<string>();
  private counter = 0;

  async getRun(id: string) {
    const run = this.runs.find((entry) => entry.id === id);
    return run ? structuredClone(run) : null;
  }

  async getProject(id: string) {
    const project = this.projects.find((entry) => entry.id === id);
    return project ? structuredClone(project) : null;
  }

  async createDecisionDefinition(input: {
    content: Parameters<typeof planDecisionDefinitionVersion>[0]["content"];
    requestedVersion?: number | null;
  }) {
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

  async listDecisionDefinitions(
    options: { definitionId?: string; latest?: boolean; limit?: number } = {},
  ) {
    const filtered = this.definitions
      .filter(
        (entry) =>
          !options.definitionId || entry.definitionId === options.definitionId,
      )
      .sort(
        (left, right) =>
          left.definitionId.localeCompare(right.definitionId) ||
          left.version - right.version,
      );
    return structuredClone(filtered.slice(0, options.limit ?? 500));
  }

  async getDecisionDefinition(definitionId: string, version?: number) {
    const matches = this.definitions
      .filter(
        (entry) =>
          entry.definitionId === definitionId &&
          (version === undefined || entry.version === version),
      )
      .sort((left, right) => right.version - left.version);
    return matches[0] ? structuredClone(matches[0]) : null;
  }

  async markDecisionDefinitionUsed(definitionId: string, version: number) {
    const record = this.definitions.find(
      (entry) =>
        entry.definitionId === definitionId && entry.version === version,
    );
    if (!record) return null;
    if (!record.usedAt) record.usedAt = "2026-12-18T00:00:09.000Z";
    return structuredClone(record);
  }

  async createHistoricalCaseSet(input: {
    content: Parameters<typeof planHistoricalCaseSetVersion>[0]["content"];
    requestedVersion?: number | null;
  }) {
    const existing = this.caseSets
      .filter((entry) => entry.setId === input.content.id)
      .map((entry) => ({
        id: entry.setId,
        version: entry.version,
        hash: entry.hash,
        title: entry.title,
        description: entry.description,
        cases: entry.cases,
      }));
    const plan = planHistoricalCaseSetVersion({
      content: input.content,
      existing,
      requestedVersion: input.requestedVersion ?? null,
    });
    if (!plan.ok) {
      throw new StoreError(
        plan.reason === "invalid-version"
          ? "historical-case-set-invalid"
          : "historical-case-set-conflict",
        plan.error,
      );
    }
    const existingRecord = this.caseSets.find(
      (entry) =>
        entry.setId === plan.caseSet.id &&
        entry.version === plan.caseSet.version,
    );
    if (plan.action === "existing" && existingRecord) {
      return { caseSet: structuredClone(existingRecord), created: false };
    }
    this.counter += 1;
    const record: HistoricalCaseSetRecord = {
      setId: plan.caseSet.id,
      version: plan.caseSet.version,
      hash: plan.caseSet.hash,
      title: plan.caseSet.title,
      description: plan.caseSet.description,
      cases: plan.caseSet.cases,
      createdAt: `2026-12-18T00:00:0${this.counter}.000Z`,
    };
    this.caseSets.push(record);
    return { caseSet: structuredClone(record), created: true };
  }

  async listHistoricalCaseSets(
    options: { setId?: string; latest?: boolean; limit?: number } = {},
  ) {
    const filtered = this.caseSets
      .filter((entry) => !options.setId || entry.setId === options.setId)
      .sort(
        (left, right) =>
          left.setId.localeCompare(right.setId) || left.version - right.version,
      );
    let result = filtered;
    if (options.latest) {
      const bySet = new Map<string, HistoricalCaseSetRecord>();
      for (const entry of filtered) {
        const current = bySet.get(entry.setId);
        if (!current || entry.version > current.version)
          bySet.set(entry.setId, entry);
      }
      result = [...bySet.values()].sort((left, right) =>
        left.setId.localeCompare(right.setId),
      );
    }
    return structuredClone(result.slice(0, options.limit ?? 500));
  }

  async getHistoricalCaseSet(setId: string, version?: number) {
    const matches = this.caseSets
      .filter(
        (entry) =>
          entry.setId === setId &&
          (version === undefined || entry.version === version),
      )
      .sort((left, right) => right.version - left.version);
    return matches[0] ? structuredClone(matches[0]) : null;
  }

  async createDecisionEvaluation(input: {
    definition: { id: string; version: number; hash: string };
    caseSet: { id: string; version: number; hash: string };
    model: { id: string; version: string };
    cases: DecisionEvaluationRecord["cases"];
    summary: DecisionEvaluationRecord["summary"];
  }) {
    this.counter += 1;
    const record: DecisionEvaluationRecord = {
      id: `evaluation-${this.counter}`,
      ...input,
      advisoryOnly: true,
      authorizesEffect: false,
      createdAt: `2026-12-18T00:00:0${this.counter}.000Z`,
    };
    this.evaluations.push(record);
    return structuredClone(record);
  }

  async getDecisionEvaluation(id: string) {
    const record = this.evaluations.find((entry) => entry.id === id);
    return record ? structuredClone(record) : null;
  }

  async listDecisionEvaluations(
    options: {
      caseSetId?: string;
      caseSetVersion?: number;
      definitionId?: string;
      definitionVersion?: number;
      modelId?: string;
      modelVersion?: string;
      limit?: number;
    } = {},
  ) {
    const filtered = this.evaluations
      .filter(
        (entry) =>
          (!options.caseSetId || entry.caseSet.id === options.caseSetId) &&
          (options.caseSetVersion === undefined ||
            entry.caseSet.version === options.caseSetVersion) &&
          (!options.definitionId ||
            entry.definition.id === options.definitionId) &&
          (options.definitionVersion === undefined ||
            entry.definition.version === options.definitionVersion) &&
          (!options.modelId || entry.model.id === options.modelId) &&
          (!options.modelVersion ||
            entry.model.version === options.modelVersion),
      )
      .sort(
        (left, right) =>
          right.createdAt.localeCompare(left.createdAt) ||
          right.id.localeCompare(left.id),
      );
    return structuredClone(filtered.slice(0, options.limit ?? 200));
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ) {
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
}

function asStore(store: MemoryEvaluationStore): FactoryStore {
  return store as unknown as FactoryStore;
}

type Handler = (request: Request) => Promise<Response>;

async function request(
  handler: Handler,
  method: "GET" | "POST",
  pathname: string,
  body?: unknown,
): Promise<{ status: number; body: any; text: string }> {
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
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    text,
  };
}

async function seedDefinition(
  handler: Handler,
  overrides: Record<string, unknown> = {},
) {
  const created = await request(handler, "POST", "/api/decision-definitions", {
    ...definitionPayload,
    ...overrides,
  });
  expect(created.status).toBe(201);
  return created.body as DecisionDefinitionRecord;
}

async function seedCaseSet(
  store: MemoryEvaluationStore,
  handler: Handler,
  body: Record<string, unknown> = {},
) {
  return request(handler, "POST", "/api/historical-case-sets", {
    id: "exemplo-history",
    title: "Casos históricos do Exemplo",
    description: "Amostra real sanitizada.",
    runIds: [runB, runA, runC],
    ...body,
  });
}

describe("orchestrator historical case set API", () => {
  test("creates sanitized immutable versioned case sets from real runs", async () => {
    const store = new MemoryEvaluationStore();
    const handler = createOrchestratorFetch(asStore(store), {});

    const created = await seedCaseSet(store, handler);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      setId: "exemplo-history",
      version: 1,
      title: "Casos históricos do Exemplo",
      description: "Amostra real sanitizada.",
    });
    expect(created.body.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(created.body.cases.map((entry: any) => entry.caseId)).toEqual([
      runA,
      runB,
      runC,
    ]);
    const [caseA, caseB, caseC] = created.body.cases;
    expect(caseA.input.ticket.title).toBe("Implementar login");
    expect(caseA.input.ticket.body).toContain("[redacted]");
    expect(caseA.input).not.toHaveProperty("conversation");
    expect(caseA.input.run.requirements).toEqual({
      diskMb: 4096,
      memoryMb: 2048,
      cpuCores: 2,
    });
    expect(caseA.outcome).toMatchObject({
      status: "succeeded",
      success: true,
      effectiveModelTier: "premium",
      failureCategory: null,
    });
    expect(caseB.outcome).toMatchObject({
      status: "failed",
      success: false,
      effectiveModelTier: "standard",
      failureCategory: "environment",
      failureCause: "resource-pressure",
      functionalRegression: false,
    });
    expect(caseC.outcome).toMatchObject({
      status: "blocked",
      success: false,
      effectiveModelTier: "economy",
    });
    expect(created.text).not.toContain(promptSecret);
    expect(created.text).not.toContain("conversa completa");
    expect(created.text).not.toContain("texto de erro sensível");
    expect(created.text).not.toContain("conversation");
    expect(created.text).not.toContain("secrets");
    expect(
      store.events.filter(
        (event) => event.type === "historical-case-set.recorded",
      ),
    ).toEqual([
      {
        runId: null,
        type: "historical-case-set.recorded",
        data: {
          setId: "exemplo-history",
          version: 1,
          hash: created.body.hash,
          caseCount: 3,
        },
        idempotencyKey: "historical-case-set:exemplo-history:1:recorded",
      },
    ]);
    expect(JSON.stringify(store.events)).not.toContain(promptSecret);
    expect(JSON.stringify(store.events)).not.toContain("Implementar login");

    const repeated = await seedCaseSet(store, handler);
    expect(repeated.status).toBe(200);
    expect(repeated.body).toEqual(created.body);
    expect(
      store.events.filter(
        (event) => event.type === "historical-case-set.recorded",
      ),
    ).toHaveLength(1);

    const changed = await seedCaseSet(store, handler, {
      runIds: [runA, runC],
      description: "Subconjunto menor.",
    });
    expect(changed.status).toBe(201);
    expect(changed.body.version).toBe(2);
    expect(changed.body.hash).not.toBe(created.body.hash);
    expect(changed.body.cases).toHaveLength(2);

    const conflict = await request(handler, "POST", "/api/historical-case-sets", {
      id: "exemplo-history",
      title: "Outro título",
      runIds: [runA],
      version: 1,
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.reasons).toEqual(["version-conflict"]);
    expect(conflict.body.error).toContain("immutable");

    const listed = await request(handler, "GET", "/api/historical-case-sets");
    expect(listed.status).toBe(200);
    expect(listed.body.map((entry: any) => entry.version)).toEqual([1, 2]);
    const latest = await request(
      handler,
      "GET",
      "/api/historical-case-sets?latest=true",
    );
    expect(latest.body).toHaveLength(1);
    expect(latest.body[0].version).toBe(2);
    const filtered = await request(
      handler,
      "GET",
      "/api/historical-case-sets?id=exemplo-history",
    );
    expect(filtered.body.map((entry: any) => entry.hash)).toEqual([
      created.body.hash,
      changed.body.hash,
    ]);
    const current = await request(
      handler,
      "GET",
      "/api/historical-case-sets/exemplo-history",
    );
    expect(current.status).toBe(200);
    expect(current.body).toEqual(changed.body);
    const v1 = await request(
      handler,
      "GET",
      "/api/historical-case-sets/exemplo-history/versions/1",
    );
    expect(v1.status).toBe(200);
    expect(v1.body).toEqual(created.body);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/historical-case-sets/exemplo-history/versions/9",
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/historical-case-sets/exemplo-history/versions/abc",
        )
      ).status,
    ).toBe(400);
    expect(
      (await request(handler, "GET", "/api/historical-case-sets/unknown"))
        .status,
    ).toBe(404);
  });

  test("redacts secrets known from the environment when building cases and rejects them in metadata", async () => {
    const store = new MemoryEvaluationStore();
    const knownSecret = "internal-very-secret-token-2026";
    store.runs.push(
      runRecord({
        id: "55555555-5555-4555-8555-555555555555",
        ticketRef: "exemplo#55",
        prompt: `Corrigir acesso com ${knownSecret}`,
        status: "failed",
        result: {},
      }),
    );
    const handler = createOrchestratorFetch(
      asStore(store),
      { FACTORY_GITHUB_TOKEN: knownSecret },
    );
    const created = await request(handler, "POST", "/api/historical-case-sets", {
      id: "known-secret-history",
      runIds: ["55555555-5555-4555-8555-555555555555"],
    });
    expect(created.status).toBe(201);
    expect(created.text).not.toContain(knownSecret);
    expect(created.body.cases[0].input.ticket.title).toContain("[redacted]");
    const rejected = await request(
      handler,
      "POST",
      "/api/historical-case-sets",
      {
        id: "known-secret-metadata",
        title: `Título ${knownSecret}`,
        runIds: ["55555555-5555-4555-8555-555555555555"],
      },
    );
    expect(rejected.status).toBe(400);
    expect(rejected.text).not.toContain(knownSecret);
    expect(store.caseSets).toHaveLength(1);
  });

  test("rejects invalid, non-terminal, duplicate, secret-bearing and partial references", async () => {
    const store = new MemoryEvaluationStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const invalidBodies: Array<Record<string, unknown>> = [
      { id: "x", runIds: [] },
      { id: "x", runIds: [runA, runA] },
      { id: "x", runIds: [runA, "99999999-9999-4999-8999-999999999999"] },
      { id: "x", runIds: [runA, runningRun] },
      { id: "id com espaço", runIds: [runA] },
      { id: "x", title: `título token=${promptSecret}`, runIds: [runA] },
      { id: "x", runIds: [runA], version: 0 },
      { id: "x", runIds: [runA], extra: true },
    ];
    for (const body of invalidBodies) {
      const response = await request(
        handler,
        "POST",
        "/api/historical-case-sets",
        body,
      );
      expect(response.status).toBe(400);
      expect(response.text).not.toContain(promptSecret);
    }
    expect(store.caseSets).toHaveLength(0);
    expect(store.events).toHaveLength(0);
  });
});

describe("orchestrator historical evaluation API", () => {
  function adapters(): DecisionModelAdapter[] {
    return [
      createFixtureDecisionModelAdapter({
        model: { id: "fixture-model", version: "1.0.0" },
        costPerCallUsd: 0.0025,
        select: (request) => ({
          recommendedAlternative:
            request.input.run.id === runA
              ? "succeeded"
              : request.input.run.id === runB
                ? "failed"
                : "failed",
          confidence: 0.8,
          justification: "Recomendação de fixture.",
        }),
      }),
      createFixtureDecisionModelAdapter({
        model: { id: "fixture-model", version: "2.0.0" },
        costPerCallUsd: 0.005,
        select: () => ({
          recommendedAlternative: "blocked",
          confidence: 0.75,
          justification: "Segunda versão do fixture.",
        }),
      }),
      createFixtureDecisionModelAdapter({
        model: { id: "fixture-model", version: "3.0.0" },
        select: () => ({
          recommendedAlternative: "succeeded",
          confidence: 0.9,
          justification: "Vazando sk-secret-value-1234567890abcdefghijklmnop",
        }),
      }),
    ];
  }

  test("evaluates models and versions over the same set and compares metrics side by side", async () => {
    const store = new MemoryEvaluationStore();
    const runsBefore = structuredClone(store.runs);
    const localSecret = "sk-secret-value-1234567890abcdefghijklmnop";
    let tick = 0;
    const handler = createOrchestratorFetch(asStore(store), {}, {
      decisionModelAdapters: adapters(),
      knownSecrets: [localSecret],
      evaluationClock: () => (tick += 1),
    });
    const caseSet = await seedCaseSet(store, handler);
    expect(caseSet.status).toBe(201);
    const definitionV1 = await seedDefinition(handler);
    const definitionV2 = await seedDefinition(handler, {
      question: "Qual desfecho real é esperado para este Run?",
    });

    const evaluated = await request(handler, "POST", "/api/decision-evaluations", {
      caseSetId: "exemplo-history",
      caseSetVersion: 1,
      definitionId: "expected-outcome",
      definitionVersion: 1,
    });
    expect(evaluated.status).toBe(201);
    expect(evaluated.body).toMatchObject({
      definition: {
        id: "expected-outcome",
        version: 1,
        hash: definitionV1.hash,
      },
      caseSet: {
        id: "exemplo-history",
        version: 1,
        hash: caseSet.body.hash,
      },
      model: { id: "fixture-model", version: "1.0.0" },
      advisoryOnly: true,
      authorizesEffect: false,
    });
    expect(evaluated.body.id).toBeTruthy();
    expect(evaluated.body.createdAt).toBeTruthy();
    expect(evaluated.body.cases).toHaveLength(3);
    expect(evaluated.body.cases[0]).toMatchObject({
      caseId: runA,
      runId: runA,
      inputChecksum: caseSet.body.cases[0].inputChecksum,
      outcomeAlternative: "succeeded",
      status: "recommended",
      recommendedAlternative: "succeeded",
      alternativeLabel: "Sucesso",
      confidence: 0.8,
      justification: "Recomendação de fixture.",
      agreed: true,
      failure: null,
      latencyMs: 1,
      costUsd: 0.0025,
    });
    expect(evaluated.body.cases[1]).toMatchObject({
      caseId: runB,
      outcomeAlternative: "failed",
      recommendedAlternative: "failed",
      agreed: true,
      latencyMs: 1,
    });
    expect(evaluated.body.cases[2]).toMatchObject({
      caseId: runC,
      outcomeAlternative: "blocked",
      recommendedAlternative: "failed",
      agreed: false,
      latencyMs: 1,
    });
    expect(evaluated.body.summary).toEqual({
      totalCases: 3,
      recommendedCases: 3,
      failedCases: 0,
      failuresByReason: {},
      agreement: {
        comparableCases: 3,
        agreedCases: 2,
        agreementRate: 2 / 3,
      },
      latency: { totalMs: 3, averageMs: 1, maxMs: 1 },
      cost: {
        currency: "USD",
        measuredCases: 3,
        totalUsd: 0.0075,
        averageUsd: 0.0025,
      },
    });
    expect(evaluated.text).not.toContain(promptSecret);
    expect(evaluated.text).not.toContain(localSecret);
    expect(evaluated.text).not.toContain("Implementar login");
    const definitionAfter = await store.getDecisionDefinition(
      "expected-outcome",
      1,
    );
    expect(definitionAfter?.usedAt).not.toBeNull();

    const secondModel = await request(
      handler,
      "POST",
      "/api/decision-evaluations",
      {
        caseSetId: "exemplo-history",
        caseSetVersion: 1,
        definitionId: "expected-outcome",
        definitionVersion: 2,
        model: { id: "fixture-model", version: "2.0.0" },
      },
    );
    expect(secondModel.status).toBe(201);
    expect(secondModel.body.definition).toEqual({
      id: "expected-outcome",
      version: 2,
      hash: definitionV2.hash,
    });
    expect(secondModel.body.model).toEqual({
      id: "fixture-model",
      version: "2.0.0",
    });
    expect(secondModel.body.summary.agreement).toEqual({
      comparableCases: 3,
      agreedCases: 1,
      agreementRate: 1 / 3,
    });
    expect(secondModel.body.summary.cost).toMatchObject({
      totalUsd: 0.015,
      averageUsd: 0.005,
    });

    const failed = await request(handler, "POST", "/api/decision-evaluations", {
      caseSetId: "exemplo-history",
      caseSetVersion: 1,
      definitionId: "expected-outcome",
      definitionVersion: 1,
      model: { id: "fixture-model", version: "3.0.0" },
    });
    expect(failed.status).toBe(201);
    expect(failed.body.summary).toMatchObject({
      totalCases: 3,
      recommendedCases: 0,
      failedCases: 3,
      failuresByReason: { "invalid-response": 3 },
      agreement: {
        comparableCases: 0,
        agreedCases: 0,
        agreementRate: null,
      },
      cost: {
        currency: "USD",
        measuredCases: 0,
        totalUsd: null,
        averageUsd: null,
      },
    });
    expect(failed.text).not.toContain(localSecret);
    for (const entry of failed.body.cases) {
      expect(entry.status).toBe("failed");
      expect(entry.recommendedAlternative).toBeNull();
      expect(entry.agreed).toBeNull();
      expect(entry.failure).toMatchObject({ reason: "invalid-response" });
      expect(entry.failure.outputReasons).toContain("forbidden-content");
    }
    const storedFailed = store.evaluations.find(
      (entry) => entry.id === failed.body.id,
    );
    expect(JSON.stringify(storedFailed)).not.toContain(localSecret);

    const listed = await request(
      handler,
      "GET",
      "/api/decision-evaluations?caseSetId=exemplo-history&caseSetVersion=1",
    );
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(3);
    expect(listed.body.map((entry: any) => entry.id)).toContain(
      evaluated.body.id,
    );

    const filtered = await request(
      handler,
      "GET",
      "/api/decision-evaluations?modelId=fixture-model&modelVersion=2.0.0",
    );
    expect(filtered.body).toHaveLength(1);
    expect(filtered.body[0].id).toBe(secondModel.body.id);

    const shown = await request(
      handler,
      "GET",
      `/api/decision-evaluations/${evaluated.body.id}`,
    );
    expect(shown.status).toBe(200);
    expect(shown.body).toEqual(evaluated.body);
    expect(
      (
        await request(
          handler,
          "GET",
          "/api/decision-evaluations/99999999-9999-4999-8999-999999999999",
        )
      ).status,
    ).toBe(404);

    const comparison = await request(
      handler,
      "GET",
      "/api/decision-evaluations/compare?caseSetId=exemplo-history&caseSetVersion=1",
    );
    expect(comparison.status).toBe(200);
    expect(comparison.body.caseSet).toEqual({
      id: "exemplo-history",
      version: 1,
    });
    expect(comparison.body.evaluations).toHaveLength(3);
    const rowV1 = comparison.body.evaluations.find(
      (entry: any) => entry.evaluationId === evaluated.body.id,
    );
    expect(rowV1).toMatchObject({
      model: { id: "fixture-model", version: "1.0.0" },
      definition: { id: "expected-outcome", version: 1 },
      totalCases: 3,
      recommendedCases: 3,
      agreement: {
        comparableCases: 3,
        agreedCases: 2,
        agreementRate: 2 / 3,
      },
      cost: {
        currency: "USD",
        measuredCases: 3,
        totalUsd: 0.0075,
        averageUsd: 0.0025,
      },
      latency: { totalMs: 3, averageMs: 1, maxMs: 1 },
      failures: { total: 0, byReason: {} },
      advisoryOnly: true,
      authorizesEffect: false,
    });
    expect(comparison.text).not.toContain(localSecret);
    expect(comparison.text).not.toContain(promptSecret);

    const events = store.events.filter(
      (event) => event.type === "decision-evaluation.recorded",
    );
    expect(events).toHaveLength(3);
    expect(events[0]?.data).toMatchObject({
      evaluationId: evaluated.body.id,
      definition: {
        id: "expected-outcome",
        version: 1,
        hash: definitionV1.hash,
      },
      caseSet: {
        id: "exemplo-history",
        version: 1,
        hash: caseSet.body.hash,
      },
      model: { id: "fixture-model", version: "1.0.0" },
      advisoryOnly: true,
      authorizesEffect: false,
    });
    expect(JSON.stringify(events)).not.toContain(localSecret);
    expect(JSON.stringify(events)).not.toContain(promptSecret);
    expect(JSON.stringify(events)).not.toContain("Implementar login");
    expect(JSON.stringify(events)).not.toContain("Recomendação de fixture");
    expect(store.runs).toEqual(runsBefore);
    expect(store.caseSets).toHaveLength(1);
  });

  test("validates evaluation references, model selection and env-configured fixture adapters", async () => {
    const store = new MemoryEvaluationStore();
    const handler = createOrchestratorFetch(asStore(store), {}, {
      decisionModelAdapters: adapters(),
    });
    const caseSet = await seedCaseSet(store, handler);
    await seedDefinition(handler);
    const badRequests: Array<{ body: Record<string, unknown>; status: number }> =
      [
        { body: {}, status: 400 },
        {
          body: {
            caseSetId: "exemplo-history",
            definitionId: "expected-outcome",
            model: { id: "bad id", version: "1" },
          },
          status: 400,
        },
        {
          body: {
            caseSetId: "exemplo-history",
            definitionId: "expected-outcome",
            model: { id: "unknown-model", version: "1" },
          },
          status: 400,
        },
        {
          body: {
            caseSetId: "missing-set",
            definitionId: "expected-outcome",
          },
          status: 404,
        },
        {
          body: {
            caseSetId: "exemplo-history",
            definitionId: "missing-definition",
          },
          status: 404,
        },
        {
          body: {
            caseSetId: "exemplo-history",
            definitionId: "expected-outcome",
            caseSetVersion: 0,
          },
          status: 400,
        },
        {
          body: {
            caseSetId: "exemplo-history",
            definitionId: "expected-outcome",
            extra: true,
          },
          status: 400,
        },
      ];
    for (const { body, status } of badRequests) {
      const response = await request(
        handler,
        "POST",
        "/api/decision-evaluations",
        body,
      );
      expect(response.status).toBe(status);
    }
    expect(store.evaluations).toHaveLength(0);
    expect(caseSet.status).toBe(201);

    const missingAdapterHandler = createOrchestratorFetch(asStore(store), {});
    const unconfigured = await request(
      missingAdapterHandler,
      "POST",
      "/api/decision-evaluations",
      {
        caseSetId: "exemplo-history",
        definitionId: "expected-outcome",
      },
    );
    expect(unconfigured.status).toBe(400);
    expect(unconfigured.body.error).toContain("not configured");

    let tick = 0;
    const envHandler = createOrchestratorFetch(
      asStore(store),
      {
        FACTORY_DECISION_MODEL_PROVIDER: "fixture",
        FACTORY_DECISION_MODEL_ID: "fixture-decision-model",
        FACTORY_DECISION_MODEL_VERSION: "1.0.0",
        FACTORY_DECISION_MODEL_COST_PER_CALL_USD: "0.01",
      },
      { evaluationClock: () => (tick += 1) },
    );
    const evaluated = await request(envHandler, "POST", "/api/decision-evaluations", {
      caseSetId: "exemplo-history",
      definitionId: "expected-outcome",
    });
    expect(evaluated.status).toBe(201);
    expect(evaluated.body.model).toEqual({
      id: "fixture-decision-model",
      version: "1.0.0",
    });
    expect(evaluated.body.cases).toHaveLength(3);
    for (const entry of evaluated.body.cases) {
      expect(["succeeded", "failed", "blocked"]).toContain(
        entry.recommendedAlternative,
      );
      expect(entry.justification).toBe(
        "Seleção determinística do adapter fixture.",
      );
      expect(entry.costUsd).toBe(0.01);
    }
    expect(evaluated.body.summary.cost).toEqual({
      currency: "USD",
      measuredCases: 3,
      totalUsd: 0.03,
      averageUsd: 0.01,
    });
    const repeated = await request(
      envHandler,
      "POST",
      "/api/decision-evaluations",
      {
        caseSetId: "exemplo-history",
        definitionId: "expected-outcome",
        model: { id: "fixture-decision-model", version: "1.0.0" },
      },
    );
    expect(repeated.status).toBe(201);
    expect(
      repeated.body.cases.map((entry: any) => [
        entry.caseId,
        entry.recommendedAlternative,
        entry.agreed,
      ]),
    ).toEqual(
      evaluated.body.cases.map((entry: any) => [
        entry.caseId,
        entry.recommendedAlternative,
        entry.agreed,
      ]),
    );
    const v2 = await request(envHandler, "POST", "/api/decision-evaluations", {
      caseSetId: "exemplo-history",
      definitionId: "expected-outcome",
      model: { id: "fixture-decision-model", version: "2.0.0" },
    });
    expect(v2.status).toBe(201);
    expect(v2.body.model).toEqual({
      id: "fixture-decision-model",
      version: "2.0.0",
    });
    const comparison = await request(
      envHandler,
      "GET",
      "/api/decision-evaluations/compare?caseSetId=exemplo-history",
    );
    expect(comparison.status).toBe(200);
    expect(comparison.body.evaluations).toHaveLength(3);

    const badEnvHandler = createOrchestratorFetch(
      asStore(store),
      {
        FACTORY_DECISION_MODEL_PROVIDER: "fixture",
        FACTORY_DECISION_MODEL_ID: "fixture-decision-model",
        FACTORY_DECISION_MODEL_VERSION: "1.0.0",
        FACTORY_DECISION_MODEL_COST_PER_CALL_USD: "not-a-number",
      },
    );
    const badCost = await request(
      badEnvHandler,
      "POST",
      "/api/decision-evaluations",
      {
        caseSetId: "exemplo-history",
        definitionId: "expected-outcome",
      },
    );
    expect(badCost.status).toBe(400);
    expect(badCost.body.error).toContain("COST_PER_CALL_USD");

    const invalidConfigHandler = createOrchestratorFetch(asStore(store), {
      FACTORY_DECISION_MODEL_PROVIDER: "unknown-provider",
      FACTORY_DECISION_MODEL_API_KEY: "sk-never-echo-1234567890abcdefghij",
    });
    const invalidConfig = await request(
      invalidConfigHandler,
      "POST",
      "/api/decision-evaluations",
      {
        caseSetId: "exemplo-history",
        definitionId: "expected-outcome",
      },
    );
    expect(invalidConfig.status).toBe(400);
    expect(invalidConfig.text).not.toContain("sk-never-echo");
  });

  test("supports comparison filters and empty comparison results", async () => {
    const store = new MemoryEvaluationStore();
    const handler = createOrchestratorFetch(asStore(store), {}, {
      decisionModelAdapters: adapters(),
    });
    const empty = await request(
      handler,
      "GET",
      "/api/decision-evaluations/compare",
    );
    expect(empty.status).toBe(400);
    const unknown = await request(
      handler,
      "GET",
      "/api/decision-evaluations/compare?caseSetId=missing",
    );
    expect(unknown.status).toBe(404);
    const caseSet = await seedCaseSet(store, handler);
    expect(caseSet.status).toBe(201);
    const noEvaluations = await request(
      handler,
      "GET",
      "/api/decision-evaluations/compare?caseSetId=exemplo-history",
    );
    expect(noEvaluations.status).toBe(200);
    expect(noEvaluations.body).toEqual({
      caseSet: { id: "exemplo-history", version: null },
      evaluations: [],
    });
  });
});

describe("historical evaluation review fixes", () => {
  test("keeps historical case facts stable after the live project mutates", async () => {
    const store = new MemoryEvaluationStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const first = await seedCaseSet(store, handler);
    expect(first.status).toBe(201);
    store.projects[0]!.name = "Exemplo Renomeado";
    store.projects[0]!.baseBranch = "main";
    store.projects[0]!.policy = {
      autonomy: 0,
      allowedModels: ["changed#low"],
      maxAttempts: 9,
    };
    const repeated = await seedCaseSet(store, handler);
    expect(repeated.status).toBe(200);
    expect(repeated.body).toEqual(first.body);
    expect(store.caseSets).toHaveLength(1);
  });

  test("propagates model versions per provider and rejects unsupported version overrides", async () => {
    const store = new MemoryEvaluationStore();
    const seedHandler = createOrchestratorFetch(asStore(store), {});
    const caseSet = await seedCaseSet(store, seedHandler);
    expect(caseSet.status).toBe(201);
    await seedDefinition(seedHandler);
    const captured: Array<{ path: string; model: unknown }> = [];
    const stub = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        const body = (await request.json()) as any;
        if (url.pathname === "/v1/decisions") {
          captured.push({ path: url.pathname, model: body.model });
          return Response.json({
            decision: {
              definitionId: body.definition.id,
              definitionVersion: body.definition.version,
              definitionHash: body.definition.hash,
              model: body.model,
              recommendedAlternative: "succeeded",
              confidence: 0.8,
              justification: "Jev stub.",
            },
          });
        }
        if (url.pathname === "/v1/responses") {
          const meta = body.metadata;
          const model = {
            id: meta.decision_model_id,
            version: meta.decision_model_version,
          };
          captured.push({ path: url.pathname, model: body.model });
          return Response.json({
            output_text: JSON.stringify({
              definitionId: meta.definition_id,
              definitionVersion: Number(meta.definition_version),
              definitionHash: meta.definition_hash,
              model,
              recommendedAlternative: "succeeded",
              confidence: 0.8,
              justification: "OpenAI stub.",
            }),
          });
        }
        if (url.pathname.endsWith(":generateContent")) {
          const payload = JSON.parse(body.contents[0].parts[0].text);
          captured.push({
            path: url.pathname,
            model: payload.model,
          });
          return Response.json({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        definitionId: payload.definition.id,
                        definitionVersion: payload.definition.version,
                        definitionHash: payload.definition.hash,
                        model: payload.model,
                        recommendedAlternative: "succeeded",
                        confidence: 0.8,
                        justification: "Gemini stub.",
                      }),
                    },
                  ],
                },
              },
            ],
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const base = `http://127.0.0.1:${stub.port}`;
      const openai = createOrchestratorFetch(
        asStore(store),
        {
          FACTORY_DECISION_MODEL_PROVIDER: "openai-decisions",
          FACTORY_DECISION_MODEL_ID: "stub-model",
          FACTORY_DECISION_MODEL_VERSION: "1.0.0",
          FACTORY_DECISION_MODEL_API_KEY: "stub-key",
          FACTORY_DECISION_MODEL_BASE_URL: `${base}/v1`,
        },
      );
      const rejectedVersion = await request(
        openai,
        "POST",
        "/api/decision-evaluations",
        {
          caseSetId: "exemplo-history",
          definitionId: "expected-outcome",
          model: { id: "stub-model", version: "2.0.0" },
        },
      );
      expect(rejectedVersion.status).toBe(400);
      expect(rejectedVersion.body.reasons).toContain(
        "unsupported-model-version",
      );
      const differentId = await request(
        openai,
        "POST",
        "/api/decision-evaluations",
        {
          caseSetId: "exemplo-history",
          definitionId: "expected-outcome",
          model: { id: "other-model", version: "1.0.0" },
        },
      );
      expect(differentId.status).toBe(201);
      expect(differentId.body.model).toEqual({
        id: "other-model",
        version: "1.0.0",
      });
      expect(captured.some((entry) => entry.model === "other-model")).toBe(
        true,
      );

      const gemini = createOrchestratorFetch(
        asStore(store),
        {
          FACTORY_DECISION_MODEL_PROVIDER: "gemini-decisions",
          FACTORY_DECISION_MODEL_ID: "stub-model",
          FACTORY_DECISION_MODEL_VERSION: "1.0.0",
          FACTORY_DECISION_MODEL_API_KEY: "stub-key",
          FACTORY_DECISION_MODEL_BASE_URL: `${base}/v1beta`,
        },
      );
      const geminiRejected = await request(
        gemini,
        "POST",
        "/api/decision-evaluations",
        {
          caseSetId: "exemplo-history",
          definitionId: "expected-outcome",
          model: { id: "stub-model", version: "2.0.0" },
        },
      );
      expect(geminiRejected.status).toBe(400);
      expect(geminiRejected.body.reasons).toContain(
        "unsupported-model-version",
      );

      const jev = createOrchestratorFetch(
        asStore(store),
        {
          FACTORY_DECISION_MODEL_PROVIDER: "jev",
          FACTORY_DECISION_MODEL_ID: "stub-model",
          FACTORY_DECISION_MODEL_VERSION: "1.0.0",
          FACTORY_DECISION_MODEL_API_KEY: "stub-key",
          FACTORY_DECISION_MODEL_BASE_URL: base,
        },
      );
      const jevVersion = await request(
        jev,
        "POST",
        "/api/decision-evaluations",
        {
          caseSetId: "exemplo-history",
          definitionId: "expected-outcome",
          model: { id: "other-model", version: "2.0.0" },
        },
      );
      expect(jevVersion.status).toBe(201);
      expect(jevVersion.body.model).toEqual({
        id: "other-model",
        version: "2.0.0",
      });
      expect(captured).toContainEqual({
        path: "/v1/decisions",
        model: { id: "other-model", version: "2.0.0" },
      });
    } finally {
      stub.stop(true);
    }
  });
});
