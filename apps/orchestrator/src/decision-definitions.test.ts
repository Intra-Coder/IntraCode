import { describe, expect, test } from "bun:test";
import {
  buildDecisionModelDefinition,
  planDecisionDefinitionVersion,
  type DecisionModelDefinition,
} from "@software-factory/core";
import {
  StoreError,
  type DecisionDefinitionRecord,
  type FactoryStore,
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
      description: "Confiança mínima.",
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

class MemoryDecisionDefinitionStore {
  definitions: DecisionDefinitionRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  runs: Array<Record<string, unknown>> = [
    { id: "run-1", status: "queued", task: "implement" },
  ];
  private keys = new Set<string>();
  private counter = 0;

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

  async listDecisionDefinitions(
    options: {
      definitionId?: string;
      latest?: boolean;
      limit?: number;
    } = {},
  ): Promise<DecisionDefinitionRecord[]> {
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
    let result = filtered;
    if (options.latest) {
      const byDefinition = new Map<string, DecisionDefinitionRecord>();
      for (const entry of filtered) {
        const current = byDefinition.get(entry.definitionId);
        if (!current || entry.version > current.version)
          byDefinition.set(entry.definitionId, entry);
      }
      result = [...byDefinition.values()].sort((left, right) =>
        left.definitionId.localeCompare(right.definitionId),
      );
    }
    return structuredClone(result.slice(0, options.limit ?? 500));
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
}

function asStore(store: MemoryDecisionDefinitionStore): FactoryStore {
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

describe("orchestrator decision definition API", () => {
  test("registers, lists and queries versioned definitions with immutable history and hashes", async () => {
    const store = new MemoryDecisionDefinitionStore();
    const handler = createOrchestratorFetch(asStore(store), {});

    const created = await request(
      handler,
      "POST",
      "/api/decision-definitions",
      definitionPayload,
    );
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      definitionId: "effort-selection",
      version: 1,
      title: "Escolha de esforço",
      description: "Define o esforço recomendado para um Run.",
      question: "Qual esforço é adequado para este ticket?",
      usedAt: null,
    });
    expect(created.body.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(created.body.alternatives).toHaveLength(3);
    expect(created.body.thresholds).toEqual([
      {
        id: "min-confidence",
        metric: "confidence",
        operator: ">=",
        value: 0.6,
        description: "Confiança mínima.",
      },
    ]);
    expect(
      store.events.filter((event) => event.type === "decision-definition.recorded"),
    ).toEqual([
      {
        runId: null,
        type: "decision-definition.recorded",
        data: {
          definitionId: "effort-selection",
          version: 1,
          hash: created.body.hash,
        },
        idempotencyKey: "decision-definition:effort-selection:1:recorded",
      },
    ]);
    expect(JSON.stringify(store.events)).not.toContain("Qual esforço");

    const repeated = await request(
      handler,
      "POST",
      "/api/decision-definitions",
      definitionPayload,
    );
    expect(repeated.status).toBe(200);
    expect(repeated.body).toEqual(created.body);
    expect(
      store.events.filter((event) => event.type === "decision-definition.recorded"),
    ).toHaveLength(1);

    const changed = await request(
      handler,
      "POST",
      "/api/decision-definitions",
      {
        ...definitionPayload,
        question: "Qual esforço mínimo atende este ticket?",
      },
    );
    expect(changed.status).toBe(201);
    expect(changed.body.version).toBe(2);
    expect(changed.body.hash).not.toBe(created.body.hash);

    const conflict = await request(
      handler,
      "POST",
      "/api/decision-definitions",
      {
        ...definitionPayload,
        version: 1,
        question: "Tentativa de mudar a versão 1?",
      },
    );
    expect(conflict.status).toBe(409);
    expect(conflict.body.reasons).toEqual(["version-conflict"]);
    expect(conflict.body.error).toContain("immutable");

    const listed = await request(handler, "GET", "/api/decision-definitions");
    expect(listed.status).toBe(200);
    expect(listed.body.map((entry: any) => entry.version)).toEqual([1, 2]);
    expect(listed.body[0]).toEqual(created.body);

    const latest = await request(
      handler,
      "GET",
      "/api/decision-definitions?latest=true",
    );
    expect(latest.body).toHaveLength(1);
    expect(latest.body[0].version).toBe(2);

    const filtered = await request(
      handler,
      "GET",
      "/api/decision-definitions?id=effort-selection",
    );
    expect(filtered.body.map((entry: any) => entry.hash)).toEqual([
      created.body.hash,
      changed.body.hash,
    ]);

    const current = await request(
      handler,
      "GET",
      "/api/decision-definitions/effort-selection",
    );
    expect(current.status).toBe(200);
    expect(current.body).toEqual(changed.body);

    const v1 = await request(
      handler,
      "GET",
      "/api/decision-definitions/effort-selection/versions/1",
    );
    expect(v1.status).toBe(200);
    expect(v1.body).toEqual(created.body);

    expect(
      (
        await request(
          handler,
          "GET",
          "/api/decision-definitions/effort-selection/versions/9",
        )
      ).status,
    ).toBe(404);
    expect(
      (await request(handler, "GET", "/api/decision-definitions/unknown")).status,
    ).toBe(404);
  });

  test("rejects invalid or secret-bearing definitions without persisting or echoing them", async () => {
    const store = new MemoryDecisionDefinitionStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    const invalid = await request(
      handler,
      "POST",
      "/api/decision-definitions",
      {
        ...definitionPayload,
        question: `Qual esforço? token=${secret}`,
      },
    );
    expect(invalid.status).toBe(400);
    expect(invalid.body.reasons).toContain("forbidden-content");
    expect(invalid.text).not.toContain(secret);
    expect(store.definitions).toHaveLength(0);
    expect(store.events).toHaveLength(0);

    const missingAlternatives = await request(
      handler,
      "POST",
      "/api/decision-definitions",
      { ...definitionPayload, alternatives: [] },
    );
    expect(missingAlternatives.status).toBe(400);
    expect(missingAlternatives.body.error).toContain("invalid decision definition");
  });

  test("validates structured output against the persisted definition and keeps recommendations advisory", async () => {
    const store = new MemoryDecisionDefinitionStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const created = await request(
      handler,
      "POST",
      "/api/decision-definitions",
      definitionPayload,
    );
    const definition = buildDecisionModelDefinition(
      {
        id: definitionPayload.id,
        title: definitionPayload.title,
        description: definitionPayload.description,
        question: definitionPayload.question,
        alternatives: definitionPayload.alternatives,
        thresholds: definitionPayload.thresholds,
      },
      1,
    );
    expect(definition.hash).toBe(created.body.hash);

    const validOutput = {
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: definition.hash,
      model: { id: "fixture-model", version: "1.0.0" },
      recommendedAlternative: "medium",
      confidence: 0.82,
      justification: "Ticket de escopo médio.",
    };
    const validated = await request(
      handler,
      "POST",
      "/api/decision-definitions/effort-selection/versions/1/validate",
      validOutput,
    );
    expect(validated.status).toBe(200);
    expect(validated.body.ok).toBe(true);
    expect(validated.body.recommendation).toMatchObject({
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: definition.hash,
      model: { id: "fixture-model", version: "1.0.0" },
      recommendedAlternative: "medium",
      alternativeLabel: "Médio",
      confidence: 0.82,
      justification: "Ticket de escopo médio.",
      advisoryOnly: true,
      authorizesEffect: false,
    });
    expect(store.definitions[0]?.usedAt).toBe("2026-12-18T00:00:09.000Z");
    expect(store.runs).toEqual([
      { id: "run-1", status: "queued", task: "implement" },
    ]);
    expect(
      store.events.filter((event) => event.type === "decision-recommendation.validated"),
    ).toHaveLength(1);
    const validationEvent = store.events.find(
      (event) => event.type === "decision-recommendation.validated",
    );
    expect(validationEvent?.data).toMatchObject({
      definitionId: "effort-selection",
      version: 1,
      hash: definition.hash,
      model: { id: "fixture-model", version: "1.0.0" },
      recommendedAlternative: "medium",
      advisoryOnly: true,
      authorizesEffect: false,
    });
    expect(JSON.stringify(validationEvent?.data)).not.toContain(
      validOutput.justification,
    );

    const unknownAlternative = await request(
      handler,
      "POST",
      "/api/decision-definitions/effort-selection/versions/1/validate",
      { ...validOutput, recommendedAlternative: "premium" },
    );
    expect(unknownAlternative.status).toBe(422);
    expect(unknownAlternative.body).toMatchObject({
      ok: false,
      reasons: ["unknown-alternative"],
    });

    const wrongVersion = await request(
      handler,
      "POST",
      "/api/decision-definitions/effort-selection/versions/1/validate",
      { ...validOutput, definitionVersion: 2 },
    );
    expect(wrongVersion.status).toBe(422);
    expect(wrongVersion.body.reasons).toContain("version-mismatch");

    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    const secretOutput = await request(
      handler,
      "POST",
      "/api/decision-definitions/effort-selection/versions/1/validate",
      { ...validOutput, justification: `token=${secret}` },
    );
    expect(secretOutput.status).toBe(422);
    expect(secretOutput.body.reasons).toContain("forbidden-content");
    expect(secretOutput.text).not.toContain(secret);

    const missingVersion = await request(
      handler,
      "POST",
      "/api/decision-definitions/effort-selection/versions/9/validate",
      validOutput,
    );
    expect(missingVersion.status).toBe(404);

    expect(store.runs).toEqual([
      { id: "run-1", status: "queued", task: "implement" },
    ]);
  });

  test("rejects configured environment secrets in registration and output validation", async () => {
    const store = new MemoryDecisionDefinitionStore();
    const secret = "github_pat_11DEFINITIONS_abcdefghijklmnopqrstuvwxyz";
    const handler = createOrchestratorFetch(
      asStore(store),
      { FACTORY_GITHUB_TOKEN: secret },
    );
    const leakyDefinition = await request(
      handler,
      "POST",
      "/api/decision-definitions",
      { ...definitionPayload, description: `Descrição com ${secret}` },
    );
    expect(leakyDefinition.status).toBe(400);
    expect(leakyDefinition.body.reasons).toContain("forbidden-content");
    expect(leakyDefinition.text).not.toContain(secret);
    expect(store.definitions).toHaveLength(0);

    const created = await request(
      handler,
      "POST",
      "/api/decision-definitions",
      definitionPayload,
    );
    expect(created.status).toBe(201);
    const validation = await request(
      handler,
      "POST",
      "/api/decision-definitions/effort-selection/versions/1/validate",
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        definitionHash: created.body.hash,
        model: { id: "fixture-model", version: "1.0.0" },
        recommendedAlternative: "medium",
        confidence: 0.82,
        justification: `Justificativa com ${secret}`,
      },
    );
    expect(validation.status).toBe(422);
    expect(validation.body.reasons).toContain("forbidden-content");
    expect(validation.text).not.toContain(secret);
    expect(JSON.stringify(store.events)).not.toContain(secret);
  });

  test("rejects skipping the first explicit version and duplicate alternative labels via API", async () => {
    const store = new MemoryDecisionDefinitionStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const skipped = await request(handler, "POST", "/api/decision-definitions", {
      ...definitionPayload,
      version: 3,
    });
    expect(skipped.status).toBe(409);
    expect(skipped.body.reasons).toContain("version-conflict");
    expect(store.definitions).toHaveLength(0);

    const duplicateLabels = await request(
      handler,
      "POST",
      "/api/decision-definitions",
      {
        ...definitionPayload,
        alternatives: [
          { id: "low", label: "Mesmo" },
          { id: "high", label: "Mesmo" },
        ],
      },
    );
    expect(duplicateLabels.status).toBe(400);
    expect(duplicateLabels.body.reasons).toContain("duplicate-label");
    expect(store.definitions).toHaveLength(0);
  });
});
