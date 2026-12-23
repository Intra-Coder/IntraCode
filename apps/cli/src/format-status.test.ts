import { describe, expect, test } from "bun:test";
import {
  classifyTicket,
  formatAge,
  formatBytes,
  formatCacheBudgetLine,
  formatClassificationLines,
  formatKindSummaryLine,
  formatPendingCounts,
  formatPendingSummaryLines,
  formatRunnerSignals,
  type PendingResourceSummary,
} from "@software-factory/core";
import {
  formatAcceptanceState,
  formatDecisionActivationConfig,
  formatDecisionDefinitionLines,
  formatDecisionDefinitionSummary,
  formatDecisionEvaluationComparisonRow,
  formatDecisionEvaluationLines,
  formatDecisionEvaluationSummary,
  formatDecisionObservationConfig,
  formatDecisionObservationLines,
  formatDecisionObservationMetrics,
  formatDecisionObservationSummary,
  formatDecisionsCenter,
  formatEnvironmentPublicationLine,
  formatHistoricalCaseSetLines,
  formatHistoricalCaseSetSummary,
  formatIntegrationRecordLine,
  formatLineageSummary,
  formatProofReadiness,
  formatProofStatusLine,
  formatPublicationSummary,
  formatQueueLine,
  formatQueueRegimeLine,
  formatRetentionItem,
  formatRetentionPolicy,
  formatRetentionSummary,
  formatReviewStatusLine,
  formatRunFencingSummary,
  formatSelfMaintenanceStatus,
  formatReworkLineageLines,
  formatReworkStatusLine,
  formatRunnerStatus,
  formatValidationStatusLine,
  formatVisualCaptureContractLines,
  formatVisualEvidenceLines,
  formatVisualReviewLines,
  formatApprovedReferencesLines,
} from "./format-status";

export const sharedFormattingSummary: PendingResourceSummary = {
  totalCount: 3,
  ownedCount: 2,
  unknownCount: 1,
  approximateBytes: 1_572_864,
  oldestAgeSeconds: 3_661,
  generatedAt: "2026-12-17T12:00:00.000Z",
  byKind: [
    {
      kind: "temp-dir",
      count: 2,
      ownedCount: 1,
      unknownCount: 1,
      approximateBytes: 2_048,
      oldestAgeSeconds: 125,
    },
    {
      kind: "database",
      count: 1,
      ownedCount: 1,
      unknownCount: 0,
      approximateBytes: 0,
      oldestAgeSeconds: null,
    },
  ],
  cacheBudget: {
    totalBytes: 1_572_864,
    budgetBytes: 1_048_576,
    excessBytes: 524_288,
    overBudget: true,
    excessCount: 1,
  },
};

describe("shared CLI formatting contract", () => {
  test("formats the deterministic classification dimensions, reasons and recommendation", () => {
    const classification = classifyTicket({
      title: "Migração de permissão de autorização",
      body: "Ajustar contrato concorrente e validar banco",
      labels: ["segurança"],
    });
    const lines = formatClassificationLines(classification);
    const rendered = lines.join("\n");
    expect(lines[0]).toBe(
      "Classificação: determinística · tier premium · esforço high",
    );
    expect(rendered).toContain("Complexidade: high — Complexidade alta");
    expect(rendered).toContain("Risco: high — Risco alto");
    expect(rendered).toContain("Reversibilidade: low — Reversibilidade baixa");
    expect(rendered).toContain("Recomendação: Classificação determinística");
    for (const label of [
      "Complexidade",
      "Escopo",
      "Risco",
      "Ambiguidade",
      "Especialização",
      "Contexto",
      "Ferramentas",
      "Recursos",
      "Verificabilidade",
      "Reversibilidade",
    ]) {
      expect(rendered).toContain(`${label}:`);
    }
    expect(lines).toHaveLength(12);
    expect(formatClassificationLines(null)).toEqual([]);
  });


  test("formats bytes, ages, counts, kinds and cache budget with one table", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1_024)).toBe("1.0 KiB");
    expect(formatBytes(1_572_864)).toBe("1.5 MiB");
    expect(formatAge(null)).toBe("—");
    expect(formatAge(45)).toBe("45s");
    expect(formatAge(125)).toBe("2m");
    expect(formatAge(3_661)).toBe("1h");
    expect(formatPendingCounts(sharedFormattingSummary)).toBe(
      "3 (2 próprios, 1 desconhecidos) · 1.5 MiB · mais antigo 1h",
    );
    expect(formatKindSummaryLine(sharedFormattingSummary.byKind[0]!)).toBe(
      "temp-dir: 2 (1 próprios, 1 desconhecidos) · 2.0 KiB · mais antigo 2m",
    );
    expect(formatKindSummaryLine(sharedFormattingSummary.byKind[1]!)).toBe(
      "database: 1 (1 próprios, 0 desconhecidos) · 0 B · mais antigo —",
    );
    expect(formatCacheBudgetLine(sharedFormattingSummary.cacheBudget!)).toBe(
      "Cache: 1.5 MiB de 1.0 MiB de orçamento · excedente 512.0 KiB (1)",
    );
    expect(formatPendingSummaryLines(sharedFormattingSummary)).toEqual([
      "Pendências: 3 (2 próprios, 1 desconhecidos) · 1.5 MiB · mais antigo 1h",
      "  temp-dir: 2 (1 próprios, 1 desconhecidos) · 2.0 KiB · mais antigo 2m",
      "  database: 1 (1 próprios, 0 desconhecidos) · 0 B · mais antigo —",
      "  Cache: 1.5 MiB de 1.0 MiB de orçamento · excedente 512.0 KiB (1)",
    ]);
  });


  test("renders runner status lines from actual metrics", () => {
    const lines = formatRunnerStatus({
      id: "fixture",
      name: "Fixture Runner",
      lastSeen: "2026-12-17T12:00:00.000Z",
      metrics: {
        stage: "pressure",
        freeDiskMb: 2048,
        availableMemoryMb: 4096,
        cpuCount: 4,
        load1: 2,
        pendingResources: sharedFormattingSummary,
      },
    });
    expect(lines[0]).toBe(
      "Runner Fixture Runner [fixture] · estágio pressure · disco 2.0 GiB · memória 4.0 GiB · load/CPU 0.50 · visto 2026-12-17T12:00:00.000Z",
    );
    expect(lines).toContain(
      "  Pendências: 3 (2 próprios, 1 desconhecidos) · 1.5 MiB · mais antigo 1h",
    );
    expect(lines).toContain(
      "    temp-dir: 2 (1 próprios, 1 desconhecidos) · 2.0 KiB · mais antigo 2m",
    );
    expect(lines).toContain(
      "    Cache: 1.5 MiB de 1.0 MiB de orçamento · excedente 512.0 KiB (1)",
    );
    const legacy = formatRunnerStatus({
      id: "legacy",
      name: "Legacy",
      lastSeen: "x",
      metrics: { stage: "normal", pending: 4 },
    });
    expect(legacy[1]).toBe("  Pendências: 4");
    expect(legacy.at(-1)).toBe(
      "  Sinais: nenhum sinal ampliado reportado",
    );
  });


  test("renders expanded runner signals and tolerates malformed pending entries", () => {
    const expanded = {
      stage: "pressure",
      freeDiskMb: 2048,
      availableMemoryMb: 4096,
      cpuCount: 4,
      load1: 2,
      cpuUsagePercent: 90,
      memoryPressure: "warning",
      swapUsedMb: 512,
      swapTotalMb: 2048,
      diskTrendMbPerHour: -12.5,
      networkRxBytes: 2048,
      networkTxBytes: 4096,
      power: { source: "battery", batteryPercent: 73, charging: false },
      temperatureCelsius: 42.5,
      dependencies: [
        { name: "git", status: "ok" },
        { name: "postgresql", status: "ok", detail: "connected" },
      ],
      activeProcesses: 88,
    };
    const lines = formatRunnerStatus({
      id: "expanded",
      name: "Expanded",
      lastSeen: "x",
      metrics: expanded,
    });
    expect(lines.at(-1)).toBe(`  Sinais: ${formatRunnerSignals(expanded)}`);
    const rendered = lines.join("\n");
    for (const token of [
      "CPU 90%",
      "pressão de memória warning",
      "swap 512/2048 MiB",
      "tendência de disco -12.5 MiB/h",
      "rede rx 2.0 KiB / tx 4.0 KiB",
      "energia battery 73% (descarregando)",
      "temperatura 42.5 °C",
      "dependências git=ok, postgresql=ok (connected)",
      "processos ativos 88",
    ]) {
      expect(rendered).toContain(token);
    }

    const malformed = formatRunnerStatus({
      id: "malformed",
      name: "Malformed",
      lastSeen: "x",
      metrics: {
        stage: "normal",
        pendingResources: {
          ...sharedFormattingSummary,
          byKind: [null] as never,
        },
      },
    });
    expect(malformed.join("\n")).not.toContain("undefined");
  });


  test("formats proof validity, stale reason and acceptance readiness", () => {
    expect(
      formatProofStatusLine({
        kind: "delivery",
        baseRef: "refs/remotes/origin/dev",
        baseCommit: "a".repeat(40),
        evaluatedCommit: "b".repeat(40),
        validity: "current",
      }),
    ).toBe(
      "delivery: current · base refs/remotes/origin/dev@aaaaaaaaaaaa · avaliado bbbbbbbbbbbb",
    );
    expect(
      formatProofStatusLine({
        kind: "verification",
        baseRef: "refs/remotes/origin/dev",
        baseCommit: "a".repeat(40),
        evaluatedCommit: "b".repeat(40),
        validity: "stale",
        staleReason: "base-advanced",
        staleDetails: { currentBaseCommit: "c".repeat(40) },
      }),
    ).toBe(
      "verification: stale (base-advanced) · base refs/remotes/origin/dev@aaaaaaaaaaaa · avaliado bbbbbbbbbbbb · base atual cccccccccccc",
    );
    expect(
      formatProofReadiness("acceptance", {
        allowed: true,
        mode: "acceptance",
      }),
    ).toBe("Aceite: permitido · provas atuais");
    expect(
      formatProofReadiness("acceptance", {
        allowed: false,
        mode: "acceptance",
        reasons: ["stale-proof"],
        requiredAction: "new-execution",
        staleProofs: [
          { kind: "delivery", reasons: ["base-advanced"] },
          { kind: "verification", reasons: ["base-advanced"] },
        ],
      }),
    ).toBe(
      "Aceite: recusado · stale-proof · ação new-execution · obsoletas delivery(base-advanced), verification(base-advanced)",
    );
    expect(
      formatProofReadiness("integration", {
        allowed: false,
        reasons: ["missing-proof"],
        requiredAction: "new-execution",
        missingKinds: ["validation"],
      }),
    ).toBe(
      "Integração: recusado · missing-proof · ação new-execution · faltam validation",
    );
  });


  test("formats versioned decision definitions with hash, alternatives and thresholds", () => {
    const definition = {
      definitionId: "effort-selection",
      version: 1,
      hash: "a".repeat(64),
      title: "Escolha de esforço",
      question: "Qual esforço é adequado para este ticket?",
      alternatives: [
        { id: "low", label: "Baixo" },
        { id: "high", label: "Alto" },
      ],
      thresholds: [
        { id: "min-confidence", metric: "confidence", operator: ">=", value: 0.6 },
      ],
      usedAt: null,
    };
    expect(formatDecisionDefinitionSummary(definition)).toBe(
      "effort-selection v1 · hash aaaaaaaaaaaa · usado —",
    );
    expect(formatDecisionDefinitionLines(definition)).toEqual([
      "effort-selection v1 · hash aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa · usado —",
      "título: Escolha de esforço",
      "pergunta: Qual esforço é adequado para este ticket?",
      "alternativas: low (Baixo), high (Alto)",
      "limiares: min-confidence confidence >= 0.6",
    ]);
    expect(
      formatDecisionDefinitionLines({
        definitionId: "empty",
        version: 2,
        hash: "b".repeat(64),
        usedAt: "2026-12-18T00:00:00.000Z",
      }),
    ).toEqual([
      "empty v2 · hash bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb · usado 2026-12-18T00:00:00.000Z",
      "título: —",
      "pergunta: —",
      "alternativas: —",
      "limiares: —",
    ]);
  });


  test("formats active decision classification, activation config and active history", () => {
    const classification = classifyTicket({
      title: "Corrigir texto do README",
      body: "Ajuste simples de redação",
    });
    const activeClassification = {
      ...classification,
      recommendedModelTier: "premium" as const,
      recommendedEffort: "high" as const,
      recommendation: {
        modelTier: "premium" as const,
        effort: "high" as const,
        source: "decision-model" as const,
        reasons: [
          "Modelo de decisão ativo effort-selection v1 recomendou high.",
          ...classification.recommendation.reasons,
        ],
      },
    };
    const classificationLines = formatClassificationLines(activeClassification);
    expect(classificationLines[0]).toBe(
      "Classificação: modelo de decisão ativo · tier premium · esforço high",
    );
    expect(formatDecisionActivationConfig({
      projectId: "project-1",
      enabled: true,
      config: {
        definitionId: "effort-selection",
        definitionVersion: 1,
        definitionHash: "a".repeat(64),
        evaluationId: "evaluation-1",
        model: { id: "fixture-model", version: "1.0.0" },
        decidedBy: "operator-1",
        reason: "Aprovada.",
        activatedAt: "2026-12-18T12:00:00.000Z",
      },
      definition: {
        definitionId: "effort-selection",
        version: 1,
        hash: "a".repeat(64),
      },
      evaluation: { id: "evaluation-1" },
    })).toBe(
      "Ativação de Modelo de decisão project-1: ativa · definição effort-selection v1 · hash aaaaaaaaaaaa · avaliação evaluation-1 · modelo fixture-model@1.0.0 · decidido por operator-1 · motivo Aprovada.",
    );
    expect(formatDecisionActivationConfig({
      projectId: "project-1",
      enabled: false,
      config: null,
    })).toBe("Ativação de Modelo de decisão project-1: desativada");

    const activeRecord = {
      id: "obs-1",
      runId: "run-1",
      projectId: "project-1",
      status: "recommended" as const,
      mode: "active" as const,
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: "a".repeat(64),
      model: { id: "fixture-model", version: "1.0.0" },
      input: null as never,
      inputChecksum: "b".repeat(64),
      policy: null as never,
      alternatives: [],
      recommendation: {
        recommendedAlternative: "high",
        alternativeLabel: "Alto",
        confidence: 0.9,
        justification: "Fixture.",
      } as never,
      failure: null,
      effectiveChoice: {
        source: "decision-model" as const,
        modelTier: "premium" as const,
        effort: "high" as const,
        reasons: [],
        selection: null,
      },
      outcome: null,
      cleanup: null,
      agreement: null,
      latencyMs: 120,
      cost: null,
      createdAt: "2026-12-18T15:00:00.000Z",
      evaluatedAt: "2026-12-18T15:00:01.000Z",
      updatedAt: "2026-12-18T16:00:00.000Z",
    };
    expect(formatDecisionObservationSummary(activeRecord)).toContain(
      "choice=premium/high",
    );
    expect(formatDecisionObservationLines(activeRecord).join("\n")).toContain(
      "modo=active",
    );
    expect(formatDecisionObservationLines(activeRecord).join("\n")).toContain(
      "escolha efetiva premium/high",
    );
  });


  test("formats observation mode configuration, audit records and metrics", () => {
    expect(
      formatDecisionObservationConfig({
        projectId: "project-1",
        enabled: true,
        config: { definitionId: "effort-selection", definitionVersion: 2 },
        definition: {
          definitionId: "effort-selection",
          version: 2,
          hash: "a".repeat(64),
        },
      }),
    ).toBe(
      "Modo de observação project-1: ativo · definição effort-selection v2 · hash aaaaaaaaaaaa",
    );
    expect(
      formatDecisionObservationConfig({
        projectId: "project-1",
        enabled: false,
        config: null,
      }),
    ).toBe("Modo de observação project-1: desativado");

    const record = {
      id: "obs-1",
      runId: "run-1",
      projectId: "project-1",
      status: "recommended" as const,
      mode: "observation" as const,
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: "a".repeat(64),
      model: { id: "fixture-model", version: "1.0.0" },
      input: null as never,
      inputChecksum: "b".repeat(64),
      policy: null as never,
      alternatives: [],
      recommendation: {
        recommendedAlternative: "high",
        alternativeLabel: "Alto",
        confidence: 0.9,
        justification: "Fixture.",
      } as never,
      failure: null,
      effectiveChoice: {
        source: "deterministic" as const,
        modelTier: "economy" as const,
        effort: "low" as const,
        reasons: [],
        selection: null,
      },
      outcome: {
        status: "succeeded" as const,
        successful: true,
        finishedAt: "2026-12-18T16:00:00.000Z",
        error: null,
        failure: null,
      },
      cleanup: {
        state: "cleaned" as const,
        worktreeRemoved: true,
        reasons: [],
        resourcesRemoved: [],
        resourcesPreserved: [],
        recoveryReferences: [],
      },
      agreement: {
        comparable: true,
        agreed: false,
        basis: "effective-choice" as const,
        recommendedAlternative: "high",
        actualAlternative: "low",
        reason: "Recomendação diverge da escolha determinística efetiva.",
      },
      latencyMs: 120,
      cost: { amount: 0.02, currency: "USD" },
      createdAt: "2026-12-18T15:00:00.000Z",
      evaluatedAt: "2026-12-18T15:00:01.000Z",
      updatedAt: "2026-12-18T16:00:00.000Z",
    };
    const summary = formatDecisionObservationSummary(record);
    expect(summary).toContain("run-1");
    expect(summary).toContain("recommended");
    expect(summary).toContain("effort-selection v1");
    expect(summary).toContain("fixture-model@1.0.0");
    expect(summary).toContain("rec=high");
    expect(summary).toContain("agreement=false");
    expect(summary).toContain("latency=120ms");
    expect(summary).toContain("cost=0.02 USD");
    const lines = formatDecisionObservationLines(record);
    expect(lines.join("\n")).toContain("Observação: recommended");
    expect(lines.join("\n")).toContain("recomendação high");
    expect(lines.join("\n")).toContain("concordância false");
    expect(lines.join("\n")).toContain("limpeza cleaned");

    const metrics = formatDecisionObservationMetrics({
      total: 4,
      pending: 1,
      recommended: 2,
      fallback: 1,
      failures: { total: 1, byReason: { timeout: 1 } },
      agreement: { comparable: 2, agreed: 1, disagreed: 1, rate: 0.5 },
      latency: { samples: 3, totalMs: 450, averageMs: 150, maxMs: 300 },
      cost: { reported: 2, totalByCurrency: { USD: 0.4 } },
      byDefinition: {},
      byModel: {},
    });
    expect(metrics[0]).toBe(
      "Observações: total=4 · recomendadas=2 · fallback=1 · pendentes=1",
    );
    expect(metrics[1]).toBe(
      "Concordância: 1/2 (50%) · concordantes=1 · divergentes=1",
    );
    expect(metrics[2]).toBe(
      "Latência: amostras=3 · média=150ms · máxima=300ms",
    );
    expect(metrics[3]).toBe("Custo: reportado=2 · USD=0.4");
    expect(metrics[4]).toBe("Falhas: 1 · timeout=1");
  });


  test("formats historical case sets and decisions evaluations for operators", () => {
    const caseSet = {
      setId: "exemplo-history",
      version: 1,
      hash: "a".repeat(64),
      title: "Casos históricos",
      description: "Amostra real sanitizada.",
      cases: [
        {
          caseId: "11111111-1111-4111-8111-111111111111",
          runId: "11111111-1111-4111-8111-111111111111",
          input: {
            ticket: { ref: "exemplo#42", title: "Implementar login" },
            run: { task: "implement", status: "succeeded" },
          },
          outcome: {
            status: "succeeded",
            effectiveModelTier: "premium",
            failureCategory: null,
            failureCause: null,
          },
        },
        {
          caseId: "22222222-2222-4222-8222-222222222222",
          runId: "22222222-2222-4222-8222-222222222222",
          input: {
            ticket: { ref: "exemplo#43", title: "Corrigir migração" },
            run: { task: "implement", status: "failed" },
          },
          outcome: {
            status: "failed",
            effectiveModelTier: "standard",
            failureCategory: "environment",
            failureCause: "resource-pressure",
          },
        },
      ],
    };
    expect(formatHistoricalCaseSetSummary(caseSet)).toBe(
      "exemplo-history v1 · hash aaaaaaaaaaaa · 2 casos",
    );
    expect(formatHistoricalCaseSetLines(caseSet)).toEqual([
      "exemplo-history v1 · hash aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa · 2 casos",
      "título: Casos históricos",
      "descrição: Amostra real sanitizada.",
      "  11111111-1111-4111-8111-111111111111 · ticket exemplo#42 (Implementar login) · implement/succeeded → desfecho succeeded (tier premium)",
      "  22222222-2222-4222-8222-222222222222 · ticket exemplo#43 (Corrigir migração) · implement/failed → desfecho failed (tier standard, environment/resource-pressure)",
    ]);

    const evaluation = {
      id: "evaluation-1",
      createdAt: "2026-12-18T00:00:09.000Z",
      definition: { id: "expected-outcome", version: 1, hash: "b".repeat(64) },
      caseSet: { id: "exemplo-history", version: 1, hash: "a".repeat(64) },
      model: { id: "fixture-model", version: "1.0.0" },
      advisoryOnly: true as const,
      authorizesEffect: false as const,
      cases: [
        {
          caseId: "11111111-1111-4111-8111-111111111111",
          runId: "11111111-1111-4111-8111-111111111111",
          status: "recommended",
          recommendedAlternative: "succeeded",
          alternativeLabel: "Sucesso",
          outcomeAlternative: "succeeded",
          outcome: { status: "succeeded", effectiveModelTier: "premium" },
          agreed: true,
          failure: null,
          latencyMs: 1,
          costUsd: 0.0025,
        },
        {
          caseId: "22222222-2222-4222-8222-222222222222",
          runId: "22222222-2222-4222-8222-222222222222",
          status: "failed",
          recommendedAlternative: null,
          alternativeLabel: null,
          outcomeAlternative: "failed",
          outcome: { status: "failed", effectiveModelTier: "standard" },
          agreed: null,
          failure: { reason: "timeout" },
          latencyMs: 2.5,
          costUsd: null,
        },
      ],
      summary: {
        totalCases: 2,
        recommendedCases: 1,
        failedCases: 1,
        failuresByReason: { timeout: 1 },
        agreement: {
          comparableCases: 1,
          agreedCases: 1,
          agreementRate: 1,
        },
        latency: { totalMs: 3.5, averageMs: 1.75, maxMs: 2.5 },
        cost: {
          currency: "USD" as const,
          measuredCases: 1,
          totalUsd: 0.0025,
          averageUsd: 0.0025,
        },
      },
    };
    expect(formatDecisionEvaluationSummary(evaluation)).toBe(
      "evaluation-1 · fixture-model@1.0.0 · def expected-outcome v1 · conjunto exemplo-history v1 · concordância 100% (1/1) · custo $0.0025 (avg $0.0025) · latência 3.5ms (avg 1.8ms, max 2.5ms) · falhas 1 (timeout=1)",
    );
    expect(formatDecisionEvaluationLines(evaluation)).toEqual([
      "avaliação: evaluation-1 (2026-12-18T00:00:09.000Z)",
      "modelo: fixture-model@1.0.0",
      `definição: expected-outcome v1 · hash ${"b".repeat(64)}`,
      `conjunto: exemplo-history v1 · hash ${"a".repeat(64)}`,
      "resumo: concordância 100% (1/1) · custo $0.0025 (avg $0.0025) · latência 3.5ms (avg 1.8ms, max 2.5ms) · falhas 1 (timeout=1)",
      "advisoryOnly: sim · authorizesEffect: não",
      "  11111111-1111-4111-8111-111111111111 · recomendação succeeded (Sucesso) · desfecho succeeded (succeeded) · concordância sim · recommended · latência 1.0ms · custo $0.0025",
      "  22222222-2222-4222-8222-222222222222 · recomendação — · desfecho failed (failed) · concordância — · failed/timeout · latência 2.5ms",
    ]);

    expect(
      formatDecisionEvaluationComparisonRow({
        evaluationId: "evaluation-1",
        createdAt: "2026-12-18T00:00:09.000Z",
        definition: { id: "expected-outcome", version: 1, hash: "b".repeat(64) },
        caseSet: { id: "exemplo-history", version: 1, hash: "a".repeat(64) },
        model: { id: "fixture-model", version: "1.0.0" },
        totalCases: 2,
        recommendedCases: 1,
        agreement: { comparableCases: 1, agreedCases: 1, agreementRate: 1 },
        cost: {
          currency: "USD",
          measuredCases: 1,
          totalUsd: 0.0025,
          averageUsd: 0.0025,
        },
        latency: { totalMs: 3.5, averageMs: 1.75, maxMs: 2.5 },
        failures: { total: 1, byReason: { timeout: 1 } },
        advisoryOnly: true,
        authorizesEffect: false,
      }),
    ).toBe(
      "evaluation-1 · fixture-model@1.0.0 · def expected-outcome v1 · concordância 100% (1/1) · custo $0.0025 (avg $0.0025) · latência 3.5ms (avg 1.8ms, max 2.5ms) · falhas 1 (timeout=1)",
    );
    expect(
      formatDecisionEvaluationComparisonRow({
        evaluationId: "evaluation-2",
        definition: { id: "expected-outcome", version: 1 },
        model: { id: "fixture-model", version: "2.0.0" },
        agreement: { comparableCases: 0, agreedCases: 0, agreementRate: null },
        cost: {
          currency: "USD",
          measuredCases: 0,
          totalUsd: null,
          averageUsd: null,
        },
        latency: { totalMs: 0, averageMs: 0, maxMs: 0 },
        failures: { total: 0, byReason: {} },
      }),
    ).toBe(
      "evaluation-2 · fixture-model@2.0.0 · def expected-outcome v1 · concordância — · custo — · latência 0.0ms (avg 0.0ms, max 0.0ms) · falhas 0",
    );
  });


  test("formats Issue→Run→branch→commit→PR publication links", () => {
    expect(formatPublicationSummary(null)).toBe("—");
    expect(
      formatPublicationSummary({
        branch: "factory/run/11111111-2222-4333-8444-555555555555",
        commitSha: "b".repeat(40),
        remoteCommitSha: "b".repeat(40),
        prNumber: 42,
        prUrl: "https://github.example/acme/app/pull/42",
        status: "published",
      }),
    ).toBe(
      "branch factory/run/11111111-2222-4333-8444-555555555555 · commit bbbbbbbbbbbb · PR #42 https://github.example/acme/app/pull/42",
    );
    expect(
      formatPublicationSummary({
        branch: "factory/run/tmp",
        commitSha: "c".repeat(40),
        status: "failed",
      }),
    ).toBe("branch factory/run/tmp · commit cccccccccccc · status failed");
  });

  test("formats the five-state acceptance model and its refusal reasons", () => {
    expect(formatAcceptanceState(null)).toBe("Estado de aceite: —");
    expect(
      formatAcceptanceState({
        allowed: true,
        state: "delivery-accepted",
        stateLabel: "Entrega aceita",
      }),
    ).toBe(
      "Estado de aceite: Entrega aceita (delivery-accepted) · permitido",
    );
    expect(
      formatAcceptanceState({
        allowed: false,
        state: "delivery-persisted",
        stateLabel: "Entrega persistida",
        reasons: ["missing-proof"],
        missingKinds: ["verification"],
        requiredAction: "new-execution",
      }),
    ).toBe(
      "Estado de aceite: Entrega persistida (delivery-persisted) · recusado · missing-proof · faltam verification · ação new-execution",
    );
  });

  test("shows visual review validity and stale reason with the acceptance state", () => {
    expect(
      formatAcceptanceState({
        allowed: false,
        state: "delivery-persisted",
        stateLabel: "Entrega persistida",
        reasons: ["visual-review-stale"],
        requiredAction: "rework",
        visualReview: {
          required: true,
          allowed: false,
          validity: "stale",
          staleReason: "reference-version-changed",
          reasons: ["visual-review-stale"],
        },
      }),
    ).toBe(
      "Estado de aceite: Entrega persistida (delivery-persisted) · recusado · visual-review-stale · ação rework · revisão visual stale (reference-version-changed)",
    );
    expect(
      formatAcceptanceState({
        allowed: false,
        state: "delivery-persisted",
        stateLabel: "Entrega persistida",
        reasons: ["missing-visual-review"],
        requiredAction: "new-execution",
        visualReview: {
          required: true,
          allowed: false,
          validity: null,
          staleReason: null,
          reasons: ["missing-visual-review"],
        },
      }),
    ).toBe(
      "Estado de aceite: Entrega persistida (delivery-persisted) · recusado · missing-visual-review · ação new-execution · revisão visual ausente",
    );
    expect(
      formatAcceptanceState({
        allowed: true,
        state: "delivery-accepted",
        stateLabel: "Entrega aceita",
        visualReview: {
          required: true,
          allowed: true,
          validity: "current",
          staleReason: null,
          reasons: [],
        },
      }),
    ).toBe(
      "Estado de aceite: Entrega aceita (delivery-accepted) · permitido · revisão visual current",
    );
    const staleReviewLines = formatVisualReviewLines({
      status: "approved",
      verdict: "approved",
      validity: "stale",
      staleReason: "base-advanced",
      references: [],
      captures: [],
      findings: [],
    });
    expect(staleReviewLines[0]).toContain("validade stale");
    expect(staleReviewLines[0]).toContain("motivo base-advanced");
  });


  test("formats integration validation evidence with base, commit and conflict action", () => {
    expect(formatValidationStatusLine(null)).toBe("Validação: —");
    expect(
      formatValidationStatusLine({
        validationRunId: "88888888-2222-4333-8444-555555555555",
        status: "valid",
        verdict: "valid",
        baseRef: "refs/remotes/origin/dev",
        baseCommit: "a".repeat(40),
        evaluatedCommit: "b".repeat(40),
        trigger: "approved-candidate",
        conflictFiles: [],
      }),
    ).toBe(
      "Validação: valid · run 88888888 · base refs/remotes/origin/dev@aaaaaaaaaaaa · avaliado bbbbbbbbbbbb · gatilho approved-candidate",
    );
    expect(
      formatValidationStatusLine({
        validationRunId: "99999999-2222-4333-8444-555555555555",
        status: "conflict",
        verdict: "conflict",
        baseRef: "refs/remotes/origin/dev",
        baseCommit: "c".repeat(40),
        evaluatedCommit: "b".repeat(40),
        trigger: "base-advanced",
        conflictFiles: ["implemented.txt"],
      }),
    ).toBe(
      "Validação: conflict · run 99999999 · base refs/remotes/origin/dev@cccccccccccc · avaliado bbbbbbbbbbbb · gatilho base-advanced · conflitos implemented.txt · ação rework",
    );
  });


  test("formats rework records and finding→Rework→commit→review lineage", () => {
    const rework = {
      status: "completed",
      reviewRunId: "11111111-1111-4111-8111-111111111111",
      reworkRunId: "22222222-2222-4222-8222-222222222222",
      attempt: 1,
      maxAttempts: 2,
      evaluatedCommit: "b".repeat(40),
      commitSha: "c".repeat(40),
      findings: [{ severity: "high" }],
      publication: {
        branch: "factory/run/11111111-1111-4111-8111-111111111111",
        commitSha: "c".repeat(40),
        prNumber: 12,
        prUrl: "https://github.example/acme/app/pull/12",
        status: "published",
      },
    };
    expect(formatReworkStatusLine(null)).toBe("Rework: —");
    const line = formatReworkStatusLine(rework);
    expect(line).toContain("Rework: completed");
    expect(line).toContain("tentativa 1/2");
    expect(line).toContain("commit cccccccccccc");
    expect(line).toContain("achados 1");
    expect(line).toContain("PR #12");
    const lineage = {
      attempts: { used: 1, max: 2, exhausted: false },
      steps: [
        {
          kind: "review" as const,
          runId: "33333333-3333-4333-8333-333333333333",
          sourceRunId: "44444444-4444-4444-8444-444444444444",
          status: "findings",
          verdict: "findings",
          evaluatedCommit: "b".repeat(40),
          findings: [{ severity: "high" }],
        },
        {
          kind: "rework" as const,
          runId: "22222222-2222-4222-8222-222222222222",
          status: "completed",
          attempt: 1,
          maxAttempts: 2,
          commitSha: "c".repeat(40),
        },
        {
          kind: "review" as const,
          runId: "55555555-5555-4555-8555-555555555555",
          sourceRunId: "22222222-2222-4222-8222-222222222222",
          status: "approved",
          verdict: "approved",
          evaluatedCommit: "c".repeat(40),
          findings: [],
        },
      ],
    };
    const summary = formatLineageSummary(lineage);
    expect(summary).toContain("revisão 33333333:findings(1)");
    expect(summary).toContain("Rework 22222222:completed 1/2 commit cccccccccccc");
    expect(summary).toContain("revisão 55555555:approved(0)");
    expect(formatLineageSummary(null)).toBe("—");
    const lines = formatReworkLineageLines(lineage);
    expect(lines[0]).toBe("Linhagem:");
    expect(lines.join("\n")).toContain("tentativas 1/2");
    expect(lines.join("\n")).toContain("achado→Rework→commit→revisão");
  });

  test("formats visual rework lineage with stale old review, new capture and new visual review", () => {
    const baseCommit = "a".repeat(40);
    const reviewedCommit = "b".repeat(40);
    const reworkCommit = "c".repeat(40);
    const oldChecksum = "d".repeat(64);
    const newChecksum = "e".repeat(64);
    const scenario = "checkout com carrinho válido";
    const device = {
      name: "desktop-chrome",
      viewportWidth: 1440,
      viewportHeight: 900,
      pixelRatio: 1,
    };
    const lineage = {
      attempts: { used: 1, max: 2, exhausted: false },
      steps: [
        {
          kind: "review" as const,
          runId: "33333333-3333-4333-8333-333333333333",
          sourceRunId: "44444444-4444-4444-8444-444444444444",
          status: "findings",
          verdict: "findings",
          evaluatedCommit: reviewedCommit,
          findings: [{ severity: "high" }],
          visualReview: {
            status: "findings",
            verdict: "findings",
            validity: "stale",
            staleReason: "evaluated-commit-mismatch",
            references: [
              {
                referenceId: "reference-1",
                referenceVersion: 1,
                scenario,
                device,
                checksum: "f".repeat(64),
              },
            ],
            captures: [
              {
                evidenceId: "evidence-old",
                scenario,
                device,
                width: 640,
                height: 480,
                checksum: oldChecksum,
                evaluatedCommit: reviewedCommit,
              },
            ],
            findings: [
              {
                severity: "high",
                referenceId: "reference-1",
                referenceVersion: 1,
                device,
                scenario,
                deviation: "botão de pagamento ausente",
                evidence: `captura 640×480 sha256 ${oldChecksum}`,
              },
            ],
          },
        },
        {
          kind: "rework" as const,
          runId: "22222222-2222-4222-8222-222222222222",
          status: "completed",
          attempt: 1,
          maxAttempts: 2,
          commitSha: reworkCommit,
          captures: [
            {
              id: "evidence-new",
              scenario,
              device,
              format: "image/png",
              width: 640,
              height: 480,
              checksum: newChecksum,
              evaluatedCommit: reworkCommit,
            },
          ],
          visualCaptureContract: { scenarios: [{ scenario }] },
        },
        {
          kind: "capture" as const,
          evidenceId: "evidence-new",
          id: "evidence-new",
          runId: "22222222-2222-4222-8222-222222222222",
          scenario,
          device,
          format: "image/png",
          width: 640,
          height: 480,
          checksum: newChecksum,
          baseRef: "refs/remotes/origin/dev",
          baseCommit,
          evaluatedCommit: reworkCommit,
          role: "original",
        },
        {
          kind: "review" as const,
          runId: "55555555-5555-4555-8555-555555555555",
          sourceRunId: "22222222-2222-4222-8222-222222222222",
          status: "approved",
          verdict: "approved",
          evaluatedCommit: reworkCommit,
          findings: [],
          visualReview: {
            status: "approved",
            verdict: "approved",
            validity: "current",
            references: [
              {
                referenceId: "reference-1",
                referenceVersion: 1,
                scenario,
                device,
                checksum: "f".repeat(64),
              },
            ],
            captures: [
              {
                evidenceId: "evidence-new",
                scenario,
                device,
                width: 640,
                height: 480,
                checksum: newChecksum,
                evaluatedCommit: reworkCommit,
              },
            ],
            findings: [],
          },
        },
      ],
    };
    const summary = formatLineageSummary(lineage);
    expect(summary).toContain("revisão 33333333:findings(1)");
    expect(summary).toContain("visual findings");
    expect(summary).toContain("captura");
    expect(summary).toContain(scenario);
    expect(summary).toContain("visual approved");
    expect(formatLineageSummary({ steps: [{ kind: "capture", scenario }] })).toContain(
      "captura",
    );

    const lines = formatReworkLineageLines(lineage);
    const text = lines.join("\n");
    expect(lines[0]).toBe("Linhagem:");
    expect(text).toContain("visual findings");
    expect(text).toContain("validade stale");
    expect(text).toContain("motivo evaluated-commit-mismatch");
    expect(text).toContain("referência v1 reference-1");
    expect(text).toContain("achado high");
    expect(text).toContain("botão de pagamento ausente");
    expect(text).toContain("achado→Rework→commit→revisão");
    expect(text).toContain("capturas 1");
    expect(text).toContain("captura evidence-new");
    expect(text).toContain(scenario);
    expect(text).toContain("desktop-chrome 1440×900 @1x");
    expect(text).toContain("640×480");
    expect(text).toContain(newChecksum);
    expect(text).toContain(reworkCommit.slice(0, 12));
    expect(text).toContain("visual approved");
    expect(text).toContain("validade current");
  });

  test("formats review status with identity, exact binding, checks and findings", () => {
    expect(formatReviewStatusLine(null)).toBe("Revisão: —");
    expect(
      formatReviewStatusLine({
        status: "approved",
        verdict: "approved",
        sourceRunId: "11111111-1111-4111-8111-111111111111",
        reviewRunId: "22222222-2222-4222-8222-222222222222",
        baseRef: "refs/remotes/origin/dev",
        baseCommit: "a".repeat(40),
        evaluatedCommit: "b".repeat(40),
        diffChecksum: "d".repeat(64),
        reviewer: {
          runId: "22222222-2222-4222-8222-222222222222",
          runnerId: "review-runner",
          role: "reviewer",
          harness: "opencode",
          agent: "opencode-go/review#low",
        },
        checks: [
          {
            name: "unit",
            command: "bun test",
            source: "runner",
            status: "passed",
            exitCode: 0,
            timedOut: false,
            outputChecksum: "1".repeat(64),
            durationMs: 2,
          },
        ],
        findings: [],
        rejectionReasons: [],
      }),
    ).toBe(
      "Revisão: approved · avaliado bbbbbbbbbbbb · base refs/remotes/origin/dev@aaaaaaaaaaaa · revisor review-runner (opencode/opencode-go/review#low) · verificações 1/1 · achados 0 · diff dddddddddddd",
    );
    expect(
      formatReviewStatusLine({
        status: "invalid",
        verdict: null,
        evaluatedCommit: "b".repeat(40),
        baseRef: "refs/remotes/origin/dev",
        baseCommit: "a".repeat(40),
        rejectionReasons: ["self-approval", "checks-missing"],
      }),
    ).toContain("motivos self-approval, checks-missing");
    expect(
      formatReviewStatusLine({
        status: "environment-failure",
        verdict: null,
        failure: { category: "environment", cause: "resource-pressure" },
        findings: [],
      }),
    ).toContain("falha environment/resource-pressure");
  });

  test("formats visual evidence lists with resolution, scenario, device, checksum and binding", () => {
    const checksum = "c".repeat(64);
    const lines = formatVisualEvidenceLines([
      {
        id: "55555555-2222-3333-4444-555555555555",
        width: 640,
        height: 480,
        format: "image/png",
        scenario: "checkout com carrinho",
        device: {
          name: "desktop-chrome",
          viewportWidth: 1440,
          viewportHeight: 900,
          pixelRatio: 1,
        },
        checksum,
        baseRef: "refs/remotes/origin/dev",
        baseCommit: "a".repeat(40),
        evaluatedCommit: "b".repeat(40),
      },
    ]);
    expect(lines[0]).toBe("Evidências visuais (1):");
    const joined = lines.join("\n");
    expect(joined).toContain("640×480");
    expect(joined).toContain("checkout com carrinho");
    expect(joined).toContain("desktop-chrome 1440×900");
    expect(joined).toContain(checksum);
    expect(joined).toContain("refs/remotes/origin/dev");
    expect(joined).toContain("a".repeat(40));
    expect(joined).toContain("b".repeat(40));
    expect(joined).toContain("original · 640×480");
    expect(formatVisualEvidenceLines([])).toEqual(["Evidências visuais (0):"]);
    expect(formatVisualEvidenceLines(undefined)).toEqual([
      "Evidências visuais (0):",
    ]);
  });

  test("renders visual capture contract scenarios, device, steps, expected result and coverage", () => {
    const lines = formatVisualCaptureContractLines(
      {
        version: 1,
        kind: "visual-capture-contract",
        scenarios: [
          {
            scenario: "checkout com carrinho",
            device: {
              name: "desktop-chrome",
              viewportWidth: 1440,
              viewportHeight: 900,
              pixelRatio: 1,
            },
            steps: ["abrir catálogo", "abrir checkout"],
            expectedResult: "resumo do pedido visível",
          },
        ],
      },
      {
        required: 1,
        covered: 0,
        missingScenarios: ["checkout com carrinho"],
        complete: false,
      },
    );
    const joined = lines.join("\n");
    expect(joined).toContain("Contrato de captura visual (1 cenário(s)):");
    expect(joined).toContain("checkout com carrinho");
    expect(joined).toContain("desktop-chrome 1440×900 @1x");
    expect(joined).toContain("passos: abrir catálogo → abrir checkout");
    expect(joined).toContain("esperado: resumo do pedido visível");
    expect(joined).toContain("Cobertura: 0/1 · faltam checkout com carrinho");
    expect(formatVisualCaptureContractLines(null)).toEqual([]);
  });

  test("formats approved reference versions with origin, device, dimensions and checksum", () => {
    const checksum = "d".repeat(64);
    const lines = formatApprovedReferencesLines([
      {
        id: "66666666-2222-3333-4444-555555555555",
        referenceVersion: 2,
        projectId: "exemplo",
        scenario: "checkout com carrinho",
        source: "https://design.exemplo.fixture/checkout-v2",
        sourceKind: "prototype",
        device: {
          name: "desktop-chrome",
          viewportWidth: 1440,
          viewportHeight: 900,
          pixelRatio: 1,
        },
        format: "image/png",
        width: 640,
        height: 480,
        bytes: 1234,
        checksum,
      },
    ]);
    expect(lines[0]).toBe("Referências aprovadas (1):");
    const joined = lines.join("\n");
    for (const token of [
      "66666666-2222-3333-4444-555555555555",
      "v2",
      "exemplo",
      "checkout com carrinho",
      "prototype",
      "https://design.exemplo.fixture/checkout-v2",
      "desktop-chrome 1440×900",
      "640×480",
      "image/png",
      "1234 B",
      checksum,
    ]) {
      expect(joined).toContain(token);
    }
    expect(formatApprovedReferencesLines([])).toEqual([
      "Referências aprovadas (0):",
    ]);
    expect(formatApprovedReferencesLines(undefined)).toEqual([
      "Referências aprovadas (0):",
    ]);
  });

  test("marks derived thumbnails as non-original and shows their own dimensions, checksum and source", () => {
    const originalChecksum = "c".repeat(64);
    const thumbnailChecksum = "d".repeat(64);
    const lines = formatVisualEvidenceLines([
      {
        id: "55555555-2222-3333-4444-555555555555",
        role: "original",
        width: 640,
        height: 480,
        format: "image/png",
        scenario: "checkout com carrinho",
        device: {
          name: "desktop-chrome",
          viewportWidth: 1440,
          viewportHeight: 900,
        },
        checksum: originalChecksum,
        baseRef: "refs/remotes/origin/dev",
        baseCommit: "a".repeat(40),
        evaluatedCommit: "b".repeat(40),
        derivatives: [
          {
            id: "66666666-2222-3333-4444-555555555555",
            kind: "thumbnail",
            role: "derived",
            original: false,
            derivedFrom: originalChecksum,
            width: 280,
            height: 210,
            format: "image/png",
            checksum: thumbnailChecksum,
          },
        ],
      },
    ]);
    const joined = lines.join("\n");
    expect(lines).toHaveLength(3);
    expect(joined).toContain("original · 640×480");
    expect(joined).toContain("derivada (não original)");
    expect(joined).toContain("miniatura");
    expect(joined).toContain("280×210");
    expect(joined).toContain(thumbnailChecksum);
    expect(joined).toContain(`derivada de ${originalChecksum}`);
    expect(joined).not.toBe(joined.replace("derivada (não original)", ""));
  });

  test("formats persisted queues and implementation pause regime with reason", () => {
    expect(
      formatQueueRegimeLine({
        projectId: "fixture",
        regime: "paused",
        implementationPaused: true,
        threshold: 1,
        reviewQueueLength: 2,
        pausedTasks: ["implement", "ratchet"],
        source: "threshold",
        reason: "review/integration queue 2 exceeds threshold 1",
      }),
    ).toBe(
      "Fila fixture · regime paused · pausa de Implement ativa · revisão/integração 2/1 · pausadas implement,ratchet · origem threshold · motivo review/integration queue 2 exceeds threshold 1",
    );
    expect(
      formatQueueRegimeLine({
        projectId: "fixture",
        regime: "open",
        implementationPaused: false,
        threshold: 2,
        reviewQueueLength: 0,
        pausedTasks: [],
        source: "policy",
        reason: "implementation pause explicitly disabled by policy",
      }),
    ).toBe(
      "Fila fixture · regime open · pausa de Implement inativa · revisão/integração 0/2 · origem policy · motivo implementation pause explicitly disabled by policy",
    );
    expect(
      formatQueueLine({
        projectId: "fixture",
        task: "automated-review",
        status: "queued",
        count: 2,
      }),
    ).toBe("fixture · automated-review/queued: 2");
  });

  test("formats retention deadlines and retained, protected, expirable and cleaned items", () => {
    expect(
      formatRetentionPolicy({
        ttlSeconds: {
          artifact: 3600,
          "recovery-copy": 60,
          "run-result": 86400,
          "recovery-area": 0,
        },
      }),
    ).toBe(
      "Prazos: artifact=3600s (1h) · recovery-copy=60s (1m) · run-result=86400s (1d) · recovery-area=0s (0s)",
    );
    const expirable = formatRetentionItem({
      id: "artifact-11111111",
      kind: "artifact",
      projectId: "fixture",
      runId: "22222222-2222-4222-8222-222222222222",
      status: "expirable",
      ttlSeconds: 3600,
      ageSeconds: 7200,
      expiresAt: "2026-12-18T10:00:00.000Z",
      approximateBytes: 2048,
      reason: "retention expired; ownership proven",
    });
    expect(expirable).toContain("expirável");
    expect(expirable).toContain("artifact");
    expect(expirable).toContain("prazo=3600s (1h)");
    expect(expirable).toContain("idade=2h");
    expect(expirable).toContain("bytes=2.0 KiB");
    expect(expirable).toContain("motivo=retention expired");
    const protectedItem = formatRetentionItem({
      id: "recovery-copy:22222222:worktree",
      kind: "recovery-copy",
      projectId: "fixture",
      runId: "22222222-2222-4222-8222-222222222222",
      status: "protected",
      ttlSeconds: 60,
      ageSeconds: 7200,
      reason: "delivery is in review",
    });
    expect(protectedItem).toContain("protegido");
    expect(protectedItem).toContain("motivo=delivery is in review");
    const cleanedItem = formatRetentionItem({
      id: "artifact-clean",
      kind: "artifact",
      status: "cleaned",
      ttlSeconds: 60,
      freedBytes: 1024,
      reason: "retention expired",
    });
    expect(cleanedItem).toContain("limpo");
    expect(cleanedItem).toContain("liberado=1.0 KiB");
    expect(
      formatRetentionSummary({
        total: 4,
        retained: 1,
        protected: 1,
        expirable: 1,
        deferred: 1,
        preserved: 0,
        cleaned: 0,
        approximateBytes: 2048,
        expirableBytes: 1024,
        byKind: [],
      }),
    ).toBe(
      "Itens: total 4 · retidos 1 · protegidos 1 · expiráveis 1 · adiados 1 · preservados 0 · limpos 0 · 2.0 KiB",
    );
  });

  test("formats holder and fencing token summary for status runs", () => {
    expect(
      formatRunFencingSummary({
        fencingToken: 3,
        assignedRunner: "runner-a",
        holder: { runnerId: "runner-a", fencingToken: 3, active: true },
      }),
    ).toBe("token=3 · detentor=runner-a · ativo=sim");
    expect(
      formatRunFencingSummary({ fencingToken: 2, assignedRunner: null }),
    ).toBe("token=2 · detentor=—");
    expect(formatRunFencingSummary({})).toBe("token=— · detentor=—");
  });


  test("formats the decisions center reading shared with the API", () => {
    const lines = formatDecisionsCenter({
      generatedAt: "2026-12-18T12:00:00.000Z",
      projectId: "fixture",
      counts: {
        blockedRuns: 1,
        pendingDecisions: 1,
        reviews: 1,
        approvals: 1,
        queues: 1,
      },
      blockedRuns: [
        {
          runId: "11111111-2222-3333-4444-555555555555",
          projectId: "fixture",
          task: "implement",
          ticketRef: "TICKET-90",
          status: "blocked",
          reason: "implementation paused: review queue exceeds threshold",
          reasonCode: "implementation-paused",
          context: {
            available: true,
            version: 1,
            checksum: "a".repeat(64),
          },
          artifacts: [
            { kind: "report", checksum: "b".repeat(64) },
            { kind: "run-summary", checksum: "c".repeat(64) },
          ],
          evidence: [
            {
              kind: "report",
              checksum: "b".repeat(64),
              source: "artifact",
            },
          ],
          actions: ["respond-to-blocked", "retry-blocked-run"],
        },
      ],
      pendingDecisions: [
        {
          id: "operation:op-1",
          kind: "operation-confirmation",
          title: "Autorizar integração: run-1",
          status: "pending",
          reason: "confirmation required",
          actions: ["approve-decision", "reject-decision", "cancel-operation"],
        },
      ],
      reviews: [
        {
          reviewRunId: "22222222-2222-3333-4444-555555555555",
          sourceRunId: "33333333-2222-3333-4444-555555555555",
          status: "approved",
          verdict: "approved",
          evaluatedCommit: "d".repeat(40),
          findingsCount: 0,
          checksCount: 2,
          checksPassed: 2,
          reviewer: { runnerId: "review-runner" },
        },
      ],
      approvals: [
        {
          id: "op-1",
          operationId: "op-1",
          kind: "authorize-integration",
          label: "Autorizar integração",
          status: "pending",
          decision: "requires-confirmation",
          effectiveChoice: "requires-confirmation",
          actor: { id: "alice", surface: "api" },
          reason: "confirmation required",
          recommendation: { source: "model/decisions#v1", choice: "accepted" },
        },
      ],
      selfMaintenance: [
        {
          runId: "55555555-2222-3333-4444-555555555555",
          projectId: "factory",
          task: "implement",
          ticketRef: "FACTORY-53",
          decisionId:
            "self-maintenance:55555555-2222-3333-4444-555555555555:" +
            "b".repeat(40),
          required: true,
          status: "pending",
          allowed: false,
          reasons: ["human-approval-required"],
          requiredAction: "human-approval",
          origin: {
            projectId: "factory",
            repository: "https://github.com/Intra-Coder/IntraCode.git",
            task: "implement",
            runId: "55555555-2222-3333-4444-555555555555",
            baseRef: "refs/remotes/origin/dev",
            baseCommit: "a".repeat(40),
            evaluatedCommit: "b".repeat(40),
            matchedBy: "factory-repository",
            policyVersion: 1,
          },
          independentReview: {
            required: true,
            ok: true,
            status: "approved",
            verdict: "approved",
            evaluatedCommit: "b".repeat(40),
            reason: null,
          },
          humanApproval: {
            required: true,
            ok: false,
            status: "pending",
            decisionId:
              "self-maintenance:55555555-2222-3333-4444-555555555555:" +
              "b".repeat(40),
            operationId: null,
            actorId: null,
            reason: null,
            decidedAt: null,
          },
          actions: ["approve-self-maintenance", "reject-self-maintenance"],
        },
      ],
      queues: [
        {
          projectId: "fixture",
          task: "implement",
          status: "queued",
          count: 2,
        },
      ],
      queueRegimes: [
        {
          projectId: "fixture",
          regime: "paused",
          implementationPaused: true,
          threshold: 1,
          reviewQueueLength: 2,
          pausedTasks: ["implement", "ratchet"],
          source: "threshold",
          reason: "review/integration queue 2 exceeds threshold 1",
        },
      ],
      acceptance: {
        states: [
          { state: "run-closed", label: "Run encerrado", implemented: true },
          {
            state: "delivery-persisted",
            label: "Entrega persistida",
            implemented: true,
          },
          {
            state: "delivery-integrated",
            label: "Entrega integrada",
            implemented: false,
          },
          {
            state: "delivery-accepted",
            label: "Entrega aceita",
            implemented: true,
          },
          {
            state: "delivery-published",
            label: "Entrega publicada",
            implemented: true,
          },
        ],
        runs: [
          {
            runId: "11111111-2222-3333-4444-555555555555",
            projectId: "fixture",
            task: "implement",
            ticketRef: "TICKET-90",
            status: "succeeded",
            acceptance: {
              state: "delivery-accepted",
              stateLabel: "Entrega aceita",
              allowed: true,
              reasons: [],
            },
            environmentPublicationRecord: {
              environment: "staging",
              evaluatedCommit: "a".repeat(40),
              status: "published",
              proofIds: ["delivery", "verification", "review"],
            },
          },
        ],
      },
    });
    const text = lines.join("\n");
    expect(text).toContain(
      "Central de decisões — 2026-12-18T12:00:00.000Z · projeto fixture",
    );
    expect(text).toContain(
      "Bloqueados: 1 · Decisões pendentes: 1 · Revisões: 1 · Aprovações: 1 · Filas: 1",
    );
    expect(text).toContain("Runs bloqueados (1):");
    expect(text).toContain("motivo: implementation paused: review queue exceeds threshold (implementation-paused)");
    expect(text).toContain("contexto: disponível (v1");
    expect(text).toContain("artefatos: report:");
    expect(text).toContain("evidências: artifact:report:");
    expect(text).toContain("ações: respond-to-blocked, retry-blocked-run");
    expect(text).toContain("Decisões pendentes (1):");
    expect(text).toContain("Autorizar integração: run-1");
    expect(text).toContain("Revisões (1):");
    expect(text).toContain("verificações 2/2");
    expect(text).toContain("Aprovações (1):");
    expect(text).toContain("recomendação model/decisions#v1:accepted");
    expect(text).toContain("Automanutenção (1):");
    expect(text).toContain("FACTORY-53");
    expect(text).toContain("revisão independente aprovada");
    expect(text).toContain("aprovação humana pending");
    expect(text).toContain("human-approval-required");
    expect(
      formatSelfMaintenanceStatus({
        required: true,
        status: "approved",
        decisionId: "self-maintenance:run-1:commit",
        humanApproval: {
          status: "approved",
          actorId: "alice",
          operationId: "op-1",
          reason: "approved for IntraCode release",
        },
        independentReview: { ok: true, status: "approved" },
      }),
    ).toBe(
      "Automanutenção: obrigatória · status approved · revisão independente aprovada · aprovação humana approved · ator alice · operação op-1 · motivo approved for IntraCode release · decisão self-maintenance:run-1:commit",
    );
    expect(
      formatSelfMaintenanceStatus({
        required: true,
        status: "rejected",
        requiredAction: "human-approval",
        reasons: ["human-approval-rejected"],
        humanApproval: { status: "rejected", actorId: "alice" },
        independentReview: { ok: true },
      }),
    ).toContain("aprovação humana rejected");
    expect(text).toContain("Filas por tipo/estado:");
    expect(text).toContain("fixture · implement/queued: 2");
    expect(text).toContain("Regime das filas:");
    expect(text).toContain("Estados de aceite:");
    for (const label of [
      "Run encerrado",
      "Entrega persistida",
      "Entrega integrada",
      "Entrega aceita",
      "Entrega publicada",
    ]) {
      expect(text).toContain(label);
    }
    expect(text).toContain("Entrega aceita (delivery-accepted)");
    expect(text).toContain("Aceite dos Runs (1):");
    expect(text).toContain("Publicação: published · ambiente staging");
    expect(text).not.toContain("undefined");
  });


  test("formats the persisted environment publication record for CLI output", () => {
    expect(formatEnvironmentPublicationLine(null)).toBe(
      "Publicação: não publicada",
    );
    const line = formatEnvironmentPublicationLine({
      status: "published",
      environment: "staging",
      baseRef: "refs/remotes/origin/dev",
      baseCommit: "a".repeat(40),
      evaluatedCommit: "b".repeat(40),
      proofIds: ["delivery-1", "verification-1", "review-1"],
      cleanup: { required: false, status: "not-required", actions: [] },
    });
    expect(line).toContain("Publicação: published");
    expect(line).toContain("ambiente staging");
    expect(line).toContain(`commit ${"b".repeat(12)}`);
    expect(line).toContain(`base refs/remotes/origin/dev@${"a".repeat(12)}`);
    expect(line).toContain("provas 3");
    expect(line).toContain("limpeza not-required");
  });


  test("formats the persisted integration record for CLI output", () => {
    expect(formatIntegrationRecordLine(null)).toBe(
      "Integração: não integrada",
    );
    const line = formatIntegrationRecordLine({
      status: "integrated",
      branch: "dev",
      baseRef: "refs/remotes/origin/dev",
      baseCommit: "a".repeat(40),
      evaluatedCommit: "b".repeat(40),
      integratedCommit: "c".repeat(40),
      validationRunId: "88888888-2222-4333-8444-555555555555",
      cleanup: {
        required: true,
        status: "completed",
        actions: ["removed isolated integration workspace"],
      },
    });
    expect(line).toContain("Integração: integrated");
    expect(line).toContain("branch dev");
    expect(line).toContain(`commit ${"c".repeat(12)}`);
    expect(line).toContain(`avaliado ${"b".repeat(12)}`);
    expect(line).toContain(`base refs/remotes/origin/dev@${"a".repeat(12)}`);
    expect(line).toContain("validação 88888888");
    expect(line).toContain("limpeza completed");
  });


  test("formats integration validation conflict evidence and rework action in the decisions center", () => {
    const validation = {
      validationRunId: "88888888-2222-4333-8444-555555555555",
      status: "conflict",
      verdict: "conflict",
      baseRef: "refs/remotes/origin/dev",
      baseCommit: "a".repeat(40),
      evaluatedCommit: "b".repeat(40),
      trigger: "base-advanced",
      conflictFiles: ["src/conflict.ts"],
      requiredAction: "rework",
    };
    const lines = formatDecisionsCenter({
      generatedAt: "2026-12-18T12:00:00.000Z",
      projectId: "fixture",
      counts: {
        blockedRuns: 1,
        pendingDecisions: 1,
        reviews: 0,
        approvals: 0,
        queues: 0,
      },
      blockedRuns: [
        {
          runId: "11111111-2222-3333-4444-555555555555",
          projectId: "fixture",
          task: "implement",
          ticketRef: "TICKET-95",
          status: "blocked",
          reason: "validation conflict",
          context: { available: true, version: 1, checksum: "a".repeat(64) },
          artifacts: [],
          evidence: [],
          validation,
          actions: ["respond-to-blocked", "retry-blocked-run", "rework"],
        },
      ],
      acceptance: {
        states: [],
        runs: [
          {
            runId: "11111111-2222-3333-4444-555555555555",
            projectId: "fixture",
            task: "implement",
            ticketRef: "TICKET-95",
            status: "blocked",
            validation,
          },
        ],
      },
    });
    const text = lines.join("\n");
    expect(text).toContain("Validação: conflict");
    expect(text).toContain("conflitos src/conflict.ts");
    expect(text).toContain("ação rework");
  });

});
