import { describe, expect, test } from "bun:test";
import {
  buildDecisionModelDefinition,
  buildHistoricalCaseFromRun,
  buildHistoricalCaseSet,
  createFixtureDecisionModelAdapter,
  decisionModelInputChecksum,
  evaluateHistoricalCaseSet,
  planHistoricalCaseSetVersion,
  validateHistoricalCaseSet,
  validateHistoricalCaseSetContent,
  type HistoricalRunSource,
} from "../index";

const runIdA = "11111111-1111-4111-8111-111111111111";
const runIdB = "22222222-2222-4222-8222-222222222222";
const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";

function rawRun(overrides: {
  run?: Record<string, unknown>;
  project?: Record<string, unknown> | null;
  labels?: unknown;
} = {}): HistoricalRunSource {
  return {
    run: {
      id: runIdA,
      projectId: "exemplo",
      task: "implement",
      ticketRef: "exemplo#42",
      prompt: `Implementar login seguro\n\nDetalhes do ticket com token=${secret} e conversa`,
      status: "succeeded",
      priority: 70,
      modelTier: "premium",
      requirements: {
        diskMb: 4096,
        memoryMb: 2048,
        cpuCores: 2,
        sharedResources: ["migrations"],
      },
      result: {
        baseRef: "refs/remotes/origin/dev",
        baseCommit: "a".repeat(40),
        conversation: "conversa completa proibida",
        secrets: { token: secret },
      },
      projectSnapshot: {
        name: "Exemplo",
        baseBranch: "dev",
        policy: { autonomy: 2, allowedModels: ["m1#low"], maxAttempts: 3 },
      },
      ...overrides.run,
    },
    project:
      overrides.project === undefined
        ? {
            id: "exemplo",
            name: "Exemplo",
            baseBranch: "dev",
            policy: { autonomy: 2, allowedModels: ["m1#low"], maxAttempts: 3 },
          }
        : overrides.project,
    labels: overrides.labels ?? ["ticket", "implement"],
  };
}

describe("historical case building", () => {
  test("builds a sanitized case with only allowed facts and real outcome", () => {
    const historical = buildHistoricalCaseFromRun(rawRun());
    expect(historical.caseId).toBe(runIdA);
    expect(historical.runId).toBe(runIdA);
    expect(historical.input.ticket.ref).toBe("exemplo#42");
    expect(historical.input.ticket.title).toBe("Implementar login seguro");
    expect(historical.input.ticket.body).toContain("[redacted]");
    expect(historical.input.ticket.labels).toEqual(["implement", "ticket"]);
    expect(historical.input.run).toEqual({
      id: runIdA,
      task: "implement",
      status: "succeeded",
      priority: 70,
      modelTier: "premium",
      requirements: { diskMb: 4096, memoryMb: 2048, cpuCores: 2 },
      baseRef: "refs/remotes/origin/dev",
      baseCommit: "a".repeat(40),
    });
    expect(historical.input.project).toEqual({
      id: "exemplo",
      name: "Exemplo",
      baseBranch: "dev",
      autonomy: 2,
      allowedModels: ["m1#low"],
      maxAttempts: 3,
    });
    expect(historical.inputChecksum).toBe(
      decisionModelInputChecksum(historical.input),
    );
    const shuffledInput = Object.fromEntries(
      Object.entries(historical.input)
        .reverse()
        .map(([key, value]) => [
          key,
          key === "run" || key === "ticket" || key === "project"
            ? Object.fromEntries(Object.entries(value as Record<string, unknown>).reverse())
            : value,
        ]),
    );
    expect(
      decisionModelInputChecksum(shuffledInput as unknown as typeof historical.input),
    ).toBe(historical.inputChecksum);
    expect(historical.outcome).toEqual({
      status: "succeeded",
      success: true,
      effectiveModelTier: "premium",
      task: "implement",
      failureCategory: null,
      failureCause: null,
      functionalRegression: null,
    });
    const serialized = JSON.stringify(historical);
    expect(serialized).not.toContain("ghp_");
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain("conversa completa");
    expect(serialized).not.toContain("sharedResources");
    expect(serialized).not.toContain('"secrets"');
    expect(serialized).not.toContain("apiKey");
    expect(serialized).not.toContain("conversation");
  });

  test("captures only classified failure facts and rejects non-terminal runs", () => {
    const failed = buildHistoricalCaseFromRun(
      rawRun({
        run: {
          status: "failed",
          result: {
            reason: "segredo textual do erro",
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
        },
      }),
    );
    expect(failed.outcome).toEqual({
      status: "failed",
      success: false,
      effectiveModelTier: "premium",
      task: "implement",
      failureCategory: "environment",
      failureCause: "resource-pressure",
      functionalRegression: false,
    });
    expect(JSON.stringify(failed)).not.toContain("segredo textual");

    expect(() =>
      buildHistoricalCaseFromRun(rawRun({ run: { status: "running" } })),
    ).toThrow(/terminal/);
    expect(() =>
      buildHistoricalCaseFromRun(rawRun({ run: { task: "unknown-task" } })),
    ).toThrow();
    expect(() =>
      buildHistoricalCaseFromRun(rawRun({ run: { status: "queued" } })),
    ).toThrow();
  });

  test("derives ticket title and body from a single-line prompt without leaking secret text", () => {
    const single = buildHistoricalCaseFromRun(
      rawRun({
        run: { prompt: `Corrigir bug token=${secret}` },
      }),
    );
    expect(single.input.ticket.title).toBe("Corrigir bug token=[redacted]");
    expect(single.input.ticket.body).toBeNull();
    expect(JSON.stringify(single)).not.toContain(secret);
  });

  test("bounds long prompt ticket facts so the complete prompt is not copied", () => {
    const marker = "HISTORICAL-TAIL-MARKER";
    const prompt = `Implementar ajuste\n${"detalhe ".repeat(400)}${marker}`;
    const historical = buildHistoricalCaseFromRun(
      rawRun({ run: { prompt } }),
    );
    expect(historical.input.ticket.body?.length ?? 0).toBeLessThanOrEqual(
      2_000,
    );
    expect(JSON.stringify(historical)).not.toContain(marker);
    expect(historical.input.ticket.body ?? "").not.toBe(prompt);
  });

  test("prefers the immutable Run project snapshot over the mutable live project", () => {
    const source = rawRun({
      run: {
        projectSnapshot: {
          name: "Snapshot Name",
          baseBranch: "release",
          policy: { autonomy: 5, allowedModels: ["m1#low"], maxAttempts: 4 },
        },
      },
      project: {
        id: "exemplo",
        name: "Live Changed Name",
        baseBranch: "main",
        policy: { autonomy: 0, allowedModels: ["other#low"], maxAttempts: 1 },
      },
    });
    const first = buildHistoricalCaseFromRun(source);
    expect(first.input.project).toEqual({
      id: "exemplo",
      name: "Snapshot Name",
      baseBranch: "release",
      autonomy: 5,
      allowedModels: ["m1#low"],
      maxAttempts: 4,
    });
    const mutated = buildHistoricalCaseFromRun({
      ...source,
      project: {
        id: "exemplo",
        name: "Another Live Name",
        baseBranch: "develop",
        policy: { autonomy: 9, allowedModels: ["z#high"], maxAttempts: 9 },
      },
    });
    expect(mutated.input).toEqual(first.input);
    expect(mutated.inputChecksum).toBe(first.inputChecksum);
    const setA = buildHistoricalCaseSet(
      {
        id: "immutable-project",
        title: "Snapshot",
        description: null,
        cases: [first],
      },
      1,
    );
    const setB = buildHistoricalCaseSet(
      {
        id: "immutable-project",
        title: "Snapshot",
        description: null,
        cases: [mutated],
      },
      1,
    );
    expect(setB.hash).toBe(setA.hash);
  });
});

describe("historical case set versioning", () => {
  const caseA = buildHistoricalCaseFromRun(rawRun());
  const caseB = buildHistoricalCaseFromRun(
    rawRun({
      run: {
        id: runIdB,
        ticketRef: "exemplo#43",
        status: "failed",
        prompt: "Corrigir migração",
        modelTier: "standard",
        result: {},
      },
    }),
  );

  test("canonicalizes cases, hashes content and validates immutably", () => {
    const content = {
      id: "exemplo-history",
      title: "Casos históricos do Exemplo",
      description: "Amostra para avaliação.",
      cases: [caseB, caseA],
    };
    const set = buildHistoricalCaseSet(content, 1);
    expect(set.version).toBe(1);
    expect(set.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(set.cases.map((entry) => entry.caseId)).toEqual([runIdA, runIdB]);
    const reordered = buildHistoricalCaseSet(
      { ...content, cases: [caseA, caseB] },
      1,
    );
    expect(reordered.hash).toBe(set.hash);
    expect(reordered).toEqual(set);
    expect(
      buildHistoricalCaseSet({ ...content, title: "Outro título" }, 1).hash,
    ).not.toBe(set.hash);
    expect(buildHistoricalCaseSet(content, 2).hash).not.toBe(set.hash);

    const validated = validateHistoricalCaseSet(set);
    expect(validated.ok).toBe(true);
    if (validated.ok) expect(validated.caseSet).toEqual(set);

    const tampered = validateHistoricalCaseSet({
      ...set,
      hash: "0".repeat(64),
    });
    expect(tampered.ok).toBe(false);
    if (!tampered.ok) expect(tampered.reasons).toContain("hash-mismatch");
  });

  test("rejects malformed, duplicated, secret-bearing and inconsistent cases", () => {
    const validContent = {
      id: "exemplo-history",
      title: "Casos históricos",
      description: null,
      cases: [caseA],
    };
    expect(validateHistoricalCaseSetContent(validContent).ok).toBe(true);

    const rejected = [
      { ...validContent, id: "id com espaço" },
      { ...validContent, cases: [] },
      { ...validContent, cases: [caseA, caseA] },
      { ...validContent, title: `título token=${secret}` },
      {
        ...validContent,
        cases: [{ ...caseA, inputChecksum: "0".repeat(64) }],
      },
      {
        ...validContent,
        cases: [
          {
            ...caseA,
            outcome: { ...caseA.outcome, status: "running" },
          },
        ],
      },
      {
        ...validContent,
        cases: [{ ...caseA, extra: "não permitido" }],
      },
      {
        ...validContent,
        cases: [
          {
            ...caseA,
            outcome: { ...caseA.outcome, extra: "não permitido" },
          },
        ],
      },
      {
        ...validContent,
        cases: [
          {
            ...caseA,
            input: {
              ...caseA.input,
              conversation: "conversa completa",
            },
          },
        ],
      },
    ];
    for (const candidate of rejected) {
      const result = validateHistoricalCaseSetContent(candidate);
      expect(result.ok).toBe(false);
    }
  });

  test("orders cases by code point instead of locale and preserves hash reproducibility", () => {
    const upper = buildHistoricalCaseFromRun(
      rawRun({
        run: {
          id: runIdB,
          ticketRef: "exemplo#B",
          prompt: "Case B",
          status: "failed",
          result: {},
        },
      }),
      { caseId: "B-case" },
    );
    const lower = buildHistoricalCaseFromRun(
      rawRun({
        run: {
          id: runIdA,
          ticketRef: "exemplo#a",
          prompt: "Case a",
        },
      }),
      { caseId: "a-case" },
    );
    const ordered = buildHistoricalCaseSet(
      {
        id: "code-point-history",
        title: "Code point",
        description: null,
        cases: [lower, upper],
      },
      1,
    );
    expect(ordered.cases.map((entry) => entry.caseId)).toEqual([
      "B-case",
      "a-case",
    ]);
    const reversed = buildHistoricalCaseSet(
      {
        id: "code-point-history",
        title: "Code point",
        description: null,
        cases: [upper, lower],
      },
      1,
    );
    expect(reversed.hash).toBe(ordered.hash);
  });

  test("preserves multiple content validation reasons when validating a case set", () => {
    const validContent = {
      id: "exemplo-history",
      title: "Casos históricos",
      description: null,
      cases: [caseA],
    };
    const valid = buildHistoricalCaseSet(validContent, 1);
    const invalid = validateHistoricalCaseSet(
      {
        ...valid,
        id: "id com espaço",
        title: `título token=${secret}`,
        cases: [caseA, caseA],
        version: 0,
        hash: "not-a-hash",
      },
      { knownSecrets: [] },
    );
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.reasons).toEqual(
        expect.arrayContaining([
          "invalid-case-set",
          "duplicate-id",
          "forbidden-content",
          "version-invalid",
          "hash-mismatch",
        ]),
      );
      expect(invalid.errors.length).toBeGreaterThan(3);
      expect(JSON.stringify(invalid)).not.toContain(secret);
    }
  });

  test("plans versions idempotently, appends on change and refuses conflicts", () => {
    const content = {
      id: "exemplo-history",
      title: "Casos históricos",
      description: null,
      cases: [caseA],
    };
    const v1 = buildHistoricalCaseSet(content, 1);
    const created = planHistoricalCaseSetVersion({
      content,
      existing: [],
    });
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(created.action).toBe("created");
      expect(created.caseSet).toEqual(v1);
    }
    const existing = planHistoricalCaseSetVersion({
      content,
      existing: [v1],
    });
    expect(existing.ok).toBe(true);
    if (existing.ok) {
      expect(existing.action).toBe("existing");
      expect(existing.caseSet).toEqual(v1);
    }
    const changedContent = { ...content, cases: [caseA, caseB] };
    const v2Plan = planHistoricalCaseSetVersion({
      content: changedContent,
      existing: [v1],
    });
    expect(v2Plan.ok).toBe(true);
    if (v2Plan.ok) {
      expect(v2Plan.action).toBe("created");
      expect(v2Plan.caseSet.version).toBe(2);
      expect(v2Plan.caseSet.hash).not.toBe(v1.hash);
    }
    const conflict = planHistoricalCaseSetVersion({
      content: changedContent,
      existing: [v1],
      requestedVersion: 1,
    });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.reason).toBe("version-conflict");
    const wrongNext = planHistoricalCaseSetVersion({
      content: changedContent,
      existing: [v1],
      requestedVersion: 3,
    });
    expect(wrongNext.ok).toBe(false);
    if (!wrongNext.ok) expect(wrongNext.reason).toBe("version-conflict");
    const skipFirst = planHistoricalCaseSetVersion({
      content,
      existing: [],
      requestedVersion: 3,
    });
    expect(skipFirst.ok).toBe(false);
    if (!skipFirst.ok) expect(skipFirst.reason).toBe("version-conflict");
    const explicitFirst = planHistoricalCaseSetVersion({
      content,
      existing: [],
      requestedVersion: 1,
    });
    expect(explicitFirst.ok).toBe(true);
    if (explicitFirst.ok) {
      expect(explicitFirst.action).toBe("created");
      expect(explicitFirst.caseSet.version).toBe(1);
    }
    const invalidVersion = planHistoricalCaseSetVersion({
      content,
      existing: [],
      requestedVersion: 0,
    });
    expect(invalidVersion.ok).toBe(false);
    if (!invalidVersion.ok) expect(invalidVersion.reason).toBe("invalid-version");
  });
});

describe("historical evaluation with fixture adapter", () => {
  const caseA = buildHistoricalCaseFromRun(rawRun());
  const caseB = buildHistoricalCaseFromRun(
    rawRun({
      run: {
        id: runIdB,
        ticketRef: "exemplo#43",
        status: "failed",
        prompt: "Corrigir migração",
        modelTier: "standard",
        result: {},
      },
    }),
  );
  const caseSet = buildHistoricalCaseSet(
    {
      id: "exemplo-history",
      title: "Casos históricos",
      description: null,
      cases: [caseA, caseB],
    },
    1,
  );
  const outcomeDefinition = buildDecisionModelDefinition(
    {
      id: "expected-outcome",
      title: "Desfecho esperado",
      question: "Qual desfecho é esperado para este Run?",
      alternatives: [
        { id: "succeeded", label: "Sucesso" },
        { id: "failed", label: "Falha" },
        { id: "blocked", label: "Bloqueado" },
      ],
      thresholds: [
        { id: "min-confidence", metric: "confidence", operator: ">=", value: 0.6 },
      ],
    },
    1,
  );

  test("evaluates multiple models and versions over the same case set with agreement, cost, latency and failures", async () => {
    const modelA = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "1.0.0" },
      costPerCallUsd: 0.0025,
      select: (request) => ({
        recommendedAlternative:
          request.input.run.id === runIdA ? "succeeded" : "failed",
        confidence: 0.8,
        justification: "Recomendação de fixture.",
      }),
    });
    const modelB = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "2.0.0" },
      costPerCallUsd: 0.005,
      select: () => ({
        recommendedAlternative: "failed",
        confidence: 0.7,
        justification: "Sempre falha no fixture.",
      }),
    });
    const first = await evaluateHistoricalCaseSet(modelA, {
      definition: outcomeDefinition,
      caseSet,
    });
    expect(first.definition).toEqual({
      id: "expected-outcome",
      version: 1,
      hash: outcomeDefinition.hash,
    });
    expect(first.caseSet).toEqual({
      id: "exemplo-history",
      version: 1,
      hash: caseSet.hash,
    });
    expect(first.model).toEqual({ id: "fixture-model", version: "1.0.0" });
    expect(first.advisoryOnly).toBe(true);
    expect(first.authorizesEffect).toBe(false);
    expect(first.cases).toHaveLength(2);
    expect(first.cases[0]).toMatchObject({
      caseId: runIdA,
      runId: runIdA,
      inputChecksum: caseA.inputChecksum,
      outcomeAlternative: "succeeded",
      status: "recommended",
      recommendedAlternative: "succeeded",
      alternativeLabel: "Sucesso",
      confidence: 0.8,
      agreed: true,
      failure: null,
      costUsd: 0.0025,
    });
    expect(first.cases[1]).toMatchObject({
      caseId: runIdB,
      runId: runIdB,
      outcomeAlternative: "failed",
      recommendedAlternative: "failed",
      agreed: true,
    });
    expect(first.cases[0]!.latencyMs).toBeGreaterThanOrEqual(0);
    expect(first.summary).toMatchObject({
      totalCases: 2,
      recommendedCases: 2,
      failedCases: 0,
      failuresByReason: {},
      agreement: {
        comparableCases: 2,
        agreedCases: 2,
        agreementRate: 1,
      },
      cost: {
        currency: "USD",
        measuredCases: 2,
        totalUsd: 0.005,
        averageUsd: 0.0025,
      },
    });
    expect(first.summary.latency.totalMs).toBeGreaterThanOrEqual(
      first.summary.latency.maxMs,
    );

    const second = await evaluateHistoricalCaseSet(modelB, {
      definition: outcomeDefinition,
      caseSet,
    });
    expect(second.model).toEqual({ id: "fixture-model", version: "2.0.0" });
    expect(second.cases.map((entry) => entry.agreed)).toEqual([false, true]);
    expect(second.summary.agreement).toEqual({
      comparableCases: 2,
      agreedCases: 1,
      agreementRate: 0.5,
    });
    expect(second.summary.cost).toMatchObject({
      measuredCases: 2,
      totalUsd: 0.01,
      averageUsd: 0.005,
    });

    const repeated = await evaluateHistoricalCaseSet(modelA, {
      definition: outcomeDefinition,
      caseSet,
    });
    expect(
      repeated.cases.map((entry) => ({
        caseId: entry.caseId,
        recommendedAlternative: entry.recommendedAlternative,
        agreed: entry.agreed,
        inputChecksum: entry.inputChecksum,
        outcome: entry.outcome,
      })),
    ).toEqual(
      first.cases.map((entry) => ({
        caseId: entry.caseId,
        recommendedAlternative: entry.recommendedAlternative,
        agreed: entry.agreed,
        inputChecksum: entry.inputChecksum,
        outcome: entry.outcome,
      })),
    );
    expect(repeated.definition).toEqual(first.definition);
    expect(repeated.caseSet).toEqual(first.caseSet);
  });

  test("records adapter failures without aborting and keeps records secret-free", async () => {
    const localSecret = "sk-secret-value-1234567890abcdefghijklmnop";
    const failing = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "1.0.0" },
      select: () => ({
        recommendedAlternative: "succeeded",
        confidence: 0.1,
        justification: `Resposta com ${localSecret}`,
      }),
    });
    const evaluation = await evaluateHistoricalCaseSet(failing, {
      definition: outcomeDefinition,
      caseSet,
      knownSecrets: [localSecret],
    });
    expect(evaluation.summary.failedCases).toBe(2);
    expect(evaluation.summary.failuresByReason).toEqual({
      "invalid-response": 2,
    });
    expect(evaluation.summary.agreement).toEqual({
      comparableCases: 0,
      agreedCases: 0,
      agreementRate: null,
    });
    expect(evaluation.summary.cost).toEqual({
      currency: "USD",
      measuredCases: 0,
      totalUsd: null,
      averageUsd: null,
    });
    for (const entry of evaluation.cases) {
      expect(entry.status).toBe("failed");
      expect(entry.recommendedAlternative).toBeNull();
      expect(entry.agreed).toBeNull();
      expect(entry.failure?.reason).toBe("invalid-response");
      expect(entry.latencyMs).toBeGreaterThanOrEqual(0);
      expect(entry.costUsd).toBeNull();
    }
    expect(JSON.stringify(evaluation)).not.toContain(localSecret);
    expect(JSON.stringify(evaluation)).not.toContain(secret);
  });
});
