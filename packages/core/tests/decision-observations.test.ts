import { describe, expect, test } from "bun:test";
import {
  buildDecisionModelDefinition,
  buildDecisionObservationCleanup,
  buildDecisionObservationEffectiveChoice,
  buildDecisionObservationInput,
  buildDecisionObservationOutcome,
  buildDecisionObservationPolicy,
  classifyTicket,
  createFixtureDecisionModelAdapter,
  evaluateDecisionObservationAgreement,
  normalizeDecisionModelCost,
  summarizeDecisionObservationMetrics,
  type DecisionObservationRecord,
  parseDecisionObservationConfig,
} from "../index";

describe("decision observation configuration", () => {
  test("parses a project observation version and ignores disabled policies", () => {
    const parsed = parseDecisionObservationConfig({
      definitionId: "effort-selection",
      definitionVersion: 2,
    });
    expect(parsed).toEqual({
      ok: true,
      config: { definitionId: "effort-selection", definitionVersion: 2 },
    });
    expect(
      parseDecisionObservationConfig(
        {
          definitionId: "effort-selection",
          definitionVersion: 2,
        },
        { knownSecrets: ["internal-secret-value"] },
      ),
    ).toEqual({
      ok: true,
      config: { definitionId: "effort-selection", definitionVersion: 2 },
    });
    expect(
      parseDecisionObservationConfig(
        {
          definitionId: "effort-selection",
          definitionVersion: 2,
          reason: "internal-secret-value",
        },
        { knownSecrets: ["internal-secret-value"] },
      ).ok,
    ).toBe(false);
  });

  test("rejects malformed or secret-bearing observation configurations", () => {
    for (const raw of [
      null,
      {},
      { definitionId: "effort-selection" },
      { definitionId: "effort-selection", definitionVersion: 0 },
      { definitionId: "effort-selection", definitionVersion: 1.5 },
      { definitionId: "bad id", definitionVersion: 1 },
      { definitionId: "effort-selection", definitionVersion: 1, extra: true },
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        definitionVersionHash: "ghp_abcdefghijklmnopqrstuvwxyz123456",
      },
    ]) {
      const parsed = parseDecisionObservationConfig(raw);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.errors.length).toBeGreaterThan(0);
        expect(JSON.stringify(parsed.errors)).not.toContain("ghp_");
      }
    }
  });
});

const observationDefinition = buildDecisionModelDefinition(
  {
    id: "effort-selection",
    title: "Escolha de esforço",
    question: "Qual esforço é adequado para este ticket?",
    alternatives: [
      { id: "low", label: "Baixo" },
      { id: "medium", label: "Médio" },
      { id: "high", label: "Alto" },
    ],
  },
  1,
);

const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";

describe("decision observation audit builders", () => {
  test("builds a sanitized input snapshot without secrets or conversation", () => {
    const input = buildDecisionObservationInput(
      {
        run: {
          id: "run-1",
          ticketRef: "TICKET-62",
          prompt: `Revisar contrato\n\ntoken=${secret}\nmensagem longa`,
          task: "explore",
          status: "queued",
          priority: 40,
          modelTier: "economy",
          requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
          labels: ["triagem", `token=${secret}`],
          baseRef: null,
          baseCommit: "a".repeat(40),
        },
        project: {
          id: "project-1",
          name: "Projeto <Teste>",
          baseBranch: "dev",
          policy: {
            autonomy: 2,
            allowedModels: ["model-a#low", `token=${secret}`],
            maxAttempts: 3,
            credentials: "must-not-enter",
          },
        },
      },
      { knownSecrets: [secret] },
    );
    expect(input).toMatchObject({
      version: 1,
      kind: "decision-input",
      ticket: {
        ref: "TICKET-62",
        title: "TICKET-62",
      },
      run: {
        id: "run-1",
        task: "explore",
        status: "queued",
        priority: 40,
        modelTier: "economy",
        requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
        baseRef: "refs/remotes/origin/dev",
        baseCommit: "a".repeat(40),
      },
      project: {
        id: "project-1",
        name: "Projeto <Teste>",
        baseBranch: "dev",
        autonomy: 2,
        maxAttempts: 3,
      },
    });
    expect(input.ticket.labels).toContain("triagem");
    expect(JSON.stringify(input)).not.toContain(secret);
    expect(JSON.stringify(input)).not.toContain("credentials");
    expect(JSON.stringify(input)).not.toContain("must-not-enter");
    expect(input.ticket.body).not.toContain(secret);
    expect(input.project.allowedModels).toContain("model-a#low");
  });

  test("bounds ticket text so a long Run prompt is not copied in full", () => {
    const marker = "TAIL-OF-PROMPT-MUST-NOT-LEAK";
    const input = buildDecisionObservationInput({
      run: {
        id: "run-long-prompt",
        ticketRef: "TICKET-LONG",
        prompt: `${"Ajuste simples ".repeat(250)}\n${marker}`,
        task: "explore",
        status: "queued",
        priority: 50,
        modelTier: "economy",
        requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
      },
      project: {
        id: "project-1",
        name: "Projeto",
        baseBranch: "dev",
        policy: { autonomy: 1, allowedModels: [] },
      },
    });
    expect(input.ticket.body?.length ?? 0).toBeLessThanOrEqual(2_000);
    expect(JSON.stringify(input)).not.toContain(marker);
    expect(input.ticket.body ?? "").not.toBe(
      `${"Ajuste simples ".repeat(250)}\n${marker}`,
    );
  });

  test("builds the applicable policy with explicit observation-only flags", () => {
    const policy = buildDecisionObservationPolicy({
      definition: observationDefinition,
      project: {
        autonomy: 2,
        allowedModels: ["model-a#low"],
        maxAttempts: 3,
      },
    });
    expect(policy).toEqual({
      mode: "observation",
      observationOnly: true,
      authorizesEffect: false,
      influencesSelection: false,
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: observationDefinition.hash,
      autonomy: 2,
      allowedModels: ["model-a#low"],
      maxAttempts: 3,
    });
  });

  test("records the deterministic effective choice with optional sanitized selection", () => {
    const classification = classifyTicket({
      title: "Migração de permissão",
      body: "Ajustar contrato concorrente",
    });
    const choice = buildDecisionObservationEffectiveChoice(
      {
        run: {
          modelTier: classification.recommendedModelTier,
          classification,
          selection: {
            selectedRunnerId: "runner-1",
            selectedRunnerName: `Runner ${secret}`,
            selectedProfile: "local",
            selectedFitRank: 0,
            selectedHeadroom: 12.5,
            reasons: ["ok"],
          },
        },
      },
      { knownSecrets: [secret] },
    );
    expect(choice.source).toBe("deterministic");
    expect(choice.modelTier).toBe(classification.recommendedModelTier);
    expect(choice.effort).toBe(classification.recommendedEffort);
    expect(choice.reasons).toEqual(classification.recommendation.reasons);
    expect(choice.selection).toMatchObject({
      runnerId: "runner-1",
      profile: "local",
      fitRank: 0,
      headroom: 12.5,
    });
    expect(JSON.stringify(choice)).not.toContain(secret);
  });

  test("records the real outcome and cleanup separately without leaking secrets", () => {
    const outcome = buildDecisionObservationOutcome(
      {
        status: "failed",
        effectiveModelTier: "premium",
        effectiveEffort: "high",
        result: {
          failure: {
            category: "environment",
            cause: "resource-pressure",
            functionalRegression: false,
            retryable: true,
            fallback: { dimension: "runner", reason: "environment:resource-pressure" },
            evidence: [
              {
                source: "capacity-stage",
                type: "stage",
                value: "pressure",
              },
            ],
            classifiedAt: "2026-12-18T16:00:00.000Z",
          },
        },
        error: `falha com token=${secret}`,
        finishedAt: "2026-12-18T16:01:00.000Z",
      },
      { knownSecrets: [secret] },
    );
    expect(outcome).toMatchObject({
      status: "failed",
      successful: false,
      finishedAt: "2026-12-18T16:01:00.000Z",
      effectiveModelTier: "premium",
      effectiveEffort: "high",
      failure: {
        category: "environment",
        cause: "resource-pressure",
        functionalRegression: false,
        retryable: true,
      },
    });
    expect(outcome.error).not.toBeNull();
    expect(outcome.error).not.toContain(secret);
    expect(
      buildDecisionObservationOutcome({
        status: "succeeded",
        finishedAt: new Date("2026-12-18T16:01:00.000Z"),
      }).finishedAt,
    ).toBe("2026-12-18T16:01:00.000Z");

    const cleanup = buildDecisionObservationCleanup(
      {
        status: "succeeded",
        result: {
          cleanup: {
            outcome: "completed",
            reasons: [`delivery persisted token=${secret}`],
            worktreeRemoved: true,
            resourcesRemoved: ["temp-dir:run-1"],
            resourcesPreserved: [],
            recoveryReferences: [],
          },
        },
      },
      { knownSecrets: [secret] },
    );
    expect(cleanup.state).toBe("cleaned");
    expect(cleanup.worktreeRemoved).toBe(true);
    expect(cleanup.resourcesRemoved).toEqual(["temp-dir:run-1"]);
    expect(JSON.stringify(cleanup)).not.toContain(secret);

    const fromEvent = buildDecisionObservationCleanup({
      status: "blocked",
      result: {},
      cleanupEvent: {
        cleanup: {
          outcome: "deferred",
          allowed: false,
          worktreeRemoved: false,
          reasons: ["active consumer"],
        },
      },
    });
    expect(fromEvent.state).toBe("deferred");
    expect(fromEvent.worktreeRemoved).toBe(false);

    const pending = buildDecisionObservationCleanup({
      status: "queued",
      result: null,
    });
    expect(pending.state).toBe("pending");
  });

  test("derives agreement between recommendation and real outcome without guessing unmapped alternatives", () => {
    expect(
      evaluateDecisionObservationAgreement({
        alternatives: observationDefinition.alternatives,
        recommendation: { recommendedAlternative: "medium" },
        outcome: null,
        effectiveChoice: { modelTier: "standard", effort: "medium" },
      }),
    ).toBeNull();

    const agreed = evaluateDecisionObservationAgreement({
      alternatives: observationDefinition.alternatives,
      recommendation: { recommendedAlternative: "medium" },
      outcome: {
        status: "succeeded",
        successful: true,
        effectiveModelTier: "standard",
        effectiveEffort: "medium",
      },
      effectiveChoice: { modelTier: "economy", effort: "low" },
    });
    expect(agreed).toMatchObject({
      comparable: true,
      agreed: true,
      basis: "outcome-tier",
      recommendedAlternative: "medium",
      actualAlternative: "medium",
    });

    const disagreed = evaluateDecisionObservationAgreement({
      alternatives: observationDefinition.alternatives,
      recommendation: { recommendedAlternative: "high" },
      outcome: {
        status: "succeeded",
        successful: true,
        effectiveModelTier: "economy",
        effectiveEffort: "low",
      },
      effectiveChoice: { modelTier: "economy", effort: "low" },
    });
    expect(disagreed).toMatchObject({
      comparable: true,
      agreed: false,
      basis: "outcome-tier",
      recommendedAlternative: "high",
      actualAlternative: "low",
    });

    // Explicit documented fallback when legacy outcomes lack tier/effort facts.
    const fallbackChoice = evaluateDecisionObservationAgreement({
      alternatives: observationDefinition.alternatives,
      recommendation: { recommendedAlternative: "high" },
      outcome: { status: "succeeded", successful: true },
      effectiveChoice: { modelTier: "economy", effort: "low" },
    });
    expect(fallbackChoice).toMatchObject({
      comparable: true,
      agreed: false,
      basis: "effective-choice",
      recommendedAlternative: "high",
      actualAlternative: "low",
    });

    const outcomeDefinition = buildDecisionModelDefinition(
      {
        id: "run-outcome",
        question: "Este Run vai terminar com sucesso?",
        alternatives: [
          { id: "succeeded", label: "Sim" },
          { id: "failed", label: "Não" },
        ],
      },
      1,
    );
    expect(
      evaluateDecisionObservationAgreement({
        alternatives: outcomeDefinition.alternatives,
        recommendation: { recommendedAlternative: "succeeded" },
        outcome: { status: "succeeded", successful: true },
        effectiveChoice: { modelTier: "economy", effort: "low" },
      }),
    ).toMatchObject({
      comparable: true,
      agreed: true,
      basis: "outcome-status",
      actualAlternative: "succeeded",
    });

    const unmapped = evaluateDecisionObservationAgreement({
      alternatives: [
        { id: "yes", label: "Sim" },
        { id: "no", label: "Não" },
      ],
      recommendation: { recommendedAlternative: "yes" },
      outcome: { status: "succeeded", successful: true },
      effectiveChoice: { modelTier: "economy", effort: "low" },
    });
    expect(unmapped).toMatchObject({
      comparable: false,
      agreed: null,
      basis: "unmapped",
    });

    const fallback = evaluateDecisionObservationAgreement({
      alternatives: observationDefinition.alternatives,
      recommendation: null,
      outcome: { status: "succeeded", successful: true },
      effectiveChoice: { modelTier: "economy", effort: "low" },
    });
    expect(fallback).toMatchObject({
      comparable: false,
      agreed: null,
      basis: "no-recommendation",
    });
  });

  test("summarizes agreement, cost, latency and failures for observation metrics", () => {
    expect(normalizeDecisionModelCost({ amount: 0.25, currency: "usd" })).toEqual({
      amount: 0.25,
      currency: "USD",
    });
    expect(normalizeDecisionModelCost({ amount: -1, currency: "USD" })).toBeNull();
    expect(normalizeDecisionModelCost({ amount: 1, currency: "" })).toBeNull();
    expect(normalizeDecisionModelCost({ amount: 1, currency: "USD", extra: 1 })).toBeNull();

    const fixture = createFixtureDecisionModelAdapter({
      cost: { amount: 0.25, currency: "usd" },
      select: () => ({
        recommendedAlternative: "low",
        confidence: 0.8,
        justification: "Fixture.",
      }),
    });
    expect((fixture as { cost?: unknown }).cost).toEqual({
      amount: 0.25,
      currency: "USD",
    });

    const baseRecord = (
      overrides: Partial<DecisionObservationRecord>,
    ): DecisionObservationRecord => ({
      id: "observation-1",
      runId: "run-1",
      projectId: "project-1",
      status: "recommended",
      mode: "observation",
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: observationDefinition.hash,
      model: { id: "fixture-model", version: "1.0.0" },
      input: buildDecisionObservationInput({
        run: {
          id: "run-1",
          ticketRef: "TICKET-62",
          prompt: "texto",
          task: "explore",
          status: "queued",
          priority: 50,
          modelTier: "economy",
          requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
        },
        project: {
          id: "project-1",
          name: "Projeto",
          baseBranch: "dev",
          policy: { autonomy: 1, allowedModels: [] },
        },
      }),
      inputChecksum: "a".repeat(64),
      policy: buildDecisionObservationPolicy({
        definition: observationDefinition,
        project: { autonomy: 1, allowedModels: [], maxAttempts: null },
      }),
      alternatives: observationDefinition.alternatives,
      recommendation: {
        definitionId: observationDefinition.id,
        definitionVersion: observationDefinition.version,
        definitionHash: observationDefinition.hash,
        model: { id: "fixture-model", version: "1.0.0" },
        recommendedAlternative: "low",
        alternativeLabel: "Baixo",
        confidence: 0.8,
        justification: "Fixture.",
        advisoryOnly: true,
        authorizesEffect: false,
      },
      failure: null,
      effectiveChoice: {
        source: "deterministic",
        modelTier: "economy",
        effort: "low",
        reasons: ["Classificação determinística."],
        selection: null,
      },
      outcome: {
        status: "succeeded",
        successful: true,
        finishedAt: "2026-12-18T16:00:00.000Z",
        error: null,
        effectiveModelTier: "economy",
        effectiveEffort: "low",
        failure: null,
      },
      cleanup: {
        state: "cleaned",
        worktreeRemoved: true,
        reasons: ["delivery persisted"],
        resourcesRemoved: [],
        resourcesPreserved: [],
        recoveryReferences: [],
      },
      agreement: {
        comparable: true,
        agreed: true,
        basis: "outcome-tier",
        recommendedAlternative: "low",
        actualAlternative: "low",
        reason: "Recomendação coincide com a escolha determinística efetiva.",
      },
      latencyMs: 100,
      cost: { amount: 0.1, currency: "USD" },
      createdAt: "2026-12-18T15:00:00.000Z",
      evaluatedAt: "2026-12-18T15:00:01.000Z",
      updatedAt: "2026-12-18T16:00:00.000Z",
      ...overrides,
    });

    const records: DecisionObservationRecord[] = [
      baseRecord({}),
      baseRecord({
        id: "observation-2",
        runId: "run-2",
        recommendation: {
          ...baseRecord({}).recommendation!,
          recommendedAlternative: "high",
          alternativeLabel: "Alto",
        },
        agreement: {
          comparable: true,
          agreed: false,
          basis: "outcome-tier",
          recommendedAlternative: "high",
          actualAlternative: "low",
          reason: "Recomendação diverge da escolha determinística efetiva.",
        },
        latencyMs: 300,
        cost: { amount: 0.3, currency: "USD" },
      }),
      baseRecord({
        id: "observation-3",
        runId: "run-3",
        status: "fallback",
        recommendation: null,
        failure: {
          reason: "timeout",
          retryable: true,
          status: null,
          message: "decision model request timed out after 50ms",
          outputReasons: [],
        },
        agreement: {
          comparable: false,
          agreed: null,
          basis: "no-recommendation",
          recommendedAlternative: null,
          actualAlternative: null,
          reason: "Sem recomendação válida; regras determinísticas permaneceram efetivas.",
        },
        latencyMs: 50,
        cost: null,
      }),
      baseRecord({
        id: "observation-4",
        runId: "run-4",
        status: "pending",
        recommendation: null,
        outcome: null,
        cleanup: null,
        agreement: null,
        latencyMs: null,
        cost: null,
      }),
    ];
    const metrics = summarizeDecisionObservationMetrics(records);
    expect(metrics.total).toBe(4);
    expect(metrics.pending).toBe(1);
    expect(metrics.recommended).toBe(2);
    expect(metrics.fallback).toBe(1);
    expect(metrics.failures).toEqual({ total: 1, byReason: { timeout: 1 } });
    expect(metrics.agreement).toEqual({
      comparable: 2,
      agreed: 1,
      disagreed: 1,
      rate: 0.5,
    });
    expect(metrics.latency).toEqual({
      samples: 3,
      totalMs: 450,
      averageMs: 150,
      maxMs: 300,
    });
    expect(metrics.cost).toEqual({
      reported: 2,
      totalByCurrency: { USD: 0.4 },
    });
    expect(metrics.byModel["fixture-model@1.0.0"]).toMatchObject({
      modelId: "fixture-model",
      modelVersion: "1.0.0",
      total: 4,
      recommended: 2,
      fallback: 1,
      comparable: 2,
      agreed: 1,
      agreementRate: 0.5,
    });
    expect(metrics.byDefinition["effort-selection@1"]).toMatchObject({
      definitionId: "effort-selection",
      definitionVersion: 1,
      total: 4,
      recommended: 2,
      fallback: 1,
      comparable: 2,
      agreed: 1,
      agreementRate: 0.5,
    });
  });
});
